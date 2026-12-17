import type {
  DrugProductSourceOrigin,
  DrugProductSourceType,
} from "@/lib/drugs/normalize";

export type ClinicalRiskTone = "safe" | "warning" | "danger" | "info" | "neutral";

export const TGA_UNAVAILABLE_LABEL = "Data tidak tersedia";
export const FDA_UNAVAILABLE_LABEL = "Data tidak tersedia";
export const LACTATION_UNAVAILABLE_LABEL = "Data tidak tersedia";

export type LactationSafetyStatus =
  | "safe"
  | "caution"
  | "avoid"
  | "info"
  | "unavailable";

export type LactationSourceType = "lactmed" | "openfda" | "unavailable";

export type OpenFdaLactationField =
  | "lactation"
  | "nursing_mothers"
  | "pregnancy_or_breast_feeding";

export interface LactationBadgeDisplay {
  status: LactationSafetyStatus;
  tone: ClinicalRiskTone;
  valueText: string;
}

export type FdaPregnancyFormat = "legacy_letter" | "pllr" | "unavailable";
export type FdaPregnancyLetter = "A" | "B" | "C" | "D" | "X";

export interface FdaPregnancySummary {
  format: FdaPregnancyFormat;
  category: FdaPregnancyLetter | null;
  isSynced?: boolean;
}

export interface ParsedFdaPregnancyDetails extends FdaPregnancySummary {
  riskSummaryId: string | null;
  rawText: string | null;
  sourceUrl: string | null;
  isSynced: boolean;
}

const FDA_VALID_LETTERS = new Set<FdaPregnancyLetter>(["A", "B", "C", "D", "X"]);
const FDA_SAFE_LETTERS = new Set<FdaPregnancyLetter>(["A", "B"]);
const FDA_WARNING_LETTERS = new Set<FdaPregnancyLetter>(["C"]);
const FDA_DANGER_LETTERS = new Set<FdaPregnancyLetter>(["D", "X"]);

/**
 * Menormalkan kode huruf resmi US FDA Pregnancy Category (A, B, C, D, X).
 * Mengembalikan null bila kosong, bukan huruf FDA resmi (mis. B1/B2/PLLR), atau tidak valid.
 * DILARANG fallback ke huruf apa pun.
 */
export function normalizeOfficialFdaCategory(
  category: string | null | undefined,
): FdaPregnancyLetter | null {
  if (typeof category !== "string") return null;
  const upper = category.replace(/\s+/g, " ").trim().toUpperCase();
  if (FDA_VALID_LETTERS.has(upper as FdaPregnancyLetter)) {
    return upper as FdaPregnancyLetter;
  }
  return null;
}

/**
 * Memetakan profil kehamilan US FDA ke token warna risiko klinis (DESIGN.md §1B):
 * - A / B           -> safe (hijau)
 * - C               -> warning (amber)
 * - D / X           -> danger (merah)
 * - format: 'pllr'  -> info (biru)
 * - unavailable/null -> neutral (muted/slate)
 */
export function getFdaPregnancyRiskTone(
  fda: FdaPregnancySummary | null | undefined,
): ClinicalRiskTone {
  if (!fda) return "neutral";
  if (fda.format === "legacy_letter") {
    const letter = normalizeOfficialFdaCategory(fda.category);
    if (!letter) return "neutral";
    if (FDA_SAFE_LETTERS.has(letter)) return "safe";
    if (FDA_WARNING_LETTERS.has(letter)) return "warning";
    if (FDA_DANGER_LETTERS.has(letter)) return "danger";
    return "neutral";
  }
  if (fda.format === "pllr") {
    return "info";
  }
  return "neutral";
}

export interface FdaPregnancyBadgeDisplay {
  valueText: string;
  isMonoCode: boolean;
  tone: ClinicalRiskTone;
  status: FdaPregnancyFormat;
}

/**
 * Menghasilkan teks tampilan dan tone lencana US FDA untuk ClinicalSafetyStrip & monografi.
 */
export function getFdaPregnancyBadgeDisplay(
  fda: FdaPregnancySummary | null | undefined,
): FdaPregnancyBadgeDisplay {
  if (fda?.format === "legacy_letter") {
    const letter = normalizeOfficialFdaCategory(fda.category);
    if (letter) {
      return {
        valueText: letter,
        isMonoCode: true,
        tone: getFdaPregnancyRiskTone({ format: "legacy_letter", category: letter }),
        status: "legacy_letter",
      };
    }
  }

  if (fda?.format === "pllr") {
    return {
      valueText: "PLLR",
      isMonoCode: true,
      tone: "info",
      status: "pllr",
    };
  }

  return {
    valueText: FDA_UNAVAILABLE_LABEL,
    isMonoCode: false,
    tone: "neutral",
    status: "unavailable",
  };
}

/**
 * Mengekstrak profil kehamilan US FDA secara backward-compatible dari active_ingredients.pregnancy_profile.
 * - Membaca properti bersarang `pregnancy_profile.fda`.
 * - Untuk data lama yang sudah tersinkronisasi (memiliki `openfda_summary` / `source: "openFDA"` tanpa properti `fda`),
 *   menampilkannya secara aman sebagai `pllr` tanpa mengarang huruf kategori.
 */
export function parseFdaPregnancyDetails(
  profile: Record<string, unknown> | null | undefined,
): ParsedFdaPregnancyDetails {
  if (!profile) {
    return {
      format: "unavailable",
      category: null,
      riskSummaryId: null,
      rawText: null,
      sourceUrl: null,
      isSynced: false,
    };
  }

  const rawFda =
    profile.fda && typeof profile.fda === "object"
      ? (profile.fda as Record<string, unknown>)
      : null;

  if (rawFda) {
    const rawFormat =
      typeof rawFda.format === "string" ? rawFda.format.trim().toLowerCase() : "";
    const riskSummaryId =
      typeof rawFda.risk_summary_id === "string" && rawFda.risk_summary_id.trim()
        ? rawFda.risk_summary_id.trim()
        : null;
    const rawText =
      typeof rawFda.raw_text === "string" && rawFda.raw_text.trim()
        ? rawFda.raw_text.trim()
        : null;
    const sourceUrl =
      typeof rawFda.source_url === "string" && rawFda.source_url.trim()
        ? rawFda.source_url.trim()
        : null;

    if (rawFormat === "legacy_letter") {
      const letter = normalizeOfficialFdaCategory(
        typeof rawFda.category === "string" ? rawFda.category : null,
      );
      if (letter) {
        return {
          format: "legacy_letter",
          category: letter,
          riskSummaryId,
          rawText,
          sourceUrl,
          isSynced: true,
        };
      }
      if (riskSummaryId || rawText) {
        return {
          format: "pllr",
          category: null,
          riskSummaryId,
          rawText,
          sourceUrl,
          isSynced: true,
        };
      }
      return {
        format: "unavailable",
        category: null,
        riskSummaryId: null,
        rawText: null,
        sourceUrl,
        isSynced: true,
      };
    }

    if (rawFormat === "pllr") {
      return {
        format: "pllr",
        category: null,
        riskSummaryId,
        rawText,
        sourceUrl,
        isSynced: true,
      };
    }

    return {
      format: "unavailable",
      category: null,
      riskSummaryId: null,
      rawText: null,
      sourceUrl,
      isSynced: true,
    };
  }

  // Backward compatibility untuk data lama sebelum properti `fda` ditambahkan
  const source =
    typeof profile.source === "string" ? profile.source.trim().toLowerCase() : "";
  const legacyOpenFdaSummary =
    typeof profile.openfda_summary === "string" && profile.openfda_summary.trim()
      ? profile.openfda_summary.trim()
      : !source.includes("tga") &&
          typeof profile.safety_statement === "string" &&
          profile.safety_statement.trim()
        ? profile.safety_statement.trim()
        : null;

  if (legacyOpenFdaSummary) {
    return {
      format: "pllr",
      category: null,
      riskSummaryId: legacyOpenFdaSummary,
      rawText: null,
      sourceUrl: null,
      isSynced: true,
    };
  }

  return {
    format: "unavailable",
    category: null,
    riskSummaryId: null,
    rawText: null,
    sourceUrl: null,
    isSynced: false,
  };
}

function getFdaSeverityRank(fda: FdaPregnancySummary | null | undefined): number {
  if (!fda) return 0;
  if (fda.format === "legacy_letter") {
    const letter = normalizeOfficialFdaCategory(fda.category);
    switch (letter) {
      case "A":
        return 1;
      case "B":
        return 2;
      case "C":
        return 4;
      case "D":
        return 5;
      case "X":
        return 6;
      default:
        return 0;
    }
  }
  if (fda.format === "pllr") {
    return 3;
  }
  return 0;
}

/**
 * Mengagregasi risiko kehamilan US FDA paling ketat untuk produk obat kombinasi:
 * X > D > C > PLLR > B > A > unavailable.
 */
export function pickStrictestFdaPregnancy(
  items: Array<FdaPregnancySummary | null | undefined>,
): FdaPregnancySummary {
  let strictest: FdaPregnancySummary = {
    format: "unavailable",
    category: null,
    isSynced: false,
  };
  let strictestRank = 0;
  let anySynced = false;

  for (const item of items) {
    if (!item) continue;
    if (item.isSynced) anySynced = true;

    const normalized: FdaPregnancySummary =
      item.format === "legacy_letter"
        ? (() => {
            const letter = normalizeOfficialFdaCategory(item.category);
            return letter
              ? { format: "legacy_letter", category: letter, isSynced: item.isSynced }
              : { format: "unavailable", category: null, isSynced: item.isSynced };
          })()
        : item.format === "pllr"
          ? { format: "pllr", category: null, isSynced: item.isSynced }
          : { format: "unavailable", category: null, isSynced: item.isSynced };

    const rank = getFdaSeverityRank(normalized);
    if (rank > strictestRank) {
      strictest = normalized;
      strictestRank = rank;
    }
  }

  return {
    format: strictest.format,
    category: strictest.category,
    isSynced: anySynced || strictest.format !== "unavailable",
  };
}

const TGA_SAFE_CATEGORIES = new Set(["A", "B1", "B2", "B3"]);
const TGA_WARNING_CATEGORIES = new Set(["C"]);
const TGA_DANGER_CATEGORIES = new Set(["D", "X"]);
const TGA_EXACT_VALID_CATEGORIES = new Set(["A", "B1", "B2", "B3", "C", "D", "X"]);
const TGA_COMPOUND_VACCINE_PATTERN =
  /^(?:A|B1|B2|B3|C|D|X)\s+OR\s+(?:A|B1|B2|B3|C|D|X)\b/i;

/**
 * Menormalkan kode kategori kehamilan TGA resmi.
 * Mengembalikan null bila kosong atau tidak valid — DILARANG fallback ke "B2" atau nilai lain.
 */
export function normalizeOfficialTgaCategory(
  category: string | null | undefined,
): string | null {
  if (typeof category !== "string") return null;
  const cleaned = category.replace(/\s+/g, " ").trim();
  if (!cleaned) return null;
  const upper = cleaned.toUpperCase();
  if (TGA_EXACT_VALID_CATEGORIES.has(upper)) {
    return upper;
  }
  if (TGA_COMPOUND_VACCINE_PATTERN.test(cleaned)) {
    return cleaned;
  }
  return null;
}

/**
 * Memetakan kode kategori kehamilan TGA ke level warna risiko klinis (DESIGN.md §1B).
 * - A, B1, B2, B3 -> safe (hijau)
 * - C             -> warning (amber)
 * - D, X          -> danger (merah)
 * - Lainnya/null  -> neutral (muted/slate, BUKAN safe dan BUKAN B2)
 */
export function getTgaRiskTone(category: string | null | undefined): ClinicalRiskTone {
  const normalized = normalizeOfficialTgaCategory(category);
  if (!normalized) return "neutral";
  const upper = normalized.toUpperCase();
  if (TGA_SAFE_CATEGORIES.has(upper)) return "safe";
  if (TGA_WARNING_CATEGORIES.has(upper)) return "warning";
  if (TGA_DANGER_CATEGORIES.has(upper)) return "danger";
  return "neutral";
}

const LACTATION_STATUS_LABELS: Record<LactationSafetyStatus, string> = {
  safe: "Aman",
  caution: "Waspada",
  avoid: "Hindari",
  info: "Lihat Ringkasan FDA",
  unavailable: LACTATION_UNAVAILABLE_LABEL,
};

/**
 * Menormalkan status atau label menyusui ke kode status terstandarisasi:
 * `safe` | `caution` | `avoid` | `info` | `unavailable`.
 */
export function normalizeLactationStatus(
  value: string | null | undefined,
): LactationSafetyStatus {
  if (!value) return "unavailable";
  const normalized = value.trim().toLowerCase();
  if (!normalized) return "unavailable";
  if (normalized === "safe" || normalized === "aman" || normalized === "compatible") {
    return "safe";
  }
  if (
    normalized === "avoid" ||
    normalized === "hindari" ||
    normalized === "contraindicated" ||
    normalized === "kontraindikasi"
  ) {
    return "avoid";
  }
  if (
    normalized === "caution" ||
    normalized === "waspada" ||
    normalized === "data terbatas" ||
    normalized === "limited"
  ) {
    return "caution";
  }
  if (normalized === "info" || normalized === "lihat ringkasan fda") {
    return "info";
  }
  if (normalized === "unavailable" || normalized === "data tidak tersedia") {
    return "unavailable";
  }
  return "unavailable";
}

/**
 * Memetakan status keamanan menyusui (LactMed / fallback openFDA) ke level warna risiko klinis (DESIGN.md §1B):
 * - safe / Aman                      -> safe (hijau)
 * - caution / Waspada / Data Terbatas -> warning (amber)
 * - avoid / Hindari                  -> danger (merah)
 * - info / Lihat Ringkasan FDA       -> info (biru)
 * - unavailable / Data tidak tersedia / null -> neutral (abu-abu netral)
 */
export function getLactationRiskTone(level: string | null | undefined): ClinicalRiskTone {
  const status = normalizeLactationStatus(level);
  switch (status) {
    case "safe":
      return "safe";
    case "caution":
      return "warning";
    case "avoid":
      return "danger";
    case "info":
      return "info";
    default:
      return "neutral";
  }
}

/**
 * Menghasilkan teks tampilan dan warna lencana menyusui untuk ClinicalSafetyStrip & monografi.
 */
export function getLactationBadgeDisplay(
  levelOrStatus: string | null | undefined,
): LactationBadgeDisplay {
  const raw = typeof levelOrStatus === "string" ? levelOrStatus.trim() : "";
  const status = normalizeLactationStatus(raw);
  const tone = getLactationRiskTone(status);

  if (status === "caution" && raw.toLowerCase() === "data terbatas") {
    return {
      status,
      tone,
      valueText: "Data Terbatas",
    };
  }

  return {
    status,
    tone,
    valueText: LACTATION_STATUS_LABELS[status],
  };
}

/**
 * Mengekstrak kategori kehamilan TGA resmi dari pregnancy_profile.
 * Menolak profil non-TGA (mis. openFDA/Gemini) dan tidak pernah fallback ke B2.
 */
export function extractPregnancyCategory(
  profile: Record<string, unknown> | null | undefined,
): string | null {
  if (!profile) return null;
  if (typeof profile.source === "string" && profile.source.trim().length > 0) {
    if (!profile.source.toLowerCase().includes("tga")) {
      return null;
    }
  }
  const raw = profile.category;
  if (typeof raw !== "string") return null;
  return normalizeOfficialTgaCategory(raw);
}

export function extractLactationLevel(
  profile: Record<string, unknown> | null | undefined,
): string | null {
  if (!profile) return null;
  const details = parseLactationProfileDetails(profile);
  if (details.status === "unavailable") return null;
  return details.safetyLevel;
}

export function formatStrength(
  value: number | null | undefined,
  unit: string | null | undefined,
): string | null {
  const cleanUnit = typeof unit === "string" ? unit.trim() : "";
  if (typeof value === "number" && Number.isFinite(value)) {
    const formattedNumber = Number.isInteger(value)
      ? String(value)
      : String(Number(value.toFixed(4)));
    return cleanUnit ? `${formattedNumber} ${cleanUnit}` : formattedNumber;
  }
  return cleanUnit || null;
}

export interface CatalogSourceMeta {
  prefix: string;
  year: string | null;
  fullLabel: string;
}

/**
 * Label status asal katalog non-tautan untuk transparansi Mode Merek (DESIGN.md §5.6).
 */
export function getCatalogSourceMeta(
  sourceType: DrugProductSourceType,
): CatalogSourceMeta {
  switch (sourceType) {
    case "indeks_obat_2021":
      return {
        prefix: "Indeks Obat",
        year: "2021",
        fullLabel: "Indeks Obat (2021)",
      };
    case "openfda_global":
      return {
        prefix: "openFDA Global",
        year: null,
        fullLabel: "openFDA Global",
      };
    case "admin_verified":
      return {
        prefix: "Terverifikasi Admin",
        year: null,
        fullLabel: "Terverifikasi Admin",
      };
  }
}

export interface BrandProvenanceDisplay {
  label: string;
  year: string | null;
  kind: "kfa" | "bpom_fallback" | "admin_verified" | "openfda_global" | "indeks_obat";
}

/**
 * Mengembalikan label provenance transparan untuk produk merek obat:
 * - `kfa_lazy_cache`      -> "KFA Kemenkes"
 * - `bpom_fallback_cache` -> "Katalog Farmasi Indonesia"
 * - Lainnya               -> mewarisi label `sourceType` baku (DESIGN.md §5.6)
 */
export function getBrandProvenanceDisplay(
  sourceType: DrugProductSourceType,
  sourceOrigin?: DrugProductSourceOrigin | null,
): BrandProvenanceDisplay {
  if (sourceOrigin === "kfa_lazy_cache") {
    return {
      label: "KFA Kemenkes",
      year: null,
      kind: "kfa",
    };
  }

  if (sourceOrigin === "bpom_fallback_cache") {
    return {
      label: "Katalog Farmasi Indonesia",
      year: null,
      kind: "bpom_fallback",
    };
  }

  const fallback = getCatalogSourceMeta(sourceType);
  return {
    label: fallback.prefix,
    year: fallback.year,
    kind:
      sourceType === "admin_verified"
        ? "admin_verified"
        : sourceType === "openfda_global"
          ? "openfda_global"
          : "indeks_obat",
  };
}

export function isSafeHttpUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

const TGA_SEVERITY_ORDER: Record<string, number> = {
  A: 1,
  B1: 2,
  B2: 3,
  B3: 4,
  C: 5,
  D: 6,
  X: 7,
};

/**
 * Memilih kategori kehamilan TGA dengan tingkat risiko paling ketat dari daftar zat aktif
 * (berguna untuk ClinicalSafetyStrip produk kombinasi).
 */
export function pickStrictestTgaCategory(
  categories: Array<string | null | undefined>,
): string | null {
  let strictest: string | null = null;
  let strictestRank = -1;

  for (const raw of categories) {
    const valid = normalizeOfficialTgaCategory(raw);
    if (!valid) continue;
    const upper = valid.toUpperCase();

    let rank = TGA_SEVERITY_ORDER[upper] ?? 0;
    if (rank === 0) {
      const tokens = upper.match(/\b(X|D|C|B3|B2|B1|A)\b/g) ?? [];
      for (const token of tokens) {
        rank = Math.max(rank, TGA_SEVERITY_ORDER[token] ?? 0);
      }
    }

    if (strictest === null || rank > strictestRank) {
      strictest = valid;
      strictestRank = rank;
    }
  }

  return strictest;
}

const LACTATION_SEVERITY_ORDER: Record<string, number> = {
  aman: 1,
  safe: 1,
  compatible: 1,
  info: 2,
  "lihat ringkasan fda": 2,
  "data terbatas": 3,
  limited: 3,
  waspada: 4,
  caution: 4,
  hindari: 5,
  avoid: 5,
  contraindicated: 5,
  kontraindikasi: 5,
};

/**
 * Memilih status keamanan menyusui paling ketat dari daftar zat aktif obat kombinasi:
 * Hindari > Waspada > Data Terbatas > Lihat Ringkasan FDA > Aman > Data tidak tersedia.
 */
export function pickStrictestLactationLevel(
  levels: Array<string | null | undefined>,
): string | null {
  let strictest: string | null = null;
  let strictestRank = 0;

  for (const raw of levels) {
    if (!raw) continue;
    const cleaned = raw.trim();
    if (!cleaned) continue;

    const lower = cleaned.toLowerCase();
    const rank = LACTATION_SEVERITY_ORDER[lower] ?? 0;
    if (rank === 0) continue;

    if (rank > strictestRank) {
      const display = getLactationBadgeDisplay(cleaned);
      strictest = display.valueText;
      strictestRank = rank;
    }
  }

  return strictest;
}

export interface ParsedAdverseEffects {
  common: string[];
  serious: string[];
  summary: string | null;
}

export function parseAdverseEffectsProfile(
  profile: Record<string, unknown> | null | undefined,
): ParsedAdverseEffects {
  if (!profile) {
    return { common: [], serious: [], summary: null };
  }

  const toStringList = (val: unknown): string[] =>
    Array.isArray(val)
      ? val
          .filter((item): item is string => typeof item === "string")
          .map((item) => item.trim())
          .filter(Boolean)
      : [];

  const summary =
    typeof profile.summary === "string" && profile.summary.trim().length > 0
      ? profile.summary.trim()
      : null;

  return {
    common: toStringList(profile.common),
    serious: toStringList(profile.serious),
    summary,
  };
}

export interface ParsedPregnancyEntry {
  tgaName: string;
  category: string;
  safetyStatement: string | null;
}

export interface ParsedPregnancyDetails {
  source: string | null;
  category: string | null;
  safetyStatement: string | null;
  openFdaSummary: string | null;
  entries: ParsedPregnancyEntry[];
  fda: ParsedFdaPregnancyDetails;
}

export function parsePregnancyProfileDetails(
  profile: Record<string, unknown> | null | undefined,
): ParsedPregnancyDetails {
  const fda = parseFdaPregnancyDetails(profile);

  if (!profile) {
    return {
      source: null,
      category: null,
      safetyStatement: null,
      openFdaSummary: null,
      entries: [],
      fda,
    };
  }

  const source =
    typeof profile.source === "string" && profile.source.trim()
      ? profile.source.trim()
      : null;
  const isTgaSource = Boolean(source && source.toLowerCase().includes("tga"));
  const category = extractPregnancyCategory(profile);
  const rawSafetyStatement =
    typeof profile.safety_statement === "string" &&
    profile.safety_statement.trim()
      ? profile.safety_statement.trim()
      : null;
  const rawOpenFdaSummary =
    typeof profile.openfda_summary === "string" &&
    profile.openfda_summary.trim()
      ? profile.openfda_summary.trim()
      : null;

  const safetyStatement = isTgaSource ? rawSafetyStatement : null;
  const openFdaSummary =
    fda.riskSummaryId ??
    rawOpenFdaSummary ??
    (!isTgaSource ? rawSafetyStatement : null);

  const entries: ParsedPregnancyEntry[] = [];
  if (Array.isArray(profile.entries)) {
    for (const rawEntry of profile.entries) {
      if (!rawEntry || typeof rawEntry !== "object") continue;
      const item = rawEntry as Record<string, unknown>;
      const tgaName =
        typeof item.tga_name === "string" ? item.tga_name.trim() : "";
      const entryCat =
        typeof item.category === "string"
          ? item.category.trim().toUpperCase()
          : "";
      const entryStatement =
        typeof item.safety_statement === "string" &&
        item.safety_statement.trim()
          ? item.safety_statement.trim()
          : null;
      if (tgaName && entryCat) {
        entries.push({
          tgaName,
          category: entryCat,
          safetyStatement: entryStatement,
        });
      }
    }
  }

  return {
    source,
    category,
    safetyStatement,
    openFdaSummary,
    entries,
    fda,
  };
}

export interface ParsedLactationDetails {
  source: string | null;
  sourceType: LactationSourceType;
  status: LactationSafetyStatus;
  safetyLevel: string | null;
  summary: string | null;
  infantMonitoring: string | null;
  openFdaField: OpenFdaLactationField | null;
  rawText: string | null;
  accessionId: string | null;
  lactMedUrl: string | null;
  openFdaUrl: string | null;
  url: string | null;
}

const VALID_OPENFDA_LACTATION_FIELDS = new Set<OpenFdaLactationField>([
  "lactation",
  "nursing_mothers",
  "pregnancy_or_breast_feeding",
]);

function isLactationMissingSentinel(text: string | null): boolean {
  if (!text) return true;
  const norm = text.trim().toLowerCase();
  return norm.length === 0 || norm === "informasi tidak tersedia pada referensi";
}

export function parseLactationProfileDetails(
  profile: Record<string, unknown> | null | undefined,
): ParsedLactationDetails {
  if (!profile) {
    return {
      source: null,
      sourceType: "unavailable",
      status: "unavailable",
      safetyLevel: null,
      summary: null,
      infantMonitoring: null,
      openFdaField: null,
      rawText: null,
      accessionId: null,
      lactMedUrl: null,
      openFdaUrl: null,
      url: null,
    };
  }

  const rawSource =
    typeof profile.source === "string" && profile.source.trim()
      ? profile.source.trim()
      : null;
  const sourceLower = (rawSource ?? "").toLowerCase();

  const rawSummary =
    typeof profile.summary === "string" && profile.summary.trim()
      ? profile.summary.trim()
      : null;
  const summary = isLactationMissingSentinel(rawSummary) ? null : rawSummary;

  const rawText =
    typeof profile.raw_text === "string" && profile.raw_text.trim()
      ? profile.raw_text.trim()
      : null;

  const infantMonitoring =
    typeof profile.infant_monitoring === "string" &&
    profile.infant_monitoring.trim()
      ? profile.infant_monitoring.trim()
      : null;

  const accessionId =
    typeof profile.accession_id === "string" && profile.accession_id.trim()
      ? profile.accession_id.trim()
      : null;

  const rawUrl =
    typeof profile.url === "string" && profile.url.trim()
      ? profile.url.trim()
      : null;

  const explicitLactMedUrl =
    typeof profile.lactmed_url === "string" && profile.lactmed_url.trim()
      ? profile.lactmed_url.trim()
      : null;

  const explicitOpenFdaUrl =
    typeof profile.openfda_url === "string" && profile.openfda_url.trim()
      ? profile.openfda_url.trim()
      : null;

  const rawOpenFdaField =
    typeof profile.openfda_field === "string" ? profile.openfda_field.trim() : "";
  const openFdaField: OpenFdaLactationField | null = VALID_OPENFDA_LACTATION_FIELDS.has(
    rawOpenFdaField as OpenFdaLactationField,
  )
    ? (rawOpenFdaField as OpenFdaLactationField)
    : null;

  let sourceType: LactationSourceType;
  if (sourceLower === "lactmed" || sourceLower.includes("lactmed")) {
    sourceType = "lactmed";
  } else if (sourceLower === "openfda" || sourceLower.includes("openfda")) {
    sourceType = "openfda";
  } else if (sourceLower === "unavailable") {
    sourceType = "unavailable";
  } else if (rawSummary && isLactationMissingSentinel(rawSummary) && !rawText) {
    sourceType = "unavailable";
  } else if (accessionId || explicitLactMedUrl) {
    sourceType = "lactmed";
  } else if (openFdaField || explicitOpenFdaUrl) {
    sourceType = "openfda";
  } else {
    sourceType = "unavailable";
  }

  const rawStatus =
    typeof profile.status === "string" && profile.status.trim()
      ? profile.status.trim()
      : null;
  const rawSafetyLevel =
    typeof profile.safety_level === "string" && profile.safety_level.trim()
      ? profile.safety_level.trim()
      : null;

  let status: LactationSafetyStatus;
  if (rawStatus) {
    status = normalizeLactationStatus(rawStatus);
  } else if (sourceLower === "unavailable") {
    status = "unavailable";
  } else if (
    rawSafetyLevel &&
    rawSafetyLevel.toLowerCase() === "data terbatas" &&
    rawSummary !== null &&
    isLactationMissingSentinel(rawSummary) &&
    !rawText &&
    (sourceLower === "" || sourceLower === "referensi klinis")
  ) {
    status = "unavailable";
  } else {
    status = normalizeLactationStatus(rawSafetyLevel);
  }

  const safetyLevel =
    status === "unavailable"
      ? null
      : status === "caution" && rawSafetyLevel?.toLowerCase() === "data terbatas"
        ? "Data Terbatas"
        : LACTATION_STATUS_LABELS[status];

  const lactMedUrl =
    explicitLactMedUrl ??
    (rawUrl && (rawUrl.includes("ncbi.nlm.nih.gov/books") || sourceType === "lactmed")
      ? rawUrl
      : null) ??
    (accessionId
      ? `https://www.ncbi.nlm.nih.gov/books/${encodeURIComponent(accessionId)}/`
      : null);

  const openFdaUrl =
    explicitOpenFdaUrl ??
    (sourceType === "openfda" && rawUrl && !rawUrl.includes("ncbi.nlm.nih.gov/books")
      ? rawUrl
      : null);

  return {
    source: rawSource,
    sourceType,
    status,
    safetyLevel,
    summary,
    infantMonitoring,
    openFdaField,
    rawText,
    accessionId,
    lactMedUrl,
    openFdaUrl,
    url: rawUrl ?? (sourceType === "openfda" ? openFdaUrl : lactMedUrl),
  };
}

export interface ClinicalTextSegment {
  text: string;
  isNumeric: boolean;
}

const CLINICAL_NUMERIC_PATTERN =
  /(?:[<>≤≥]\s*)?\d+(?:[.,]\d+)?(?:\s*(?:-|–|—|s\/d)\s*\d+(?:[.,]\d+)?)?(?:\s*\/\s*\d+(?:[.,]\d+)?)?\s*(?:mg|mcg|µg|ug|gram|g|kgBB|kg|mL|ml|L|IU|UI|mEq|mmol|mol|%|jam|hari|minggu|bulan|tahun|menit|detik|tetes|m²|m2|°C)(?:\s*\/\s*(?:\d+(?:[.,]\d+)?\s*)?(?:kgBB|kg|hari|dosis|jam|menit|mL|ml|L|1[.,]73\s*m²|1[.,]73\s*m2|m²|m2|minggu|bulan))*(?![A-Za-z])/g;

/**
 * Memecah teks monografi menjadi segmen teks biasa dan angka klinis bersatuan
 * agar seluruh angka dosis selalu tampil dalam font-mono tabular-nums (DESIGN.md §2).
 */
export function tokenizeClinicalNumericText(text: string): ClinicalTextSegment[] {
  if (!text) return [];
  const segments: ClinicalTextSegment[] = [];
  let lastIndex = 0;

  for (const match of text.matchAll(CLINICAL_NUMERIC_PATTERN)) {
    const start = match.index ?? 0;
    const matched = match[0];

    if (start > lastIndex) {
      segments.push({ text: text.slice(lastIndex, start), isNumeric: false });
    }
    segments.push({ text: matched, isNumeric: true });
    lastIndex = start + matched.length;
  }

  if (lastIndex < text.length) {
    segments.push({ text: text.slice(lastIndex), isNumeric: false });
  }

  return segments;
}

export function formatClinicalSyncDate(isoString: string | null | undefined): string | null {
  if (!isoString) return null;
  const parsed = new Date(isoString);
  if (Number.isNaN(parsed.getTime())) return null;
  return new Intl.DateTimeFormat("id-ID", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(parsed);
}
