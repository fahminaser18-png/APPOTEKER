import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { DailyFeatureQuotaSnapshot } from "@/lib/auth/features";
import {
  buildCanonicalInteractionPair,
  splitAndNormalizeDrugName,
  type CanonicalInteractionPair,
  type NormalizedDrugIngredient,
} from "@/lib/clinical/drug-name-aliases";
import { normalizeWhitespace } from "@/lib/drugs/normalize";
import {
  createDefaultInteractionLazyCacheDeps,
  isInteractionCacheStale,
  mapCachedRowToResult,
  MAX_GROUNDING_CONCURRENCY,
  normalizeCachedInteractionRow,
  resolveMissingPairsWithConcurrency,
  type CachedDrugInteractionRow,
  type GroundedInteractionResult,
  type InteractionLazyCacheDeps,
  type InteractionSeverity,
} from "@/lib/services/interaction-lazy-cache";

export const INTERACTION_CLINICAL_DISCLAIMER =
  "Informasi interaksi obat pada Appoteker berfungsi sebagai alat bantu keputusan klinis (CDSS) dan edukasi kefarmasian. Seluruh keputusan terapi, penyesuaian dosis, dan pemantauan pasien tetap menjadi tanggung jawab apoteker dan tenaga medis berwenang.";

export const interactionCheckItemSchema = z
  .object({
    productId: z.string().uuid("Format productId tidak valid.").optional(),
    ingredientId: z.string().uuid("Format ingredientId tidak valid.").optional(),
    name: z
      .string()
      .transform((val) => normalizeWhitespace(val))
      .pipe(
        z
          .string()
          .min(2, "Nama obat minimal 2 karakter.")
          .max(160, "Nama obat maksimal 160 karakter."),
      )
      .optional(),
  })
  .refine(
    (item) => Boolean(item.productId || item.ingredientId || item.name),
    {
      message:
        "Setiap item obat wajib menyertakan productId, ingredientId, atau name.",
    },
  );

export const interactionCheckRequestSchema = z.object({
  items: z
    .array(interactionCheckItemSchema)
    .min(2, "Minimal 2 item obat diperlukan untuk cek interaksi.")
    .max(6, "Maksimal 6 item obat dapat diperiksa sekaligus."),
});

export type InteractionCheckItemInput = z.infer<
  typeof interactionCheckItemSchema
>;
export type InteractionCheckRequestInput = z.infer<
  typeof interactionCheckRequestSchema
>;

export interface ResolvedIngredientRecordInput {
  ingredientId: string;
  innName: string;
  usanName: string | null;
}

export interface ResolvedBrandProductInput {
  productId: string;
  brandName: string;
  ingredients: ResolvedIngredientRecordInput[];
}

export interface IngredientSourceContribution {
  inputIndex: number;
  label: string;
  sourceType: "brand" | "generic" | "text";
  productId?: string;
  ingredientId?: string;
}

export interface ResolvedActiveIngredientEntry {
  norm: string;
  displayName: string;
  usanName: string;
  searchTerms: string[];
  sourceBrands: string[];
  sourceItems: IngredientSourceContribution[];
}

export interface UnresolvedDrugItem {
  inputIndex: number;
  input: InteractionCheckItemInput;
  reason: string;
}

export interface ActiveIngredientDuplication {
  ingredientNorm: string;
  ingredientDisplay: string;
  usanName: string;
  sourceBrands: string[];
  sourceItems: IngredientSourceContribution[];
  severity: "critical";
  messageId: string;
}

export interface InteractionPairOutcome extends GroundedInteractionResult {
  drugASourceBrands: string[];
  drugBSourceBrands: string[];
}

export interface InteractionCheckStats {
  totalInputItems: number;
  totalActiveIngredients: number;
  totalPairsChecked: number;
  duplicationCount: number;
  majorCount: number;
  moderateCount: number;
  minorCount: number;
  noneCount: number;
  unknownCount: number;
  unverifiedCount: number;
  cacheHits: number;
  cacheMisses: number;
  drugsComGroundedCount: number;
  secondaryGroundedCount: number;
}

export interface InteractionCheckResponse {
  resolvedIngredients: ResolvedActiveIngredientEntry[];
  unresolvedItems: UnresolvedDrugItem[];
  duplications: ActiveIngredientDuplication[];
  interactions: InteractionPairOutcome[];
  stats: InteractionCheckStats;
  aiAccessUsed: boolean;
  quota: DailyFeatureQuotaSnapshot | null;
  disclaimer: string;
}

export interface ResolvedAiAccessForInteraction {
  apiKey: string;
  quota: DailyFeatureQuotaSnapshot | null;
}

export interface InteractionEngineDeps {
  fetchProductsByIds: (
    productIds: string[],
  ) => Promise<ResolvedBrandProductInput[]>;
  fetchIngredientsByIds: (
    ingredientIds: string[],
  ) => Promise<ResolvedIngredientRecordInput[]>;
  fetchCachedInteractionsBatch: (
    pairs: CanonicalInteractionPair[],
  ) => Promise<CachedDrugInteractionRow[]>;
  resolveAiAccess: () => Promise<ResolvedAiAccessForInteraction>;
  groundingDeps: InteractionLazyCacheDeps;
  now: () => number;
}

function getInteractionSortRank(item: InteractionPairOutcome): number {
  if (item.verificationStatus === "unverified") {
    return 3;
  }

  const verifiedRank: Record<InteractionSeverity, number> = {
    major: 0,
    moderate: 1,
    minor: 2,
    unknown: 4,
    none: 5,
  };

  return verifiedRank[item.severity];
}

/**
 * Mengurutkan hasil interaksi secara ketat:
 * `major` -> `moderate` -> `minor` -> `unverified` -> `unknown` -> `none`.
 */
export function sortInteractionResults(
  items: readonly InteractionPairOutcome[],
): InteractionPairOutcome[] {
  return [...items].sort((a, b) => {
    const rankDiff = getInteractionSortRank(a) - getInteractionSortRank(b);
    if (rankDiff !== 0) return rankDiff;
    return a.pairKey.localeCompare(b.pairKey);
  });
}

function addNormalizedContribution(
  registry: Map<string, ResolvedActiveIngredientEntry>,
  normalized: NormalizedDrugIngredient,
  contribution: IngredientSourceContribution,
): void {
  let entry = registry.get(normalized.norm);
  if (!entry) {
    entry = {
      norm: normalized.norm,
      displayName: normalized.displayName,
      usanName: normalized.usanName,
      searchTerms: [...normalized.searchTerms],
      sourceBrands: [],
      sourceItems: [],
    };
    registry.set(normalized.norm, entry);
  } else {
    const mergedTerms = new Set([...entry.searchTerms, ...normalized.searchTerms]);
    entry.searchTerms = Array.from(mergedTerms);
  }

  const alreadyRecordedForInput = entry.sourceItems.some(
    (item) => item.inputIndex === contribution.inputIndex,
  );
  if (!alreadyRecordedForInput) {
    entry.sourceItems.push(contribution);
  }

  if (
    contribution.sourceType === "brand" &&
    !entry.sourceBrands.includes(contribution.label)
  ) {
    entry.sourceBrands.push(contribution.label);
  }
}

function expandDbIngredientRecord(
  record: ResolvedIngredientRecordInput,
): NormalizedDrugIngredient[] {
  const preferred = record.usanName?.trim() || record.innName.trim();
  const fromPreferred = splitAndNormalizeDrugName(preferred);
  if (fromPreferred.length > 0) {
    return fromPreferred;
  }
  return splitAndNormalizeDrugName(record.innName);
}

/**
 * Mesin Orkestrasi Utama Cek Interaksi Obat:
 * 1. Memecah `productId` merek lokal, `ingredientId` generik, dan `name` teks bebas
 *    menjadi zat aktif kanonik sambil mempertahankan `sourceBrands`.
 * 2. Mendeteksi Duplikasi Zat Aktif secara deterministik bila zat aktif sama
 *    muncul dari >= 2 item obat berbeda.
 * 3. Mengecek semua pasangan unik (`drug_a_norm < drug_b_norm`) sekaligus dalam
 *    1 query batch ke `drug_interactions`.
 * 4. Hemat Kuota: jika 100% cache hit -> langsung kembalikan tanpa memanggil `resolveAiAccess`.
 * 5. Jika ada >= 1 cache miss -> panggil `resolveAiAccess` HANYA 1 KALI untuk seluruh request,
 *    lalu jalankan grounding Drugs.com-First (maks. 2 pasangan paralel).
 * 6. Mengurutkan hasil akhir (`major` -> `moderate` -> `minor` -> `unverified` -> `none`).
 */
export async function runInteractionCheck(
  input: InteractionCheckRequestInput,
  deps: InteractionEngineDeps,
): Promise<InteractionCheckResponse> {
  const uniqueProductIds = Array.from(
    new Set(
      input.items
        .map((item) => item.productId)
        .filter((id): id is string => Boolean(id)),
    ),
  );
  const uniqueIngredientIds = Array.from(
    new Set(
      input.items
        .map((item) => item.ingredientId)
        .filter((id): id is string => Boolean(id)),
    ),
  );

  const [products, ingredients] = await Promise.all([
    uniqueProductIds.length > 0
      ? deps.fetchProductsByIds(uniqueProductIds)
      : Promise.resolve([]),
    uniqueIngredientIds.length > 0
      ? deps.fetchIngredientsByIds(uniqueIngredientIds)
      : Promise.resolve([]),
  ]);

  const productsById = new Map(products.map((p) => [p.productId, p]));
  const ingredientsById = new Map(ingredients.map((i) => [i.ingredientId, i]));

  const activeRegistry = new Map<string, ResolvedActiveIngredientEntry>();
  const unresolvedItems: UnresolvedDrugItem[] = [];

  for (let idx = 0; idx < input.items.length; idx++) {
    const item = input.items[idx];
    let resolvedAny = false;

    if (item.productId) {
      const product = productsById.get(item.productId);
      if (product && product.ingredients.length > 0) {
        for (const ingRecord of product.ingredients) {
          const expanded = expandDbIngredientRecord(ingRecord);
          for (const normIng of expanded) {
            addNormalizedContribution(activeRegistry, normIng, {
              inputIndex: idx,
              label: product.brandName,
              sourceType: "brand",
              productId: product.productId,
              ingredientId: ingRecord.ingredientId,
            });
            resolvedAny = true;
          }
        }
      }
    }

    if (!resolvedAny && item.ingredientId) {
      const ingRecord = ingredientsById.get(item.ingredientId);
      if (ingRecord) {
        const expanded = expandDbIngredientRecord(ingRecord);
        for (const normIng of expanded) {
          addNormalizedContribution(activeRegistry, normIng, {
            inputIndex: idx,
            label: ingRecord.innName,
            sourceType: "generic",
            ingredientId: ingRecord.ingredientId,
          });
          resolvedAny = true;
        }
      }
    }

    if (!resolvedAny && item.name) {
      const expanded = splitAndNormalizeDrugName(item.name);
      for (const normIng of expanded) {
        addNormalizedContribution(activeRegistry, normIng, {
          inputIndex: idx,
          label: item.name,
          sourceType: "text",
        });
        resolvedAny = true;
      }
    }

    if (!resolvedAny) {
      unresolvedItems.push({
        inputIndex: idx,
        input: item,
        reason: item.productId
          ? "Produk merek lokal tidak ditemukan atau belum memiliki komposisi zat aktif."
          : item.ingredientId
            ? "Zat aktif generik tidak ditemukan pada katalog."
            : "Nama obat tidak dapat dinormalisasi menjadi zat aktif valid.",
      });
    }
  }

  const resolvedIngredients = Array.from(activeRegistry.values()).sort((a, b) =>
    a.norm.localeCompare(b.norm),
  );

  // Deteksi Duplikasi Zat Aktif deterministik (>= 2 item input berbeda mengandung zat aktif sama)
  const duplications: ActiveIngredientDuplication[] = [];
  for (const entry of resolvedIngredients) {
    if (entry.sourceItems.length >= 2) {
      const labels = entry.sourceItems.map((src) => src.label);
      duplications.push({
        ingredientNorm: entry.norm,
        ingredientDisplay: entry.displayName,
        usanName: entry.usanName,
        sourceBrands: [...entry.sourceBrands],
        sourceItems: [...entry.sourceItems],
        severity: "critical",
        messageId: `Duplikasi zat aktif ${entry.displayName} terdeteksi pada ${entry.sourceItems.length} obat berbeda (${labels.join(", ")}). Evaluasi risiko overdosis kumulatif sebelum penyerahan obat.`,
      });
    }
  }

  // Bangun seluruh pasangan unik (drug_a_norm < drug_b_norm)
  const uniquePairsMap = new Map<string, CanonicalInteractionPair>();
  for (let i = 0; i < resolvedIngredients.length; i++) {
    for (let j = i + 1; j < resolvedIngredients.length; j++) {
      const pair = buildCanonicalInteractionPair(
        resolvedIngredients[i],
        resolvedIngredients[j],
      );
      if (pair && !uniquePairsMap.has(pair.pairKey)) {
        uniquePairsMap.set(pair.pairKey, pair);
      }
    }
  }

  const allPairs = Array.from(uniquePairsMap.values());
  const nowMs = deps.now();

  // 1 query batch ke Supabase untuk seluruh pasangan unik
  const cachedRows =
    allPairs.length > 0
      ? await deps.fetchCachedInteractionsBatch(allPairs)
      : [];

  const freshCacheByPairKey = new Map<string, CachedDrugInteractionRow>();
  for (const row of cachedRows) {
    const key = `${row.drug_a_norm}::${row.drug_b_norm}`;
    if (!uniquePairsMap.has(key)) continue;
    if (isInteractionCacheStale(row.verified_at, nowMs)) continue;
    if (!Array.isArray(row.reference_links) || row.reference_links.length === 0) {
      continue;
    }
    freshCacheByPairKey.set(key, row);
  }

  const hitResults: GroundedInteractionResult[] = [];
  const missingPairs: CanonicalInteractionPair[] = [];

  for (const pair of allPairs) {
    const cached = freshCacheByPairKey.get(pair.pairKey);
    if (cached) {
      hitResults.push(mapCachedRowToResult(cached));
    } else {
      missingPairs.push(pair);
    }
  }

  let aiAccessUsed = false;
  let quota: DailyFeatureQuotaSnapshot | null = null;
  let missResults: GroundedInteractionResult[] = [];

  // Hemat Kuota: panggil resolveAiAccess HANYA jika ada minimal 1 pasangan cache miss (1x per request)
  if (missingPairs.length > 0) {
    const access = await deps.resolveAiAccess();
    aiAccessUsed = true;
    quota = access.quota;

    missResults = await resolveMissingPairsWithConcurrency(
      missingPairs,
      access.apiKey,
      deps.groundingDeps,
      MAX_GROUNDING_CONCURRENCY,
    );
  }

  const combinedOutcomes: InteractionPairOutcome[] = [
    ...hitResults,
    ...missResults,
  ].map((result) => {
    const entryA = activeRegistry.get(result.drugANorm);
    const entryB = activeRegistry.get(result.drugBNorm);
    return {
      ...result,
      drugASourceBrands: entryA ? [...entryA.sourceBrands] : [],
      drugBSourceBrands: entryB ? [...entryB.sourceBrands] : [],
    };
  });

  const sortedInteractions = sortInteractionResults(combinedOutcomes);

  let majorCount = 0;
  let moderateCount = 0;
  let minorCount = 0;
  let noneCount = 0;
  let unknownCount = 0;
  let unverifiedCount = 0;
  let drugsComGroundedCount = 0;
  let secondaryGroundedCount = 0;

  for (const item of sortedInteractions) {
    if (item.verificationStatus === "unverified") {
      unverifiedCount += 1;
      continue;
    }

    if (item.sourceTier === "drugs_com") {
      drugsComGroundedCount += 1;
    } else if (item.sourceTier === "secondary_clinical") {
      secondaryGroundedCount += 1;
    }

    switch (item.severity) {
      case "major":
        majorCount += 1;
        break;
      case "moderate":
        moderateCount += 1;
        break;
      case "minor":
        minorCount += 1;
        break;
      case "none":
        noneCount += 1;
        break;
      case "unknown":
        unknownCount += 1;
        break;
    }
  }

  return {
    resolvedIngredients,
    unresolvedItems,
    duplications,
    interactions: sortedInteractions,
    stats: {
      totalInputItems: input.items.length,
      totalActiveIngredients: resolvedIngredients.length,
      totalPairsChecked: allPairs.length,
      duplicationCount: duplications.length,
      majorCount,
      moderateCount,
      minorCount,
      noneCount,
      unknownCount,
      unverifiedCount,
      cacheHits: hitResults.length,
      cacheMisses: missingPairs.length,
      drugsComGroundedCount,
      secondaryGroundedCount,
    },
    aiAccessUsed,
    quota,
    disclaimer: INTERACTION_CLINICAL_DISCLAIMER,
  };
}

// ============================================================================
// Default Supabase-backed Engine Dependencies
// ============================================================================

function quotePostgrestValue(value: string): string {
  const escaped = value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return `"${escaped}"`;
}

interface RawProductJoinRow {
  id: string;
  brand_name: string;
  product_ingredients: Array<{
    active_ingredients:
      | { id: string; inn_name: string; usan_name: string | null }
      | Array<{ id: string; inn_name: string; usan_name: string | null }>
      | null;
  }> | null;
}

const INTERACTION_CACHE_COLUMNS =
  "id, drug_a_norm, drug_b_norm, drug_a_display, drug_b_display, severity, summary_id, mechanism_id, clinical_effect_id, management_id, monitoring_parameters, reference_links, primary_source, source_tier, verified_at, updated_at";

export function createDefaultInteractionEngineDeps(
  supabaseAdmin: SupabaseClient,
  options: {
    resolveAiAccess: () => Promise<ResolvedAiAccessForInteraction>;
  },
): InteractionEngineDeps {
  return {
    async fetchProductsByIds(productIds: string[]) {
      if (productIds.length === 0) return [];

      const { data, error } = await supabaseAdmin
        .from("drug_products")
        .select(
          `
          id,
          brand_name,
          product_ingredients (
            active_ingredients (
              id,
              inn_name,
              usan_name
            )
          )
        `,
        )
        .in("id", productIds);

      if (error) {
        throw new Error(
          `Gagal memuat komposisi merek lokal (drug_products): ${error.message}`,
        );
      }

      const rows = (data ?? []) as unknown as RawProductJoinRow[];
      return rows.map((row) => {
        const mappedIngredients: ResolvedIngredientRecordInput[] = [];
        for (const link of row.product_ingredients ?? []) {
          const rawIng = Array.isArray(link.active_ingredients)
            ? link.active_ingredients[0]
            : link.active_ingredients;
          if (!rawIng) continue;
          mappedIngredients.push({
            ingredientId: rawIng.id,
            innName: rawIng.inn_name,
            usanName: rawIng.usan_name,
          });
        }
        return {
          productId: row.id,
          brandName: row.brand_name,
          ingredients: mappedIngredients,
        };
      });
    },

    async fetchIngredientsByIds(ingredientIds: string[]) {
      if (ingredientIds.length === 0) return [];

      const { data, error } = await supabaseAdmin
        .from("active_ingredients")
        .select("id, inn_name, usan_name")
        .in("id", ingredientIds);

      if (error) {
        throw new Error(
          `Gagal memuat zat aktif generik (active_ingredients): ${error.message}`,
        );
      }

      return ((data ?? []) as Array<{
        id: string;
        inn_name: string;
        usan_name: string | null;
      }>).map((row) => ({
        ingredientId: row.id,
        innName: row.inn_name,
        usanName: row.usan_name,
      }));
    },

    async fetchCachedInteractionsBatch(pairs: CanonicalInteractionPair[]) {
      if (pairs.length === 0) return [];

      const orFilter = pairs
        .map(
          (pair) =>
            `and(drug_a_norm.eq.${quotePostgrestValue(pair.drugANorm)},drug_b_norm.eq.${quotePostgrestValue(pair.drugBNorm)})`,
        )
        .join(",");

      const { data, error } = await supabaseAdmin
        .from("drug_interactions")
        .select(INTERACTION_CACHE_COLUMNS)
        .or(orFilter);

      if (error) {
        throw new Error(
          `Gagal membaca cache interaksi (drug_interactions): ${error.message}`,
        );
      }

      return ((data ?? []) as unknown as Array<Record<string, unknown>>).map(
        normalizeCachedInteractionRow,
      );
    },

    resolveAiAccess: options.resolveAiAccess,
    groundingDeps: createDefaultInteractionLazyCacheDeps(supabaseAdmin),
    now: () => Date.now(),
  };
}
