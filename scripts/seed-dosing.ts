import fs from "node:fs";
import path from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  buildRouteSeparatedSlug,
  getRouteLabelId,
  normalizeBaseIngredientName,
  normalizeRouteGroup,
} from "@/lib/clinical/route-taxonomy";
import {
  parseEssentialDosingCsv,
  type ParsedEssentialDosingRow,
} from "./lib/dosing-parser";
import {
  assertDataFileExists,
  canonicalizeIngredientName,
  chunkArray,
  createSeedSupabaseAdminClient,
} from "./lib/seed-utils";

interface ExistingIngredientRow {
  id: string;
  slug: string;
  base_name_norm: string | null;
  route_group: string;
  inn_name: string;
  usan_name: string | null;
  atc_code: string | null;
  drug_class: string | null;
  pregnancy_profile: unknown;
}

async function fetchAllExistingIngredients(
  supabase: SupabaseClient,
): Promise<ExistingIngredientRow[]> {
  const pageSize = 1000;
  const rows: ExistingIngredientRow[] = [];
  let from = 0;

  while (true) {
    const { data, error } = await supabase
      .from("active_ingredients")
      .select(
        "id, slug, base_name_norm, route_group, inn_name, usan_name, atc_code, drug_class, pregnancy_profile",
      )
      .order("id", { ascending: true })
      .range(from, from + pageSize - 1);

    if (error) {
      throw new Error(`Gagal memuat active_ingredients existing: ${error.message}`);
    }

    const batch = (data ?? []) as ExistingIngredientRow[];
    rows.push(...batch);
    if (batch.length < pageSize) break;
    from += pageSize;
  }

  return rows;
}

function buildRouteKey(baseNameNorm: string, routeGroup: string): string {
  return `${baseNameNorm.trim().toLowerCase()}|${normalizeRouteGroup(routeGroup)}`;
}

async function ensureIngredientsForDosingRows(
  supabase: SupabaseClient,
  parsedRows: ParsedEssentialDosingRow[],
): Promise<{
  ingredientIdByRouteKey: Map<string, string>;
  matchedExistingCount: number;
  createdNewCount: number;
}> {
  const existingRows = await fetchAllExistingIngredients(supabase);

  const byRouteKey = new Map<string, ExistingIngredientRow>();
  const bySlug = new Map<string, ExistingIngredientRow>();
  const siblingsByBaseNorm = new Map<string, ExistingIngredientRow[]>();

  for (const row of existingRows) {
    const routeGroup = normalizeRouteGroup(row.route_group);
    const baseNorm = (
      row.base_name_norm?.trim() || normalizeBaseIngredientName(row.inn_name)
    )
      .trim()
      .toLowerCase();
    byRouteKey.set(buildRouteKey(baseNorm, routeGroup), row);
    bySlug.set(row.slug, row);

    const siblings = siblingsByBaseNorm.get(baseNorm) ?? [];
    siblings.push(row);
    siblingsByBaseNorm.set(baseNorm, siblings);
  }

  const ingredientIdByRouteKey = new Map<string, string>();
  const missingEntries = new Map<string, ParsedEssentialDosingRow>();
  let matchedExistingCount = 0;

  for (const item of parsedRows) {
    const key = buildRouteKey(item.base_name_norm, item.route_group);
    if (ingredientIdByRouteKey.has(key) || missingEntries.has(key)) {
      continue;
    }

    const candidateSlug = buildRouteSeparatedSlug(
      item.base_name_norm,
      item.route_group,
    );
    const matched = byRouteKey.get(key) ?? bySlug.get(candidateSlug);

    if (matched) {
      ingredientIdByRouteKey.set(key, matched.id);
      matchedExistingCount += 1;
    } else {
      missingEntries.set(key, item);
    }
  }

  let createdNewCount = 0;
  if (missingEntries.size > 0) {
    const insertPayloads: Array<{
      routeKey: string;
      slug: string;
      base_name_norm: string;
      route_group: string;
      route_label_id: string;
      inn_name: string;
      usan_name: string | null;
      atc_code: string | null;
      drug_class: string | null;
      pregnancy_profile: unknown;
      synonyms: string[];
    }> = [];

    for (const [routeKey, item] of missingEntries.entries()) {
      const siblings = siblingsByBaseNorm.get(item.base_name_norm) ?? [];
      const sibling =
        siblings.find((s) => s.route_group === "unspecified") ?? siblings[0];
      const canonical = canonicalizeIngredientName(item.inn_name);
      const slug = buildRouteSeparatedSlug(item.base_name_norm, item.route_group);

      insertPayloads.push({
        routeKey,
        slug,
        base_name_norm: item.base_name_norm,
        route_group: item.route_group,
        route_label_id: getRouteLabelId(item.route_group),
        inn_name: sibling?.inn_name ?? item.inn_name,
        usan_name: sibling?.usan_name ?? canonical.usanName,
        atc_code: sibling?.atc_code ?? null,
        drug_class: sibling?.drug_class ?? null,
        pregnancy_profile: sibling?.pregnancy_profile ?? null,
        synonyms: canonical.synonyms,
      });
    }

    for (const batch of chunkArray(insertPayloads, 100)) {
      const dbBatch = batch.map((entry) => ({
        slug: entry.slug,
        base_name_norm: entry.base_name_norm,
        route_group: entry.route_group,
        route_label_id: entry.route_label_id,
        inn_name: entry.inn_name,
        usan_name: entry.usan_name,
        atc_code: entry.atc_code,
        drug_class: entry.drug_class,
        pregnancy_profile: entry.pregnancy_profile,
      }));

      const { data, error } = await supabase
        .from("active_ingredients")
        .upsert(dbBatch, { onConflict: "base_name_norm,route_group" })
        .select("id, base_name_norm, route_group, inn_name");

      if (error) {
        throw new Error(
          `Gagal membuat active_ingredients per rute untuk dosing: ${error.message}`,
        );
      }

      const returnedByKey = new Map<string, string>();
      for (const row of data ?? []) {
        const resolvedBase = (
          (typeof row.base_name_norm === "string"
            ? row.base_name_norm.trim()
            : "") || normalizeBaseIngredientName(String(row.inn_name ?? ""))
        )
          .trim()
          .toLowerCase();
        const k = buildRouteKey(resolvedBase, String(row.route_group ?? ""));
        returnedByKey.set(k, String(row.id));
      }

      const synonymRows: Array<{ ingredient_id: string; synonym_term: string }> = [];
      for (const entry of batch) {
        const id = returnedByKey.get(entry.routeKey);
        if (!id) continue;
        ingredientIdByRouteKey.set(entry.routeKey, id);
        createdNewCount += 1;

        for (const syn of entry.synonyms) {
          if (syn.toLowerCase() !== entry.inn_name.toLowerCase()) {
            synonymRows.push({ ingredient_id: id, synonym_term: syn });
          }
        }
      }

      if (synonymRows.length > 0) {
        const { error: synError } = await supabase
          .from("ingredient_synonyms")
          .upsert(synonymRows, {
            onConflict: "ingredient_id,synonym_term",
            ignoreDuplicates: true,
          });
        if (synError) {
          throw new Error(
            `Gagal menyimpan ingredient_synonyms untuk dosing: ${synError.message}`,
          );
        }
      }
    }
  }

  return {
    ingredientIdByRouteKey,
    matchedExistingCount,
    createdNewCount,
  };
}

async function run(): Promise<void> {
  const isDryRun = process.argv.includes("--dry-run");
  const filePath = path.join(process.cwd(), "data_master", "essential_dosing.csv");

  assertDataFileExists(filePath);

  const csvContent = fs.readFileSync(filePath, "utf8");
  const parsedRows = parseEssentialDosingCsv(csvContent);

  const uniqueDrugs = new Set(
    parsedRows.map((row) => buildRouteKey(row.base_name_norm, row.route_group)),
  );

  console.log(`[seed-dosing] File sumber: ${filePath}`);
  console.log(
    `[seed-dosing] Total baris tervalidasi: ${parsedRows.length} | Zat aktif+rute unik: ${uniqueDrugs.size}`,
  );

  if (isDryRun) {
    for (const row of parsedRows) {
      console.log(
        `  - ${row.inn_name} (${row.base_name_norm} | ${row.route_group} | ${row.population}) | max_single=${row.max_single_dose_mg ?? "-"} mg | max_daily=${row.max_daily_dose_mg ?? "-"} mg | regimens=${row.regimens.length} | ref=${row.reference_url}`,
      );
    }
    return;
  }

  const supabase = createSeedSupabaseAdminClient();
  const { ingredientIdByRouteKey, matchedExistingCount, createdNewCount } =
    await ensureIngredientsForDosingRows(supabase, parsedRows);

  const upsertPayload = parsedRows.map((row) => {
    const key = buildRouteKey(row.base_name_norm, row.route_group);
    const ingredientId = ingredientIdByRouteKey.get(key);
    if (!ingredientId) {
      throw new Error(
        `[seed-dosing] ingredient_id tidak ditemukan untuk (${row.base_name_norm}, ${row.route_group}).`,
      );
    }

    return {
      ingredient_id: ingredientId,
      population: row.population,
      route_group: row.route_group,
      min_mg_per_kg_day: row.min_mg_per_kg_day,
      max_mg_per_kg_day: row.max_mg_per_kg_day,
      max_single_dose_mg: row.max_single_dose_mg,
      max_daily_dose_mg: row.max_daily_dose_mg,
      frequency_options: row.frequency_options,
      dosing_text_id: row.dosing_text_id,
      regimens: row.regimens,
      renal_hepatic_note: row.renal_hepatic_note,
      reference_source: row.reference_source,
      reference_url: row.reference_url,
      verified_by: row.verified_by,
      verified_at: row.verified_at,
    };
  });

  for (const batch of chunkArray(upsertPayload, 100)) {
    const { error } = await supabase
      .from("essential_dosing_rules")
      .upsert(batch, { onConflict: "ingredient_id,population" });

    if (error) {
      throw new Error(`Gagal upsert essential_dosing_rules: ${error.message}`);
    }
  }

  const { count, error: countError } = await supabase
    .from("essential_dosing_rules")
    .select("id", { count: "exact", head: true })
    .not("verified_at", "is", null);

  if (countError) {
    throw new Error(
      `Gagal menghitung verifikasi essential_dosing_rules: ${countError.message}`,
    );
  }

  console.log("[seed-dosing] Selesai (idempotent upsert):");
  console.log(
    `  - active_ingredients dicocokkan: ${matchedExistingCount} | dibuat per rute: ${createdNewCount}`,
  );
  console.log(`  - essential_dosing_rules di-upsert: ${upsertPayload.length}`);
  console.log(
    `  - Total essential_dosing_rules terverifikasi di Supabase: ${count ?? 0}`,
  );
}

run().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[seed-dosing] ERROR: ${message}`);
  process.exit(1);
});
