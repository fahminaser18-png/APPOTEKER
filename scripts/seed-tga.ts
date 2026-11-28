import fs from "node:fs";
import path from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { parseTgaPregnancyCsv, type ParsedTgaIngredient } from "./lib/tga-parser";
import {
  assertDataFileExists,
  chunkArray,
  createSeedSupabaseAdminClient,
  mergeCitations,
  type SourceCitation,
} from "./lib/seed-utils";

const TGA_CITATION: SourceCitation = {
  source: "TGA Australia",
  url: "https://www.tga.gov.au/products/medicines/find-information-about-medicine/prescribing-medicines-pregnancy-database",
  note: "Australian categorization system for prescribing medicines in pregnancy (data_master/tga_pregnancy.csv)",
};

interface ExistingIngredientRow {
  id: string;
  slug: string;
  inn_name: string;
  usan_name: string | null;
  drug_class: string | null;
  source_citations: unknown;
}

interface ExistingSynonymRow {
  ingredient_id: string;
  synonym_term: string;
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
      .select("id, slug, inn_name, usan_name, drug_class, source_citations")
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

async function fetchAllExistingSynonyms(
  supabase: SupabaseClient,
): Promise<ExistingSynonymRow[]> {
  const pageSize = 1000;
  const rows: ExistingSynonymRow[] = [];
  let from = 0;

  while (true) {
    const { data, error } = await supabase
      .from("ingredient_synonyms")
      .select("ingredient_id, synonym_term")
      .order("id", { ascending: true })
      .range(from, from + pageSize - 1);

    if (error) {
      throw new Error(`Gagal memuat ingredient_synonyms existing: ${error.message}`);
    }

    const batch = (data ?? []) as ExistingSynonymRow[];
    rows.push(...batch);
    if (batch.length < pageSize) break;
    from += pageSize;
  }

  return rows;
}

function findMatchingExistingIngredient(
  item: ParsedTgaIngredient,
  bySlug: Map<string, ExistingIngredientRow>,
  byLowerName: Map<string, ExistingIngredientRow>,
  byLowerSynonym: Map<string, ExistingIngredientRow>,
): ExistingIngredientRow | undefined {
  const direct =
    bySlug.get(item.slug) ??
    byLowerName.get(item.innName.toLowerCase()) ??
    (item.usanName ? byLowerName.get(item.usanName.toLowerCase()) : undefined);

  if (direct) return direct;

  for (const synonym of item.synonyms) {
    const synLower = synonym.toLowerCase();
    const matched = byLowerName.get(synLower) ?? byLowerSynonym.get(synLower);
    if (matched) return matched;
  }

  return byLowerSynonym.get(item.innName.toLowerCase());
}

async function run(): Promise<void> {
  const isDryRun = process.argv.includes("--dry-run");
  const filePath = path.join(process.cwd(), "data_master", "tga_pregnancy.csv");

  assertDataFileExists(filePath);

  const csvContent = fs.readFileSync(filePath, "utf8");
  const parsed = parseTgaPregnancyCsv(csvContent);

  if (parsed.ingredients.length === 0) {
    throw new Error(`Tidak ada entri valid yang berhasil diparse dari ${filePath}.`);
  }

  console.log(`[seed-tga] File sumber: ${filePath}`);
  console.log(
    `[seed-tga] Total baris data CSV: ${parsed.totalDataRows} | Kombinasi dilewati (/): ${parsed.skippedCombinationCount} | Zat aktif tunggal unik: ${parsed.ingredients.length}`,
  );

  if (isDryRun) {
    const sample = parsed.ingredients.slice(0, 10);
    for (const item of sample) {
      console.log(
        `  - ${item.innName} (${item.slug}) | TGA=${item.pregnancyProfile.category} | entries=${item.pregnancyProfile.entries.length} | synonyms=[${item.synonyms.join(", ")}]`,
      );
    }
    return;
  }

  const supabase = createSeedSupabaseAdminClient();

  const [existingRows, existingSynonyms] = await Promise.all([
    fetchAllExistingIngredients(supabase),
    fetchAllExistingSynonyms(supabase),
  ]);

  const byId = new Map<string, ExistingIngredientRow>();
  const bySlug = new Map<string, ExistingIngredientRow>();
  const byLowerName = new Map<string, ExistingIngredientRow>();
  const byLowerSynonym = new Map<string, ExistingIngredientRow>();

  for (const row of existingRows) {
    byId.set(row.id, row);
    bySlug.set(row.slug, row);
    byLowerName.set(row.inn_name.toLowerCase(), row);
    if (row.usan_name) {
      byLowerName.set(row.usan_name.toLowerCase(), row);
    }
  }

  for (const syn of existingSynonyms) {
    const target = byId.get(syn.ingredient_id);
    if (target) {
      byLowerSynonym.set(syn.synonym_term.toLowerCase(), target);
    }
  }

  // Deduplicate upsert rows by final slug while preserving all existing clinical fields
  const upsertBySlug = new Map<
    string,
    {
      slug: string;
      inn_name: string;
      usan_name: string | null;
      drug_class: string | null;
      pregnancy_profile: ParsedTgaIngredient["pregnancyProfile"];
      source_citations: SourceCitation[];
      synonyms: string[];
      matchedExisting: boolean;
    }
  >();

  let matchedExistingCount = 0;
  let insertedNewCount = 0;

  for (const item of parsed.ingredients) {
    const existing = findMatchingExistingIngredient(
      item,
      bySlug,
      byLowerName,
      byLowerSynonym,
    );

    const targetSlug = existing?.slug ?? item.slug;
    if (upsertBySlug.has(targetSlug)) {
      continue;
    }

    if (existing) {
      matchedExistingCount++;
    } else {
      insertedNewCount++;
    }

    upsertBySlug.set(targetSlug, {
      slug: targetSlug,
      inn_name: existing?.inn_name ?? item.innName,
      usan_name: existing?.usan_name ?? item.usanName,
      drug_class: existing?.drug_class ?? item.drugClass,
      pregnancy_profile: item.pregnancyProfile,
      source_citations: mergeCitations(existing?.source_citations, [TGA_CITATION]),
      synonyms: item.synonyms,
      matchedExisting: Boolean(existing),
    });
  }

  const upsertEntries = Array.from(upsertBySlug.values());
  const ingredientIdBySlug = new Map<string, string>();

  // PostgREST upsert on conflict(slug) updates ONLY the provided columns,
  // preserving indications, dosing, lactation_profile, rxcui, and clinical_synced_at.
  for (const batch of chunkArray(upsertEntries, 200)) {
    const payload = batch.map((entry) => ({
      slug: entry.slug,
      inn_name: entry.inn_name,
      usan_name: entry.usan_name,
      drug_class: entry.drug_class,
      pregnancy_profile: entry.pregnancy_profile,
      source_citations: entry.source_citations,
    }));

    const { data, error } = await supabase
      .from("active_ingredients")
      .upsert(payload, { onConflict: "slug" })
      .select("id, slug");

    if (error) {
      throw new Error(`Gagal upsert active_ingredients (TGA): ${error.message}`);
    }

    for (const row of data ?? []) {
      ingredientIdBySlug.set(row.slug as string, row.id as string);
    }
  }

  // Upsert synonyms discovered from TGA parenthetical aliases / INN-USAN pairs
  const synonymRows: Array<{ ingredient_id: string; synonym_term: string }> = [];
  const seenSynKeys = new Set<string>();

  for (const entry of upsertEntries) {
    const ingredientId = ingredientIdBySlug.get(entry.slug);
    if (!ingredientId) continue;

    for (const term of entry.synonyms) {
      if (term.toLowerCase() === entry.inn_name.toLowerCase()) continue;
      const key = `${ingredientId}|${term.toLowerCase()}`;
      if (seenSynKeys.has(key)) continue;
      seenSynKeys.add(key);
      synonymRows.push({
        ingredient_id: ingredientId,
        synonym_term: term,
      });
    }
  }

  for (const batch of chunkArray(synonymRows, 300)) {
    const { error } = await supabase
      .from("ingredient_synonyms")
      .upsert(batch, {
        onConflict: "ingredient_id,synonym_term",
        ignoreDuplicates: true,
      });

    if (error) {
      throw new Error(`Gagal upsert ingredient_synonyms (TGA): ${error.message}`);
    }
  }

  // Verify live Supabase counts
  const [totalIngredientsRes, withPregnancyRes, totalSynonymsRes] = await Promise.all([
    supabase.from("active_ingredients").select("id", { count: "exact", head: true }),
    supabase
      .from("active_ingredients")
      .select("id", { count: "exact", head: true })
      .not("pregnancy_profile", "is", null),
    supabase.from("ingredient_synonyms").select("id", { count: "exact", head: true }),
  ]);

  for (const res of [totalIngredientsRes, withPregnancyRes, totalSynonymsRes]) {
    if (res.error) {
      throw new Error(`Gagal menghitung verifikasi tabel Supabase: ${res.error.message}`);
    }
  }

  console.log("[seed-tga] Selesai (idempotent upsert):");
  console.log(
    `  - active_ingredients diproses: ${upsertEntries.length} (diperbarui dari existing: ${matchedExistingCount}, baru dimasukkan: ${insertedNewCount})`,
  );
  console.log(`  - ingredient_synonyms diproses: ${synonymRows.length}`);
  console.log("[seed-tga] Total terverifikasi di Supabase:");
  console.log(`  - active_ingredients (total): ${totalIngredientsRes.count ?? 0}`);
  console.log(
    `  - active_ingredients (memiliki pregnancy_profile TGA): ${withPregnancyRes.count ?? 0}`,
  );
  console.log(`  - ingredient_synonyms (total): ${totalSynonymsRes.count ?? 0}`);
}

run().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[seed-tga] ERROR: ${message}`);
  process.exit(1);
});
