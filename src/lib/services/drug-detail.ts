import type { SupabaseClient } from "@supabase/supabase-js";
import { formatStrength } from "@/components/clinical/clinical-helpers";
import {
  normalizeWhitespace,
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
}

export interface AggregatedDosagePresentation {
  dosageForm: string;
  strengths: string[];
  productCount: number;
}

export interface GenericDetailData {
  ingredient: ActiveIngredientRecord;
  synonyms: string[];
  presentations: AggregatedDosagePresentation[];
}

export interface RawPresentationRow {
  strength_value: number | null;
  strength_unit: string | null;
  dosage_form: string | null;
}

const DEFAULT_DOSAGE_FORM_LABEL = "Sediaan Umum";

const INGREDIENT_DETAIL_COLUMNS =
  "id, slug, inn_name, usan_name, rxcui, atc_code, drug_class, indications, adult_dosing, pediatric_dosing, renal_hepatic_adjustment, adverse_effects, pregnancy_profile, lactation_profile, raw_openfda_interactions, source_citations, needs_review, clinical_synced_at";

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
  return {
    id: String(raw.id),
    slug: String(raw.slug),
    inn_name: String(raw.inn_name),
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
    brand_name: row.brand_name,
    manufacturer: row.manufacturer,
    dosage_form: row.dosage_form,
    packaging: row.packaging,
    nie_bpom: row.nie_bpom,
    is_generic_branded: row.is_generic_branded,
    registration_status: row.registration_status,
  };

  return {
    product,
    ingredients,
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

export async function getGenericDetailBySlug(
  slug: string,
  supabase: SupabaseClient,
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
  if (!data) return null;

  const row = data as unknown as RawGenericQueryRow;
  const ingredient = normalizeIngredientRow(row);

  const synonyms = Array.from(
    new Set(
      (row.ingredient_synonyms ?? [])
        .map((s) => normalizeWhitespace(s.synonym_term))
        .filter(
          (term) =>
            term.length > 0 &&
            term.toLowerCase() !== ingredient.inn_name.toLowerCase(),
        ),
    ),
  ).sort((a, b) => a.localeCompare(b, "id"));

  // Hanya tarik bentuk sediaan & kekuatan dari drug_products — tanpa nama pabrik/merek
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

  const rawRows: RawPresentationRow[] = (
    (presentationData ?? []) as unknown as RawGenericPresentationJoin[]
  ).map((entry) => {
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

  const presentations = aggregateDosagePresentations(rawRows);

  return {
    ingredient,
    synonyms,
    presentations,
  };
}
