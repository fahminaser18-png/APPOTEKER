import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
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
      const category =
        ing.pregnancy_profile && typeof ing.pregnancy_profile.category === "string"
          ? ing.pregnancy_profile.category
          : null;
      ingredients.push({
        id: ing.id,
        slug: ing.slug,
        inn_name: ing.inn_name,
        usan_name: ing.usan_name,
        strength_value: link.strength_value,
        strength_unit: link.strength_unit,
        pregnancy_category: category,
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
        const items = await fallbackSearchBrand(params.q, params.limit, supabase);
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

    const items = ((data ?? []) as BrandSearchItem[]).map((item) => ({
      ...item,
      ingredients: Array.isArray(item.ingredients) ? item.ingredients : [],
    }));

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
      const items = await fallbackSearchGeneric(params.q, params.limit, supabase);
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

  const items = ((data ?? []) as GenericSearchItem[]).map((item) => ({
    ...item,
    synonyms: Array.isArray(item.synonyms) ? item.synonyms : [],
  }));

  return {
    mode: "generic",
    query: params.q,
    items,
    total: items.length,
    canDiscover: items.length === 0,
    meta: { searchEngine: "pg_trgm_rpc" },
  };
}
