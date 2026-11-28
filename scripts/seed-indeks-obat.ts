import fs from "node:fs";
import path from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  parseIndeksObatMarkdown,
  type ParsedIndeksProduct,
  type ParsedSingleIngredientMonograph,
} from "./lib/indeks-obat-parser";
import {
  assertDataFileExists,
  chunkArray,
  createSeedSupabaseAdminClient,
  dedupeCaseInsensitive,
  mergeCitations,
  type SourceCitation,
} from "./lib/seed-utils";

const INDEKS_OBAT_CITATION: SourceCitation = {
  source: "Indeks Obat Indonesia (2021)",
  note: "Katalog dasar monografi obat lokal Indonesia (data_master/Indeks obat.md)",
};

interface ExistingIngredientRow {
  id: string;
  slug: string;
  inn_name: string;
  usan_name: string | null;
  indications: string | null;
  adult_dosing: string | null;
  pediatric_dosing: string | null;
  renal_hepatic_adjustment: string | null;
  adverse_effects: unknown;
  source_citations: unknown;
  clinical_synced_at: string | null;
}

interface AggregatedIngredient {
  slug: string;
  innName: string;
  usanName: string | null;
  synonyms: string[];
  monograph: ParsedSingleIngredientMonograph | null;
}

function mergeMonographText(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  if (a.includes(b)) return a;
  if (b.includes(a)) return b;
  return `${a}\n\n${b}`;
}

function aggregateIngredients(products: ParsedIndeksProduct[]): AggregatedIngredient[] {
  const bySlug = new Map<string, AggregatedIngredient>();

  for (const product of products) {
    for (const ing of product.ingredients) {
      const existing = bySlug.get(ing.slug);
      if (!existing) {
        bySlug.set(ing.slug, {
          slug: ing.slug,
          innName: ing.innName,
          usanName: ing.usanName,
          synonyms: [...ing.synonyms],
          monograph: product.monograph ? { ...product.monograph } : null,
        });
      } else {
        if (!existing.usanName && ing.usanName) {
          existing.usanName = ing.usanName;
        }
        existing.synonyms = dedupeCaseInsensitive(
          [...existing.synonyms, ...ing.synonyms],
          existing.innName,
        );
        if (product.monograph) {
          if (!existing.monograph) {
            existing.monograph = { ...product.monograph };
          } else {
            existing.monograph = {
              indications: mergeMonographText(
                existing.monograph.indications,
                product.monograph.indications,
              ),
              adultDosing: mergeMonographText(
                existing.monograph.adultDosing,
                product.monograph.adultDosing,
              ),
              pediatricDosing: mergeMonographText(
                existing.monograph.pediatricDosing,
                product.monograph.pediatricDosing,
              ),
              renalHepaticAdjustment: mergeMonographText(
                existing.monograph.renalHepaticAdjustment,
                product.monograph.renalHepaticAdjustment,
              ),
              adverseEffects:
                existing.monograph.adverseEffects ?? product.monograph.adverseEffects,
            };
          }
        }
      }
    }
  }

  return Array.from(bySlug.values()).sort((a, b) => a.slug.localeCompare(b.slug));
}

async function fetchExistingIngredientsBySlugs(
  supabase: SupabaseClient,
  slugs: string[],
): Promise<Map<string, ExistingIngredientRow>> {
  const bySlug = new Map<string, ExistingIngredientRow>();

  for (const batch of chunkArray(slugs, 200)) {
    const { data, error } = await supabase
      .from("active_ingredients")
      .select(
        "id, slug, inn_name, usan_name, indications, adult_dosing, pediatric_dosing, renal_hepatic_adjustment, adverse_effects, source_citations, clinical_synced_at",
      )
      .in("slug", batch);

    if (error) {
      throw new Error(`Gagal membaca active_ingredients existing: ${error.message}`);
    }

    for (const row of (data ?? []) as ExistingIngredientRow[]) {
      bySlug.set(row.slug, row);
    }
  }

  return bySlug;
}

async function run(): Promise<void> {
  const isDryRun = process.argv.includes("--dry-run");
  const filePath = path.join(process.cwd(), "data_master", "Indeks obat.md");

  assertDataFileExists(filePath);

  const markdown = fs.readFileSync(filePath, "utf8");
  const products = parseIndeksObatMarkdown(markdown);

  if (products.length === 0) {
    throw new Error(
      `Tidak ada monografi obat valid yang berhasil diparse dari ${filePath}. Periksa format heading #### pada file sumber.`,
    );
  }

  const aggregatedIngredients = aggregateIngredients(products);
  const totalProductIngredientLinks = products.reduce(
    (sum, product) => sum + product.ingredients.length,
    0,
  );
  const combinationProducts = products.filter((p) => p.ingredients.length > 1);

  console.log(`[seed-indeks-obat] File sumber: ${filePath}`);
  console.log(
    `[seed-indeks-obat] Terparse: ${products.length} produk (${combinationProducts.length} produk kombinasi), ${aggregatedIngredients.length} zat aktif unik, ${totalProductIngredientLinks} relasi product_ingredients.`,
  );

  if (isDryRun) {
    for (const product of products) {
      console.log(
        `  - ${product.brandName} | source_key=${product.sourceKey} | form=${product.dosageForm ?? "-"} | generic=${product.isGenericBranded} | ingredients=${product.ingredients
          .map(
            (i) =>
              `${i.innName} (${i.strengthValue ?? "-"} ${i.strengthUnit ?? ""})`.trim(),
          )
          .join(" + ")}`,
      );
    }
    return;
  }

  const supabase = createSeedSupabaseAdminClient();

  // 1. Upsert active_ingredients without clobbering synced openFDA/TGA clinical data
  const existingBySlug = await fetchExistingIngredientsBySlugs(
    supabase,
    aggregatedIngredients.map((i) => i.slug),
  );

  const ingredientUpsertPayload = aggregatedIngredients.map((ing) => {
    const existing = existingBySlug.get(ing.slug);
    const hasSyncedClinical = Boolean(existing?.clinical_synced_at);

    return {
      slug: existing?.slug ?? ing.slug,
      inn_name: existing?.inn_name ?? ing.innName,
      usan_name: existing?.usan_name ?? ing.usanName,
      indications: hasSyncedClinical
        ? existing?.indications ?? null
        : existing?.indications ?? ing.monograph?.indications ?? null,
      adult_dosing: hasSyncedClinical
        ? existing?.adult_dosing ?? null
        : existing?.adult_dosing ?? ing.monograph?.adultDosing ?? null,
      pediatric_dosing: hasSyncedClinical
        ? existing?.pediatric_dosing ?? null
        : existing?.pediatric_dosing ?? ing.monograph?.pediatricDosing ?? null,
      renal_hepatic_adjustment: hasSyncedClinical
        ? existing?.renal_hepatic_adjustment ?? null
        : existing?.renal_hepatic_adjustment ??
          ing.monograph?.renalHepaticAdjustment ??
          null,
      adverse_effects: hasSyncedClinical
        ? existing?.adverse_effects ?? null
        : existing?.adverse_effects ?? ing.monograph?.adverseEffects ?? null,
      source_citations: mergeCitations(existing?.source_citations, [
        INDEKS_OBAT_CITATION,
      ]),
    };
  });

  const ingredientIdBySlug = new Map<string, string>();
  for (const batch of chunkArray(ingredientUpsertPayload, 100)) {
    const { data, error } = await supabase
      .from("active_ingredients")
      .upsert(batch, { onConflict: "slug" })
      .select("id, slug");

    if (error) {
      throw new Error(`Gagal upsert active_ingredients: ${error.message}`);
    }

    for (const row of data ?? []) {
      ingredientIdBySlug.set(row.slug as string, row.id as string);
    }
  }

  // 2. Upsert ingredient_synonyms (idempotent)
  const synonymRows: Array<{ ingredient_id: string; synonym_term: string }> = [];
  const seenSynKeys = new Set<string>();
  for (const ing of aggregatedIngredients) {
    const ingredientId = ingredientIdBySlug.get(ing.slug);
    if (!ingredientId) continue;

    for (const term of ing.synonyms) {
      const dedupeKey = `${ingredientId}|${term.toLowerCase()}`;
      if (seenSynKeys.has(dedupeKey)) continue;
      seenSynKeys.add(dedupeKey);
      synonymRows.push({
        ingredient_id: ingredientId,
        synonym_term: term,
      });
    }
  }

  for (const batch of chunkArray(synonymRows, 200)) {
    const { error } = await supabase
      .from("ingredient_synonyms")
      .upsert(batch, {
        onConflict: "ingredient_id,synonym_term",
        ignoreDuplicates: true,
      });

    if (error) {
      throw new Error(`Gagal upsert ingredient_synonyms: ${error.message}`);
    }
  }

  // 3. Upsert drug_products (deterministic source_key, source_type = 'indeks_obat_2021')
  const productPayload = products.map((product) => ({
    slug: product.productSlug,
    source_key: product.sourceKey,
    source_type: "indeks_obat_2021" as const,
    nie_bpom: product.nieBpom,
    brand_name: product.brandName,
    is_generic_branded: product.isGenericBranded,
    manufacturer: product.manufacturer,
    dosage_form: product.dosageForm,
    packaging: product.packaging,
    registration_status: "Aktif",
  }));

  const productIdBySourceKey = new Map<string, string>();
  for (const batch of chunkArray(productPayload, 100)) {
    const { data, error } = await supabase
      .from("drug_products")
      .upsert(batch, { onConflict: "source_key" })
      .select("id, source_key");

    if (error) {
      throw new Error(`Gagal upsert drug_products: ${error.message}`);
    }

    for (const row of data ?? []) {
      productIdBySourceKey.set(row.source_key as string, row.id as string);
    }
  }

  // 4. Upsert product_ingredients (combination drugs split into separate rows)
  const productIngredientRows: Array<{
    product_id: string;
    ingredient_id: string;
    strength_value: number | null;
    strength_unit: string | null;
  }> = [];

  const desiredIngredientsByProduct = new Map<string, Set<string>>();

  for (const product of products) {
    const productId = productIdBySourceKey.get(product.sourceKey);
    if (!productId) {
      throw new Error(`Product ID tidak ditemukan setelah upsert untuk ${product.sourceKey}`);
    }

    const desiredSet = new Set<string>();
    desiredIngredientsByProduct.set(productId, desiredSet);

    for (const ing of product.ingredients) {
      const ingredientId = ingredientIdBySlug.get(ing.slug);
      if (!ingredientId) {
        throw new Error(`Ingredient ID tidak ditemukan setelah upsert untuk slug ${ing.slug}`);
      }
      desiredSet.add(ingredientId);
      productIngredientRows.push({
        product_id: productId,
        ingredient_id: ingredientId,
        strength_value: ing.strengthValue,
        strength_unit: ing.strengthUnit,
      });
    }
  }

  for (const batch of chunkArray(productIngredientRows, 200)) {
    const { error } = await supabase
      .from("product_ingredients")
      .upsert(batch, { onConflict: "product_id,ingredient_id" });

    if (error) {
      throw new Error(`Gagal upsert product_ingredients: ${error.message}`);
    }
  }

  // Remove stale product_ingredients rows if a product's composition changed across re-runs
  for (const [productId, desiredIds] of desiredIngredientsByProduct.entries()) {
    const { data: existingLinks, error: fetchLinkError } = await supabase
      .from("product_ingredients")
      .select("id, ingredient_id")
      .eq("product_id", productId);

    if (fetchLinkError) {
      throw new Error(`Gagal memverifikasi relasi product_ingredients: ${fetchLinkError.message}`);
    }

    const staleIds = (existingLinks ?? [])
      .filter((row) => !desiredIds.has(row.ingredient_id as string))
      .map((row) => row.id as string);

    if (staleIds.length > 0) {
      const { error: deleteError } = await supabase
        .from("product_ingredients")
        .delete()
        .in("id", staleIds);

      if (deleteError) {
        throw new Error(`Gagal menghapus relasi usang product_ingredients: ${deleteError.message}`);
      }
    }
  }

  // 5. Query verified database counts
  const [productsCountRes, linksCountRes, ingredientsCountRes, synonymsCountRes] =
    await Promise.all([
      supabase
        .from("drug_products")
        .select("id", { count: "exact", head: true })
        .eq("source_type", "indeks_obat_2021"),
      supabase.from("product_ingredients").select("id", { count: "exact", head: true }),
      supabase.from("active_ingredients").select("id", { count: "exact", head: true }),
      supabase.from("ingredient_synonyms").select("id", { count: "exact", head: true }),
    ]);

  for (const res of [
    productsCountRes,
    linksCountRes,
    ingredientsCountRes,
    synonymsCountRes,
  ]) {
    if (res.error) {
      throw new Error(`Gagal menghitung verifikasi tabel Supabase: ${res.error.message}`);
    }
  }

  console.log("[seed-indeks-obat] Selesai (idempotent upsert):");
  console.log(`  - drug_products diproses (indeks_obat_2021): ${productPayload.length}`);
  console.log(`  - active_ingredients diproses: ${ingredientUpsertPayload.length}`);
  console.log(`  - product_ingredients diproses: ${productIngredientRows.length}`);
  console.log(`  - ingredient_synonyms diproses: ${synonymRows.length}`);
  console.log("[seed-indeks-obat] Total terverifikasi di Supabase:");
  console.log(`  - drug_products (indeks_obat_2021): ${productsCountRes.count ?? 0}`);
  console.log(`  - product_ingredients: ${linksCountRes.count ?? 0}`);
  console.log(`  - active_ingredients: ${ingredientsCountRes.count ?? 0}`);
  console.log(`  - ingredient_synonyms: ${synonymsCountRes.count ?? 0}`);
}

run().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[seed-indeks-obat] ERROR: ${message}`);
  process.exit(1);
});
