import { z } from "zod";
import {
  dosingRegimenEntrySchema,
  isVerifiedHttpUrl,
  type DosingRegimenEntry,
} from "@/lib/clinical/monograph-dosing";
import {
  normalizeBaseIngredientName,
  SPECIFIC_ROUTE_GROUPS,
  type SpecificRouteGroup,
} from "@/lib/clinical/route-taxonomy";
import { normalizeWhitespace } from "./seed-utils";
import { parseCsv } from "./tga-parser";

export const ESSENTIAL_DOSING_POPULATIONS = [
  "adult",
  "pediatric",
  "renal_hepatic",
] as const;

export type EssentialDosingPopulation =
  (typeof ESSENTIAL_DOSING_POPULATIONS)[number];

export interface ParsedEssentialDosingRow {
  inn_name: string;
  base_name_norm: string;
  route_group: SpecificRouteGroup;
  population: EssentialDosingPopulation;
  min_mg_per_kg_day: number | null;
  max_mg_per_kg_day: number | null;
  max_single_dose_mg: number | null;
  max_daily_dose_mg: number | null;
  frequency_options: string[];
  dosing_text_id: string;
  regimens: DosingRegimenEntry[];
  renal_hepatic_note: string | null;
  reference_source: string;
  reference_url: string;
  verified_by: string;
  verified_at: string;
}

const REQUIRED_COLUMNS = [
  "inn_name",
  "route_group",
  "population",
  "min_mg_per_kg_day",
  "max_mg_per_kg_day",
  "max_single_dose_mg",
  "max_daily_dose_mg",
  "frequency_options",
  "dosing_text_id",
  "regimens",
  "renal_hepatic_note",
  "reference_source",
  "reference_url",
  "verified_by",
  "verified_at",
] as const;

const DISALLOWED_REFERENCE_HOSTS = ["pionas.pom.go.id", "bnf.nice.org.uk"] as const;

const frequencyOptionsSchema = z.array(z.string().trim().min(1));
const regimensArraySchema = z.array(dosingRegimenEntrySchema).min(1);

const parsedRowSchema = z
  .object({
    inn_name: z.string().trim().min(1, "inn_name wajib diisi"),
    base_name_norm: z.string().trim().min(1, "base_name_norm tidak boleh kosong"),
    route_group: z.enum(SPECIFIC_ROUTE_GROUPS, {
      error: `route_group harus salah satu dari: ${SPECIFIC_ROUTE_GROUPS.join(", ")}`,
    }),
    population: z.enum(ESSENTIAL_DOSING_POPULATIONS, {
      error: `population harus salah satu dari: ${ESSENTIAL_DOSING_POPULATIONS.join(", ")}`,
    }),
    min_mg_per_kg_day: z
      .number()
      .finite()
      .min(0, "min_mg_per_kg_day tidak boleh negatif")
      .nullable(),
    max_mg_per_kg_day: z
      .number()
      .finite()
      .positive("max_mg_per_kg_day harus > 0")
      .nullable(),
    max_single_dose_mg: z
      .number()
      .finite()
      .positive("max_single_dose_mg harus > 0")
      .nullable(),
    max_daily_dose_mg: z
      .number()
      .finite()
      .positive("max_daily_dose_mg harus > 0")
      .nullable(),
    frequency_options: frequencyOptionsSchema,
    dosing_text_id: z.string().trim().min(1, "dosing_text_id wajib diisi"),
    regimens: regimensArraySchema,
    renal_hepatic_note: z.string().trim().min(1).nullable(),
    reference_source: z.string().trim().min(1, "reference_source wajib diisi"),
    reference_url: z
      .string()
      .trim()
      .min(1, "reference_url wajib diisi")
      .refine((url) => {
        if (!isVerifiedHttpUrl(url)) return false;
        try {
          const parsed = new URL(url);
          if (parsed.protocol !== "https:") return false;
          const host = parsed.hostname.toLowerCase();
          return !DISALLOWED_REFERENCE_HOSTS.some(
            (blocked) => host === blocked || host.endsWith(`.${blocked}`),
          );
        } catch {
          return false;
        }
      }, "reference_url harus berupa URL https:// resmi yang valid"),
    verified_by: z.string().trim().min(1, "verified_by wajib diisi"),
    verified_at: z
      .string()
      .trim()
      .min(1, "verified_at wajib diisi")
      .refine(
        (val) => !Number.isNaN(Date.parse(val)),
        "verified_at harus berupa timestamp ISO 8601 yang valid",
      ),
  })
  .superRefine((data, ctx) => {
    if (
      data.min_mg_per_kg_day !== null &&
      data.max_mg_per_kg_day !== null &&
      data.min_mg_per_kg_day > data.max_mg_per_kg_day
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["min_mg_per_kg_day"],
        message: `min_mg_per_kg_day (${data.min_mg_per_kg_day}) tidak boleh melebihi max_mg_per_kg_day (${data.max_mg_per_kg_day})`,
      });
    }

    if (
      data.max_single_dose_mg !== null &&
      data.max_daily_dose_mg !== null &&
      data.max_single_dose_mg > data.max_daily_dose_mg
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["max_single_dose_mg"],
        message: `max_single_dose_mg (${data.max_single_dose_mg}) tidak boleh melebihi max_daily_dose_mg (${data.max_daily_dose_mg})`,
      });
    }
  });

function parseNullableNumber(
  raw: string,
  fieldName: string,
  rowLabel: string,
): number | null {
  const trimmed = normalizeWhitespace(raw);
  if (!trimmed) return null;

  const num = Number(trimmed);
  if (!Number.isFinite(num)) {
    throw new Error(
      `[dosing-parser] ${rowLabel}: nilai ${fieldName} ("${trimmed}") bukan angka valid.`,
    );
  }
  return num;
}

function parseJsonColumn(
  raw: string,
  fieldName: string,
  rowLabel: string,
  defaultWhenBlank: unknown,
): unknown {
  const trimmed = raw.trim();
  if (!trimmed) return defaultWhenBlank;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `[dosing-parser] ${rowLabel}: JSON tidak valid pada kolom ${fieldName}: ${reason}`,
    );
  }
}

/**
 * Parses and strictly validates curated essential dosing rules from RFC-4180 CSV.
 * Throws explicit errors on malformed headers, unsafe URLs, negative/inverted numeric
 * bounds, invalid JSON regimens, or duplicate `(inn_name, route_group, population)` keys.
 */
export function parseEssentialDosingCsv(
  csvText: string,
): ParsedEssentialDosingRow[] {
  const rows = parseCsv(csvText);
  if (rows.length < 2) {
    throw new Error(
      "[dosing-parser] File essential_dosing.csv kosong atau tidak memiliki baris data.",
    );
  }

  const header = rows[0]!.map((col) => normalizeWhitespace(col).toLowerCase());
  const colIndex = new Map<string, number>();
  header.forEach((name, idx) => {
    if (name && !colIndex.has(name)) {
      colIndex.set(name, idx);
    }
  });

  const missingColumns = REQUIRED_COLUMNS.filter((col) => !colIndex.has(col));
  if (missingColumns.length > 0) {
    throw new Error(
      `[dosing-parser] Header essential_dosing.csv tidak lengkap. Kolom wajib hilang: ${missingColumns.join(", ")}`,
    );
  }

  const getCell = (row: string[], col: (typeof REQUIRED_COLUMNS)[number]): string => {
    const idx = colIndex.get(col);
    return idx !== undefined ? (row[idx] ?? "") : "";
  };

  const results: ParsedEssentialDosingRow[] = [];
  const seenInnRoutePop = new Set<string>();
  const seenNormRoutePop = new Set<string>();

  for (let i = 1; i < rows.length; i += 1) {
    const row = rows[i]!;
    const rawInnName = normalizeWhitespace(getCell(row, "inn_name"));
    const rowNumber = i + 1;
    const rowLabel = `Baris ${rowNumber}${rawInnName ? ` (${rawInnName})` : ""}`;

    const routeGroupRaw = normalizeWhitespace(getCell(row, "route_group")).toLowerCase();
    const populationRaw = normalizeWhitespace(getCell(row, "population")).toLowerCase();

    const minMgPerKgDay = parseNullableNumber(
      getCell(row, "min_mg_per_kg_day"),
      "min_mg_per_kg_day",
      rowLabel,
    );
    const maxMgPerKgDay = parseNullableNumber(
      getCell(row, "max_mg_per_kg_day"),
      "max_mg_per_kg_day",
      rowLabel,
    );
    const maxSingleDoseMg = parseNullableNumber(
      getCell(row, "max_single_dose_mg"),
      "max_single_dose_mg",
      rowLabel,
    );
    const maxDailyDoseMg = parseNullableNumber(
      getCell(row, "max_daily_dose_mg"),
      "max_daily_dose_mg",
      rowLabel,
    );

    const frequencyOptionsRaw = parseJsonColumn(
      getCell(row, "frequency_options"),
      "frequency_options",
      rowLabel,
      [],
    );
    const regimensRaw = parseJsonColumn(
      getCell(row, "regimens"),
      "regimens",
      rowLabel,
      null,
    );

    const renalHepaticNote =
      normalizeWhitespace(getCell(row, "renal_hepatic_note")) || null;
    const baseNameNorm = normalizeBaseIngredientName(rawInnName);

    const validation = parsedRowSchema.safeParse({
      inn_name: rawInnName,
      base_name_norm: baseNameNorm,
      route_group: routeGroupRaw,
      population: populationRaw,
      min_mg_per_kg_day: minMgPerKgDay,
      max_mg_per_kg_day: maxMgPerKgDay,
      max_single_dose_mg: maxSingleDoseMg,
      max_daily_dose_mg: maxDailyDoseMg,
      frequency_options: frequencyOptionsRaw,
      dosing_text_id: normalizeWhitespace(getCell(row, "dosing_text_id")),
      regimens: regimensRaw,
      renal_hepatic_note: renalHepaticNote,
      reference_source: normalizeWhitespace(getCell(row, "reference_source")),
      reference_url: getCell(row, "reference_url").trim(),
      verified_by: normalizeWhitespace(getCell(row, "verified_by")),
      verified_at: getCell(row, "verified_at").trim(),
    });

    if (!validation.success) {
      const details = validation.error.issues
        .map((issue) => `${issue.path.join(".") || "row"}: ${issue.message}`)
        .join("; ");
      throw new Error(`[dosing-parser] Validasi gagal pada ${rowLabel}: ${details}`);
    }

    const valid = validation.data;
    const innKey = `${valid.inn_name.toLowerCase()}|${valid.route_group}|${valid.population}`;
    if (seenInnRoutePop.has(innKey)) {
      throw new Error(
        `[dosing-parser] Kunci duplikat pada ${rowLabel}: (${valid.inn_name}, ${valid.route_group}, ${valid.population}) sudah ada.`,
      );
    }
    seenInnRoutePop.add(innKey);

    const normKey = `${valid.base_name_norm}|${valid.route_group}|${valid.population}`;
    if (seenNormRoutePop.has(normKey)) {
      throw new Error(
        `[dosing-parser] Kunci ternormalisasi duplikat pada ${rowLabel}: (${valid.base_name_norm}, ${valid.route_group}, ${valid.population}) sudah ada.`,
      );
    }
    seenNormRoutePop.add(normKey);

    results.push(valid);
  }

  return results;
}
