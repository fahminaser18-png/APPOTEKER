import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { generateText, Output } from "ai";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { validateClinicalNumbers } from "@/lib/ai/guardrails";
import {
  clinicalMonographSummarySchema,
  MISSING_REFERENCE_FALLBACK,
  type ClinicalMonographSummary,
} from "@/lib/ai/schemas";
import {
  canonicalizeIngredientName,
  dedupeCaseInsensitive,
  generateDeterministicSourceKey,
  mergeCitations,
  normalizeWhitespace,
  slugify,
  type DrugProductSourceType,
  type SourceCitation,
} from "@/lib/drugs/normalize";

export const CLINICAL_REFRESH_TTL_DAYS = 180;
export const LOCK_TTL_SECONDS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const EXTERNAL_FETCH_TIMEOUT_MS = 8_000;

export const drugDiscoverInputSchema = z.object({
  mode: z.enum(["generic", "brand"]).default("generic"),
  q: z
    .string()
    .transform((val) => normalizeWhitespace(val))
    .pipe(
      z
        .string()
        .min(2, "Nama obat minimal 2 karakter.")
        .max(120, "Nama obat maksimal 120 karakter."),
    ),
});

export type DrugDiscoverInput = z.infer<typeof drugDiscoverInputSchema>;

export interface ActiveIngredientRecord {
  id: string;
  slug: string;
  inn_name: string;
  usan_name: string | null;
  rxcui: string | null;
  atc_code: string | null;
  drug_class: string | null;
  indications: string | null;
  adult_dosing: string | null;
  pediatric_dosing: string | null;
  renal_hepatic_adjustment: string | null;
  adverse_effects: Record<string, unknown> | null;
  pregnancy_profile: Record<string, unknown> | null;
  lactation_profile: Record<string, unknown> | null;
  raw_openfda_interactions: string | null;
  source_citations: SourceCitation[];
  needs_review: boolean;
  clinical_synced_at: string | null;
}

export interface DrugProductRecord {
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
}

export interface RxNavValidationResult {
  rxcui: string;
  canonicalName: string;
  synonyms: string[];
}

export interface OpenFdaLabelData {
  setId: string | null;
  citationUrl: string;
  brandNames: string[];
  genericNames: string[];
  substanceNames: string[];
  manufacturer: string | null;
  dosageForm: string | null;
  pharmClass: string | null;
  rxcui: string | null;
  indicationsAndUsage: string;
  dosageAndAdministration: string;
  pediatricUse: string;
  specificPopulations: string;
  adverseReactions: string;
  pregnancy: string;
  nursingMothers: string;
  drugInteractions: string;
}

export interface LactMedData {
  accessionId: string | null;
  title: string;
  summaryText: string;
  citationUrl: string;
}

export interface UpsertIngredientPayload {
  id?: string;
  slug: string;
  inn_name: string;
  usan_name: string | null;
  rxcui: string | null;
  drug_class: string | null;
  indications: string;
  adult_dosing: string;
  pediatric_dosing: string;
  renal_hepatic_adjustment: string;
  adverse_effects: Record<string, unknown>;
  pregnancy_profile: Record<string, unknown> | null;
  lactation_profile: Record<string, unknown>;
  raw_openfda_interactions: string | null;
  source_citations: SourceCitation[];
  needs_review: boolean;
  clinical_synced_at: string;
}

export interface UpsertBrandProductPayload {
  slug: string;
  source_key: string;
  source_type: DrugProductSourceType;
  brand_name: string;
  manufacturer: string | null;
  dosage_form: string | null;
  packaging: string | null;
  nie_bpom: string | null;
  is_generic_branded: boolean;
}

export interface ProductIngredientLinkInput {
  ingredient_id: string;
  strength_value: number | null;
  strength_unit: string | null;
}

export interface DrugLazyCacheDeps {
  findLocalIngredient: (
    query: string,
    rxcui?: string | null,
  ) => Promise<ActiveIngredientRecord | null>;
  findLocalIngredientById: (id: string) => Promise<ActiveIngredientRecord | null>;
  findLocalBrand: (
    query: string,
  ) => Promise<{ product: DrugProductRecord; ingredients: ActiveIngredientRecord[] } | null>;
  upsertIngredient: (payload: UpsertIngredientPayload) => Promise<ActiveIngredientRecord>;
  upsertSynonyms: (ingredientId: string, synonyms: string[]) => Promise<void>;
  upsertBrandProduct: (payload: UpsertBrandProductPayload) => Promise<DrugProductRecord>;
  upsertProductIngredients: (
    productId: string,
    links: ProductIngredientLinkInput[],
  ) => Promise<void>;
  acquireLock: (lockKey: string, ttlSeconds: number) => Promise<boolean>;
  releaseLock: (lockKey: string) => Promise<void>;
  validateWithRxNav: (term: string) => Promise<RxNavValidationResult | null>;
  fetchOpenFdaByGeneric: (
    term: string,
    options?: { strictNameValidation?: boolean },
  ) => Promise<OpenFdaLabelData | null>;
  fetchOpenFdaByBrand: (brandName: string) => Promise<OpenFdaLabelData | null>;
  fetchLactMed: (drugName: string) => Promise<LactMedData | null>;
  summarizeWithGemini: (input: {
    drugName: string;
    combinedSourceText: string;
  }) => Promise<ClinicalMonographSummary>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  pollIntervalMs?: number;
  maxPollAttempts?: number;
}

export interface DiscoveryOptions {
  scheduleBackground?: (task: () => Promise<void>) => void;
  preloadedOpenFdaLabel?: OpenFdaLabelData | null;
}

export type GenericDiscoveryResult =
  | {
      found: true;
      mode: "generic";
      source: "cache" | "cache_stale_refreshing" | "cache_after_wait" | "discovered";
      refreshTriggered: boolean;
      ingredient: ActiveIngredientRecord;
    }
  | {
      found: false;
      mode: "generic";
      httpStatus: 404 | 503;
      query: string;
      error: string;
    };

export type BrandDiscoveryResult =
  | {
      found: true;
      mode: "brand";
      source: "cache" | "openfda_global";
      product: DrugProductRecord;
      ingredients: ActiveIngredientRecord[];
    }
  | {
      found: false;
      mode: "brand";
      query: string;
      suggestBrandFlow: true;
    };

export function isClinicalSyncStale(
  clinicalSyncedAt: string | null,
  nowMs: number = Date.now(),
): boolean {
  if (!clinicalSyncedAt) return true;
  const parsed = Date.parse(clinicalSyncedAt);
  if (Number.isNaN(parsed)) return true;
  return nowMs - parsed > CLINICAL_REFRESH_TTL_DAYS * DAY_MS;
}

function truncateSection(raw: string, maxChars: number): string {
  const cleaned = normalizeWhitespace(raw);
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, maxChars)}...`;
}

function joinOpenFdaField(value: unknown, maxChars = 3000): string {
  if (!Array.isArray(value)) return "";
  const joined = value
    .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    .join("\n\n");
  return truncateSection(joined, maxChars);
}

function sanitizeOpenFdaTerm(term: string): string {
  return normalizeWhitespace(term).replace(/["\\]/g, "");
}

function escapeIlikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

function buildCombinedSourceText(
  drugName: string,
  openFda: OpenFdaLabelData | null,
  lactMed: LactMedData | null,
): string {
  const sections: string[] = [`DRUG NAME: ${drugName}`];

  if (openFda) {
    if (openFda.pharmClass) {
      sections.push(`PHARMACOLOGIC CLASS (openFDA): ${openFda.pharmClass}`);
    }
    if (openFda.indicationsAndUsage) {
      sections.push(`INDICATIONS AND USAGE (openFDA):\n${openFda.indicationsAndUsage}`);
    }
    if (openFda.dosageAndAdministration) {
      sections.push(`DOSAGE AND ADMINISTRATION (openFDA):\n${openFda.dosageAndAdministration}`);
    }
    if (openFda.pediatricUse) {
      sections.push(`PEDIATRIC USE (openFDA):\n${openFda.pediatricUse}`);
    }
    if (openFda.specificPopulations) {
      sections.push(`USE IN SPECIFIC POPULATIONS (openFDA):\n${openFda.specificPopulations}`);
    }
    if (openFda.adverseReactions) {
      sections.push(`ADVERSE REACTIONS (openFDA):\n${openFda.adverseReactions}`);
    }
    if (openFda.pregnancy) {
      sections.push(`PREGNANCY (openFDA):\n${openFda.pregnancy}`);
    }
    if (openFda.nursingMothers) {
      sections.push(`NURSING MOTHERS / LACTATION (openFDA):\n${openFda.nursingMothers}`);
    }
  }

  if (lactMed && lactMed.summaryText) {
    sections.push(`LACTATION SUMMARY (NCBI LactMed - ${lactMed.title}):\n${lactMed.summaryText}`);
  }

  return sections.join("\n\n");
}

function mergePregnancyProfile(
  existingProfile: Record<string, unknown> | null,
  openFdaSummary: string | null,
): Record<string, unknown> | null {
  const isExistingTga =
    existingProfile !== null &&
    typeof existingProfile.source === "string" &&
    existingProfile.source.toLowerCase().includes("tga");

  if (isExistingTga) {
    if (openFdaSummary && openFdaSummary !== MISSING_REFERENCE_FALLBACK) {
      return {
        ...existingProfile,
        openfda_summary: openFdaSummary,
      };
    }
    return existingProfile;
  }

  if (openFdaSummary && openFdaSummary !== MISSING_REFERENCE_FALLBACK) {
    return {
      source: "openFDA",
      category: null,
      safety_statement: openFdaSummary,
    };
  }

  return existingProfile;
}

function buildLockKey(rxcui: string | null, slug: string): string {
  if (rxcui) return `rxcui:${rxcui}`;
  return `generic:${slug}`;
}

async function fetchAndPersistClinicalProfile(params: {
  existing: ActiveIngredientRecord | null;
  query: string;
  canonicalInnName: string;
  usanName: string | null;
  slug: string;
  rxcui: string | null;
  extraSynonyms: string[];
  preloadedOpenFdaLabel?: OpenFdaLabelData | null;
  deps: DrugLazyCacheDeps;
}): Promise<ActiveIngredientRecord> {
  const {
    existing,
    query,
    canonicalInnName,
    usanName,
    slug,
    rxcui,
    extraSynonyms,
    preloadedOpenFdaLabel,
    deps,
  } = params;

  const lookupTerm = usanName ?? canonicalInnName;

  const [openFda, lactMed] = await Promise.all([
    preloadedOpenFdaLabel !== undefined
      ? Promise.resolve(preloadedOpenFdaLabel)
      : deps.fetchOpenFdaByGeneric(lookupTerm, { strictNameValidation: false }).then((res) =>
          res ?? (lookupTerm !== canonicalInnName
            ? deps.fetchOpenFdaByGeneric(canonicalInnName, { strictNameValidation: false })
            : null),
        ),
    deps.fetchLactMed(lookupTerm).then((res) =>
      res ?? (lookupTerm !== canonicalInnName ? deps.fetchLactMed(canonicalInnName) : null),
    ),
  ]);

  const combinedSourceText = buildCombinedSourceText(canonicalInnName, openFda, lactMed);

  const summary =
    openFda || lactMed
      ? await deps.summarizeWithGemini({
          drugName: canonicalInnName,
          combinedSourceText,
        })
      : {
          drug_class: existing?.drug_class ?? null,
          indications: existing?.indications ?? MISSING_REFERENCE_FALLBACK,
          adult_dosing: existing?.adult_dosing ?? MISSING_REFERENCE_FALLBACK,
          pediatric_dosing: existing?.pediatric_dosing ?? MISSING_REFERENCE_FALLBACK,
          renal_hepatic_adjustment:
            existing?.renal_hepatic_adjustment ?? MISSING_REFERENCE_FALLBACK,
          adverse_effects: {
            common: [],
            serious: [],
            summary: MISSING_REFERENCE_FALLBACK,
          },
          lactation_profile: {
            safety_level: "Data Terbatas" as const,
            summary: MISSING_REFERENCE_FALLBACK,
            infant_monitoring: null,
          },
          pregnancy_summary_openfda: null,
        };

  const guardrail = validateClinicalNumbers(combinedSourceText, summary);

  const citations: SourceCitation[] = [];
  if (rxcui || openFda?.rxcui) {
    const resolvedRxcui = rxcui ?? openFda?.rxcui ?? "";
    citations.push({
      source: "RxNav / RxNorm",
      url: `https://mor.nlm.nih.gov/RxNav/search?searchBy=RXCUI&searchTerm=${encodeURIComponent(resolvedRxcui)}`,
      note: `RxCUI ${resolvedRxcui}`,
    });
  }
  if (openFda) {
    citations.push({
      source: "openFDA",
      url: openFda.citationUrl,
      note: openFda.setId ? `SPL Set ID: ${openFda.setId}` : "FDA Drug Label API",
    });
  }
  if (lactMed) {
    citations.push({
      source: "NCBI LactMed",
      url: lactMed.citationUrl,
      note: lactMed.accessionId ?? lactMed.title,
    });
  }

  const syncedAtIso = new Date(deps.now()).toISOString();

  const saved = await deps.upsertIngredient({
    id: existing?.id,
    slug: existing?.slug ?? slug,
    inn_name: existing?.inn_name ?? canonicalInnName,
    usan_name: existing?.usan_name ?? usanName ?? openFda?.genericNames[0] ?? null,
    rxcui: existing?.rxcui ?? rxcui ?? openFda?.rxcui ?? null,
    drug_class: summary.drug_class ?? existing?.drug_class ?? openFda?.pharmClass ?? null,
    indications: summary.indications,
    adult_dosing: summary.adult_dosing,
    pediatric_dosing: summary.pediatric_dosing,
    renal_hepatic_adjustment: summary.renal_hepatic_adjustment,
    adverse_effects: summary.adverse_effects,
    pregnancy_profile: mergePregnancyProfile(
      existing?.pregnancy_profile ?? null,
      summary.pregnancy_summary_openfda,
    ),
    lactation_profile: {
      source: lactMed ? "NCBI LactMed" : openFda?.nursingMothers ? "openFDA" : "Referensi Klinis",
      accession_id: lactMed?.accessionId ?? null,
      url: lactMed?.citationUrl ?? null,
      ...summary.lactation_profile,
    },
    raw_openfda_interactions: openFda?.drugInteractions || existing?.raw_openfda_interactions || null,
    source_citations: mergeCitations(existing?.source_citations, citations),
    needs_review: guardrail.needsReview,
    clinical_synced_at: syncedAtIso,
  });

  const allSynonyms = dedupeCaseInsensitive(
    [
      query,
      ...(usanName ? [usanName] : []),
      ...extraSynonyms,
      ...(openFda?.genericNames ?? []),
      ...(openFda?.substanceNames ?? []),
    ],
    saved.inn_name,
  );

  if (allSynonyms.length > 0) {
    await deps.upsertSynonyms(saved.id, allSynonyms);
  }

  return saved;
}

export async function refreshStaleIngredientInBackground(
  ingredient: ActiveIngredientRecord,
  deps: DrugLazyCacheDeps,
): Promise<void> {
  const lockKey = buildLockKey(ingredient.rxcui, ingredient.slug);
  const acquired = await deps.acquireLock(lockKey, LOCK_TTL_SECONDS);
  if (!acquired) {
    // Another worker is already refreshing this ingredient
    return;
  }

  try {
    await fetchAndPersistClinicalProfile({
      existing: ingredient,
      query: ingredient.inn_name,
      canonicalInnName: ingredient.inn_name,
      usanName: ingredient.usan_name,
      slug: ingredient.slug,
      rxcui: ingredient.rxcui,
      extraSynonyms: [],
      deps,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[drug-lazy-cache] Background refresh gagal untuk ${ingredient.slug}:`, message);
  } finally {
    await deps.releaseLock(lockKey);
  }
}

export async function discoverGenericDrug(
  rawQuery: string,
  deps: DrugLazyCacheDeps,
  options: DiscoveryOptions = {},
): Promise<GenericDiscoveryResult> {
  const query = normalizeWhitespace(rawQuery);
  const canonical = canonicalizeIngredientName(query);
  const nowMs = deps.now();

  // 1. Check local database first
  let existing = await deps.findLocalIngredient(query);
  if (!existing && canonical.innName.toLowerCase() !== query.toLowerCase()) {
    existing = await deps.findLocalIngredient(canonical.innName);
  }

  // 1a. Cached row with clinical data already present
  if (existing && existing.clinical_synced_at) {
    if (!isClinicalSyncStale(existing.clinical_synced_at, nowMs)) {
      return {
        found: true,
        mode: "generic",
        source: "cache",
        refreshTriggered: false,
        ingredient: existing,
      };
    }

    // Stale (> 180 days): serve immediately + trigger background refresh protected by lock
    const refreshTask = () => refreshStaleIngredientInBackground(existing!, deps);
    if (options.scheduleBackground) {
      options.scheduleBackground(refreshTask);
    } else {
      void refreshTask();
    }

    return {
      found: true,
      mode: "generic",
      source: "cache_stale_refreshing",
      refreshTriggered: true,
      ingredient: existing,
    };
  }

  // 2. Validate drug existence via RxNav and/or openFDA BEFORE calling Gemini (Anti-Spam)
  const searchCandidate = canonical.usanName ?? canonical.innName;
  let rxNavResult = await deps.validateWithRxNav(searchCandidate);
  if (!rxNavResult && searchCandidate.toLowerCase() !== query.toLowerCase()) {
    rxNavResult = await deps.validateWithRxNav(query);
  }

  let preloadedOpenFda: OpenFdaLabelData | null | undefined = options.preloadedOpenFdaLabel;
  if (!rxNavResult && !existing) {
    // Fallback validation via openFDA strict generic/substance match
    const fdaCheck =
      preloadedOpenFda ??
      (await deps.fetchOpenFdaByGeneric(searchCandidate, { strictNameValidation: true })) ??
      (searchCandidate.toLowerCase() !== query.toLowerCase()
        ? await deps.fetchOpenFdaByGeneric(query, { strictNameValidation: true })
        : null);

    if (!fdaCheck) {
      // ANTI-SPAM: Neither RxNav nor openFDA confirmed a real drug -> HTTP 404, 0 Gemini calls
      return {
        found: false,
        mode: "generic",
        httpStatus: 404,
        query,
        error: "Zat aktif tidak ditemukan pada referensi resmi RxNav maupun openFDA.",
      };
    }

    preloadedOpenFda = fdaCheck;
  }

  // 3. Re-check local DB using resolved RxCUI / canonical RxNav name (handles USAN <-> INN deduplication)
  const resolvedRxcui = rxNavResult?.rxcui ?? preloadedOpenFda?.rxcui ?? existing?.rxcui ?? null;
  const resolvedCanonical = canonicalizeIngredientName(
    rxNavResult?.canonicalName ?? existing?.inn_name ?? canonical.innName,
    [...(rxNavResult?.synonyms ?? []), ...canonical.synonyms],
  );

  if (!existing) {
    existing = await deps.findLocalIngredient(resolvedCanonical.innName, resolvedRxcui);
    if (existing && existing.clinical_synced_at) {
      if (!isClinicalSyncStale(existing.clinical_synced_at, nowMs)) {
        return {
          found: true,
          mode: "generic",
          source: "cache",
          refreshTriggered: false,
          ingredient: existing,
        };
      }
      const refreshTask = () => refreshStaleIngredientInBackground(existing!, deps);
      if (options.scheduleBackground) {
        options.scheduleBackground(refreshTask);
      } else {
        void refreshTask();
      }
      return {
        found: true,
        mode: "generic",
        source: "cache_stale_refreshing",
        refreshTriggered: true,
        ingredient: existing,
      };
    }
  }

  // 4. Acquire distributed lock on ingredient_fetch_locks (Anti-Thundering Herd)
  const lockKey = buildLockKey(resolvedRxcui, existing?.slug ?? resolvedCanonical.slug);
  const acquired = await deps.acquireLock(lockKey, LOCK_TTL_SECONDS);

  if (!acquired) {
    // Another request holds the active lock (< 30s) -> short poll until populated
    const maxAttempts = deps.maxPollAttempts ?? 10;
    const pollIntervalMs = deps.pollIntervalMs ?? 1_000;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      await deps.sleep(pollIntervalMs);
      const refreshed = existing
        ? await deps.findLocalIngredientById(existing.id)
        : await deps.findLocalIngredient(resolvedCanonical.innName, resolvedRxcui);

      if (refreshed && refreshed.clinical_synced_at) {
        return {
          found: true,
          mode: "generic",
          source: "cache_after_wait",
          refreshTriggered: false,
          ingredient: refreshed,
        };
      }
    }

    return {
      found: false,
      mode: "generic",
      httpStatus: 503,
      query,
      error: "Data klinis obat sedang diproses permintaan lain. Silakan coba kembali beberapa detik lagi.",
    };
  }

  try {
    const saved = await fetchAndPersistClinicalProfile({
      existing,
      query,
      canonicalInnName: existing?.inn_name ?? resolvedCanonical.innName,
      usanName:
        existing?.usan_name ??
        resolvedCanonical.usanName ??
        rxNavResult?.canonicalName ??
        preloadedOpenFda?.genericNames[0] ??
        null,
      slug: existing?.slug ?? resolvedCanonical.slug,
      rxcui: resolvedRxcui,
      extraSynonyms: dedupeCaseInsensitive([
        query,
        ...resolvedCanonical.synonyms,
        ...(rxNavResult?.synonyms ?? []),
      ]),
      preloadedOpenFdaLabel: preloadedOpenFda,
      deps,
    });

    return {
      found: true,
      mode: "generic",
      source: "discovered",
      refreshTriggered: false,
      ingredient: saved,
    };
  } finally {
    await deps.releaseLock(lockKey);
  }
}

function extractSubstanceNamesFromLabel(label: OpenFdaLabelData): string[] {
  if (label.substanceNames.length > 0) {
    return dedupeCaseInsensitive(label.substanceNames);
  }

  const splitGeneric: string[] = [];
  for (const name of label.genericNames) {
    const parts = name.split(/\s*(?:,|\/|\band\b|;|\+)\s*/i);
    for (const part of parts) {
      const cleaned = normalizeWhitespace(part);
      if (cleaned) splitGeneric.push(cleaned);
    }
  }
  return dedupeCaseInsensitive(splitGeneric);
}

export async function discoverBrandDrug(
  rawQuery: string,
  deps: DrugLazyCacheDeps,
  options: DiscoveryOptions = {},
): Promise<BrandDiscoveryResult> {
  const query = normalizeWhitespace(rawQuery);

  // 1. Check local drug_products first
  const localBrand = await deps.findLocalBrand(query);
  if (localBrand) {
    // Trigger background refresh for any stale (>180d) linked ingredients
    const nowMs = deps.now();
    for (const ing of localBrand.ingredients) {
      if (ing.clinical_synced_at && isClinicalSyncStale(ing.clinical_synced_at, nowMs)) {
        const refreshTask = () => refreshStaleIngredientInBackground(ing, deps);
        if (options.scheduleBackground) {
          options.scheduleBackground(refreshTask);
        } else {
          void refreshTask();
        }
      }
    }

    return {
      found: true,
      mode: "brand",
      source: "cache",
      product: localBrand.product,
      ingredients: localBrand.ingredients,
    };
  }

  // 2. openFDA Brand Fallback: check openfda.brand_name
  const fdaBrandLabel = await deps.fetchOpenFdaByBrand(query);
  if (!fdaBrandLabel) {
    return {
      found: false,
      mode: "brand",
      query,
      suggestBrandFlow: true,
    };
  }

  const substances = extractSubstanceNamesFromLabel(fdaBrandLabel);
  if (substances.length === 0) {
    return {
      found: false,
      mode: "brand",
      query,
      suggestBrandFlow: true,
    };
  }

  const isSingleIngredient = substances.length === 1;
  const resolvedIngredients: ActiveIngredientRecord[] = [];

  for (const substance of substances) {
    const genericResult = await discoverGenericDrug(substance, deps, {
      scheduleBackground: options.scheduleBackground,
      preloadedOpenFdaLabel: isSingleIngredient ? fdaBrandLabel : undefined,
    });
    if (genericResult.found) {
      resolvedIngredients.push(genericResult.ingredient);
    }
  }

  if (resolvedIngredients.length === 0) {
    return {
      found: false,
      mode: "brand",
      query,
      suggestBrandFlow: true,
    };
  }

  const matchedBrandName = fdaBrandLabel.brandNames[0] ?? query;
  const sourceKey = generateDeterministicSourceKey(
    "openfda_global",
    matchedBrandName,
    fdaBrandLabel.manufacturer,
    fdaBrandLabel.dosageForm,
  );
  const productSlug = slugify(matchedBrandName) || `openfda-${sourceKey.slice(-8)}`;

  const savedProduct = await deps.upsertBrandProduct({
    slug: productSlug,
    source_key: sourceKey,
    source_type: "openfda_global",
    brand_name: matchedBrandName,
    manufacturer: fdaBrandLabel.manufacturer,
    dosage_form: fdaBrandLabel.dosageForm,
    packaging: null,
    nie_bpom: null,
    is_generic_branded: false,
  });

  await deps.upsertProductIngredients(
    savedProduct.id,
    resolvedIngredients.map((ing) => ({
      ingredient_id: ing.id,
      strength_value: null,
      strength_unit: null,
    })),
  );

  return {
    found: true,
    mode: "brand",
    source: "openfda_global",
    product: savedProduct,
    ingredients: resolvedIngredients,
  };
}

// ============================================================================
// Live External API Adapters (RxNav, openFDA, NCBI LactMed, Gemini)
// ============================================================================

async function fetchJsonSafe<T>(url: string): Promise<T | null> {
  try {
    const response = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(EXTERNAL_FETCH_TIMEOUT_MS),
      cache: "no-store",
    });
    if (!response.ok) {
      return null;
    }
    return (await response.json()) as T;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`[drug-lazy-cache] Gagal fetch JSON dari ${url}:`, message);
    return null;
  }
}

async function fetchTextSafe(url: string): Promise<string | null> {
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(EXTERNAL_FETCH_TIMEOUT_MS),
      cache: "no-store",
    });
    if (!response.ok) {
      return null;
    }
    return await response.text();
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`[drug-lazy-cache] Gagal fetch text dari ${url}:`, message);
    return null;
  }
}

async function resolveRxNavIngredientFromRxcui(
  rxcui: string,
): Promise<RxNavValidationResult | null> {
  const propsJson = await fetchJsonSafe<{
    properties?: { rxcui?: string; name?: string; synonym?: string; tty?: string };
  }>(`https://rxnav.nlm.nih.gov/REST/rxcui/${encodeURIComponent(rxcui)}/properties.json`);

  const props = propsJson?.properties;
  if (!props?.rxcui || !props.name) {
    return null;
  }

  let ingredientRxcui = props.rxcui;
  let ingredientName = props.name;
  const synonyms: string[] = [];

  if (props.synonym) {
    synonyms.push(props.synonym);
  }

  // If the matched concept is a product/brand/salt form, map up to canonical Ingredient (IN)
  if (props.tty !== "IN" && props.tty !== "PIN") {
    const related = await fetchJsonSafe<{
      relatedGroup?: {
        conceptGroup?: Array<{
          tty?: string;
          conceptProperties?: Array<{ rxcui?: string; name?: string; synonym?: string }>;
        }>;
      };
    }>(`https://rxnav.nlm.nih.gov/REST/rxcui/${encodeURIComponent(rxcui)}/related.json?tty=IN`);

    const inGroup = related?.relatedGroup?.conceptGroup?.find((g) => g.tty === "IN");
    const firstIn = inGroup?.conceptProperties?.[0];
    if (!firstIn?.rxcui || !firstIn.name) {
      return null;
    }
    ingredientRxcui = firstIn.rxcui;
    ingredientName = firstIn.name;
    if (firstIn.synonym) synonyms.push(firstIn.synonym);
  }

  return {
    rxcui: ingredientRxcui,
    canonicalName: normalizeWhitespace(ingredientName),
    synonyms: dedupeCaseInsensitive(synonyms, ingredientName),
  };
}

export async function validateDrugWithRxNav(term: string): Promise<RxNavValidationResult | null> {
  const cleaned = normalizeWhitespace(term);
  if (cleaned.length < 2) return null;

  // 1. Exact / normalized match
  const exact = await fetchJsonSafe<{
    idGroup?: { rxnormId?: string[] };
  }>(`https://rxnav.nlm.nih.gov/REST/rxcui.json?name=${encodeURIComponent(cleaned)}&search=2`);

  const exactId = exact?.idGroup?.rxnormId?.[0];
  if (exactId) {
    const resolved = await resolveRxNavIngredientFromRxcui(exactId);
    if (resolved) return resolved;
  }

  // 2. High-confidence approximate match (anti-spam: require score >= 75 + valid IN/PIN concept)
  const approx = await fetchJsonSafe<{
    approximateGroup?: {
      candidate?: Array<{ rxcui?: string; score?: string; name?: string }>;
    };
  }>(
    `https://rxnav.nlm.nih.gov/REST/approximateTerm.json?term=${encodeURIComponent(cleaned)}&maxEntries=5`,
  );

  const candidates = approx?.approximateGroup?.candidate ?? [];
  for (const candidate of candidates) {
    const score = Number(candidate.score ?? "0");
    if (!candidate.rxcui || !Number.isFinite(score) || score < 75) {
      continue;
    }
    const resolved = await resolveRxNavIngredientFromRxcui(candidate.rxcui);
    if (resolved) {
      return resolved;
    }
  }

  return null;
}

interface RawOpenFdaResult {
  set_id?: string;
  openfda?: {
    brand_name?: string[];
    generic_name?: string[];
    substance_name?: string[];
    manufacturer_name?: string[];
    route?: string[];
    pharm_class_epc?: string[];
    rxcui?: string[];
  };
  indications_and_usage?: string[];
  dosage_and_administration?: string[];
  dosage_forms_and_strengths?: string[];
  pediatric_use?: string[];
  use_in_specific_populations?: string[];
  adverse_reactions?: string[];
  pregnancy?: string[];
  nursing_mothers?: string[];
  lactation?: string[];
  drug_interactions?: string[];
}

function mapRawOpenFdaLabel(raw: RawOpenFdaResult, fallbackQueryUrl: string): OpenFdaLabelData {
  const setId = raw.set_id ?? null;
  const citationUrl = setId
    ? `https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=${encodeURIComponent(setId)}`
    : fallbackQueryUrl;

  const nursingText = joinOpenFdaField(raw.nursing_mothers ?? raw.lactation, 2500);

  return {
    setId,
    citationUrl,
    brandNames: raw.openfda?.brand_name ?? [],
    genericNames: raw.openfda?.generic_name ?? [],
    substanceNames: raw.openfda?.substance_name ?? [],
    manufacturer: raw.openfda?.manufacturer_name?.[0] ?? null,
    dosageForm:
      raw.openfda?.route?.[0] ??
      (raw.dosage_forms_and_strengths?.[0]
        ? truncateSection(raw.dosage_forms_and_strengths[0], 80)
        : null),
    pharmClass: raw.openfda?.pharm_class_epc?.[0] ?? null,
    rxcui: raw.openfda?.rxcui?.[0] ?? null,
    indicationsAndUsage: joinOpenFdaField(raw.indications_and_usage, 2500),
    dosageAndAdministration: joinOpenFdaField(raw.dosage_and_administration, 4000),
    pediatricUse: joinOpenFdaField(raw.pediatric_use, 2000),
    specificPopulations: joinOpenFdaField(raw.use_in_specific_populations, 2500),
    adverseReactions: joinOpenFdaField(raw.adverse_reactions, 2500),
    pregnancy: joinOpenFdaField(raw.pregnancy, 2000),
    nursingMothers: nursingText,
    drugInteractions: joinOpenFdaField(raw.drug_interactions, 12000),
  };
}

function buildOpenFdaUrl(searchClause: string, limit: number): string {
  const apiKey = process.env.OPENFDA_API_KEY?.trim();
  const keyParam = apiKey ? `&api_key=${encodeURIComponent(apiKey)}` : "";
  return `https://api.fda.gov/drug/label.json?search=${encodeURIComponent(searchClause)}&limit=${limit}${keyParam}`;
}

function matchesTermStrictly(values: string[], target: string): boolean {
  const targetNorm = normalizeWhitespace(target).toLowerCase();
  return values.some((val) => {
    const lower = normalizeWhitespace(val).toLowerCase();
    if (lower === targetNorm) return true;
    const escaped = targetNorm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?:^|[\\s,/+-])${escaped}(?:$|[\\s,/+-])`, "i").test(lower);
  });
}

function scoreOpenFdaLabelRichness(raw: RawOpenFdaResult): number {
  let score = 0;
  if ((raw.openfda?.substance_name?.length ?? 0) === 1) score += 3;
  if (raw.dosage_and_administration?.length) score += 4;
  if (raw.indications_and_usage?.length) score += 2;
  if (raw.drug_interactions?.length) score += 2;
  if (raw.adverse_reactions?.length) score += 1;
  if (raw.pregnancy?.length) score += 1;
  return score;
}

export async function fetchOpenFdaLabelByGeneric(
  term: string,
  options?: { strictNameValidation?: boolean },
): Promise<OpenFdaLabelData | null> {
  const safe = sanitizeOpenFdaTerm(term);
  if (safe.length < 2) return null;

  const searchClause = `openfda.generic_name:"${safe}" OR openfda.substance_name:"${safe}"`;
  const url = buildOpenFdaUrl(searchClause, 5);
  const json = await fetchJsonSafe<{ results?: RawOpenFdaResult[] }>(url);
  const results = json?.results ?? [];
  if (results.length === 0) return null;

  const filtered = options?.strictNameValidation
    ? results.filter((item) =>
        matchesTermStrictly(
          [...(item.openfda?.generic_name ?? []), ...(item.openfda?.substance_name ?? [])],
          safe,
        ),
      )
    : results;

  if (filtered.length === 0) return null;

  filtered.sort((a, b) => scoreOpenFdaLabelRichness(b) - scoreOpenFdaLabelRichness(a));
  return mapRawOpenFdaLabel(
    filtered[0],
    `https://api.fda.gov/drug/label.json?search=${encodeURIComponent(searchClause)}&limit=1`,
  );
}

export async function fetchOpenFdaLabelByBrand(
  brandName: string,
): Promise<OpenFdaLabelData | null> {
  const safe = sanitizeOpenFdaTerm(brandName);
  if (safe.length < 2) return null;

  const searchClause = `openfda.brand_name:"${safe}"`;
  const url = buildOpenFdaUrl(searchClause, 5);
  const json = await fetchJsonSafe<{ results?: RawOpenFdaResult[] }>(url);
  const results = json?.results ?? [];
  if (results.length === 0) return null;

  const matched = results.filter((item) =>
    matchesTermStrictly(item.openfda?.brand_name ?? [], safe),
  );
  if (matched.length === 0) return null;

  matched.sort((a, b) => scoreOpenFdaLabelRichness(b) - scoreOpenFdaLabelRichness(a));
  return mapRawOpenFdaLabel(
    matched[0],
    `https://api.fda.gov/drug/label.json?search=${encodeURIComponent(searchClause)}&limit=1`,
  );
}

function stripXmlTags(xml: string): string {
  return normalizeWhitespace(
    xml
      .replace(/<[^>]+>/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'"),
  );
}

export function parseLactMedXmlSummary(xml: string): string {
  if (!xml || !xml.trim()) return "";

  // NCBI Bookshelf efetch often returns only an <IdList><Id>...</Id></IdList> wrapper without chapter text.
  if (/<IdList\b/i.test(xml) && !/<sec\b/i.test(xml) && !/<p\b/i.test(xml)) {
    return "";
  }

  const summarySectionMatch = xml.match(
    /<sec[^>]*>\s*<title[^>]*>[^<]*Summary of Use during Lactation[^<]*<\/title>([\s\S]*?)<\/sec>/i,
  );
  if (summarySectionMatch) {
    return truncateSection(stripXmlTags(summarySectionMatch[1]), 2500);
  }

  if (/<p\b/i.test(xml)) {
    return truncateSection(stripXmlTags(xml.slice(0, 8000)), 2500);
  }

  return "";
}

export async function fetchNcbiLactMed(drugName: string): Promise<LactMedData | null> {
  const safe = sanitizeOpenFdaTerm(drugName);
  if (safe.length < 2) return null;

  const apiKey = process.env.NCBI_API_KEY?.trim();
  const keyParam = apiKey ? `&api_key=${encodeURIComponent(apiKey)}` : "";

  const searchTerm = `"${safe}"[Title] AND lactmed[Book]`;
  const searchUrl = `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=books&term=${encodeURIComponent(searchTerm)}&retmode=json&retmax=3${keyParam}`;
  const searchJson = await fetchJsonSafe<{
    esearchresult?: { idlist?: string[] };
  }>(searchUrl);

  const uid = searchJson?.esearchresult?.idlist?.[0];
  if (!uid) return null;

  const summaryUrl = `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=books&id=${encodeURIComponent(uid)}&retmode=json${keyParam}`;
  const summaryJson = await fetchJsonSafe<{
    result?: Record<string, { title?: string; accessionid?: string; chapteraccessionid?: string }>;
  }>(summaryUrl);

  const entry = summaryJson?.result?.[uid];
  const accessionId = entry?.accessionid ?? entry?.chapteraccessionid ?? null;
  const title = entry?.title ?? safe;
  const citationUrl = accessionId
    ? `https://www.ncbi.nlm.nih.gov/books/${encodeURIComponent(accessionId)}/`
    : "https://www.ncbi.nlm.nih.gov/books/NBK501922/";

  const efetchUrl = `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=books&id=${encodeURIComponent(uid)}&retmode=xml${keyParam}`;
  const xml = await fetchTextSafe(efetchUrl);
  const summaryText = xml ? parseLactMedXmlSummary(xml) : "";

  return {
    accessionId,
    title,
    summaryText,
    citationUrl,
  };
}

export const DEFAULT_GEMINI_FLASH_MODELS = [
  "gemini-3.6-flash",
  "gemini-3.5-flash-lite",
  "gemini-3.5-flash",
  "gemini-3.8-flash",
  "gemini-flash-latest",
] as const;

const GEMINI_ATTEMPT_TIMEOUT_MS = 18_000;

function resolveThinkingConfigForModel(
  modelId: string,
): { thinkingLevel: "minimal" | "low" } | undefined {
  if (/^gemini-3\.[56]-flash(?:-lite)?$/.test(modelId) || modelId === "gemini-flash-lite-latest") {
    return { thinkingLevel: "minimal" };
  }
  if (/^gemini-3\.[78]-flash$/.test(modelId)) {
    return { thinkingLevel: "low" };
  }
  return undefined;
}

export function resolveGeminiApiKey(
  env: Record<string, string | undefined> = process.env,
): string | null {
  const explicitKey = env.GEMINI_API_KEY?.trim();
  if (explicitKey) return explicitKey;

  const fallbackKey = env.GOOGLE_GENERATIVE_AI_API_KEY?.trim();
  if (fallbackKey) return fallbackKey;

  return null;
}

export function resolveGeminiFlashModelCandidates(
  env: Record<string, string | undefined> = process.env,
): string[] {
  const configured = env.GEMINI_FLASH_MODEL?.trim();
  const raw = configured
    ? [configured, ...DEFAULT_GEMINI_FLASH_MODELS]
    : [...DEFAULT_GEMINI_FLASH_MODELS];

  return Array.from(new Set(raw.filter(Boolean)));
}

function extractHttpStatusCode(error: unknown): number | null {
  if (!error || typeof error !== "object") return null;
  const record = error as Record<string, unknown>;
  if (typeof record.statusCode === "number") return record.statusCode;
  if (typeof record.status === "number") return record.status;
  if (record.lastError) {
    const nested = extractHttpStatusCode(record.lastError);
    if (nested !== null) return nested;
  }
  if (record.cause) {
    return extractHttpStatusCode(record.cause);
  }
  return null;
}

export function isRecoverableGeminiModelError(error: unknown): boolean {
  const statusCode = extractHttpStatusCode(error);
  if (statusCode !== null) {
    if ([401, 403].includes(statusCode)) return false;
    if ([404, 429, 500, 502, 503, 504].includes(statusCode)) return true;
  }

  if (error instanceof Error) {
    if (error.name === "AbortError" || error.name === "TimeoutError") {
      return true;
    }
    const msg = error.message.toLowerCase();
    if (
      msg.includes("no longer available") ||
      msg.includes("not found") ||
      msg.includes("high demand") ||
      msg.includes("unavailable") ||
      msg.includes("overloaded") ||
      msg.includes("aborted due to timeout")
    ) {
      return true;
    }
  }

  return false;
}

export async function runWithGeminiModelFallback<T>(
  modelIds: readonly string[],
  runner: (modelId: string) => Promise<T>,
): Promise<T> {
  if (modelIds.length === 0) {
    throw new Error("Daftar model Gemini tidak boleh kosong.");
  }

  let lastError: unknown = null;

  for (let i = 0; i < modelIds.length; i++) {
    const modelId = modelIds[i];
    try {
      return await runner(modelId);
    } catch (error: unknown) {
      lastError = error;
      const hasNext = i < modelIds.length - 1;
      if (!hasNext || !isRecoverableGeminiModelError(error)) {
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      console.warn(
        `[drug-lazy-cache] Model Gemini "${modelId}" tidak tersedia/sibuk (${message}). Beralih ke model cadangan "${modelIds[i + 1]}".`,
      );
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error("Seluruh model Gemini cadangan gagal merespons.");
}

export async function summarizeClinicalMonographWithGemini(input: {
  drugName: string;
  combinedSourceText: string;
}): Promise<ClinicalMonographSummary> {
  const apiKey = resolveGeminiApiKey();
  if (!apiKey) {
    throw new Error(
      "GEMINI_API_KEY belum dikonfigurasi di environment server untuk ETL Lazy Caching.",
    );
  }

  const googleProvider = createGoogleGenerativeAI({ apiKey });
  const modelCandidates = resolveGeminiFlashModelCandidates();

  const systemPrompt = [
    "Anda adalah apoteker klinis senior yang menyusun ringkasan monografi obat dalam Bahasa Indonesia baku kefarmasian.",
    "ATURAN KESELAMATAN MUTLAK:",
    "1. Gunakan HANYA fakta yang tertulis eksplisit di dalam teks referensi openFDA dan NCBI LactMed yang diberikan.",
    `2. Jika suatu bagian tidak tersedia pada referensi, kembalikan tepat string: "${MISSING_REFERENCE_FALLBACK}". Dilarang mengarang informasi dari memori.`,
    "3. Pertahankan SEMUA angka dosis, rentang, interval, dan satuan klinis (mg, mcg, g, mL, IU, jam, /kg, dosis maksimal harian/tunggal) secara PERSIS tanpa membulatkan atau mengubah digit.",
    "4. Jangan menambahkan angka dosis baru yang tidak ada di referensi sumber.",
  ].join("\n");

  const userPrompt = `Susun ringkasan monografi klinis Bahasa Indonesia untuk zat aktif "${input.drugName}" berdasarkan referensi resmi berikut:\n\n<REFERENCE_DATA>\n${input.combinedSourceText}\n</REFERENCE_DATA>`;

  return runWithGeminiModelFallback(modelCandidates, async (modelId) => {
    const thinkingConfig = resolveThinkingConfigForModel(modelId);
    const result = await generateText({
      model: googleProvider(modelId),
      temperature: 0,
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(GEMINI_ATTEMPT_TIMEOUT_MS),
      providerOptions: thinkingConfig ? { google: { thinkingConfig } } : undefined,
      output: Output.object({
        schema: clinicalMonographSummarySchema,
      }),
      system: systemPrompt,
      prompt: userPrompt,
    });

    return result.output;
  });
}

// ============================================================================
// Default Supabase-backed Dependencies Factory
// ============================================================================

function isMissingRpcError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return (
    error.code === "PGRST202" ||
    error.code === "42883" ||
    Boolean(error.message?.includes("Could not find the function"))
  );
}

const INGREDIENT_SELECT_COLUMNS =
  "id, slug, inn_name, usan_name, rxcui, atc_code, drug_class, indications, adult_dosing, pediatric_dosing, renal_hepatic_adjustment, adverse_effects, pregnancy_profile, lactation_profile, raw_openfda_interactions, source_citations, needs_review, clinical_synced_at";

export function createDefaultDrugLazyCacheDeps(
  supabaseAdmin: SupabaseClient,
): DrugLazyCacheDeps {
  return {
    async findLocalIngredient(query: string, rxcui?: string | null) {
      if (rxcui) {
        const { data, error } = await supabaseAdmin
          .from("active_ingredients")
          .select(INGREDIENT_SELECT_COLUMNS)
          .eq("rxcui", rxcui)
          .maybeSingle();
        if (error) {
          throw new Error(`Gagal mencari active_ingredients via rxcui: ${error.message}`);
        }
        if (data) return data as unknown as ActiveIngredientRecord;
      }

      const candidateSlug = slugify(query);
      const escaped = escapeIlikePattern(query);

      const { data: direct, error: directError } = await supabaseAdmin
        .from("active_ingredients")
        .select(INGREDIENT_SELECT_COLUMNS)
        .or(`slug.eq.${candidateSlug},inn_name.ilike.${escaped},usan_name.ilike.${escaped}`)
        .limit(1)
        .maybeSingle();

      if (directError) {
        throw new Error(`Gagal mencari active_ingredients lokal: ${directError.message}`);
      }
      if (direct) return direct as unknown as ActiveIngredientRecord;

      const { data: synRow, error: synError } = await supabaseAdmin
        .from("ingredient_synonyms")
        .select(`active_ingredients (${INGREDIENT_SELECT_COLUMNS})`)
        .ilike("synonym_term", escaped)
        .limit(1)
        .maybeSingle();

      if (synError) {
        throw new Error(`Gagal mencari ingredient_synonyms lokal: ${synError.message}`);
      }

      const linked = (synRow as { active_ingredients?: unknown } | null)?.active_ingredients;
      if (Array.isArray(linked)) {
        return (linked[0] as ActiveIngredientRecord | undefined) ?? null;
      }
      return (linked as ActiveIngredientRecord | null) ?? null;
    },

    async findLocalIngredientById(id: string) {
      const { data, error } = await supabaseAdmin
        .from("active_ingredients")
        .select(INGREDIENT_SELECT_COLUMNS)
        .eq("id", id)
        .maybeSingle();
      if (error) {
        throw new Error(`Gagal membaca active_ingredients berdasarkan id: ${error.message}`);
      }
      return (data as unknown as ActiveIngredientRecord | null) ?? null;
    },

    async findLocalBrand(query: string) {
      const candidateSlug = slugify(query);
      const escaped = escapeIlikePattern(query);

      const { data, error } = await supabaseAdmin
        .from("drug_products")
        .select(
          `
          id, slug, source_key, source_type, brand_name, manufacturer,
          dosage_form, packaging, nie_bpom, is_generic_branded, registration_status,
          product_ingredients (
            active_ingredients (${INGREDIENT_SELECT_COLUMNS})
          )
        `,
        )
        .or(`slug.eq.${candidateSlug},brand_name.ilike.${escaped}`)
        .limit(1)
        .maybeSingle();

      if (error) {
        throw new Error(`Gagal mencari drug_products lokal: ${error.message}`);
      }
      if (!data) return null;

      const row = data as unknown as DrugProductRecord & {
        product_ingredients?: Array<{
          active_ingredients: ActiveIngredientRecord | ActiveIngredientRecord[] | null;
        }>;
      };

      const ingredients: ActiveIngredientRecord[] = [];
      for (const link of row.product_ingredients ?? []) {
        const ing = Array.isArray(link.active_ingredients)
          ? link.active_ingredients[0]
          : link.active_ingredients;
        if (ing) ingredients.push(ing);
      }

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

      return { product, ingredients };
    },

    async upsertIngredient(payload: UpsertIngredientPayload) {
      const { id, ...columns } = payload;

      if (id) {
        const { data, error } = await supabaseAdmin
          .from("active_ingredients")
          .update(columns)
          .eq("id", id)
          .select(INGREDIENT_SELECT_COLUMNS)
          .single();

        if (error) {
          throw new Error(`Gagal memperbarui active_ingredients: ${error.message}`);
        }
        return data as unknown as ActiveIngredientRecord;
      }

      const { data, error } = await supabaseAdmin
        .from("active_ingredients")
        .upsert(columns, { onConflict: "slug" })
        .select(INGREDIENT_SELECT_COLUMNS)
        .single();

      if (error) {
        throw new Error(`Gagal menyimpan active_ingredients: ${error.message}`);
      }
      return data as unknown as ActiveIngredientRecord;
    },

    async upsertSynonyms(ingredientId: string, synonyms: string[]) {
      const rows = synonyms.map((term) => ({
        ingredient_id: ingredientId,
        synonym_term: term,
      }));
      if (rows.length === 0) return;

      const { error } = await supabaseAdmin.from("ingredient_synonyms").upsert(rows, {
        onConflict: "ingredient_id,synonym_term",
        ignoreDuplicates: true,
      });

      if (error) {
        throw new Error(`Gagal menyimpan ingredient_synonyms: ${error.message}`);
      }
    },

    async upsertBrandProduct(payload: UpsertBrandProductPayload) {
      // Ensure slug doesn't collide with a different product's source_key
      let finalSlug = payload.slug;
      const { data: slugCollision } = await supabaseAdmin
        .from("drug_products")
        .select("source_key")
        .eq("slug", finalSlug)
        .maybeSingle();

      if (slugCollision && slugCollision.source_key !== payload.source_key) {
        finalSlug = `${finalSlug}-${payload.source_key.slice(-6)}`;
      }

      const { data, error } = await supabaseAdmin
        .from("drug_products")
        .upsert(
          {
            ...payload,
            slug: finalSlug,
            registration_status: "Aktif",
          },
          { onConflict: "source_key" },
        )
        .select(
          "id, slug, source_key, source_type, brand_name, manufacturer, dosage_form, packaging, nie_bpom, is_generic_branded, registration_status",
        )
        .single();

      if (error) {
        throw new Error(`Gagal menyimpan drug_products (${payload.source_type}): ${error.message}`);
      }
      return data as unknown as DrugProductRecord;
    },

    async upsertProductIngredients(productId: string, links: ProductIngredientLinkInput[]) {
      if (links.length === 0) return;
      const rows = links.map((link) => ({
        product_id: productId,
        ingredient_id: link.ingredient_id,
        strength_value: link.strength_value,
        strength_unit: link.strength_unit,
      }));

      const { error } = await supabaseAdmin.from("product_ingredients").upsert(rows, {
        onConflict: "product_id,ingredient_id",
      });

      if (error) {
        throw new Error(`Gagal menautkan product_ingredients: ${error.message}`);
      }
    },

    async acquireLock(lockKey: string, ttlSeconds: number) {
      const { data, error } = await supabaseAdmin.rpc("acquire_ingredient_fetch_lock", {
        p_lock_key: lockKey,
        p_ttl_seconds: ttlSeconds,
      });

      if (!error) {
        return Boolean(data);
      }

      if (!isMissingRpcError(error)) {
        throw new Error(`Gagal mengambil lock ingredient_fetch_locks: ${error.message}`);
      }

      // Fallback when migration 002 RPC hasn't been applied yet
      const cutoffIso = new Date(Date.now() - ttlSeconds * 1000).toISOString();
      await supabaseAdmin
        .from("ingredient_fetch_locks")
        .delete()
        .eq("lock_key", lockKey)
        .lt("locked_at", cutoffIso);

      const { error: insertError } = await supabaseAdmin
        .from("ingredient_fetch_locks")
        .insert({ lock_key: lockKey, locked_at: new Date().toISOString() });

      if (!insertError) return true;
      if (insertError.code === "23505") return false;
      throw new Error(`Gagal membuat lock ingredient_fetch_locks: ${insertError.message}`);
    },

    async releaseLock(lockKey: string) {
      const { error } = await supabaseAdmin
        .from("ingredient_fetch_locks")
        .delete()
        .eq("lock_key", lockKey);
      if (error) {
        console.error(`[drug-lazy-cache] Gagal melepas lock ${lockKey}:`, error.message);
      }
    },

    validateWithRxNav: validateDrugWithRxNav,
    fetchOpenFdaByGeneric: fetchOpenFdaLabelByGeneric,
    fetchOpenFdaByBrand: fetchOpenFdaLabelByBrand,
    fetchLactMed: fetchNcbiLactMed,
    summarizeWithGemini: summarizeClinicalMonographWithGemini,
    sleep: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
  };
}
