import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import {
  parseFdaPregnancyDetails,
  type FdaPregnancyFormat,
  type FdaPregnancyLetter,
} from "@/components/clinical/clinical-helpers";
import {
  normalizeWhitespace,
  type DrugProductSourceType,
} from "@/lib/drugs/normalize";

export const drugSearchParamsSchema = z.object({
  q: z
    .string()
    .transform((val) => normalizeWhitespace(val))
    .pipe(
      z
        .string()
        .min(2, "Kata kunci pencarian minimal 2 karakter.")
        .max(120, "Kata kunci pencarian maksimal 120 karakter."),
    ),
  mode: z.enum(["brand", "generic"]).default("brand"),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export type DrugSearchParams = z.infer<typeof drugSearchParamsSchema>;

export interface BrandSearchIngredientSummary {
  id: string;
  slug: string;
  inn_name: string;
  usan_name: string | null;
  strength_value: number | null;
  strength_unit: string | null;
  pregnancy_category: string | null;
  fda_pregnancy_format?: FdaPregnancyFormat | null;
  fda_pregnancy_category?: FdaPregnancyLetter | null;
  has_clinical_profile: boolean;
}

export interface BrandSearchItem {
  id: string;
  slug: string;
  source_type: DrugProductSourceType;
  brand_name: string;
  is_generic_branded: boolean;
  manufacturer: string | null;
  dosage_form: string | null;
  packaging: string | null;
  nie_bpom: string | null;
  registration_status: string;
  similarity_score: number;
  ingredients: BrandSearchIngredientSummary[];
}

export interface GenericSearchItem {
  id: string;
  slug: string;
  inn_name: string;
  usan_name: string | null;
  rxcui: string | null;
  atc_code: string | null;
  drug_class: string | null;
  pregnancy_profile: Record<string, unknown> | null;
  lactation_profile: Record<string, unknown> | null;
  clinical_synced_at: string | null;
  needs_review: boolean;
  matched_term: string;
  matched_via: "inn_name" | "usan_name" | "synonym";
  similarity_score: number;
  synonyms: string[];
}

export interface DrugSearchMeta {
  searchEngine: "pg_trgm_rpc" | "ilike_fallback";
}

export type DrugSearchResult =
  | {
      mode: "brand";
      query: string;
      items: BrandSearchItem[];
      total: number;
      canDiscover: boolean;
      meta: DrugSearchMeta;
    }
  | {
      mode: "generic";
      query: string;
      items: GenericSearchItem[];
      total: number;
      canDiscover: boolean;
      meta: DrugSearchMeta;
    };

export function parseDrugSearchParams(searchParams: URLSearchParams) {
  return drugSearchParamsSchema.safeParse({
    q: searchParams.get("q") ?? "",
    mode: searchParams.get("mode") ?? undefined,
    limit: searchParams.get("limit") ?? undefined,
  });
}

// ============================================================================
// Precision Fuzzy Matching & Dominant-Match Pruning (Defense-in-Depth)
// Mencegah noise akhiran pendek seperti "-mol" / "-tamol" / "-racetam"
// sambil mempertahankan typo wajar 1-2 huruf (Actfed, Adna, Mounjro, paracetmol).
// ============================================================================

export function computeLevenshteinDistance(aRaw: string, bRaw: string): number {
  const a = aRaw.toLowerCase();
  const b = bRaw.toLowerCase();
  const lenA = a.length;
  const lenB = b.length;

  if (a === b) return 0;
  if (lenA === 0) return lenB;
  if (lenB === 0) return lenA;
  if (Math.abs(lenA - lenB) > 8 || lenA > 80 || lenB > 80) {
    return Math.max(lenA, lenB);
  }

  let prev = Array.from({ length: lenB + 1 }, (_, j) => j);
  let curr = new Array<number>(lenB + 1);

  for (let i = 1; i <= lenA; i++) {
    curr[0] = i;
    const chA = a.charCodeAt(i - 1);
    for (let j = 1; j <= lenB; j++) {
      const cost = chA === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    const swap = prev;
    prev = curr;
    curr = swap;
  }

  return prev[lenB];
}

export interface ClinicalMatchMetrics {
  isExact: boolean;
  isWordExact: boolean;
  isPrefix: boolean;
  bestEditDist: number;
  matchedSpanLen: number;
}

export function evaluateClinicalMatch(
  query: string,
  target: string,
): ClinicalMatchMetrics {
  const q = normalizeWhitespace(query).toLowerCase();
  const t = normalizeWhitespace(target).toLowerCase();
  const qCompact = q.replace(/[^a-z0-9]+/g, "");
  const tCompact = t.replace(/[^a-z0-9]+/g, "");
  const hasSpace = q.includes(" ");

  const isExact =
    t === q || (!hasSpace && qCompact.length >= 2 && tCompact === qCompact);
  let isWordExact = false;
  let isPrefix = t.startsWith(q);
  let bestEditDist = computeLevenshteinDistance(q, t);
  let matchedSpanLen = Math.max(q.length, t.length);

  if (!hasSpace) {
    if (tCompact !== t && qCompact.length >= 4) {
      const compactDist = computeLevenshteinDistance(qCompact, tCompact);
      if (compactDist < bestEditDist) {
        bestEditDist = compactDist;
        matchedSpanLen = Math.max(qCompact.length, tCompact.length);
      }
    }

    const tokens = t.split(/[^a-z0-9]+/).filter((tok) => tok.length >= 2);
    for (const tok of tokens) {
      if (tok === q) {
        isWordExact = true;
        bestEditDist = 0;
        matchedSpanLen = q.length;
      }
      if (tok.startsWith(q)) {
        isPrefix = true;
      }
      if (tok.length >= 3) {
        const dist = computeLevenshteinDistance(q, tok);
        if (dist < bestEditDist) {
          bestEditDist = dist;
          matchedSpanLen = Math.max(q.length, tok.length);
        }
      }
    }
  } else {
    const qWords = q.split(/\s+/).filter(Boolean);
    const tWords = t
      .replace(/[^a-z0-9]+/g, " ")
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    const wordCount = qWords.length;

    if (wordCount > 0 && tWords.length >= wordCount) {
      for (let i = 0; i <= tWords.length - wordCount; i++) {
        const windowStr = tWords.slice(i, i + wordCount).join(" ");
        if (windowStr === q) {
          isWordExact = true;
          bestEditDist = 0;
          matchedSpanLen = q.length;
        }
        if (windowStr.startsWith(q)) {
          isPrefix = true;
        }
        const dist = computeLevenshteinDistance(q, windowStr);
        if (dist < bestEditDist) {
          bestEditDist = dist;
          matchedSpanLen = Math.max(q.length, windowStr.length);
        }
      }
    }
  }

  return {
    isExact,
    isWordExact,
    isPrefix,
    bestEditDist,
    matchedSpanLen,
  };
}

export function isEligibleClinicalMatch(
  queryLen: number,
  metrics: ClinicalMatchMetrics,
  similarityScore: number,
): boolean {
  if (metrics.isExact || metrics.isWordExact || metrics.isPrefix) {
    return true;
  }

  if (queryLen < 4) {
    return false;
  }

  if (queryLen <= 6) {
    return (
      metrics.bestEditDist <= 1 &&
      Math.abs(metrics.matchedSpanLen - queryLen) <= 1 &&
      similarityScore >= 0.35
    );
  }

  return (
    metrics.bestEditDist <= 2 &&
    Math.abs(metrics.matchedSpanLen - queryLen) <= 2 &&
    metrics.matchedSpanLen > 0 &&
    metrics.bestEditDist / metrics.matchedSpanLen <= 0.28 &&
    similarityScore >= 0.35
  );
}

function compareMatchPriority(
  a: { metrics: ClinicalMatchMetrics; sim: number; label: string },
  b: { metrics: ClinicalMatchMetrics; sim: number; label: string },
): number {
  if (a.metrics.isExact !== b.metrics.isExact) return a.metrics.isExact ? -1 : 1;
  if (a.metrics.isWordExact !== b.metrics.isWordExact) {
    return a.metrics.isWordExact ? -1 : 1;
  }
  if (a.metrics.isPrefix !== b.metrics.isPrefix) {
    return a.metrics.isPrefix ? -1 : 1;
  }
  if (a.metrics.bestEditDist !== b.metrics.bestEditDist) {
    return a.metrics.bestEditDist - b.metrics.bestEditDist;
  }
  if (b.sim !== a.sim) return b.sim - a.sim;
  return a.label.localeCompare(b.label, "id");
}

export function filterAndPruneBrandResults(
  query: string,
  items: BrandSearchItem[],
): BrandSearchItem[] {
  const qNorm = normalizeWhitespace(query).toLowerCase();
  const qLen = qNorm.length;

  const evaluated = items
    .map((item) => ({
      item,
      metrics: evaluateClinicalMatch(qNorm, item.brand_name),
      sim: item.similarity_score,
      label: item.brand_name,
    }))
    .filter((entry) => isEligibleClinicalMatch(qLen, entry.metrics, entry.sim));

  if (evaluated.length === 0) return [];

  const hasDirectMatch = evaluated.some(
    (e) => e.metrics.isExact || e.metrics.isWordExact || e.metrics.isPrefix,
  );
  const minEditDist = Math.min(...evaluated.map((e) => e.metrics.bestEditDist));
  const topSim = Math.max(...evaluated.map((e) => e.sim));

  const pruned = evaluated.filter((entry) => {
    if (hasDirectMatch) {
      return (
        entry.metrics.isExact ||
        entry.metrics.isWordExact ||
        entry.metrics.isPrefix
      );
    }
    if (minEditDist <= 1 || (minEditDist <= 2 && topSim >= 0.6)) {
      return (
        entry.metrics.bestEditDist <= Math.min(2, minEditDist + 1) &&
        entry.sim >= Math.max(0.35, topSim - 0.15)
      );
    }
    return true;
  });

  pruned.sort(compareMatchPriority);
  return pruned.map((entry) => entry.item);
}

function getBestGenericMetrics(
  qNorm: string,
  item: GenericSearchItem,
): { metrics: ClinicalMatchMetrics; matchedLower: string } {
  const candidates = [
    item.matched_term,
    item.inn_name,
    ...(item.usan_name ? [item.usan_name] : []),
    ...item.synonyms,
  ].filter((val): val is string => typeof val === "string" && val.trim().length > 0);

  let bestMetrics = evaluateClinicalMatch(qNorm, item.matched_term || item.inn_name);
  let bestMatchedLower = normalizeWhitespace(
    item.matched_term || item.inn_name,
  ).toLowerCase();

  for (const term of candidates) {
    const m = evaluateClinicalMatch(qNorm, term);
    const cmp = compareMatchPriority(
      { metrics: m, sim: item.similarity_score, label: term },
      { metrics: bestMetrics, sim: item.similarity_score, label: bestMatchedLower },
    );
    if (cmp < 0) {
      bestMetrics = m;
      bestMatchedLower = normalizeWhitespace(term).toLowerCase();
    }
  }

  return { metrics: bestMetrics, matchedLower: bestMatchedLower };
}

export function filterAndPruneGenericResults(
  query: string,
  items: GenericSearchItem[],
): GenericSearchItem[] {
  const qNorm = normalizeWhitespace(query).toLowerCase();
  const qLen = qNorm.length;

  const evaluated = items
    .map((item) => {
      const { metrics, matchedLower } = getBestGenericMetrics(qNorm, item);
      return {
        item,
        metrics,
        matchedLower,
        sim: item.similarity_score,
        label: item.inn_name,
      };
    })
    .filter((entry) => isEligibleClinicalMatch(qLen, entry.metrics, entry.sim));

  if (evaluated.length === 0) return [];

  const hasExact = evaluated.some((e) => e.metrics.isExact);
  const hasDirectMatch = evaluated.some(
    (e) => e.metrics.isExact || e.metrics.isWordExact || e.metrics.isPrefix,
  );
  const minEditDist = Math.min(...evaluated.map((e) => e.metrics.bestEditDist));
  const topSim = Math.max(...evaluated.map((e) => e.sim));

  const pruned = evaluated.filter((entry) => {
    if (hasExact) {
      return (
        entry.metrics.isExact ||
        entry.matchedLower.startsWith(`${qNorm} `) ||
        entry.matchedLower.startsWith(`${qNorm}-`)
      );
    }
    if (hasDirectMatch) {
      return (
        entry.metrics.isExact ||
        entry.metrics.isWordExact ||
        entry.metrics.isPrefix
      );
    }
    if (minEditDist <= 1 || (minEditDist <= 2 && topSim >= 0.6)) {
      return (
        entry.metrics.bestEditDist <= Math.min(2, minEditDist + 1) &&
        entry.sim >= Math.max(0.35, topSim - 0.15)
      );
    }
    return true;
  });

  pruned.sort(compareMatchPriority);
  return pruned.map((entry) => entry.item);
}

function isMissingRpcError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return (
    error.code === "PGRST202" ||
    error.code === "42883" ||
    Boolean(error.message?.includes("Could not find the function"))
  );
}

function escapeIlikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

interface FallbackProductRow {
  id: string;
  slug: string;
  source_type: DrugProductSourceType;
  brand_name: string;
  is_generic_branded: boolean;
  manufacturer: string | null;
  dosage_form: string | null;
  packaging: string | null;
  nie_bpom: string | null;
  registration_status: string;
  product_ingredients: Array<{
    strength_value: number | null;
    strength_unit: string | null;
    active_ingredients:
      | {
          id: string;
          slug: string;
          inn_name: string;
          usan_name: string | null;
          pregnancy_profile: Record<string, unknown> | null;
          clinical_synced_at: string | null;
          indications: string | null;
        }
      | Array<{
          id: string;
          slug: string;
          inn_name: string;
          usan_name: string | null;
          pregnancy_profile: Record<string, unknown> | null;
          clinical_synced_at: string | null;
          indications: string | null;
        }>
      | null;
  }> | null;
}

async function fallbackSearchBrand(
  q: string,
  limit: number,
  supabase: SupabaseClient,
): Promise<BrandSearchItem[]> {
  const pattern = `%${escapeIlikePattern(q)}%`;
  const { data, error } = await supabase
    .from("drug_products")
    .select(
      `
      id,
      slug,
      source_type,
      brand_name,
      is_generic_branded,
      manufacturer,
      dosage_form,
      packaging,
      nie_bpom,
      registration_status,
      product_ingredients (
        strength_value,
        strength_unit,
        active_ingredients (
          id,
          slug,
          inn_name,
          usan_name,
          pregnancy_profile,
          clinical_synced_at,
          indications
        )
      )
    `,
    )
    .ilike("brand_name", pattern)
    .order("brand_name", { ascending: true })
    .limit(limit);

  if (error) {
    throw new Error(`Gagal melakukan pencarian merek fallback: ${error.message}`);
  }

  const rows = (data ?? []) as unknown as FallbackProductRow[];
  const qLower = q.toLowerCase();

  return rows.map((row) => {
    const ingredients: BrandSearchIngredientSummary[] = [];
    for (const link of row.product_ingredients ?? []) {
      const ing = Array.isArray(link.active_ingredients)
        ? link.active_ingredients[0]
        : link.active_ingredients;
      if (!ing) continue;
      const isTgaProfile =
        ing.pregnancy_profile &&
        typeof ing.pregnancy_profile.source === "string" &&
        ing.pregnancy_profile.source.toLowerCase().includes("tga");
      const category =
        isTgaProfile &&
        typeof ing.pregnancy_profile?.category === "string" &&
        ing.pregnancy_profile.category.trim().length > 0
          ? ing.pregnancy_profile.category.trim()
          : null;
      const fdaDetails = parseFdaPregnancyDetails(ing.pregnancy_profile);
      ingredients.push({
        id: ing.id,
        slug: ing.slug,
        inn_name: ing.inn_name,
        usan_name: ing.usan_name,
        strength_value: link.strength_value,
        strength_unit: link.strength_unit,
        pregnancy_category: category,
        fda_pregnancy_format: fdaDetails.isSynced ? fdaDetails.format : null,
        fda_pregnancy_category: fdaDetails.isSynced ? fdaDetails.category : null,
        has_clinical_profile: Boolean(ing.clinical_synced_at || ing.indications),
      });
    }

    const brandLower = row.brand_name.toLowerCase();
    const score =
      brandLower === qLower ? 1 : brandLower.startsWith(qLower) ? 0.85 : 0.6;

    return {
      id: row.id,
      slug: row.slug,
      source_type: row.source_type,
      brand_name: row.brand_name,
      is_generic_branded: row.is_generic_branded,
      manufacturer: row.manufacturer,
      dosage_form: row.dosage_form,
      packaging: row.packaging,
      nie_bpom: row.nie_bpom,
      registration_status: row.registration_status,
      similarity_score: score,
      ingredients,
    };
  });
}

interface FallbackIngredientRow {
  id: string;
  slug: string;
  inn_name: string;
  usan_name: string | null;
  rxcui: string | null;
  atc_code: string | null;
  drug_class: string | null;
  pregnancy_profile: Record<string, unknown> | null;
  lactation_profile: Record<string, unknown> | null;
  clinical_synced_at: string | null;
  needs_review: boolean;
  ingredient_synonyms?: Array<{ synonym_term: string }> | null;
}

async function fallbackSearchGeneric(
  q: string,
  limit: number,
  supabase: SupabaseClient,
): Promise<GenericSearchItem[]> {
  const pattern = `%${escapeIlikePattern(q)}%`;
  const qLower = q.toLowerCase();

  const [directRes, synonymRes] = await Promise.all([
    supabase
      .from("active_ingredients")
      .select(
        `
        id, slug, inn_name, usan_name, rxcui, atc_code, drug_class,
        pregnancy_profile, lactation_profile, clinical_synced_at, needs_review,
        ingredient_synonyms ( synonym_term )
      `,
      )
      .or(`inn_name.ilike.${pattern},usan_name.ilike.${pattern}`)
      .limit(limit),
    supabase
      .from("ingredient_synonyms")
      .select(
        `
        synonym_term,
        active_ingredients (
          id, slug, inn_name, usan_name, rxcui, atc_code, drug_class,
          pregnancy_profile, lactation_profile, clinical_synced_at, needs_review,
          ingredient_synonyms ( synonym_term )
        )
      `,
      )
      .ilike("synonym_term", pattern)
      .limit(limit),
  ]);

  if (directRes.error) {
    throw new Error(`Gagal melakukan pencarian generik fallback: ${directRes.error.message}`);
  }
  if (synonymRes.error) {
    throw new Error(`Gagal melakukan pencarian sinonim fallback: ${synonymRes.error.message}`);
  }

  const byId = new Map<string, GenericSearchItem>();

  const toScore = (term: string): number => {
    const lower = term.toLowerCase();
    if (lower === qLower) return 1;
    if (lower.startsWith(qLower)) return 0.85;
    return 0.6;
  };

  for (const row of (directRes.data ?? []) as unknown as FallbackIngredientRow[]) {
    const innMatches = row.inn_name.toLowerCase().includes(qLower);
    const matchedVia = innMatches ? "inn_name" : "usan_name";
    const matchedTerm = innMatches ? row.inn_name : row.usan_name ?? row.inn_name;
    const score = toScore(matchedTerm);

    byId.set(row.id, {
      id: row.id,
      slug: row.slug,
      inn_name: row.inn_name,
      usan_name: row.usan_name,
      rxcui: row.rxcui,
      atc_code: row.atc_code,
      drug_class: row.drug_class,
      pregnancy_profile: row.pregnancy_profile,
      lactation_profile: row.lactation_profile,
      clinical_synced_at: row.clinical_synced_at,
      needs_review: row.needs_review,
      matched_term: matchedTerm,
      matched_via: matchedVia,
      similarity_score: score,
      synonyms: (row.ingredient_synonyms ?? []).map((s) => s.synonym_term),
    });
  }

  for (const entry of (synonymRes.data ?? []) as unknown as Array<{
    synonym_term: string;
    active_ingredients: FallbackIngredientRow | FallbackIngredientRow[] | null;
  }>) {
    const ing = Array.isArray(entry.active_ingredients)
      ? entry.active_ingredients[0]
      : entry.active_ingredients;
    if (!ing) continue;

    const score = toScore(entry.synonym_term);
    const existing = byId.get(ing.id);
    if (!existing || score > existing.similarity_score) {
      byId.set(ing.id, {
        id: ing.id,
        slug: ing.slug,
        inn_name: ing.inn_name,
        usan_name: ing.usan_name,
        rxcui: ing.rxcui,
        atc_code: ing.atc_code,
        drug_class: ing.drug_class,
        pregnancy_profile: ing.pregnancy_profile,
        lactation_profile: ing.lactation_profile,
        clinical_synced_at: ing.clinical_synced_at,
        needs_review: ing.needs_review,
        matched_term: entry.synonym_term,
        matched_via: "synonym",
        similarity_score: score,
        synonyms: (ing.ingredient_synonyms ?? []).map((s) => s.synonym_term),
      });
    }
  }

  return Array.from(byId.values())
    .sort((a, b) => b.similarity_score - a.similarity_score || a.inn_name.localeCompare(b.inn_name))
    .slice(0, limit);
}

async function hydrateBrandFdaPregnancy(
  items: BrandSearchItem[],
  supabase: SupabaseClient,
): Promise<BrandSearchItem[]> {
  if (items.length === 0 || typeof supabase.from !== "function") {
    return items;
  }

  const ingredientIds = Array.from(
    new Set(
      items.flatMap((item) =>
        item.ingredients
          .filter(
            (ing) =>
              ing.has_clinical_profile && ing.fda_pregnancy_format === undefined,
          )
          .map((ing) => ing.id),
      ),
    ),
  );

  if (ingredientIds.length === 0) {
    return items;
  }

  const { data, error } = await supabase
    .from("active_ingredients")
    .select("id, pregnancy_profile")
    .in("id", ingredientIds);

  if (error || !Array.isArray(data)) {
    return items;
  }

  const byId = new Map<
    string,
    { format: FdaPregnancyFormat | null; category: FdaPregnancyLetter | null }
  >();

  for (const row of data as Array<{
    id: string;
    pregnancy_profile: Record<string, unknown> | null;
  }>) {
    const fda = parseFdaPregnancyDetails(row.pregnancy_profile);
    byId.set(row.id, {
      format: fda.isSynced ? fda.format : null,
      category: fda.isSynced ? fda.category : null,
    });
  }

  return items.map((item) => ({
    ...item,
    ingredients: item.ingredients.map((ing) => {
      const hydrated = byId.get(ing.id);
      if (!hydrated) return ing;
      return {
        ...ing,
        fda_pregnancy_format: hydrated.format,
        fda_pregnancy_category: hydrated.category,
      };
    }),
  }));
}

export async function searchDrugs(
  params: DrugSearchParams,
  supabase: SupabaseClient,
): Promise<DrugSearchResult> {
  if (params.mode === "brand") {
    const { data, error } = await supabase.rpc("search_drugs_by_brand", {
      p_query: params.q,
      p_limit: params.limit,
    });

    if (error) {
      if (isMissingRpcError(error)) {
        console.warn(
          "[drug-search] RPC search_drugs_by_brand belum tersedia di database. Jalankan supabase/migrations/002_drug_search_and_moderation.sql untuk mengaktifkan fuzzy pg_trgm penuh.",
        );
        const rawItems = await fallbackSearchBrand(params.q, params.limit, supabase);
        const items = filterAndPruneBrandResults(params.q, rawItems);
        return {
          mode: "brand",
          query: params.q,
          items,
          total: items.length,
          canDiscover: items.length === 0,
          meta: { searchEngine: "ilike_fallback" },
        };
      }
      throw new Error(`Pencarian merek gagal: ${error.message}`);
    }

    const rawItems = ((data ?? []) as BrandSearchItem[]).map((item) => ({
      ...item,
      ingredients: Array.isArray(item.ingredients) ? item.ingredients : [],
    }));
    const prunedItems = filterAndPruneBrandResults(params.q, rawItems);
    const items = await hydrateBrandFdaPregnancy(prunedItems, supabase);

    return {
      mode: "brand",
      query: params.q,
      items,
      total: items.length,
      canDiscover: items.length === 0,
      meta: { searchEngine: "pg_trgm_rpc" },
    };
  }

  const { data, error } = await supabase.rpc("search_drugs_by_generic", {
    p_query: params.q,
    p_limit: params.limit,
  });

  if (error) {
    if (isMissingRpcError(error)) {
      console.warn(
        "[drug-search] RPC search_drugs_by_generic belum tersedia di database. Jalankan supabase/migrations/002_drug_search_and_moderation.sql untuk mengaktifkan fuzzy pg_trgm penuh.",
      );
      const rawItems = await fallbackSearchGeneric(params.q, params.limit, supabase);
      const items = filterAndPruneGenericResults(params.q, rawItems);
      return {
        mode: "generic",
        query: params.q,
        items,
        total: items.length,
        canDiscover: items.length === 0,
        meta: { searchEngine: "ilike_fallback" },
      };
    }
    throw new Error(`Pencarian generik gagal: ${error.message}`);
  }

  const rawItems = ((data ?? []) as GenericSearchItem[]).map((item) => ({
    ...item,
    synonyms: Array.isArray(item.synonyms) ? item.synonyms : [],
  }));
  const items = filterAndPruneGenericResults(params.q, rawItems);

  return {
    mode: "generic",
    query: params.q,
    items,
    total: items.length,
    canDiscover: items.length === 0,
    meta: { searchEngine: "pg_trgm_rpc" },
  };
}
