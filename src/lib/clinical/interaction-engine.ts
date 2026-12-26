import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { DailyFeatureQuotaSnapshot } from "@/lib/auth/features";
import {
  buildCanonicalInteractionPair,
  isRecognizedLocalDrugName,
  splitAndNormalizeDrugName,
  type CanonicalInteractionPair,
  type NormalizedDrugIngredient,
} from "@/lib/clinical/drug-name-aliases";
import { normalizeWhitespace } from "@/lib/drugs/normalize";
import {
  evaluateClinicalMatch,
  searchDrugs,
} from "@/lib/services/drug-search";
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

export const MAX_INTERACTION_ITEMS_SERVER_SAFETY_CAP = 30;
export const INTERACTION_PROGRESSIVE_BATCH_SIZE = 4;

export const pendingInteractionPairSchema = z.object({
  drugANorm: z.string().min(2).max(160),
  drugBNorm: z.string().min(2).max(160),
  drugADisplay: z.string().min(2).max(160),
  drugBDisplay: z.string().min(2).max(160),
  drugAUsan: z.string().min(2).max(160),
  drugBUsan: z.string().min(2).max(160),
  drugASearchTerms: z.array(z.string().min(1).max(160)).min(1).max(12),
  drugBSearchTerms: z.array(z.string().min(1).max(160)).min(1).max(12),
  pairKey: z.string().min(5).max(325),
  drugASourceBrands: z
    .array(z.string().max(160))
    .max(MAX_INTERACTION_ITEMS_SERVER_SAFETY_CAP)
    .default([]),
  drugBSourceBrands: z
    .array(z.string().max(160))
    .max(MAX_INTERACTION_ITEMS_SERVER_SAFETY_CAP)
    .default([]),
});

export type PendingInteractionPair = z.infer<typeof pendingInteractionPairSchema>;

export const interactionCheckRequestSchema = z.object({
  items: z
    .array(interactionCheckItemSchema)
    .min(2, "Minimal 2 item obat diperlukan untuk cek interaksi.")
    .max(
      MAX_INTERACTION_ITEMS_SERVER_SAFETY_CAP,
      `Maksimal ${MAX_INTERACTION_ITEMS_SERVER_SAFETY_CAP} item obat dapat diperiksa dalam satu sesi.`,
    ),
  batchMode: z.enum(["full", "progressive"]).optional().default("full"),
});

export type InteractionCheckItemInput = z.infer<
  typeof interactionCheckItemSchema
>;
export type InteractionCheckRequestInput = z.input<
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
  /** Diisi saat `batchMode: "progressive"` memiliki pasangan cache miss yang menunggu batch lanjutan. */
  pendingPairs?: PendingInteractionPair[];
  /** Token HMAC-SHA256 berbatas waktu untuk endpoint `/api/interactions/check/batch`. */
  continuationToken?: string | null;
  /** Ukuran batch disarankan untuk klien (default 4 pasangan per request). */
  batchSize?: number;
  /** Token sesi HMAC-SHA256 (TTL 15 menit) untuk Tab Obat–Makanan dan Obat–Penyakit. */
  contextualSessionToken?: string | null;
}

export interface ResolvedAiAccessForInteraction {
  apiKey: string;
  quota: DailyFeatureQuotaSnapshot | null;
}

export interface ManualNameResolution {
  sourceType: "brand" | "generic" | "text";
  label: string;
  productId?: string;
  ingredientId?: string;
  dbIngredients?: ResolvedIngredientRecordInput[];
  normalizedIngredients?: NormalizedDrugIngredient[];
}

export interface InteractionEngineDeps {
  fetchProductsByIds: (
    productIds: string[],
  ) => Promise<ResolvedBrandProductInput[]>;
  fetchIngredientsByIds: (
    ingredientIds: string[],
  ) => Promise<ResolvedIngredientRecordInput[]>;
  resolveManualName?: (
    rawName: string,
  ) => Promise<ManualNameResolution | null>;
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

/**
 * Menghitung ringkasan statistik skrining interaksi secara deterministik
 * untuk hasil akhir maupun akumulasi batch progressive.
 */
export function computeInteractionStats(params: {
  totalInputItems: number;
  totalActiveIngredients: number;
  totalPairsChecked: number;
  duplicationCount: number;
  interactions: readonly InteractionPairOutcome[];
  cacheHits: number;
  cacheMisses: number;
}): InteractionCheckStats {
  let majorCount = 0;
  let moderateCount = 0;
  let minorCount = 0;
  let noneCount = 0;
  let unknownCount = 0;
  let unverifiedCount = 0;
  let drugsComGroundedCount = 0;
  let secondaryGroundedCount = 0;

  for (const item of params.interactions) {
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
    totalInputItems: params.totalInputItems,
    totalActiveIngredients: params.totalActiveIngredients,
    totalPairsChecked: params.totalPairsChecked,
    duplicationCount: params.duplicationCount,
    majorCount,
    moderateCount,
    minorCount,
    noneCount,
    unknownCount,
    unverifiedCount,
    cacheHits: params.cacheHits,
    cacheMisses: params.cacheMisses,
    drugsComGroundedCount,
    secondaryGroundedCount,
  };
}

/**
 * Mengevaluasi satu batch `PendingInteractionPair` menggunakan grounding lazy-cache
 * sambil mempertahankan label merek sumber (`drugASourceBrands`, `drugBSourceBrands`).
 */
export async function resolvePendingInteractionBatch(
  pairs: readonly PendingInteractionPair[],
  apiKey: string,
  groundingDeps: InteractionLazyCacheDeps,
  concurrency: number = MAX_GROUNDING_CONCURRENCY,
): Promise<InteractionPairOutcome[]> {
  if (pairs.length === 0) return [];

  const canonicalPairs: CanonicalInteractionPair[] = pairs.map((p) => ({
    drugANorm: p.drugANorm,
    drugBNorm: p.drugBNorm,
    drugADisplay: p.drugADisplay,
    drugBDisplay: p.drugBDisplay,
    drugAUsan: p.drugAUsan,
    drugBUsan: p.drugBUsan,
    drugASearchTerms: p.drugASearchTerms,
    drugBSearchTerms: p.drugBSearchTerms,
    pairKey: p.pairKey,
  }));

  const sourceBrandsByKey = new Map(
    pairs.map((p) => [
      p.pairKey,
      { a: [...p.drugASourceBrands], b: [...p.drugBSourceBrands] },
    ]),
  );

  const grounded = await resolveMissingPairsWithConcurrency(
    canonicalPairs,
    apiKey,
    groundingDeps,
    concurrency,
  );

  return sortInteractionResults(
    grounded.map((item) => {
      const brands = sourceBrandsByKey.get(item.pairKey);
      return {
        ...item,
        drugASourceBrands: brands?.a ?? [],
        drugBSourceBrands: brands?.b ?? [],
      };
    }),
  );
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

function sharesSameInputItem(
  entryA: ResolvedActiveIngredientEntry,
  entryB: ResolvedActiveIngredientEntry,
): boolean {
  for (const srcA of entryA.sourceItems) {
    for (const srcB of entryB.sourceItems) {
      if (srcA.inputIndex === srcB.inputIndex) {
        return true;
      }
    }
  }
  return false;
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
      // Bila teks manual belum dikenali kamus lokal/kombinasi, coba petakan ke katalog Supabase (merek/generik) atau RxNav NIH
      if (deps.resolveManualName && !isRecognizedLocalDrugName(item.name)) {
        const preliminary = splitAndNormalizeDrugName(item.name);
        if (preliminary.length <= 1) {
          try {
            const resolvedManual = await deps.resolveManualName(item.name);
            if (resolvedManual) {
              if (
                resolvedManual.dbIngredients &&
                resolvedManual.dbIngredients.length > 0
              ) {
                for (const ingRecord of resolvedManual.dbIngredients) {
                  const expanded = expandDbIngredientRecord(ingRecord);
                  for (const normIng of expanded) {
                    addNormalizedContribution(activeRegistry, normIng, {
                      inputIndex: idx,
                      label: resolvedManual.label,
                      sourceType: resolvedManual.sourceType,
                      productId: resolvedManual.productId,
                      ingredientId:
                        ingRecord.ingredientId ?? resolvedManual.ingredientId,
                    });
                    resolvedAny = true;
                  }
                }
              } else if (
                resolvedManual.normalizedIngredients &&
                resolvedManual.normalizedIngredients.length > 0
              ) {
                for (const normIng of resolvedManual.normalizedIngredients) {
                  addNormalizedContribution(activeRegistry, normIng, {
                    inputIndex: idx,
                    label: resolvedManual.label,
                    sourceType: resolvedManual.sourceType,
                    productId: resolvedManual.productId,
                    ingredientId: resolvedManual.ingredientId,
                  });
                  resolvedAny = true;
                }
              }
            }
          } catch {
            // Aman fallback ke normalisasi teks lokal bila lookup eksternal gagal
          }
        }
      }

      if (!resolvedAny) {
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

  // Bangun seluruh pasangan unik lintas-obat (drug_a_norm < drug_b_norm).
  // JANGAN memasangkan 2 zat aktif yang berasal dari 1 produk kombinasi yang sama
  // (mis. Al(OH)3 + Mg(OH)2 dalam Antasida DOEN, Sulfamethoxazole + Trimethoprim dalam Cotrimoxazole,
  // atau Amoxicillin + Clavulanic Acid dalam Co-amoxiclav).
  const uniquePairsMap = new Map<string, CanonicalInteractionPair>();
  for (let i = 0; i < resolvedIngredients.length; i++) {
    for (let j = i + 1; j < resolvedIngredients.length; j++) {
      if (sharesSameInputItem(resolvedIngredients[i], resolvedIngredients[j])) {
        continue;
      }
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

  const isProgressive = input.batchMode === "progressive";
  let aiAccessUsed = false;
  let quota: DailyFeatureQuotaSnapshot | null = null;
  let missResults: GroundedInteractionResult[] = [];
  let pendingPairs: PendingInteractionPair[] = [];

  // Hemat Kuota: panggil resolveAiAccess HANYA jika ada minimal 1 pasangan cache miss (1x per request)
  if (missingPairs.length > 0) {
    const access = await deps.resolveAiAccess();
    aiAccessUsed = true;
    quota = access.quota;

    if (isProgressive) {
      pendingPairs = missingPairs.map((pair) => {
        const entryA = activeRegistry.get(pair.drugANorm);
        const entryB = activeRegistry.get(pair.drugBNorm);
        return {
          ...pair,
          drugASourceBrands: entryA ? [...entryA.sourceBrands] : [],
          drugBSourceBrands: entryB ? [...entryB.sourceBrands] : [],
        };
      });
    } else {
      missResults = await resolveMissingPairsWithConcurrency(
        missingPairs,
        access.apiKey,
        deps.groundingDeps,
        MAX_GROUNDING_CONCURRENCY,
      );
    }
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

  return {
    resolvedIngredients,
    unresolvedItems,
    duplications,
    interactions: sortedInteractions,
    stats: computeInteractionStats({
      totalInputItems: input.items.length,
      totalActiveIngredients: resolvedIngredients.length,
      totalPairsChecked: allPairs.length,
      duplicationCount: duplications.length,
      interactions: sortedInteractions,
      cacheHits: hitResults.length,
      cacheMisses: missingPairs.length,
    }),
    aiAccessUsed,
    quota,
    disclaimer: INTERACTION_CLINICAL_DISCLAIMER,
    ...(isProgressive
      ? {
          pendingPairs,
          continuationToken: null,
          batchSize: INTERACTION_PROGRESSIVE_BATCH_SIZE,
        }
      : {}),
  };
}

// ============================================================================
// Default Supabase-backed Engine Dependencies
// ============================================================================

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

const RXNAV_MANUAL_TIMEOUT_MS = 2_500;

function isConfidentManualCatalogMatch(
  query: string,
  candidateLabel: string,
  similarityScore: number,
): boolean {
  const metrics = evaluateClinicalMatch(query, candidateLabel);
  if (metrics.isExact || metrics.isWordExact) return true;
  if (metrics.isPrefix && query.length >= 4 && similarityScore >= 0.65) {
    return true;
  }
  return (
    query.length >= 5 &&
    metrics.bestEditDist <= 1 &&
    similarityScore >= 0.72
  );
}

/**
 * Fallback gratis RxNav NIH untuk menormalkan teks manual (typo / ejaan internasional /
 * merek global / obat kombinasi) menjadi zat aktif tunggal USAN resmi.
 */
export async function resolveManualNameViaRxNav(
  rawName: string,
  fetchImpl: typeof fetch = fetch,
): Promise<NormalizedDrugIngredient[] | null> {
  const cleaned = normalizeWhitespace(rawName);
  if (cleaned.length < 3) return null;

  try {
    const approxRes = await fetchImpl(
      `https://rxnav.nlm.nih.gov/REST/approximateTerm.json?term=${encodeURIComponent(cleaned)}&maxEntries=3`,
      { signal: AbortSignal.timeout(RXNAV_MANUAL_TIMEOUT_MS) },
    );
    if (!approxRes.ok) return null;

    const approxJson = (await approxRes.json()) as {
      approximateGroup?: {
        candidate?: Array<{ rxcui?: string; score?: string; name?: string }>;
      };
    };
    const top = approxJson.approximateGroup?.candidate?.find(
      (c) => c.rxcui && Number(c.score ?? 0) >= 60,
    );
    if (!top?.rxcui) return null;

    const relRes = await fetchImpl(
      `https://rxnav.nlm.nih.gov/REST/rxcui/${encodeURIComponent(top.rxcui)}/related.json?tty=IN`,
      { signal: AbortSignal.timeout(RXNAV_MANUAL_TIMEOUT_MS) },
    );
    if (!relRes.ok) return null;

    const relJson = (await relRes.json()) as {
      relatedGroup?: {
        conceptGroup?: Array<{
          tty?: string;
          conceptProperties?: Array<{ name?: string }>;
        }>;
      };
    };

    const inNames: string[] = [];
    for (const group of relJson.relatedGroup?.conceptGroup ?? []) {
      for (const prop of group.conceptProperties ?? []) {
        if (typeof prop.name === "string" && prop.name.trim()) {
          inNames.push(prop.name.trim());
        }
      }
    }

    if (inNames.length === 0) return null;

    const normalized: NormalizedDrugIngredient[] = [];
    const seen = new Set<string>();
    for (const name of inNames) {
      for (const item of splitAndNormalizeDrugName(name)) {
        if (!seen.has(item.norm)) {
          seen.add(item.norm);
          normalized.push(item);
        }
      }
    }

    return normalized.length > 0 ? normalized : null;
  } catch {
    return null;
  }
}

async function resolveManualNameFromCatalogOrRxNav(
  rawName: string,
  supabaseAdmin: SupabaseClient,
): Promise<ManualNameResolution | null> {
  const cleaned = normalizeWhitespace(rawName);
  if (cleaned.length < 2) return null;

  // 1. Cek katalog Supabase (generik & merek lokal) secara paralel
  const [genericSettled, brandSettled] = await Promise.allSettled([
    searchDrugs({ q: cleaned, mode: "generic", limit: 3 }, supabaseAdmin),
    searchDrugs({ q: cleaned, mode: "brand", limit: 3 }, supabaseAdmin),
  ]);

  if (
    genericSettled.status === "fulfilled" &&
    genericSettled.value.mode === "generic" &&
    genericSettled.value.items.length > 0
  ) {
    const top = genericSettled.value.items[0];
    if (
      isConfidentManualCatalogMatch(
        cleaned,
        top.matched_term || top.inn_name,
        top.similarity_score,
      )
    ) {
      return {
        sourceType: "generic",
        label: top.inn_name,
        ingredientId: top.id,
        dbIngredients: [
          {
            ingredientId: top.id,
            innName: top.inn_name,
            usanName: top.usan_name,
          },
        ],
      };
    }
  }

  if (
    brandSettled.status === "fulfilled" &&
    brandSettled.value.mode === "brand" &&
    brandSettled.value.items.length > 0
  ) {
    const topBrand = brandSettled.value.items.find(
      (item) =>
        item.ingredients.length > 0 &&
        isConfidentManualCatalogMatch(
          cleaned,
          item.brand_name,
          item.similarity_score,
        ),
    );
    if (topBrand) {
      return {
        sourceType: "brand",
        label: topBrand.brand_name,
        productId: topBrand.id,
        dbIngredients: topBrand.ingredients.map((ing) => ({
          ingredientId: ing.id,
          innName: ing.inn_name,
          usanName: ing.usan_name,
        })),
      };
    }
  }

  // 2. Fallback gratis RxNav NIH untuk obat/ejaan/kombinasi internasional
  const rxNavIngredients = await resolveManualNameViaRxNav(cleaned);
  if (rxNavIngredients && rxNavIngredients.length > 0) {
    return {
      sourceType: "text",
      label: cleaned,
      normalizedIngredients: rxNavIngredients,
    };
  }

  return null;
}

export function createDefaultInteractionEngineDeps(
  supabaseAdmin: SupabaseClient,
  options: {
    resolveAiAccess: () => Promise<ResolvedAiAccessForInteraction>;
  },
): InteractionEngineDeps {
  return {
    resolveManualName: (rawName) =>
      resolveManualNameFromCatalogOrRxNav(rawName, supabaseAdmin),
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

      const requestedPairKeys = new Set(pairs.map((p) => p.pairKey));
      const uniqueA = Array.from(new Set(pairs.map((p) => p.drugANorm)));
      const uniqueB = Array.from(new Set(pairs.map((p) => p.drugBNorm)));
      const CHUNK_SIZE = 30;
      const rows: CachedDrugInteractionRow[] = [];

      for (let aIdx = 0; aIdx < uniqueA.length; aIdx += CHUNK_SIZE) {
        const sliceA = uniqueA.slice(aIdx, aIdx + CHUNK_SIZE);
        for (let bIdx = 0; bIdx < uniqueB.length; bIdx += CHUNK_SIZE) {
          const sliceB = uniqueB.slice(bIdx, bIdx + CHUNK_SIZE);
          const { data, error } = await supabaseAdmin
            .from("drug_interactions")
            .select(INTERACTION_CACHE_COLUMNS)
            .in("drug_a_norm", sliceA)
            .in("drug_b_norm", sliceB);

          if (error) {
            throw new Error(
              `Gagal membaca cache interaksi (drug_interactions): ${error.message}`,
            );
          }

          for (const raw of (data ?? []) as unknown as Array<
            Record<string, unknown>
          >) {
            const normalized = normalizeCachedInteractionRow(raw);
            if (
              requestedPairKeys.has(
                `${normalized.drug_a_norm}::${normalized.drug_b_norm}`,
              )
            ) {
              rows.push(normalized);
            }
          }
        }
      }

      return rows;
    },

    resolveAiAccess: options.resolveAiAccess,
    groundingDeps: createDefaultInteractionLazyCacheDeps(supabaseAdmin),
    now: () => Date.now(),
  };
}
