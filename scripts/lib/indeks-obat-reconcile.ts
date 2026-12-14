import type {
  ParsedIndeksProduct,
  ParsedSingleIngredientMonograph,
} from "./indeks-obat-parser";
import {
  canonicalizeIngredientName,
  dedupeCaseInsensitive,
  mergeCitations,
  slugify,
  stripPharmaceuticalSaltCounterIon,
  type SourceCitation,
} from "./seed-utils";

export interface ExistingIngredientRow {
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

export interface ExistingSynonymRow {
  ingredient_id: string;
  synonym_term: string;
}

export interface ExistingDrugProductRow {
  id: string;
  slug: string;
  source_key: string;
  source_type: "indeks_obat_2021" | "openfda_global" | "admin_verified";
  brand_name: string;
  manufacturer: string | null;
  dosage_form: string | null;
  packaging: string | null;
  nie_bpom: string | null;
}

export interface AggregatedIngredient {
  slug: string;
  innName: string;
  usanName: string | null;
  synonyms: string[];
  monograph: ParsedSingleIngredientMonograph | null;
}

export interface IngredientUpsertRow {
  slug: string;
  inn_name: string;
  usan_name: string | null;
  indications: string | null;
  adult_dosing: string | null;
  pediatric_dosing: string | null;
  renal_hepatic_adjustment: string | null;
  adverse_effects: unknown;
  source_citations: SourceCitation[];
}

export interface ReconciledIngredientsResult {
  upsertRows: IngredientUpsertRow[];
  finalSlugByParsedSlug: Map<string, string>;
  synonymsByFinalSlug: Map<string, string[]>;
  matchedExistingCount: number;
  insertedNewCount: number;
}

export interface DrugProductUpsertRow {
  slug: string;
  source_key: string;
  source_type: "indeks_obat_2021";
  nie_bpom: string | null;
  brand_name: string;
  is_generic_branded: boolean;
  manufacturer: string | null;
  dosage_form: string | null;
  packaging: string | null;
  registration_status: "Aktif";
}

export interface ReconciledProductsResult {
  rows: DrugProductUpsertRow[];
  resolvedSourceKeyByParsedSourceKey: Map<string, string>;
  reconciledExistingCount: number;
  disambiguatedSlugCount: number;
}

function mergeMonographText(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  if (a.includes(b)) return a;
  if (b.includes(a)) return b;
  return `${a}\n\n${b}`;
}

export function aggregateIngredients(
  products: ParsedIndeksProduct[],
): AggregatedIngredient[] {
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

function findMatchingExistingIngredient(
  ing: AggregatedIngredient,
  bySlug: Map<string, ExistingIngredientRow>,
  byLowerName: Map<string, ExistingIngredientRow>,
  byLowerSynonym: Map<string, ExistingIngredientRow>,
): { existing: ExistingIngredientRow | undefined; matchedViaSaltFallback: boolean } {
  const direct =
    bySlug.get(ing.slug) ??
    byLowerName.get(ing.innName.toLowerCase()) ??
    (ing.usanName ? byLowerName.get(ing.usanName.toLowerCase()) : undefined) ??
    byLowerSynonym.get(ing.innName.toLowerCase());

  if (direct) {
    return { existing: direct, matchedViaSaltFallback: false };
  }

  for (const synonym of ing.synonyms) {
    const synLower = synonym.toLowerCase();
    const matched = byLowerName.get(synLower) ?? byLowerSynonym.get(synLower);
    if (matched) {
      return { existing: matched, matchedViaSaltFallback: false };
    }
  }

  // Secondary safe lookup: strip organic pharmaceutical salt counter-ion (e.g. "Amlodipine besilate" -> "Amlodipine")
  // ONLY when the canonical base active ingredient already exists in Supabase (e.g. from TGA / openFDA).
  const baseNoSalt = stripPharmaceuticalSaltCounterIon(ing.innName);
  if (baseNoSalt) {
    const baseCanonical = canonicalizeIngredientName(baseNoSalt);
    const saltMatched =
      bySlug.get(baseCanonical.slug) ??
      byLowerName.get(baseCanonical.innName.toLowerCase()) ??
      (baseCanonical.usanName
        ? byLowerName.get(baseCanonical.usanName.toLowerCase())
        : undefined) ??
      byLowerSynonym.get(baseCanonical.innName.toLowerCase());

    if (saltMatched) {
      return { existing: saltMatched, matchedViaSaltFallback: true };
    }
  }

  return { existing: undefined, matchedViaSaltFallback: false };
}

export function reconcileActiveIngredients(
  products: ParsedIndeksProduct[],
  existingRows: ExistingIngredientRow[],
  existingSynonyms: ExistingSynonymRow[],
  citation: SourceCitation,
): ReconciledIngredientsResult {
  const aggregated = aggregateIngredients(products);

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

  const upsertBySlug = new Map<string, IngredientUpsertRow>();
  const slugByLowerInnName = new Map<string, string>();
  const finalSlugByParsedSlug = new Map<string, string>();
  const synonymsByFinalSlug = new Map<string, string[]>();

  let matchedExistingCount = 0;
  let insertedNewCount = 0;

  for (const ing of aggregated) {
    const { existing, matchedViaSaltFallback } = findMatchingExistingIngredient(
      ing,
      bySlug,
      byLowerName,
      byLowerSynonym,
    );

    const candidateSlug = existing?.slug ?? ing.slug;
    const candidateInnName = existing?.inn_name ?? ing.innName;
    const lowerInnKey = candidateInnName.toLowerCase();

    // Prevent UNIQUE (inn_name) collision across two different parsed slugs
    const alreadyClaimedSlug = slugByLowerInnName.get(lowerInnKey);
    const targetSlug = alreadyClaimedSlug ?? candidateSlug;
    finalSlugByParsedSlug.set(ing.slug, targetSlug);

    const extraSynonyms = [...ing.synonyms];
    if (matchedViaSaltFallback || ing.innName.toLowerCase() !== candidateInnName.toLowerCase()) {
      extraSynonyms.push(ing.innName);
    }

    const existingPayload = upsertBySlug.get(targetSlug);
    if (existingPayload) {
      const mergedSyns = dedupeCaseInsensitive(
        [...(synonymsByFinalSlug.get(targetSlug) ?? []), ...extraSynonyms],
        existingPayload.inn_name,
      );
      synonymsByFinalSlug.set(targetSlug, mergedSyns);
      continue;
    }

    if (existing) {
      matchedExistingCount++;
    } else {
      insertedNewCount++;
    }

    const hasSyncedClinical = Boolean(existing?.clinical_synced_at);

    upsertBySlug.set(targetSlug, {
      slug: targetSlug,
      inn_name: candidateInnName,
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
      source_citations: mergeCitations(existing?.source_citations, [citation]),
    });

    slugByLowerInnName.set(lowerInnKey, targetSlug);
    synonymsByFinalSlug.set(
      targetSlug,
      dedupeCaseInsensitive(extraSynonyms, candidateInnName),
    );
  }

  return {
    upsertRows: Array.from(upsertBySlug.values()),
    finalSlugByParsedSlug,
    synonymsByFinalSlug,
    matchedExistingCount,
    insertedNewCount,
  };
}

function allocateFreeDbSlug(
  brandName: string,
  sourceKey: string,
  reservedSlugs: Set<string>,
): { slug: string; disambiguated: boolean } {
  const baseSlug = slugify(brandName) || "produk-obat";
  if (!reservedSlugs.has(baseSlug)) {
    reservedSlugs.add(baseSlug);
    return { slug: baseSlug, disambiguated: false };
  }

  const hashSuffix = sourceKey.slice(-6);
  const hashedSlug = `${baseSlug}-${hashSuffix}`;
  if (!reservedSlugs.has(hashedSlug)) {
    reservedSlugs.add(hashedSlug);
    return { slug: hashedSlug, disambiguated: true };
  }

  let counter = 2;
  while (reservedSlugs.has(`${hashedSlug}-${counter}`)) {
    counter++;
  }
  const finalSlug = `${hashedSlug}-${counter}`;
  reservedSlugs.add(finalSlug);
  return { slug: finalSlug, disambiguated: true };
}

export function reconcileDrugProducts(
  products: ParsedIndeksProduct[],
  existingProducts: ExistingDrugProductRow[],
): ReconciledProductsResult {
  const existingBySourceKey = new Map<string, ExistingDrugProductRow>();
  const existingBySlug = new Map<string, ExistingDrugProductRow>();
  const reservedSlugs = new Set<string>();

  for (const row of existingProducts) {
    existingBySourceKey.set(row.source_key, row);
    existingBySlug.set(row.slug, row);
    reservedSlugs.add(row.slug);
  }

  const claimedSourceKeys = new Set<string>();
  const resolvedSourceKeyByParsedSourceKey = new Map<string, string>();
  const rowsBySourceKey = new Map<string, DrugProductUpsertRow>();

  let reconciledExistingCount = 0;
  let disambiguatedSlugCount = 0;

  for (const product of products) {
    const exactMatch = existingBySourceKey.get(product.sourceKey);
    const slugOccupant = !exactMatch ? existingBySlug.get(product.productSlug) : undefined;

    let resolvedSourceKey: string;
    let resolvedSlug: string;
    let matchedExisting: ExistingDrugProductRow | undefined;

    if (exactMatch && !claimedSourceKeys.has(exactMatch.source_key)) {
      matchedExisting = exactMatch;
      resolvedSourceKey = exactMatch.source_key;
      resolvedSlug = exactMatch.slug;
      reconciledExistingCount++;
    } else if (
      slugOccupant &&
      slugOccupant.source_type === "indeks_obat_2021" &&
      !claimedSourceKeys.has(slugOccupant.source_key)
    ) {
      // Safely update an earlier indeks_obat_2021 entry sharing the exact same slug
      // (e.g. from the initial 8-monograph baseline) without violating drug_products_slug_key.
      matchedExisting = slugOccupant;
      resolvedSourceKey = slugOccupant.source_key;
      resolvedSlug = slugOccupant.slug;
      reconciledExistingCount++;
    } else {
      resolvedSourceKey = product.sourceKey;
      if (claimedSourceKeys.has(resolvedSourceKey)) {
        let suffix = 2;
        while (claimedSourceKeys.has(`${resolvedSourceKey}:${suffix}`)) {
          suffix++;
        }
        resolvedSourceKey = `${resolvedSourceKey}:${suffix}`;
      }

      const allocated = allocateFreeDbSlug(
        product.brandName,
        resolvedSourceKey,
        reservedSlugs,
      );
      resolvedSlug = allocated.slug;
      if (allocated.disambiguated) {
        disambiguatedSlugCount++;
      }
    }

    claimedSourceKeys.add(resolvedSourceKey);
    resolvedSourceKeyByParsedSourceKey.set(product.sourceKey, resolvedSourceKey);

    rowsBySourceKey.set(resolvedSourceKey, {
      slug: resolvedSlug,
      source_key: resolvedSourceKey,
      source_type: "indeks_obat_2021",
      nie_bpom: product.nieBpom ?? matchedExisting?.nie_bpom ?? null,
      brand_name: product.brandName,
      is_generic_branded: product.isGenericBranded,
      manufacturer: product.manufacturer ?? matchedExisting?.manufacturer ?? null,
      dosage_form: product.dosageForm ?? matchedExisting?.dosage_form ?? null,
      packaging: product.packaging ?? matchedExisting?.packaging ?? null,
      registration_status: "Aktif",
    });
  }

  return {
    rows: Array.from(rowsBySourceKey.values()),
    resolvedSourceKeyByParsedSourceKey,
    reconciledExistingCount,
    disambiguatedSlugCount,
  };
}
