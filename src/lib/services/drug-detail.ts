import type { SupabaseClient } from "@supabase/supabase-js";
import { formatStrength } from "@/components/clinical/clinical-helpers";
import {
  normalizeSectionCitationsMap,
  parseStructuredDosingProfile,
} from "@/lib/clinical/monograph-dosing";
import {
  buildRouteSeparatedSlug,
  compareRouteGroupPriority,
  getRouteLabelId,
  isSpecificRouteGroup,
  mapIndonesianDosageFormToRouteGroup,
  normalizeBaseIngredientName,
  normalizeRouteGroup,
  parseRouteFromSlug,
  type DiscoveredOpenFdaRouteOption,
  type RouteGroup,
} from "@/lib/clinical/route-taxonomy";
import {
  normalizeWhitespace,
  slugify,
  type DrugProductSourceOrigin,
  type DrugProductSourceType,
  type SourceCitation,
} from "@/lib/drugs/normalize";
import type {
  ActiveIngredientRecord,
  DrugProductRecord,
} from "@/lib/services/drug-lazy-cache";

export interface BrandDetailIngredient {
  strength_value: number | null;
  strength_unit: string | null;
  ingredient: ActiveIngredientRecord;
}

export interface BrandDetailData {
  product: DrugProductRecord;
  ingredients: BrandDetailIngredient[];
  inferredRouteGroup: RouteGroup;
  inferredRouteLabelId: string;
}

export interface AggregatedDosagePresentation {
  dosageForm: string;
  strengths: string[];
  productCount: number;
}

export interface SiblingRouteLink {
  routeGroup: RouteGroup;
  routeLabelId: string;
  slug: string;
  isCachedInDb: boolean;
  hasClinicalProfile: boolean;
}

export interface GenericDetailData {
  ingredient: ActiveIngredientRecord;
  synonyms: string[];
  presentations: AggregatedDosagePresentation[];
  siblingRoutes: SiblingRouteLink[];
}

export interface GenericDetailOptions {
  discoverRoutes?: (
    usanOrGenericName: string,
  ) => Promise<DiscoveredOpenFdaRouteOption[]>;
}

export interface RawPresentationRow {
  strength_value: number | null;
  strength_unit: string | null;
  dosage_form: string | null;
}

const DEFAULT_DOSAGE_FORM_LABEL = "Sediaan Umum";

const INGREDIENT_DETAIL_COLUMNS =
  "id, slug, base_name_norm, route_group, route_label_id, inn_name, usan_name, rxcui, atc_code, drug_class, indications, adult_dosing, pediatric_dosing, renal_hepatic_adjustment, adverse_effects, pregnancy_profile, lactation_profile, raw_openfda_interactions, source_citations, dosing_profile, section_citations, monograph_schema_version, needs_review, clinical_synced_at";

export function normalizeSourceCitations(raw: unknown): SourceCitation[] {
  if (!Array.isArray(raw)) return [];
  const results: SourceCitation[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    if (typeof record.source !== "string" || record.source.trim().length === 0) {
      continue;
    }
    results.push({
      source: record.source.trim(),
      url: typeof record.url === "string" ? record.url.trim() : undefined,
      note: typeof record.note === "string" ? record.note.trim() : undefined,
    });
  }
  return results;
}

function normalizeIngredientRow(raw: Record<string, unknown>): ActiveIngredientRecord {
  const innName = String(raw.inn_name);
  const routeGroup = normalizeRouteGroup(raw.route_group);
  const baseNameNorm =
    typeof raw.base_name_norm === "string" && raw.base_name_norm.trim().length > 0
      ? raw.base_name_norm.trim().toLowerCase()
      : normalizeBaseIngredientName(innName);
  const routeLabelId =
    typeof raw.route_label_id === "string" && raw.route_label_id.trim().length > 0
      ? raw.route_label_id.trim()
      : getRouteLabelId(routeGroup);
  const monographSchemaVersion =
    typeof raw.monograph_schema_version === "number" &&
    Number.isFinite(raw.monograph_schema_version) &&
    raw.monograph_schema_version >= 1
      ? Math.floor(raw.monograph_schema_version)
      : 1;

  return {
    id: String(raw.id),
    slug: String(raw.slug),
    base_name_norm: baseNameNorm,
    route_group: routeGroup,
    route_label_id: routeLabelId,
    inn_name: innName,
    usan_name: typeof raw.usan_name === "string" ? raw.usan_name : null,
    rxcui: typeof raw.rxcui === "string" ? raw.rxcui : null,
    atc_code: typeof raw.atc_code === "string" ? raw.atc_code : null,
    drug_class: typeof raw.drug_class === "string" ? raw.drug_class : null,
    indications: typeof raw.indications === "string" ? raw.indications : null,
    adult_dosing: typeof raw.adult_dosing === "string" ? raw.adult_dosing : null,
    pediatric_dosing:
      typeof raw.pediatric_dosing === "string" ? raw.pediatric_dosing : null,
    renal_hepatic_adjustment:
      typeof raw.renal_hepatic_adjustment === "string"
        ? raw.renal_hepatic_adjustment
        : null,
    adverse_effects:
      raw.adverse_effects && typeof raw.adverse_effects === "object"
        ? (raw.adverse_effects as Record<string, unknown>)
        : null,
    pregnancy_profile:
      raw.pregnancy_profile && typeof raw.pregnancy_profile === "object"
        ? (raw.pregnancy_profile as Record<string, unknown>)
        : null,
    lactation_profile:
      raw.lactation_profile && typeof raw.lactation_profile === "object"
        ? (raw.lactation_profile as Record<string, unknown>)
        : null,
    raw_openfda_interactions:
      typeof raw.raw_openfda_interactions === "string"
        ? raw.raw_openfda_interactions
        : null,
    source_citations: normalizeSourceCitations(raw.source_citations),
    dosing_profile: parseStructuredDosingProfile(raw.dosing_profile),
    section_citations: normalizeSectionCitationsMap(raw.section_citations),
    monograph_schema_version: monographSchemaVersion,
    needs_review: Boolean(raw.needs_review),
    clinical_synced_at:
      typeof raw.clinical_synced_at === "string" ? raw.clinical_synced_at : null,
  };
}

function parseLeadingNumber(text: string): number | null {
  const match = text.match(/^(\d+(?:[.,]\d+)?)/);
  if (!match) return null;
  const parsed = Number(match[1].replace(",", "."));
  return Number.isFinite(parsed) ? parsed : null;
}

function compareStrengthLabels(a: string, b: string): number {
  const numA = parseLeadingNumber(a);
  const numB = parseLeadingNumber(b);
  if (numA !== null && numB !== null && numA !== numB) {
    return numA - numB;
  }
  if (numA !== null && numB === null) return -1;
  if (numA === null && numB !== null) return 1;
  return a.localeCompare(b, "id");
}

function toNumericOrNull(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * Mengagregasi bentuk sediaan & kekuatan lazim dari drug_products untuk halaman
 * Mode Generik secara deterministik TANPA menyertakan nama pabrik maupun merek.
 */
export function aggregateDosagePresentations(
  rows: RawPresentationRow[],
): AggregatedDosagePresentation[] {
  const groups = new Map<
    string,
    {
      dosageForm: string;
      strengthMap: Map<string, string>;
      productCount: number;
    }
  >();

  for (const row of rows) {
    const cleanForm = row.dosage_form
      ? normalizeWhitespace(row.dosage_form)
      : "";
    const displayForm = cleanForm || DEFAULT_DOSAGE_FORM_LABEL;
    const formKey = displayForm.toLowerCase();

    let group = groups.get(formKey);
    if (!group) {
      group = {
        dosageForm: displayForm,
        strengthMap: new Map<string, string>(),
        productCount: 0,
      };
      groups.set(formKey, group);
    }

    group.productCount += 1;

    const strengthLabel = formatStrength(row.strength_value, row.strength_unit);
    if (strengthLabel) {
      const strengthKey = strengthLabel.toLowerCase();
      if (!group.strengthMap.has(strengthKey)) {
        group.strengthMap.set(strengthKey, strengthLabel);
      }
    }
  }

  return Array.from(groups.values())
    .map((group) => ({
      dosageForm: group.dosageForm,
      strengths: Array.from(group.strengthMap.values()).sort(
        compareStrengthLabels,
      ),
      productCount: group.productCount,
    }))
    .sort((a, b) => {
      const aIsDefault = a.dosageForm === DEFAULT_DOSAGE_FORM_LABEL;
      const bIsDefault = b.dosageForm === DEFAULT_DOSAGE_FORM_LABEL;
      if (aIsDefault !== bIsDefault) return aIsDefault ? 1 : -1;
      if (b.productCount !== a.productCount) {
        return b.productCount - a.productCount;
      }
      return a.dosageForm.localeCompare(b.dosageForm, "id");
    });
}

interface RawBrandQueryRow {
  id: string;
  slug: string;
  source_key: string;
  source_type: DrugProductSourceType;
  source_origin?: DrugProductSourceOrigin | null;
  source_url?: string | null;
  kfa_code?: string | null;
  verified_at?: string | null;
  brand_name: string;
  manufacturer: string | null;
  dosage_form: string | null;
  packaging: string | null;
  nie_bpom: string | null;
  is_generic_branded: boolean;
  registration_status: string;
  product_ingredients: Array<{
    strength_value: number | string | null;
    strength_unit: string | null;
    active_ingredients:
      | Record<string, unknown>
      | Array<Record<string, unknown>>
      | null;
  }> | null;
}

export async function getBrandDetailBySlug(
  slug: string,
  supabase: SupabaseClient,
): Promise<BrandDetailData | null> {
  const cleanSlug = slug.trim().toLowerCase();
  if (!cleanSlug) return null;

  const { data, error } = await supabase
    .from("drug_products")
    .select(
      `
      id,
      slug,
      source_key,
      source_type,
      source_origin,
      source_url,
      kfa_code,
      verified_at,
      brand_name,
      manufacturer,
      dosage_form,
      packaging,
      nie_bpom,
      is_generic_branded,
      registration_status,
      product_ingredients (
        strength_value,
        strength_unit,
        active_ingredients (
          ${INGREDIENT_DETAIL_COLUMNS}
        )
      )
    `,
    )
    .eq("slug", cleanSlug)
    .maybeSingle();

  if (error) {
    throw new Error(`Gagal memuat detail merek obat (${cleanSlug}): ${error.message}`);
  }
  if (!data) return null;

  const row = data as unknown as RawBrandQueryRow;

  const ingredients: BrandDetailIngredient[] = [];
  for (const link of row.product_ingredients ?? []) {
    const rawIng = Array.isArray(link.active_ingredients)
      ? link.active_ingredients[0]
      : link.active_ingredients;
    if (!rawIng) continue;

    ingredients.push({
      strength_value: toNumericOrNull(link.strength_value),
      strength_unit:
        typeof link.strength_unit === "string" && link.strength_unit.trim()
          ? link.strength_unit.trim()
          : null,
      ingredient: normalizeIngredientRow(rawIng),
    });
  }

  ingredients.sort((a, b) =>
    a.ingredient.inn_name.localeCompare(b.ingredient.inn_name, "id"),
  );

  const product: DrugProductRecord = {
    id: row.id,
    slug: row.slug,
    source_key: row.source_key,
    source_type: row.source_type,
    ...(row.source_origin ? { source_origin: row.source_origin } : {}),
    ...(row.source_url !== undefined ? { source_url: row.source_url } : {}),
    ...(row.kfa_code !== undefined ? { kfa_code: row.kfa_code } : {}),
    ...(row.verified_at !== undefined ? { verified_at: row.verified_at } : {}),
    brand_name: row.brand_name,
    manufacturer: row.manufacturer,
    dosage_form: row.dosage_form,
    packaging: row.packaging,
    nie_bpom: row.nie_bpom,
    is_generic_branded: row.is_generic_branded,
    registration_status: row.registration_status,
  };

  const inferredRouteGroup = mapIndonesianDosageFormToRouteGroup(product.dosage_form);
  const inferredRouteLabelId = getRouteLabelId(inferredRouteGroup);

  // Cocokkan zat aktif merek dengan baris active_ingredients sesuai route_group bentuk sediaan
  // bila rute tersebut sudah terpecah di database; tetap fallback aman ke baris terhubung bila belum.
  if (isSpecificRouteGroup(inferredRouteGroup) && ingredients.length > 0) {
    const baseNamesToMatch = Array.from(
      new Set(
        ingredients
          .filter(
            (item) => normalizeRouteGroup(item.ingredient.route_group) !== inferredRouteGroup,
          )
          .map(
            (item) =>
              item.ingredient.base_name_norm?.trim().toLowerCase() ||
              normalizeBaseIngredientName(item.ingredient.inn_name),
          )
          .filter(Boolean),
      ),
    );

    if (baseNamesToMatch.length > 0) {
      try {
        const routeLookupBuilder = supabase
          .from("active_ingredients")
          .select(INGREDIENT_DETAIL_COLUMNS);
        if (routeLookupBuilder && typeof routeLookupBuilder.in === "function") {
          const inQuery = routeLookupBuilder.in("base_name_norm", baseNamesToMatch);
          if (inQuery && typeof inQuery.eq === "function") {
            const { data: matchedRouteRows, error: routeError } = await inQuery.eq(
              "route_group",
              inferredRouteGroup,
            );
            if (!routeError && Array.isArray(matchedRouteRows)) {
              const byBase = new Map<string, ActiveIngredientRecord>();
              for (const rawMatch of matchedRouteRows as Array<Record<string, unknown>>) {
                const normalized = normalizeIngredientRow(rawMatch);
                if (normalized.base_name_norm) {
                  byBase.set(normalized.base_name_norm, normalized);
                }
              }

              for (let i = 0; i < ingredients.length; i++) {
                const current = ingredients[i];
                const base =
                  current.ingredient.base_name_norm?.trim().toLowerCase() ||
                  normalizeBaseIngredientName(current.ingredient.inn_name);
                const replacement = byBase.get(base);
                if (replacement) {
                  ingredients[i] = {
                    ...current,
                    ingredient: replacement,
                  };
                }
              }
            }
          }
        }
      } catch {
        // Fallback aman ke baris yang terhubung di product_ingredients
      }
    }
  }

  return {
    product,
    ingredients,
    inferredRouteGroup,
    inferredRouteLabelId,
  };
}

interface RawGenericQueryRow extends Record<string, unknown> {
  ingredient_synonyms?: Array<{ synonym_term: string }> | null;
}

interface RawGenericPresentationJoin {
  strength_value: number | string | null;
  strength_unit: string | null;
  drug_products:
    | { dosage_form: string | null }
    | Array<{ dosage_form: string | null }>
    | null;
}

interface RawSiblingRouteRow {
  id: string;
  slug: string;
  route_group: string | null;
  route_label_id: string | null;
  clinical_synced_at: string | null;
  indications: string | null;
}

async function fetchSiblingRowsByBaseName(
  baseNameNorm: string,
  supabase: SupabaseClient,
): Promise<RawSiblingRouteRow[]> {
  if (!baseNameNorm) return [];
  try {
    const selectRes = supabase
      .from("active_ingredients")
      .select("id, slug, route_group, route_label_id, clinical_synced_at, indications");
    if (!selectRes || typeof selectRes.eq !== "function") return [];
    const result = await selectRes.eq("base_name_norm", baseNameNorm);
    if (!result || result.error || !Array.isArray(result.data)) {
      return [];
    }
    return result.data as unknown as RawSiblingRouteRow[];
  } catch {
    return [];
  }
}

export async function getGenericDetailBySlug(
  slug: string,
  supabase: SupabaseClient,
  options: GenericDetailOptions = {},
): Promise<GenericDetailData | null> {
  const cleanSlug = slug.trim().toLowerCase();
  if (!cleanSlug) return null;

  const { data, error } = await supabase
    .from("active_ingredients")
    .select(
      `
      ${INGREDIENT_DETAIL_COLUMNS},
      ingredient_synonyms ( synonym_term )
    `,
    )
    .eq("slug", cleanSlug)
    .maybeSingle();

  if (error) {
    throw new Error(
      `Gagal memuat detail monografi generik (${cleanSlug}): ${error.message}`,
    );
  }

  let resolvedRow = (data as unknown as RawGenericQueryRow | null) ?? null;

  // Fallback aman untuk slug lama (non-rute, mis. `/obat/generik/ketoconazole`) agar tidak 404
  // apabila entri lama telah digantikan oleh varian rute spesifik (`ketoconazole-oral`, dll.)
  if (!resolvedRow) {
    const parsedSlug = parseRouteFromSlug(cleanSlug);
    if (parsedSlug.routeGroup === null) {
      const candidateBaseName = normalizeBaseIngredientName(
        cleanSlug.replace(/-/g, " "),
      );
      if (candidateBaseName) {
        try {
          const fallbackQuery = supabase
            .from("active_ingredients")
            .select(
              `
              ${INGREDIENT_DETAIL_COLUMNS},
              ingredient_synonyms ( synonym_term )
            `,
            )
            .eq("base_name_norm", candidateBaseName);

          if (fallbackQuery && typeof fallbackQuery.limit === "function") {
            const { data: candidates, error: fallbackError } =
              await fallbackQuery.limit(10);
            if (!fallbackError && Array.isArray(candidates) && candidates.length > 0) {
              const sorted = [...(candidates as unknown as RawGenericQueryRow[])].sort(
                (a, b) =>
                  compareRouteGroupPriority(
                    normalizeRouteGroup(a.route_group),
                    normalizeRouteGroup(b.route_group),
                  ),
              );
              resolvedRow = sorted[0] ?? null;
            }
          }
        } catch {
          // Tidak ada fallback tersedia
        }
      }
    }
  }

  if (!resolvedRow) return null;

  const ingredient = normalizeIngredientRow(resolvedRow);
  const ingredientRoute = normalizeRouteGroup(ingredient.route_group);
  const baseNameNorm =
    ingredient.base_name_norm ?? normalizeBaseIngredientName(ingredient.inn_name);

  const synonyms = Array.from(
    new Set(
      (resolvedRow.ingredient_synonyms ?? [])
        .map((s) => normalizeWhitespace(s.synonym_term))
        .filter(
          (term) =>
            term.length > 0 &&
            term.toLowerCase() !== ingredient.inn_name.toLowerCase(),
        ),
    ),
  ).sort((a, b) => a.localeCompare(b, "id"));

  let siblingRows: RawSiblingRouteRow[] = [];
  let rawPresentationEntries: RawGenericPresentationJoin[] = [];

  if (isSpecificRouteGroup(ingredientRoute)) {
    siblingRows = await fetchSiblingRowsByBaseName(baseNameNorm, supabase);
    const allRelatedIds = Array.from(
      new Set([ingredient.id, ...siblingRows.map((s) => s.id)]),
    );

    const presentationBuilder = supabase
      .from("product_ingredients")
      .select(
        `
        strength_value,
        strength_unit,
        drug_products ( dosage_form )
      `,
      );

    const presentationRes =
      allRelatedIds.length > 1 && typeof presentationBuilder.in === "function"
        ? await presentationBuilder.in("ingredient_id", allRelatedIds)
        : await presentationBuilder.eq("ingredient_id", ingredient.id);

    if (presentationRes.error) {
      throw new Error(
        `Gagal memuat agregasi bentuk sediaan (${cleanSlug}): ${presentationRes.error.message}`,
      );
    }

    rawPresentationEntries = (presentationRes.data ??
      []) as unknown as RawGenericPresentationJoin[];
  } else {
    // Entri legacy `unspecified`: pertahankan urutan query product_ingredients terlebih dahulu
    const { data: presentationData, error: presentationError } = await supabase
      .from("product_ingredients")
      .select(
        `
        strength_value,
        strength_unit,
        drug_products ( dosage_form )
      `,
      )
      .eq("ingredient_id", ingredient.id);

    if (presentationError) {
      throw new Error(
        `Gagal memuat agregasi bentuk sediaan (${cleanSlug}): ${presentationError.message}`,
      );
    }

    rawPresentationEntries = (presentationData ??
      []) as unknown as RawGenericPresentationJoin[];
    siblingRows = await fetchSiblingRowsByBaseName(baseNameNorm, supabase);
  }

  let rawRows: RawPresentationRow[] = rawPresentationEntries.map((entry) => {
    const product = Array.isArray(entry.drug_products)
      ? entry.drug_products[0]
      : entry.drug_products;

    return {
      strength_value: toNumericOrNull(entry.strength_value),
      strength_unit:
        typeof entry.strength_unit === "string" ? entry.strength_unit : null,
      dosage_form: product?.dosage_form ?? null,
    };
  });

  if (isSpecificRouteGroup(ingredientRoute) && rawRows.length > 0) {
    rawRows = rawRows.filter(
      (row) =>
        mapIndonesianDosageFormToRouteGroup(row.dosage_form) === ingredientRoute,
    );
  }

  const presentations = aggregateDosagePresentations(rawRows);

  // Bangun tautan chip cepat untuk rute lain dari zat aktif yang sama
  const siblingMap = new Map<RouteGroup, SiblingRouteLink>();
  for (const sib of siblingRows) {
    if (sib.id === ingredient.id) continue;
    const sibRoute = normalizeRouteGroup(sib.route_group);
    if (!isSpecificRouteGroup(sibRoute)) continue;
    if (sibRoute === ingredientRoute) continue;

    siblingMap.set(sibRoute, {
      routeGroup: sibRoute,
      routeLabelId: sib.route_label_id?.trim() || getRouteLabelId(sibRoute),
      slug: sib.slug,
      isCachedInDb: true,
      hasClinicalProfile: Boolean(sib.clinical_synced_at || sib.indications),
    });
  }

  if (options.discoverRoutes) {
    try {
      const fdaRoutes = await options.discoverRoutes(
        ingredient.usan_name ?? ingredient.inn_name,
      );
      const baseSlug = slugify(ingredient.inn_name) || slugify(baseNameNorm);
      for (const route of fdaRoutes) {
        if (route.routeGroup === ingredientRoute) continue;
        if (!siblingMap.has(route.routeGroup)) {
          siblingMap.set(route.routeGroup, {
            routeGroup: route.routeGroup,
            routeLabelId: route.routeLabelId,
            slug: buildRouteSeparatedSlug(baseSlug, route.routeGroup),
            isCachedInDb: false,
            hasClinicalProfile: false,
          });
        }
      }
    } catch {
      // Aman diabaikan bila lookup rute openFDA timeout
    }
  }

  const siblingRoutes = Array.from(siblingMap.values()).sort((a, b) =>
    compareRouteGroupPriority(a.routeGroup, b.routeGroup),
  );

  return {
    ingredient,
    synonyms,
    presentations,
    siblingRoutes,
  };
}
