import fs from "node:fs";
import path from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  parseIndeksObatMarkdownWithReport,
  type IndeksObatParseReport,
} from "./lib/indeks-obat-parser";
import {
  aggregateIngredients,
  reconcileActiveIngredients,
  reconcileDrugProducts,
  type ExistingDrugProductRow,
  type ExistingIngredientRow,
  type ExistingSynonymRow,
} from "./lib/indeks-obat-reconcile";
import {
  assertDataFileExists,
  chunkArray,
  createSeedSupabaseAdminClient,
  type SourceCitation,
} from "./lib/seed-utils";

const INDEKS_OBAT_CITATION: SourceCitation = {
  source: "Indeks Obat Indonesia (2021)",
  note: "Katalog dasar monografi obat lokal Indonesia (data_master/Indeks obat.md)",
};

const INGREDIENT_BATCH_SIZE = 150;
const SYNONYM_BATCH_SIZE = 200;
const PRODUCT_BATCH_SIZE = 150;
const PRODUCT_INGREDIENT_BATCH_SIZE = 200;
const STALE_LINK_BATCH_SIZE = 150;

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
        "id, slug, inn_name, usan_name, indications, adult_dosing, pediatric_dosing, renal_hepatic_adjustment, adverse_effects, source_citations, clinical_synced_at",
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

async function fetchAllExistingDrugProducts(
  supabase: SupabaseClient,
): Promise<ExistingDrugProductRow[]> {
  const pageSize = 1000;
  const rows: ExistingDrugProductRow[] = [];
  let from = 0;

  while (true) {
    const { data, error } = await supabase
      .from("drug_products")
      .select(
        "id, slug, source_key, source_type, brand_name, manufacturer, dosage_form, packaging, nie_bpom",
      )
      .order("id", { ascending: true })
      .range(from, from + pageSize - 1);

    if (error) {
      throw new Error(`Gagal memuat drug_products existing: ${error.message}`);
    }

    const batch = (data ?? []) as ExistingDrugProductRow[];
    rows.push(...batch);
    if (batch.length < pageSize) break;
    from += pageSize;
  }

  return rows;
}

function printParseReport(filePath: string, report: IndeksObatParseReport): void {
  const aggregatedIngredients = aggregateIngredients(report.products);
  const totalProductIngredientLinks = report.products.reduce(
    (sum, product) => sum + product.ingredients.length,
    0,
  );
  const combinationProducts = report.products.filter((p) => p.ingredients.length > 1);
  const validRowsProcessed = report.totalRowsRead - report.skippedEntries.length;

  console.log("==================================================================");
  console.log("[seed-indeks-obat] Laporan Parsing data_master/Indeks obat.md");
  console.log("==================================================================");
  console.log(`  - File sumber                      : ${filePath}`);
  console.log(`  - Format terdeteksi                : ${report.format}`);
  console.log(`  - Total baris data terbaca         : ${report.totalRowsRead}`);
  console.log(`  - Baris header tabel dilewati      : ${report.headerRowsSkipped}`);
  console.log(`  - Baris data valid diproses        : ${validRowsProcessed}`);
  console.log(`  - Baris duplikat digabung otomatis : ${report.mergedDuplicateRows}`);
  console.log(`  - Baris gagal/dilewati             : ${report.skippedEntries.length}`);
  console.log(
    `  - Produk unik berhasil diparse     : ${report.products.length} (${combinationProducts.length} produk kombinasi)`,
  );
  console.log(`  - Zat aktif unik terparse          : ${aggregatedIngredients.length}`);
  console.log(`  - Relasi product_ingredients       : ${totalProductIngredientLinks}`);

  if (report.skippedEntries.length > 0) {
    console.log("------------------------------------------------------------------");
    console.log(
      `[seed-indeks-obat] Daftar baris gagal/dilewati saat parsing (${report.skippedEntries.length}):`,
    );
    for (const skipped of report.skippedEntries) {
      console.log(
        `  - Baris ${skipped.lineNumber} | merek=${skipped.brandName ?? "-"} | alasan=${skipped.reason} | teks="${skipped.rawSnippet}"`,
      );
    }
  } else {
    console.log("  - Daftar baris gagal/dilewati      : (tidak ada — 100% baris valid terparse)");
  }
}

async function run(): Promise<void> {
  const isDryRun = process.argv.includes("--dry-run");
  const isVerbose = process.argv.includes("--verbose");
  const filePath = path.join(process.cwd(), "data_master", "Indeks obat.md");

  assertDataFileExists(filePath);

  const markdown = fs.readFileSync(filePath, "utf8");
  const report = parseIndeksObatMarkdownWithReport(markdown);
  const { products } = report;

  printParseReport(filePath, report);

  if (products.length === 0) {
    throw new Error(
      `Tidak ada entri obat valid yang berhasil diparse dari ${filePath}. Periksa format tabel "| NAMA DAGANG | ZAT AKTIF | HAL |" atau heading "####" pada file sumber.`,
    );
  }

  if (isDryRun) {
    console.log("------------------------------------------------------------------");
    if (isVerbose) {
      console.log(`[seed-indeks-obat] Daftar lengkap produk (${products.length}):`);
      for (const product of products) {
        console.log(
          `  - ${product.brandName} | slug=${product.productSlug} | form=${product.dosageForm ?? "-"} | generic=${product.isGenericBranded} | ingredients=${product.ingredients.map((i) => i.innName).join(" + ")}`,
        );
      }
    } else {
      const sample = products.slice(0, 15);
      console.log(`[seed-indeks-obat] Contoh 15 produk pertama (gunakan --verbose untuk semua):`);
      for (const product of sample) {
        console.log(
          `  - ${product.brandName} | slug=${product.productSlug} | form=${product.dosageForm ?? "-"} | ingredients=${product.ingredients.map((i) => i.innName).join(" + ")}`,
        );
      }

      const sanmolProducts = products.filter((p) =>
        p.brandName.toUpperCase().includes("SANMOL"),
      );
      if (sanmolProducts.length > 0) {
        console.log(`[seed-indeks-obat] Verifikasi merek SANMOL (${sanmolProducts.length} varian):`);
        for (const product of sanmolProducts) {
          console.log(
            `  - ${product.brandName} | slug=${product.productSlug} | form=${product.dosageForm ?? "-"} | ingredients=${product.ingredients.map((i) => `${i.innName} [${i.slug}]`).join(" + ")}`,
          );
        }
      }
    }
    console.log("==================================================================");
    return;
  }

  const supabase = createSeedSupabaseAdminClient();

  console.log("------------------------------------------------------------------");
  console.log("[seed-indeks-obat] Memuat data existing Supabase untuk rekonsiliasi aman...");
  const [existingIngredients, existingSynonyms, existingProducts] = await Promise.all([
    fetchAllExistingIngredients(supabase),
    fetchAllExistingSynonyms(supabase),
    fetchAllExistingDrugProducts(supabase),
  ]);
  console.log(
    `[seed-indeks-obat] Existing DB: ${existingIngredients.length} active_ingredients, ${existingSynonyms.length} synonyms, ${existingProducts.length} drug_products.`,
  );

  // 1. Reconcile & batch-upsert active_ingredients without clobbering synced clinical / TGA data
  const reconciledIngredients = reconcileActiveIngredients(
    products,
    existingIngredients,
    existingSynonyms,
    INDEKS_OBAT_CITATION,
  );

  const ingredientIdBySlug = new Map<string, string>();
  const ingredientBatches = chunkArray(
    reconciledIngredients.upsertRows,
    INGREDIENT_BATCH_SIZE,
  );
  for (let i = 0; i < ingredientBatches.length; i++) {
    const batch = ingredientBatches[i];
    const { data, error } = await supabase
      .from("active_ingredients")
      .upsert(batch, { onConflict: "slug" })
      .select("id, slug");

    if (error) {
      throw new Error(
        `Gagal upsert active_ingredients (batch ${i + 1}/${ingredientBatches.length}, ukuran=${batch.length}): ${error.message}`,
      );
    }

    for (const row of data ?? []) {
      ingredientIdBySlug.set(row.slug as string, row.id as string);
    }
  }

  // 2. Batch-upsert ingredient_synonyms (idempotent)
  const synonymRows: Array<{ ingredient_id: string; synonym_term: string }> = [];
  const seenSynKeys = new Set<string>();
  for (const [finalSlug, synonyms] of reconciledIngredients.synonymsByFinalSlug.entries()) {
    const ingredientId = ingredientIdBySlug.get(finalSlug);
    if (!ingredientId) continue;

    for (const term of synonyms) {
      const dedupeKey = `${ingredientId}|${term.toLowerCase()}`;
      if (seenSynKeys.has(dedupeKey)) continue;
      seenSynKeys.add(dedupeKey);
      synonymRows.push({
        ingredient_id: ingredientId,
        synonym_term: term,
      });
    }
  }

  const synonymBatches = chunkArray(synonymRows, SYNONYM_BATCH_SIZE);
  for (let i = 0; i < synonymBatches.length; i++) {
    const batch = synonymBatches[i];
    const { error } = await supabase
      .from("ingredient_synonyms")
      .upsert(batch, {
        onConflict: "ingredient_id,synonym_term",
        ignoreDuplicates: true,
      });

    if (error) {
      throw new Error(
        `Gagal upsert ingredient_synonyms (batch ${i + 1}/${synonymBatches.length}, ukuran=${batch.length}): ${error.message}`,
      );
    }
  }

  // 3. Reconcile & batch-upsert drug_products (safe slug handling & zero collision with openfda_global/admin_verified)
  const reconciledProducts = reconcileDrugProducts(products, existingProducts);

  const productIdBySourceKey = new Map<string, string>();
  const productBatches = chunkArray(reconciledProducts.rows, PRODUCT_BATCH_SIZE);
  for (let i = 0; i < productBatches.length; i++) {
    const batch = productBatches[i];
    const { data, error } = await supabase
      .from("drug_products")
      .upsert(batch, { onConflict: "source_key" })
      .select("id, source_key");

    if (error) {
      throw new Error(
        `Gagal upsert drug_products (batch ${i + 1}/${productBatches.length}, ukuran=${batch.length}): ${error.message}`,
      );
    }

    for (const row of data ?? []) {
      productIdBySourceKey.set(row.source_key as string, row.id as string);
    }
  }

  // 4. Deduplicate & batch-upsert product_ingredients
  const productIngredientByPair = new Map<
    string,
    {
      product_id: string;
      ingredient_id: string;
      strength_value: number | null;
      strength_unit: string | null;
    }
  >();
  const desiredIngredientsByProduct = new Map<string, Set<string>>();

  for (const product of products) {
    const resolvedSourceKey =
      reconciledProducts.resolvedSourceKeyByParsedSourceKey.get(product.sourceKey) ??
      product.sourceKey;
    const productId = productIdBySourceKey.get(resolvedSourceKey);
    if (!productId) {
      throw new Error(
        `Product ID tidak ditemukan setelah upsert untuk ${resolvedSourceKey} (${product.brandName})`,
      );
    }

    const desiredSet = desiredIngredientsByProduct.get(productId) ?? new Set<string>();
    desiredIngredientsByProduct.set(productId, desiredSet);

    for (const ing of product.ingredients) {
      const finalSlug =
        reconciledIngredients.finalSlugByParsedSlug.get(ing.slug) ?? ing.slug;
      const ingredientId = ingredientIdBySlug.get(finalSlug);
      if (!ingredientId) {
        throw new Error(
          `Ingredient ID tidak ditemukan setelah upsert untuk slug ${finalSlug} (dari ${ing.innName})`,
        );
      }

      desiredSet.add(ingredientId);
      const pairKey = `${productId}|${ingredientId}`;
      const existingLink = productIngredientByPair.get(pairKey);
      if (!existingLink) {
        productIngredientByPair.set(pairKey, {
          product_id: productId,
          ingredient_id: ingredientId,
          strength_value: ing.strengthValue,
          strength_unit: ing.strengthUnit,
        });
      } else {
        existingLink.strength_value = existingLink.strength_value ?? ing.strengthValue;
        existingLink.strength_unit = existingLink.strength_unit ?? ing.strengthUnit;
      }
    }
  }

  const productIngredientRows = Array.from(productIngredientByPair.values());
  const linkBatches = chunkArray(productIngredientRows, PRODUCT_INGREDIENT_BATCH_SIZE);
  for (let i = 0; i < linkBatches.length; i++) {
    const batch = linkBatches[i];
    const { error } = await supabase
      .from("product_ingredients")
      .upsert(batch, { onConflict: "product_id,ingredient_id" });

    if (error) {
      throw new Error(
        `Gagal upsert product_ingredients (batch ${i + 1}/${linkBatches.length}, ukuran=${batch.length}): ${error.message}`,
      );
    }
  }

  // 5. Batched stale product_ingredients cleanup (avoids N+1 per-product queries)
  const managedProductIds = Array.from(desiredIngredientsByProduct.keys());
  const staleLinkIds: string[] = [];

  for (const productIdBatch of chunkArray(managedProductIds, STALE_LINK_BATCH_SIZE)) {
    const { data: existingLinks, error: fetchLinkError } = await supabase
      .from("product_ingredients")
      .select("id, product_id, ingredient_id")
      .in("product_id", productIdBatch);

    if (fetchLinkError) {
      throw new Error(
        `Gagal memverifikasi relasi product_ingredients: ${fetchLinkError.message}`,
      );
    }

    for (const row of existingLinks ?? []) {
      const desiredIds = desiredIngredientsByProduct.get(row.product_id as string);
      if (desiredIds && !desiredIds.has(row.ingredient_id as string)) {
        staleLinkIds.push(row.id as string);
      }
    }
  }

  for (const deleteBatch of chunkArray(staleLinkIds, PRODUCT_INGREDIENT_BATCH_SIZE)) {
    const { error: deleteError } = await supabase
      .from("product_ingredients")
      .delete()
      .in("id", deleteBatch);

    if (deleteError) {
      throw new Error(
        `Gagal menghapus relasi usang product_ingredients: ${deleteError.message}`,
      );
    }
  }

  // 6. Query verified live database counts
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

  console.log("------------------------------------------------------------------");
  console.log("[seed-indeks-obat] Ringkasan Upsert Supabase (idempotent):");
  console.log(
    `  - Baris file terbaca vs berhasil   : ${report.totalRowsRead} terbaca | ${report.totalRowsRead - report.skippedEntries.length} valid | ${report.skippedEntries.length} gagal/dilewati`,
  );
  console.log(
    `  - drug_products di-upsert          : ${reconciledProducts.rows.length} (batch @${PRODUCT_BATCH_SIZE}, rekonsiliasi existing=${reconciledProducts.reconciledExistingCount}, slug didisambiguasi=${reconciledProducts.disambiguatedSlugCount})`,
  );
  console.log(
    `  - active_ingredients di-upsert     : ${reconciledIngredients.upsertRows.length} (batch @${INGREDIENT_BATCH_SIZE}, cocok existing/TGA=${reconciledIngredients.matchedExistingCount}, baru=${reconciledIngredients.insertedNewCount})`,
  );
  console.log(
    `  - product_ingredients di-upsert    : ${productIngredientRows.length} (batch @${PRODUCT_INGREDIENT_BATCH_SIZE}, relasi usang dibersihkan=${staleLinkIds.length})`,
  );
  console.log(
    `  - ingredient_synonyms di-upsert    : ${synonymRows.length} (batch @${SYNONYM_BATCH_SIZE})`,
  );
  console.log("------------------------------------------------------------------");
  console.log("[seed-indeks-obat] Total terverifikasi di Supabase:");
  console.log(`  - drug_products (indeks_obat_2021) : ${productsCountRes.count ?? 0}`);
  console.log(`  - product_ingredients              : ${linksCountRes.count ?? 0}`);
  console.log(`  - active_ingredients               : ${ingredientsCountRes.count ?? 0}`);
  console.log(`  - ingredient_synonyms              : ${synonymsCountRes.count ?? 0}`);
  console.log("==================================================================");
}

run().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[seed-indeks-obat] ERROR: ${message}`);
  process.exit(1);
});
