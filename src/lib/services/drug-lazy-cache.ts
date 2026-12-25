import { generateText, Output } from "ai";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import {
  createGeminiGoogleProvider,
  DEFAULT_GEMINI_FLASH_MODELS,
  isRecoverableGeminiModelError,
  resolveGeminiModelCandidates,
  resolveServerGeminiApiKey,
  runGeminiProfileWithFallback,
  runWithGeminiModelFallback,
} from "@/lib/ai/gemini-models";
import { validateClinicalNumbers } from "@/lib/ai/guardrails";
import {
  clinicalMonographSummarySchema,
  MISSING_REFERENCE_FALLBACK,
  type ClinicalMonographSummary,
} from "@/lib/ai/schemas";
import {
  CURRENT_MONOGRAPH_SCHEMA_VERSION,
  isVerifiedHttpUrl,
  needsMonographSchemaUpgrade,
  verifySectionCitations,
  type MonographSectionKey,
  type RegisteredEvidenceSource,
  type SectionCitation,
  type SectionCitationsMap,
  type StructuredDosingProfile,
} from "@/lib/clinical/monograph-dosing";
import {
  ROUTE_GROUPS,
  buildOpenFdaRouteFilterClause,
  buildRouteSeparatedSlug,
  getRouteLabelId,
  isLocalOrMinimalSystemicRoute,
  isSpecificRouteGroup,
  mapIndonesianDosageFormToRouteGroup,
  mapOpenFdaRoutesToGroups,
  matchesOpenFdaLabelRouteGroup,
  normalizeBaseIngredientName,
  normalizeRouteGroup,
  resolveMoleculeBaseKey,
  type RouteGroup,
} from "@/lib/clinical/route-taxonomy";
import {
  canonicalizeIngredientName,
  dedupeCaseInsensitive,
  generateDeterministicSourceKey,
  mergeCitations,
  normalizeWhitespace,
  slugify,
  type DrugProductSourceOrigin,
  type DrugProductSourceType,
  type SourceCitation,
} from "@/lib/drugs/normalize";
import {
  buildDailyMedSectionUrl,
  extractHtmlTableToClinicalText,
  fetchTavilyDrugsComDosage,
  fetchTavilySmpcDosage,
  isPediatricDisclaimerWithoutDose,
  resolveMultiPassDosingEvidence,
  type MultiPassDosingInput,
  type MultiPassDosingResolution,
} from "@/lib/services/dosing-grounding";

export const CLINICAL_REFRESH_TTL_DAYS = 180;
export const LOCK_TTL_SECONDS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const EXTERNAL_FETCH_TIMEOUT_MS = 8_000;
const MAX_EVIDENCE_SNIPPET_CHARS = 220;
const TGA_OFFICIAL_PREGNANCY_URL =
  "https://www.tga.gov.au/products/medicines/find-information-about-medicine/prescribing-medicines-pregnancy-database";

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
  route: z.enum(ROUTE_GROUPS).optional(),
  upgradeIfOutdated: z.boolean().optional().default(false),
  forceRefresh: z.boolean().optional().default(false),
});

export type DrugDiscoverInput = z.infer<typeof drugDiscoverInputSchema>;

export interface ActiveIngredientRecord {
  id: string;
  slug: string;
  base_name_norm?: string | null;
  route_group?: RouteGroup;
  route_label_id?: string;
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
  dosing_profile?: StructuredDosingProfile | null;
  section_citations?: SectionCitationsMap;
  monograph_schema_version?: number;
  needs_review: boolean;
  clinical_synced_at: string | null;
}

export interface DrugProductRecord {
  id: string;
  slug: string;
  source_key: string;
  source_type: DrugProductSourceType;
  source_origin?: DrugProductSourceOrigin;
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
}

export interface RxNavValidationResult {
  rxcui: string;
  canonicalName: string;
  synonyms: string[];
}

export type FdaPregnancyFormat = "legacy_letter" | "pllr" | "unavailable";
export type FdaPregnancyLetter = "A" | "B" | "C" | "D" | "X";

export interface ExtractedFdaPregnancyProfile {
  format: FdaPregnancyFormat;
  category: FdaPregnancyLetter | null;
  raw_text: string | null;
}

export interface StoredFdaPregnancyProfile extends ExtractedFdaPregnancyProfile {
  risk_summary_id: string | null;
  source_url: string | null;
}

export interface OpenFdaPregnancyInput {
  pregnancy?: string | string[] | null;
  teratogenicEffects?: string | null;
  teratogenic_effects?: string | string[] | null;
  pregnancyOrBreastFeeding?: string | null;
  pregnancy_or_breast_feeding?: string | string[] | null;
}

export type OpenFdaLactationField =
  | "lactation"
  | "nursing_mothers"
  | "pregnancy_or_breast_feeding";

export type LactationSource = "lactmed" | "openfda" | "unavailable";
export type LactationSafetyStatus =
  | "safe"
  | "caution"
  | "avoid"
  | "info"
  | "unavailable";

export interface OpenFdaLactationInput {
  lactation?: string | string[] | null;
  nursingMothers?: string | null;
  nursing_mothers?: string | string[] | null;
  pregnancyOrBreastFeeding?: string | null;
  pregnancy_or_breast_feeding?: string | string[] | null;
}

export interface ExtractedFdaLactationProfile {
  available: boolean;
  openfda_field: OpenFdaLactationField | null;
  raw_text: string | null;
}

export type StoredLactationProfile = {
  source: LactationSource;
  status: LactationSafetyStatus;
  safety_level: string;
  summary: string | null;
  infant_monitoring: string | null;
  openfda_field: OpenFdaLactationField | null;
  raw_text: string | null;
  openfda_url: string | null;
  accession_id: string | null;
  lactmed_url: string | null;
  url: string | null;
};

export interface OpenFdaLabelData {
  setId: string | null;
  citationUrl: string;
  productType?: string | null;
  routes?: string[];
  brandNames: string[];
  genericNames: string[];
  substanceNames: string[];
  manufacturer: string | null;
  dosageForm: string | null;
  pharmClass: string | null;
  rxcui: string | null;
  indicationsAndUsage: string;
  dosageAndAdministration: string;
  dosageAndAdministrationTable?: string;
  pediatricUse: string;
  geriatricUse?: string;
  specificPopulations: string;
  adverseReactions: string;
  pregnancy: string;
  teratogenicEffects?: string;
  pregnancyOrBreastFeeding?: string;
  lactation?: string;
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
  base_name_norm?: string;
  route_group?: RouteGroup;
  route_label_id?: string;
  inn_name: string;
  usan_name: string | null;
  rxcui: string | null;
  atc_code?: string | null;
  drug_class: string | null;
  indications: string;
  adult_dosing: string;
  pediatric_dosing: string;
  renal_hepatic_adjustment: string;
  adverse_effects: Record<string, unknown>;
  pregnancy_profile: Record<string, unknown> | null;
  lactation_profile: StoredLactationProfile | Record<string, unknown>;
  raw_openfda_interactions: string | null;
  source_citations: SourceCitation[];
  dosing_profile?: StructuredDosingProfile | null;
  section_citations?: SectionCitationsMap;
  monograph_schema_version?: number;
  needs_review: boolean;
  clinical_synced_at: string;
}

export interface SiblingTgaProfileSnapshot {
  pregnancy_profile: Record<string, unknown> | null;
  source_citations: SourceCitation[];
  atc_code?: string | null;
}

export interface UpsertBrandProductPayload {
  slug: string;
  source_key: string;
  source_type: DrugProductSourceType;
  source_origin?: DrugProductSourceOrigin;
  source_url?: string | null;
  kfa_code?: string | null;
  verified_at?: string | null;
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
    routeGroup?: RouteGroup,
  ) => Promise<ActiveIngredientRecord | null>;
  findLocalIngredientById: (id: string) => Promise<ActiveIngredientRecord | null>;
  findSiblingTgaProfile?: (
    baseNameNorm: string,
  ) => Promise<SiblingTgaProfileSnapshot | null>;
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
    options?: { strictNameValidation?: boolean; routeGroup?: RouteGroup },
  ) => Promise<OpenFdaLabelData | null>;
  fetchOpenFdaByBrand: (brandName: string) => Promise<OpenFdaLabelData | null>;
  fetchLactMed: (drugName: string) => Promise<LactMedData | null>;
  resolveMultiPassDosing?: (
    input: MultiPassDosingInput,
  ) => Promise<MultiPassDosingResolution>;
  summarizeWithGemini: (input: {
    drugName: string;
    combinedSourceText: string;
    routeGroup?: RouteGroup;
    routeLabelId?: string;
    rxFdcCombinationLabel?: string | null;
    apiKey?: string | null;
    deprioritizeModelIds?: readonly string[];
    attemptTimeoutMs?: number;
  }) => Promise<ClinicalMonographSummary>;
  /**
   * Hook otorisasi AI opsional (dipanggil hanya tepat sebelum memanggil Gemini pada cache miss).
   * Digunakan oleh `/api/drugs/discover` untuk menegakkan `resolveAiAccess({ featureKey: "drug_info" })`
   * tanpa membebani obat yang sudah ada di cache Supabase.
   */
  resolveAiApiKey?: () => Promise<string>;
  /**
   * Hook preflight read-only opsional sebelum upgrade v1->v2 mengambil distributed lock
   * atau memanggil API eksternal berbayar (openFDA/LactMed/Tavily).
   * Wajib menolak tanpa memotong kuota harian apabila BYOK tidak tersedia atau kuota sudah habis.
   */
  preflightAiAccess?: () => Promise<void>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  pollIntervalMs?: number;
  maxPollAttempts?: number;
}

export interface DiscoveryOptions {
  scheduleBackground?: (task: () => Promise<void>) => void;
  preloadedOpenFdaLabel?: OpenFdaLabelData | null;
  routeGroup?: RouteGroup;
  upgradeIfOutdated?: boolean;
  forceRefresh?: boolean;
  onCachedRowMatched?: (ingredient: ActiveIngredientRecord) => void;
  deprioritizeModelIds?: readonly string[];
  attemptTimeoutMs?: number;
}

export type GenericDiscoveryResult =
  | {
      found: true;
      mode: "generic";
      source:
        | "cache"
        | "cache_stale_refreshing"
        | "cache_after_wait"
        | "discovered"
        | "upgraded";
      refreshTriggered: boolean;
      ingredient: ActiveIngredientRecord;
      upgradeSkippedReason?: "byok_required" | "quota_exceeded";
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

function flattenPregnancyField(value: string | string[] | null | undefined): string {
  if (typeof value === "string") {
    return normalizeWhitespace(value);
  }
  if (Array.isArray(value)) {
    return normalizeWhitespace(
      value
        .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
        .join("\n\n"),
    );
  }
  return "";
}

const OTC_CONSUMER_BOILERPLATE_PATTERNS: readonly RegExp[] = [
  /\bask\s+a\s+(?:health\s+professional|doctor|physician|pharmacist|doctor\s+or\s+pharmacist)\s+before\s+use\b/i,
  /\bconsult\s+a\s+(?:health\s+professional|doctor|physician|pharmacist|healthcare\s+provider)\s+before\s+use\b/i,
  /\bif\s+pregnant\s+or\s+breast\s*-?\s*feeding\s*,?\s*(?:ask|consult)\b/i,
  /\bstop\s+use\s+and\s+ask\s+a\s+doctor\b/i,
  /\bkeep\s+out\s+of\s+reach\s+of\s+children\b/i,
];

const CLINICAL_SUBSTANCE_EVIDENCE_PATTERNS: readonly RegExp[] = [
  /(?<!\b(?:TGA|Tga|tga|Australian|AUSTRALIAN|australian)\s)\b(?:Pregnancy|PREGNANCY|pregnancy)\s+(?:Category|CATEGORY|category)\s*(?:[:\-–—]\s*)?[ABCDX](?![0-9A-Za-z])/,
  /\b8\.[123]\s+(?:Pregnancy|Lactation|Nursing\s+Mothers)\b/i,
  /\b(?:Pregnancy\s+Risk\s+Summary|Teratogenic\s+Effects|Clinical\s+Considerations)\b/i,
  /\b(?:animal\s+(?:reproduction\s+)?stud(?:y|ies)|human\s+stud(?:y|ies)|epidemiolog(?:ic|ical)|clinical\s+(?:stud(?:y|ies)|trials?)|published\s+(?:data|literature|studies)|pharmacokinetic|placenta(?:l)?|excreted\s+in\s+(?:human|breast)\s+milk|present\s+in\s+(?:human|breast)\s+milk|concentration(?:s)?\s+in\s+(?:human\s+|breast\s*)?milk|relative\s+infant\s+dose|half-life|ductus\s+arteriosus|oligohydramnios|teratogen(?:ic|icity)?|congenital\s+malformation|birth\s+defects?|fetal\s+(?:harm|toxicity|risk)|mg\/kg|mcg\/mL|ng\/mL)\b/i,
];

const CLINICAL_LACTATION_SPECIFIC_PATTERNS: readonly RegExp[] = [
  /\b(?:human\s+milk|breast\s*milk|milk\s+production|milk\s+supply|lactation|breast\s*-?\s*fed\s+infants?|nursing\s+infants?|nursing\s+mothers?|discontinue\s+(?:nursing|breast\s*-?\s*feeding)|not\s+recommended\b[^.]{0,60}\b(?:breast\s*-?\s*feed(?:ing)?|nursing)|contraindicated\b[^.]{0,60}\b(?:breast\s*-?\s*feed(?:ing)?|nursing))\b/i,
];

/**
 * Mendeteksi teks boilerplate kemasan konsumen OTC ("Drug Facts") seperti
 * "If pregnant or breast-feeding, ask a health professional before use"
 * yang tidak memuat data klinis, studi, maupun farmakokinetik profesional.
 */
export function isOtcConsumerBoilerplate(text: string | null | undefined): boolean {
  if (!text) return false;
  const cleaned = normalizeWhitespace(text);
  if (!cleaned) return false;

  const hasConsumerPhrase = OTC_CONSUMER_BOILERPLATE_PATTERNS.some((pattern) =>
    pattern.test(cleaned),
  );
  if (!hasConsumerPhrase) {
    return false;
  }

  const hasClinicalSubstance = CLINICAL_SUBSTANCE_EVIDENCE_PATTERNS.some((pattern) =>
    pattern.test(cleaned),
  );
  return !hasClinicalSubstance;
}

const FDA_EXPLICIT_PREGNANCY_CATEGORY_REGEX =
  /(?<!\b(?:TGA|Tga|tga|Australian|AUSTRALIAN|australian)\s)\b(?:Pregnancy|PREGNANCY|pregnancy)\s+(?:Category|CATEGORY|category)\s*(?:[:\-–—]\s*)?([ABCDX])(?![0-9A-Za-z])/;

const FDA_SECTION_CATEGORY_REGEX =
  /(?<!\b(?:TGA|Tga|tga|Australian|AUSTRALIAN|australian|Child-Pugh|CHILD-PUGH|NYHA|WHO)\s)\b(?:Category|CATEGORY)\s*(?:[:\-–—]\s*)?([ABCDX])(?![0-9A-Za-z])/;

/**
 * Ekstraksi deterministik kategori kehamilan US FDA dari field kehamilan label openFDA
 * (`pregnancy`, `teratogenic_effects`, `pregnancy_or_breast_feeding`).
 * - Menolak teks boilerplate kemasan konsumen OTC (set `unavailable`, BUKAN `pllr`).
 * - Huruf A/B/C/D/X hanya diekstrak bila tertulis eksplisit pada teks resmi openFDA.
 * - Label modern PLLR (pasca-2015) tanpa huruf diklasifikasikan sebagai `format: "pllr"` dengan `category: null`.
 * - Tanpa teks kehamilan klinis -> `format: "unavailable", category: null, raw_text: null`.
 */
export function extractFdaPregnancyProfile(
  openFdaLabel: OpenFdaPregnancyInput | null | undefined,
): ExtractedFdaPregnancyProfile {
  if (!openFdaLabel) {
    return { format: "unavailable", category: null, raw_text: null };
  }

  const pregnancyText = flattenPregnancyField(openFdaLabel.pregnancy);
  const teratogenicText = flattenPregnancyField(
    openFdaLabel.teratogenicEffects ?? openFdaLabel.teratogenic_effects,
  );
  const pregnancyOrBfText = flattenPregnancyField(
    openFdaLabel.pregnancyOrBreastFeeding ?? openFdaLabel.pregnancy_or_breast_feeding,
  );

  const nonBoilerplateSections = [
    pregnancyText,
    teratogenicText,
    pregnancyOrBfText,
  ].filter((section) => section.length > 0 && !isOtcConsumerBoilerplate(section));

  const uniqueSections = dedupeCaseInsensitive(nonBoilerplateSections);

  if (uniqueSections.length === 0) {
    return { format: "unavailable", category: null, raw_text: null };
  }

  const combinedRawText = uniqueSections.join("\n\n");

  const primaryMatch = combinedRawText.match(FDA_EXPLICIT_PREGNANCY_CATEGORY_REGEX);
  const fallbackMatch = primaryMatch
    ? null
    : combinedRawText.match(FDA_SECTION_CATEGORY_REGEX);
  const matchedLetter = (primaryMatch?.[1] ?? fallbackMatch?.[1])?.toUpperCase();

  if (
    matchedLetter === "A" ||
    matchedLetter === "B" ||
    matchedLetter === "C" ||
    matchedLetter === "D" ||
    matchedLetter === "X"
  ) {
    return {
      format: "legacy_letter",
      category: matchedLetter,
      raw_text: combinedRawText,
    };
  }

  return {
    format: "pllr",
    category: null,
    raw_text: combinedRawText,
  };
}

/**
 * Ekstraksi deterministik teks menyusui dari label openFDA sesuai urutan prioritas:
 * 1. `lactation` (PLLR Section 8.2)
 * 2. `nursing_mothers` (label lama)
 * 3. `pregnancy_or_breast_feeding` (label OTC — hanya bila memuat informasi klinis, bukan boilerplate konsumen)
 */
export function extractFdaLactationProfile(
  openFdaLabel: OpenFdaLactationInput | null | undefined,
): ExtractedFdaLactationProfile {
  if (!openFdaLabel) {
    return { available: false, openfda_field: null, raw_text: null };
  }

  const lactationText = flattenPregnancyField(openFdaLabel.lactation);
  if (lactationText && !isOtcConsumerBoilerplate(lactationText)) {
    return {
      available: true,
      openfda_field: "lactation",
      raw_text: lactationText,
    };
  }

  const nursingMothersText = flattenPregnancyField(
    openFdaLabel.nursingMothers ?? openFdaLabel.nursing_mothers,
  );
  if (nursingMothersText && !isOtcConsumerBoilerplate(nursingMothersText)) {
    return {
      available: true,
      openfda_field: "nursing_mothers",
      raw_text: nursingMothersText,
    };
  }

  const pregnancyOrBfText = flattenPregnancyField(
    openFdaLabel.pregnancyOrBreastFeeding ?? openFdaLabel.pregnancy_or_breast_feeding,
  );
  if (
    pregnancyOrBfText &&
    !isOtcConsumerBoilerplate(pregnancyOrBfText) &&
    CLINICAL_LACTATION_SPECIFIC_PATTERNS.some((pattern) => pattern.test(pregnancyOrBfText))
  ) {
    return {
      available: true,
      openfda_field: "pregnancy_or_breast_feeding",
      raw_text: pregnancyOrBfText,
    };
  }

  return { available: false, openfda_field: null, raw_text: null };
}

const OPENFDA_LACTATION_AVOID_PATTERNS: readonly RegExp[] = [
  /(?<!\bnot\s+)\bcontraindicated\b/i,
  /\b(?:breast\s*-?\s*feeding|nursing|lactation)\s+(?:is\s+)?not\s+recommended\b/i,
  /\bnot\s+recommended\b[^.]{0,90}\b(?:breast\s*-?\s*feed(?:ing)?|nursing|lactat(?:ing|ion)|breast\s*-?\s*fed)\b/i,
  /\b(?:advise|instruct|caution)\s+(?:women|mothers|patients|lactating\s+women)\s+not\s+to\s+breast\s*-?\s*feed\b/i,
  /\b(?:do\s+not|should\s+not)\s+(?:breast\s*-?\s*feed|nurse)\b/i,
  /(?<!\bnot\s+necessary\s+to\s+)(?<!\bno\s+need\s+to\s+)(?<!\bneed\s+not\s+)\bdiscontinue\s+(?:nursing|breast\s*-?\s*feeding)\b/i,
  /\bavoid\s+(?:breast\s*-?\s*feeding|nursing)\b/i,
];

const LACTATION_UNKNOWN_DATA_PATTERNS: readonly RegExp[] = [
  /\bno\s+(?:published\s+|available\s+|adequate\s+)?(?:clinical\s+)?(?:data|information)\b[^.]{0,110}\b(?:human\s+milk|breast\s+milk|breast\s*-?\s*fed|breast\s*-?\s*feeding|lactation|milk\s+production)\b/i,
  /\bno\s+(?:published\s+|clinical\s+)?(?:data|information)\s+(?:are|is)\s+available\b/i,
  /\bthere\s+(?:are|is)\s+no\s+(?:published\s+|available\s+)?(?:data|information)\b/i,
  /\b(?:not\s+known|unknown)\s+(?:whether|if|to\s+be\s+excreted)\b/i,
  /\b(?:insufficient|lacking)\s+(?:published\s+|clinical\s+)?(?:data|information)\b/i,
  /\bavailable\s+(?:published\s+|clinical\s+)?(?:data|information)\s+(?:are|is)\s+(?:insufficient|limited)\b/i,
  /\blimited\s+(?:published\s+|clinical\s+)?(?:data|information)\s+(?:are|is)\s+available\b/i,
];

const OPENFDA_LACTATION_CAUTION_PATTERNS: readonly RegExp[] = [
  /\bcaution\s+should\s+be\s+exercised\b/i,
  /\bexercise\s+caution\b/i,
  /\bmonitor\s+(?:the\s+)?(?:breast\s*-?\s*fed|nursing)\s+infants?\b/i,
  /\bpotential\s+for\s+(?:serious\s+)?adverse\s+(?:reactions?|effects?|events?)\b/i,
  /(?<!\bno\s+)(?<!\bwithout\s+)\badverse\s+(?:reactions?|effects?|events?)\b[^.]{0,80}\b(?:breast\s*-?\s*fed|nursing|infant)\b/i,
  /\bconsult\s+(?:a\s+)?(?:physician|doctor|health\s+professional|healthcare\s+provider)\b/i,
];

const OPENFDA_LACTATION_EXPLICIT_SAFE_PATTERNS: readonly RegExp[] = [
  /\bcompatible\s+with\s+breast\s*-?\s*feeding\b/i,
  /\bconsidered\s+safe\s+(?:during|in)\s+(?:breast\s*-?\s*feeding|lactation)\b/i,
  /\bno\s+adverse\s+(?:effects?|reactions?)\b[^.]{0,60}\b(?:breast\s*-?\s*fed|nursing)\s+infants?\b/i,
];

const LACTATION_STATUS_TO_LABEL: Record<LactationSafetyStatus, string> = {
  safe: "Aman",
  caution: "Waspada",
  avoid: "Hindari",
  info: "Lihat Ringkasan FDA",
  unavailable: "Data tidak tersedia",
};

function matchesAnyPattern(text: string, patterns: readonly RegExp[]): boolean {
  return patterns.some((pattern) => pattern.test(text));
}

function mapGeminiLactationLevelToStatus(
  level: string | null | undefined,
): LactationSafetyStatus {
  const norm = (level ?? "").trim().toLowerCase();
  if (norm === "aman" || norm === "safe" || norm === "compatible") return "safe";
  if (norm === "hindari" || norm === "avoid" || norm === "contraindicated") {
    return "avoid";
  }
  if (norm === "lihat ringkasan fda" || norm === "info") return "info";
  if (norm === "waspada" || norm === "data terbatas" || norm === "caution") {
    return "caution";
  }
  return "unavailable";
}

/**
 * Klasifikasi deterministik & konservatif untuk fallback menyusui dari teks openFDA:
 * - `avoid` ("Hindari") HANYA bila label secara eksplisit melarang menyusui.
 * - DILARANG menandai `safe` ("Aman") bila teks menyatakan data pada ASI belum tersedia/belum diketahui.
 * - Narasi PLLR netral tanpa larangan maupun indikasi waspada -> `info` ("Lihat Ringkasan FDA").
 */
export function classifyOpenFdaLactationStatus(
  rawText: string,
  geminiSuggestedLevel?: string | null,
): { status: LactationSafetyStatus; safetyLevel: string } {
  const cleaned = normalizeWhitespace(rawText);
  if (!cleaned || isOtcConsumerBoilerplate(cleaned)) {
    return {
      status: "unavailable",
      safetyLevel: LACTATION_STATUS_TO_LABEL.unavailable,
    };
  }

  // 1. Hanya tandai 'avoid' bila label secara eksplisit melarang menyusui
  if (matchesAnyPattern(cleaned, OPENFDA_LACTATION_AVOID_PATTERNS)) {
    return {
      status: "avoid",
      safetyLevel: LACTATION_STATUS_TO_LABEL.avoid,
    };
  }

  // 2. Data pada ASI belum tersedia / belum diketahui -> DILARANG 'safe'
  const hasUnknownData = matchesAnyPattern(cleaned, LACTATION_UNKNOWN_DATA_PATTERNS);
  if (hasUnknownData) {
    return {
      status: "caution",
      safetyLevel: LACTATION_STATUS_TO_LABEL.caution,
    };
  }

  // 3. Peringatan kehati-hatian / pemantauan bayi menyusu -> 'caution'
  if (matchesAnyPattern(cleaned, OPENFDA_LACTATION_CAUTION_PATTERNS)) {
    return {
      status: "caution",
      safetyLevel: LACTATION_STATUS_TO_LABEL.caution,
    };
  }

  // 4. Hanya boleh 'safe' bila ada konfirmasi eksplisit pada teks DAN Gemini sepakat aman
  const geminiStatus = mapGeminiLactationLevelToStatus(geminiSuggestedLevel);
  if (
    geminiStatus === "safe" &&
    matchesAnyPattern(cleaned, OPENFDA_LACTATION_EXPLICIT_SAFE_PATTERNS)
  ) {
    return {
      status: "safe",
      safetyLevel: LACTATION_STATUS_TO_LABEL.safe,
    };
  }

  // 5. Jangan eskalasi ke 'avoid' tanpa larangan eksplisit; narasi PLLR netral -> 'info'
  if (geminiStatus === "caution" || geminiStatus === "avoid") {
    return {
      status: "caution",
      safetyLevel: LACTATION_STATUS_TO_LABEL.caution,
    };
  }

  return {
    status: "info",
    safetyLevel: LACTATION_STATUS_TO_LABEL.info,
  };
}

export function buildLactationProfile(params: {
  lactMed: LactMedData | null;
  openFda: OpenFdaLabelData | null;
  extractedFdaLactation: ExtractedFdaLactationProfile | null;
  geminiLactation: ClinicalMonographSummary["lactation_profile"];
}): StoredLactationProfile {
  const { lactMed, openFda, extractedFdaLactation, geminiLactation } = params;

  const cleanSummary =
    geminiLactation.summary &&
    normalizeWhitespace(geminiLactation.summary).toLowerCase() !==
      MISSING_REFERENCE_FALLBACK.toLowerCase()
      ? normalizeWhitespace(geminiLactation.summary)
      : null;

  const cleanMonitoring =
    geminiLactation.infant_monitoring &&
    normalizeWhitespace(geminiLactation.infant_monitoring).toLowerCase() !==
      MISSING_REFERENCE_FALLBACK.toLowerCase()
      ? normalizeWhitespace(geminiLactation.infant_monitoring)
      : null;

  const lactMedText = lactMed?.summaryText ? normalizeWhitespace(lactMed.summaryText) : "";

  // a. Sumber utama: teks klinis NCBI LactMed tersedia
  if (lactMed && lactMedText.length > 0) {
    let status = mapGeminiLactationLevelToStatus(geminiLactation.safety_level);
    if (status === "unavailable" || status === "info") {
      status = "caution";
    }
    // Pengaman konservatif: jangan pernah menandai Aman jika LactMed sendiri menyatakan data tidak tersedia
    if (status === "safe" && matchesAnyPattern(lactMedText, LACTATION_UNKNOWN_DATA_PATTERNS)) {
      status = "caution";
    }

    return {
      source: "lactmed",
      status,
      safety_level: LACTATION_STATUS_TO_LABEL[status],
      summary: cleanSummary ?? truncateSection(lactMedText, 2000),
      infant_monitoring: cleanMonitoring,
      openfda_field: null,
      raw_text: null,
      openfda_url: null,
      accession_id: lactMed.accessionId,
      lactmed_url: lactMed.citationUrl,
      url: lactMed.citationUrl,
    };
  }

  // b. Fallback otomatis ke openFDA bila teks klinis LactMed kosong (termasuk LactMed UID-only)
  if (extractedFdaLactation?.available && extractedFdaLactation.raw_text) {
    const classified = classifyOpenFdaLactationStatus(
      extractedFdaLactation.raw_text,
      geminiLactation.safety_level,
    );

    return {
      source: "openfda",
      status: classified.status,
      safety_level: classified.safetyLevel,
      summary: cleanSummary ?? truncateSection(extractedFdaLactation.raw_text, 2000),
      infant_monitoring: cleanMonitoring,
      openfda_field: extractedFdaLactation.openfda_field,
      raw_text: truncateSection(extractedFdaLactation.raw_text, 2000),
      openfda_url: openFda?.citationUrl ?? null,
      // Tetap simpan tautan resmi NCBI LactMed bila UID/accession ditemukan
      accession_id: lactMed?.accessionId ?? null,
      lactmed_url: lactMed?.citationUrl ?? null,
      url: openFda?.citationUrl ?? lactMed?.citationUrl ?? null,
    };
  }

  // c. Keduanya kosong -> unavailable (DILARANG mengarang data atau memberi status default)
  return {
    source: "unavailable",
    status: "unavailable",
    safety_level: LACTATION_STATUS_TO_LABEL.unavailable,
    summary: null,
    infant_monitoring: null,
    openfda_field: null,
    raw_text: null,
    openfda_url: null,
    accession_id: lactMed?.accessionId ?? null,
    lactmed_url: lactMed?.citationUrl ?? null,
    url: lactMed?.citationUrl ?? null,
  };
}

function buildShortEvidenceSnippet(
  text: string | null | undefined,
): string | undefined {
  if (!text) return undefined;
  const cleaned = normalizeWhitespace(text);
  if (!cleaned) return undefined;
  if (cleaned.length <= MAX_EVIDENCE_SNIPPET_CHARS) return cleaned;
  return `${cleaned.slice(0, MAX_EVIDENCE_SNIPPET_CHARS - 3).trim()}...`;
}

function isPopulatedClinicalText(text: string | null | undefined): boolean {
  if (typeof text !== "string") return false;
  const cleaned = normalizeWhitespace(text);
  if (!cleaned) return false;
  return cleaned.toLowerCase() !== MISSING_REFERENCE_FALLBACK.toLowerCase();
}

function hasUpstreamClinicalSafetyData(
  ingredient: ActiveIngredientRecord,
): boolean {
  if (ingredient.adverse_effects && typeof ingredient.adverse_effects === "object") {
    const ae = ingredient.adverse_effects;
    const summaryText = typeof ae.summary === "string" ? ae.summary : null;
    const hasCommon = Array.isArray(ae.common) && ae.common.length > 0;
    const hasSerious = Array.isArray(ae.serious) && ae.serious.length > 0;
    if (isPopulatedClinicalText(summaryText) || hasCommon || hasSerious) {
      return true;
    }
  }

  if (
    ingredient.lactation_profile &&
    typeof ingredient.lactation_profile === "object"
  ) {
    const lact = ingredient.lactation_profile;
    const src = typeof lact.source === "string" ? lact.source.toLowerCase() : "";
    const status =
      typeof lact.status === "string" ? lact.status.toLowerCase() : "";
    const summaryText = typeof lact.summary === "string" ? lact.summary : null;
    if (
      src === "lactmed" ||
      src === "openfda" ||
      status === "safe" ||
      status === "caution" ||
      status === "avoid" ||
      status === "info" ||
      (src !== "unavailable" && isPopulatedClinicalText(summaryText))
    ) {
      return true;
    }
  }

  if (
    ingredient.pregnancy_profile &&
    typeof ingredient.pregnancy_profile === "object"
  ) {
    const preg = ingredient.pregnancy_profile;
    const src = typeof preg.source === "string" ? preg.source.toLowerCase() : "";
    const openFdaSummary =
      typeof preg.openfda_summary === "string" ? preg.openfda_summary : null;
    const fdaObj =
      preg.fda && typeof preg.fda === "object"
        ? (preg.fda as Record<string, unknown>)
        : null;
    const fdaFormat =
      typeof fdaObj?.format === "string" ? fdaObj.format.toLowerCase() : null;
    if (
      src.includes("openfda") ||
      isPopulatedClinicalText(openFdaSummary) ||
      (fdaFormat !== null && fdaFormat !== "unavailable")
    ) {
      return true;
    }
  }

  if (
    Array.isArray(ingredient.source_citations) &&
    ingredient.source_citations.some((item) => {
      const src =
        typeof item?.source === "string" ? item.source.toLowerCase() : "";
      return (
        src.includes("openfda") ||
        src.includes("dailymed") ||
        src.includes("lactmed")
      );
    })
  ) {
    return true;
  }

  return false;
}

function registeredToSectionCitation(
  entry: RegisteredEvidenceSource | undefined,
): SectionCitation | null {
  if (!entry || !isVerifiedHttpUrl(entry.url)) return null;
  return {
    source: entry.source,
    sectionLabel: entry.sectionLabel,
    url: entry.url.trim(),
    tier: entry.tier,
    ...(entry.quoteSnippet
      ? { quoteSnippet: entry.quoteSnippet.slice(0, MAX_EVIDENCE_SNIPPET_CHARS) }
      : {}),
    ...(entry.verifiedAt ? { verifiedAt: entry.verifiedAt } : {}),
  };
}

function dedupeSectionCitations(items: SectionCitation[]): SectionCitation[] {
  const seen = new Set<string>();
  const out: SectionCitation[] = [];
  for (const item of items) {
    if (!isVerifiedHttpUrl(item.url)) continue;
    const key = `${item.url.replace(/\/+$/, "").toLowerCase()}|${item.sectionLabel.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      ...item,
      url: item.url.trim(),
    });
  }
  return out;
}

function buildEvidenceRegistry(params: {
  dosingResolution: MultiPassDosingResolution;
  openFda: OpenFdaLabelData | null;
  lactMed: LactMedData | null;
  extractedFdaPregnancy: ExtractedFdaPregnancyProfile;
  extractedFdaLactation: ExtractedFdaLactationProfile | null;
  basePregnancyProfile: Record<string, unknown> | null;
  tgaSourceCitations: SourceCitation[];
}): Record<string, RegisteredEvidenceSource> {
  const {
    dosingResolution,
    openFda,
    lactMed,
    extractedFdaPregnancy,
    extractedFdaLactation,
    basePregnancyProfile,
    tgaSourceCitations,
  } = params;

  const registry: Record<string, RegisteredEvidenceSource> = {};

  // 1. Register deterministic multi-pass dosing evidence (E0, E1_DOS, E2, E3)
  for (const src of dosingResolution.evidenceSources) {
    if (!src.id.trim() || !isVerifiedHttpUrl(src.url)) continue;
    registry[src.id.trim()] = {
      ...src,
      id: src.id.trim(),
      url: src.url.trim(),
    };
  }

  // 2. Register US FDA / DailyMed section-specific entries (E1_IND, E1_AE, E1_PREG, E1_LACT)
  if (openFda) {
    const dailyMedUrl = buildDailyMedSectionUrl(openFda.setId, openFda.citationUrl);
    if (isVerifiedHttpUrl(dailyMedUrl)) {
      if (openFda.indicationsAndUsage.trim()) {
        registry.E1_IND = {
          id: "E1_IND",
          source: "US FDA / DailyMed",
          sectionLabel: "Indications and Usage",
          url: dailyMedUrl,
          tier: "openfda_dailymed",
          quoteSnippet: buildShortEvidenceSnippet(openFda.indicationsAndUsage),
        };
      }

      if (openFda.adverseReactions.trim()) {
        registry.E1_AE = {
          id: "E1_AE",
          source: "US FDA / DailyMed",
          sectionLabel: "Adverse Reactions",
          url: dailyMedUrl,
          tier: "openfda_dailymed",
          quoteSnippet: buildShortEvidenceSnippet(openFda.adverseReactions),
        };
      }

      if (
        extractedFdaPregnancy.format !== "unavailable" &&
        extractedFdaPregnancy.raw_text
      ) {
        registry.E1_PREG = {
          id: "E1_PREG",
          source: "US FDA / DailyMed",
          sectionLabel:
            extractedFdaPregnancy.format === "legacy_letter" &&
            extractedFdaPregnancy.category
              ? `Pregnancy (FDA Category ${extractedFdaPregnancy.category})`
              : "Section 8.1 Pregnancy (PLLR)",
          url: dailyMedUrl,
          tier: "openfda_dailymed",
          quoteSnippet: buildShortEvidenceSnippet(extractedFdaPregnancy.raw_text),
        };
      }

      if (extractedFdaLactation?.available && extractedFdaLactation.raw_text) {
        registry.E1_LACT = {
          id: "E1_LACT",
          source: "US FDA / DailyMed",
          sectionLabel:
            extractedFdaLactation.openfda_field === "lactation"
              ? "Section 8.2 Lactation"
              : extractedFdaLactation.openfda_field ===
                  "pregnancy_or_breast_feeding"
                ? "Pregnancy or Breast-Feeding"
                : "Nursing Mothers",
          url: dailyMedUrl,
          tier: "openfda_dailymed",
          quoteSnippet: buildShortEvidenceSnippet(extractedFdaLactation.raw_text),
        };
      }
    }
  }

  // 3. Register NCBI LactMed (E4) when clinical summary prose is present
  if (
    lactMed &&
    lactMed.summaryText.trim().length > 0 &&
    isVerifiedHttpUrl(lactMed.citationUrl)
  ) {
    registry.E4 = {
      id: "E4",
      source: "NCBI LactMed",
      sectionLabel: lactMed.accessionId
        ? `LactMed (${lactMed.accessionId})`
        : "Summary of Use during Lactation",
      url: lactMed.citationUrl.trim(),
      tier: "lactmed",
      quoteSnippet: buildShortEvidenceSnippet(lactMed.summaryText),
    };
  }

  // 4. Register TGA Australia (E5) when deterministic TGA pregnancy category exists
  const hasTgaProfile =
    basePregnancyProfile !== null &&
    typeof basePregnancyProfile.source === "string" &&
    basePregnancyProfile.source.toLowerCase().includes("tga") &&
    typeof basePregnancyProfile.category === "string" &&
    basePregnancyProfile.category.trim().length > 0;

  if (hasTgaProfile) {
    const tgaCategory = String(basePregnancyProfile.category).trim();
    const matchedTgaCitation = tgaSourceCitations.find(
      (item) =>
        typeof item.source === "string" &&
        item.source.toLowerCase().includes("tga") &&
        isVerifiedHttpUrl(item.url),
    );
    const tgaUrl = matchedTgaCitation?.url?.trim() || TGA_OFFICIAL_PREGNANCY_URL;
    const tgaStatement =
      typeof basePregnancyProfile.safety_statement === "string"
        ? basePregnancyProfile.safety_statement
        : null;

    registry.E5 = {
      id: "E5",
      source: "TGA Australia",
      sectionLabel: `Prescribing Medicines in Pregnancy (Kategori ${tgaCategory})`,
      url: tgaUrl,
      tier: "tga",
      ...(tgaStatement ? { quoteSnippet: buildShortEvidenceSnippet(tgaStatement) } : {}),
    };
  }

  return registry;
}

function buildCombinedSourceText(params: {
  drugName: string;
  openFda: OpenFdaLabelData | null;
  lactMed: LactMedData | null;
  dosingResolution: MultiPassDosingResolution;
  evidenceRegistry: Record<string, RegisteredEvidenceSource>;
  routeContext?: { routeGroup: RouteGroup; routeLabelId: string };
}): { combinedSourceText: string; nonDosingSourceText: string } {
  const {
    drugName,
    openFda,
    lactMed,
    dosingResolution,
    evidenceRegistry,
    routeContext,
  } = params;

  const sections: string[] = [`DRUG NAME: ${drugName}`];
  const nonDosingSections: string[] = [`DRUG NAME: ${drugName}`];

  if (routeContext && isSpecificRouteGroup(routeContext.routeGroup)) {
    const routeLine = `ROUTE OF ADMINISTRATION / RUTE SEDIAAN: ${routeContext.routeLabelId} (${routeContext.routeGroup})`;
    sections.push(routeLine);
    nonDosingSections.push(routeLine);
  }

  const registryEntries = Object.values(evidenceRegistry);
  if (registryEntries.length > 0) {
    const indexLines = registryEntries.map(
      (entry) => `- ${entry.id}: ${entry.source} (${entry.sectionLabel})`,
    );
    sections.push(
      `AVAILABLE EVIDENCE REGISTRY (gunakan HANYA ID berikut pada section_evidence_ids; DILARANG menulis URL):\n${indexLines.join("\n")}`,
    );
  }

  // --- Rx Fixed-Dose Combination Fallback Context (Pass 3) ---
  if (dosingResolution.rxFdcCombinationLabel) {
    const fdcNote = `KONTEKS LABEL KOMBINASI TETAP (Rx FDC): Zat aktif "${drugName}" tidak memiliki monografi dosis tunggal terpisah; referensi US FDA / DailyMed di bawah ini berasal dari produk kombinasi tetap resmi "${dosingResolution.rxFdcCombinationLabel}". Jelaskan secara eksplisit pada ringkasan klinis bahwa indikasi, dosis, dan profil keamanan berlaku pada kombinasi tetap tersebut.`;
    sections.push(fdcNote);
    nonDosingSections.push(fdcNote);
  }

  // --- Indications & Pharmacologic Class (openFDA) ---
  if (openFda) {
    if (openFda.pharmClass) {
      const block = `PHARMACOLOGIC CLASS (openFDA): ${openFda.pharmClass}`;
      sections.push(block);
      nonDosingSections.push(block);
    }
    if (openFda.indicationsAndUsage) {
      const tag = evidenceRegistry.E1_IND ? "[EVIDENCE ID: E1_IND] " : "";
      const block = `${tag}INDICATIONS AND USAGE (US FDA / DailyMed):\n${openFda.indicationsAndUsage}`;
      sections.push(block);
      nonDosingSections.push(block);
    }
  }

  // --- Dosing Section (strictly governed by Multi-Pass Dosing Grounding & Anti-OTC-Combo Guard) ---
  if (dosingResolution.curatedDosing) {
    const curatedTag = evidenceRegistry.E0 ? "[EVIDENCE ID: E0] " : "";
    sections.push(
      `${curatedTag}CURATED LOCAL DOSING (Terverifikasi Apoteker — diprioritaskan deterministik):\n${dosingResolution.curatedDosing.sourceText}`,
    );
  } else if (dosingResolution.openFdaUsableForDosing && openFda) {
    const dosTag = evidenceRegistry.E1_DOS ? "[EVIDENCE ID: E1_DOS] " : "";
    if (openFda.dosageAndAdministration) {
      sections.push(
        `${dosTag}DOSAGE AND ADMINISTRATION (US FDA / DailyMed):\n${openFda.dosageAndAdministration}`,
      );
    }
    if (openFda.dosageAndAdministrationTable) {
      sections.push(
        `${dosTag}DOSAGE AND ADMINISTRATION TABLE (US FDA / DailyMed):\n${openFda.dosageAndAdministrationTable}`,
      );
    }
    if (openFda.pediatricUse) {
      sections.push(
        `${dosTag}PEDIATRIC USE (US FDA / DailyMed):\n${openFda.pediatricUse}`,
      );
    }
    if (openFda.geriatricUse) {
      sections.push(
        `${dosTag}GERIATRIC USE (US FDA / DailyMed):\n${openFda.geriatricUse}`,
      );
    }
    if (openFda.specificPopulations) {
      sections.push(
        `${dosTag}USE IN SPECIFIC POPULATIONS (US FDA / DailyMed):\n${openFda.specificPopulations}`,
      );
    }
    if (dosingResolution.supplementaryDosingEvidence) {
      const supp = dosingResolution.supplementaryDosingEvidence;
      const suppTag = evidenceRegistry.E2 ? "[EVIDENCE ID: E2] " : "";
      sections.push(
        `${suppTag}SUPPLEMENTARY DOSING (${supp.source} - ${supp.sectionLabel}):\n${supp.text}`,
      );
    }
  } else if (dosingResolution.dosingEvidence) {
    // Anti-OTC-Combo Guard: openFDA dosing fields are NEVER passed when openFdaUsableForDosing === false
    const ext = dosingResolution.dosingEvidence;
    const extId = ext.tier === "drugs_com" ? "E2" : "E3";
    const extTag = evidenceRegistry[extId] ? `[EVIDENCE ID: ${extId}] ` : "";
    sections.push(
      `${extTag}DOSING REFERENCE (${ext.source} - ${ext.sectionLabel}):\n${ext.text}`,
    );
  } else {
    sections.push(
      `DOSING REFERENCE: Tidak tersedia referensi dosis zat tunggal yang valid. Kembalikan tepat "${MISSING_REFERENCE_FALLBACK}" untuk adult_dosing, pediatric_dosing, dan renal_hepatic_adjustment, serta array kosong [] untuk adult_regimens dan pediatric_regimens.`,
    );
  }

  // --- Non-Dosing Clinical Sections (Adverse Reactions, Pregnancy, Lactation) ---
  if (openFda) {
    if (openFda.adverseReactions) {
      const tag = evidenceRegistry.E1_AE ? "[EVIDENCE ID: E1_AE] " : "";
      const block = `${tag}ADVERSE REACTIONS (US FDA / DailyMed):\n${openFda.adverseReactions}`;
      sections.push(block);
      nonDosingSections.push(block);
    }
    if (openFda.pregnancy && !isOtcConsumerBoilerplate(openFda.pregnancy)) {
      const tag = evidenceRegistry.E1_PREG ? "[EVIDENCE ID: E1_PREG] " : "";
      const block = `${tag}PREGNANCY (US FDA / DailyMed):\n${openFda.pregnancy}`;
      sections.push(block);
      nonDosingSections.push(block);
    }
    if (openFda.teratogenicEffects && !isOtcConsumerBoilerplate(openFda.teratogenicEffects)) {
      const tag = evidenceRegistry.E1_PREG ? "[EVIDENCE ID: E1_PREG] " : "";
      const block = `${tag}TERATOGENIC EFFECTS (US FDA / DailyMed):\n${openFda.teratogenicEffects}`;
      sections.push(block);
      nonDosingSections.push(block);
    }
    if (
      openFda.pregnancyOrBreastFeeding &&
      !isOtcConsumerBoilerplate(openFda.pregnancyOrBreastFeeding)
    ) {
      const tag = evidenceRegistry.E1_PREG ? "[EVIDENCE ID: E1_PREG] " : "";
      const block = `${tag}PREGNANCY OR BREAST FEEDING (US FDA / DailyMed):\n${openFda.pregnancyOrBreastFeeding}`;
      sections.push(block);
      nonDosingSections.push(block);
    }

    const extractedLactation = extractFdaLactationProfile(openFda);
    if (
      extractedLactation.available &&
      extractedLactation.raw_text &&
      extractedLactation.openfda_field !== "pregnancy_or_breast_feeding"
    ) {
      const tag = evidenceRegistry.E1_LACT ? "[EVIDENCE ID: E1_LACT] " : "";
      const block = `${tag}LACTATION / NURSING MOTHERS (US FDA / DailyMed - ${extractedLactation.openfda_field}):\n${extractedLactation.raw_text}`;
      sections.push(block);
      nonDosingSections.push(block);
    }
  }

  if (lactMed && lactMed.summaryText) {
    const tag = evidenceRegistry.E4 ? "[EVIDENCE ID: E4] " : "";
    const block = `${tag}LACTATION SUMMARY (NCBI LactMed - ${lactMed.title}):\n${lactMed.summaryText}`;
    sections.push(block);
    nonDosingSections.push(block);
  }

  return {
    combinedSourceText: sections.join("\n\n"),
    nonDosingSourceText: nonDosingSections.join("\n\n"),
  };
}

function buildFinalSectionCitations(params: {
  rawEvidenceIds: ClinicalMonographSummary["section_evidence_ids"];
  evidenceRegistry: Record<string, RegisteredEvidenceSource>;
  dosingResolution: MultiPassDosingResolution;
  dosingProfile: StructuredDosingProfile;
  openFda: OpenFdaLabelData | null;
  extractedFdaPregnancy: ExtractedFdaPregnancyProfile;
  resolvedLactationProfile: StoredLactationProfile;
  finalIndications: string;
  finalAdultDosing: string;
  finalPediatricDosing: string;
  finalRenalHepatic: string;
  adverseEffects: ClinicalMonographSummary["adverse_effects"];
}): SectionCitationsMap {
  const {
    rawEvidenceIds,
    evidenceRegistry,
    dosingResolution,
    dosingProfile,
    openFda,
    extractedFdaPregnancy,
    resolvedLactationProfile,
    finalIndications,
    finalAdultDosing,
    finalPediatricDosing,
    finalRenalHepatic,
    adverseEffects,
  } = params;

  const allowedDosingIds = new Set(
    dosingResolution.evidenceSources.map((src) => src.id.trim()),
  );
  const filterIds = (
    ids: string[] | undefined,
    allowed: Set<string>,
  ): string[] => {
    if (!Array.isArray(ids)) return [];
    return ids.filter((id) => typeof id === "string" && allowed.has(id.trim()));
  };

  const scopedEvidenceIds: Partial<Record<MonographSectionKey, string[]>> = {
    indications: filterIds(
      rawEvidenceIds?.indications,
      new Set(["E1_IND", "E2", "E3"]),
    ),
    adult_dosing: filterIds(rawEvidenceIds?.adult_dosing, allowedDosingIds),
    pediatric_dosing: filterIds(rawEvidenceIds?.pediatric_dosing, allowedDosingIds),
    renal_hepatic_adjustment: filterIds(
      rawEvidenceIds?.renal_hepatic_adjustment,
      allowedDosingIds,
    ),
    adverse_effects: filterIds(
      rawEvidenceIds?.adverse_effects,
      new Set(["E1_AE", "E3", "E2"]),
    ),
    pregnancy_fda: filterIds(rawEvidenceIds?.pregnancy_fda, new Set(["E1_PREG"])),
    lactation: filterIds(
      rawEvidenceIds?.lactation,
      resolvedLactationProfile.source === "lactmed"
        ? new Set(["E4", "E1_LACT"])
        : resolvedLactationProfile.source === "openfda"
          ? new Set(["E1_LACT"])
          : new Set(),
    ),
  };

  const verified = verifySectionCitations(scopedEvidenceIds, evidenceRegistry);

  // 1. Indications
  if (isPopulatedClinicalText(finalIndications)) {
    if (!verified.indications || verified.indications.length === 0) {
      const fallback =
        registeredToSectionCitation(evidenceRegistry.E1_IND) ??
        registeredToSectionCitation(evidenceRegistry.E3) ??
        registeredToSectionCitation(evidenceRegistry.E2);
      if (fallback) verified.indications = [fallback];
    }
  } else {
    delete verified.indications;
  }

  // 2. Dosing sections (Adult, Pediatric, Renal/Hepatic)
  const adultPopulated =
    isPopulatedClinicalText(finalAdultDosing) ||
    dosingProfile.adultRegimens.length > 0;
  const pediatricPopulated =
    isPopulatedClinicalText(finalPediatricDosing) ||
    dosingProfile.pediatricRegimens.length > 0;
  const renalPopulated = isPopulatedClinicalText(finalRenalHepatic);

  if (dosingResolution.curatedDosing) {
    const curatedCitations = dedupeSectionCitations(
      dosingResolution.curatedDosing.citations,
    );
    if (adultPopulated && curatedCitations.length > 0) {
      verified.adult_dosing = curatedCitations;
    } else {
      delete verified.adult_dosing;
    }
    if (pediatricPopulated && curatedCitations.length > 0) {
      verified.pediatric_dosing = curatedCitations;
    } else {
      delete verified.pediatric_dosing;
    }
    if (renalPopulated && curatedCitations.length > 0) {
      verified.renal_hepatic_adjustment = curatedCitations;
    } else {
      delete verified.renal_hepatic_adjustment;
    }
  } else if (dosingResolution.sourceTier === "unavailable") {
    delete verified.adult_dosing;
    delete verified.pediatric_dosing;
    delete verified.renal_hepatic_adjustment;
  } else {
    const allDosingCitations = dedupeSectionCitations(
      dosingResolution.evidenceSources
        .map((src) => registeredToSectionCitation(evidenceRegistry[src.id.trim()]))
        .filter((item): item is SectionCitation => item !== null),
    );
    const primaryDosingId =
      dosingResolution.sourceTier === "openfda_dailymed"
        ? "E1_DOS"
        : dosingResolution.sourceTier === "drugs_com"
          ? "E2"
          : "E3";
    const primaryDosingCitation =
      registeredToSectionCitation(evidenceRegistry[primaryDosingId]) ??
      allDosingCitations[0] ??
      null;

    if (adultPopulated) {
      if (
        (!verified.adult_dosing || verified.adult_dosing.length === 0) &&
        primaryDosingCitation
      ) {
        verified.adult_dosing = [primaryDosingCitation];
      }
    } else {
      delete verified.adult_dosing;
    }

    if (pediatricPopulated) {
      if (!verified.pediatric_dosing || verified.pediatric_dosing.length === 0) {
        const suppCitation = registeredToSectionCitation(evidenceRegistry.E2);
        if (
          dosingResolution.supplementaryDosingEvidence &&
          suppCitation &&
          isPediatricDisclaimerWithoutDose(openFda?.pediatricUse)
        ) {
          verified.pediatric_dosing = [suppCitation];
        } else if (allDosingCitations.length > 0) {
          verified.pediatric_dosing = allDosingCitations;
        }
      }
    } else {
      delete verified.pediatric_dosing;
    }

    if (renalPopulated) {
      if (
        (!verified.renal_hepatic_adjustment ||
          verified.renal_hepatic_adjustment.length === 0) &&
        allDosingCitations.length > 0
      ) {
        verified.renal_hepatic_adjustment = allDosingCitations;
      }
    } else {
      delete verified.renal_hepatic_adjustment;
    }
  }

  // 3. Adverse effects
  const adversePopulated =
    isPopulatedClinicalText(adverseEffects.summary) ||
    adverseEffects.common.length > 0 ||
    adverseEffects.serious.length > 0;
  if (adversePopulated) {
    if (!verified.adverse_effects || verified.adverse_effects.length === 0) {
      const fallback =
        registeredToSectionCitation(evidenceRegistry.E1_AE) ??
        registeredToSectionCitation(evidenceRegistry.E3) ??
        registeredToSectionCitation(evidenceRegistry.E2);
      if (fallback) verified.adverse_effects = [fallback];
    }
  } else {
    delete verified.adverse_effects;
  }

  // 4. TGA Australia pregnancy (deterministic from database/sibling)
  const tgaCitation = registeredToSectionCitation(evidenceRegistry.E5);
  if (tgaCitation) {
    verified.pregnancy_tga = [tgaCitation];
  } else {
    delete verified.pregnancy_tga;
  }

  // 5. US FDA pregnancy (deterministic gating on extractedFdaPregnancy)
  const fdaPregCitation = registeredToSectionCitation(evidenceRegistry.E1_PREG);
  if (extractedFdaPregnancy.format !== "unavailable" && fdaPregCitation) {
    verified.pregnancy_fda = [fdaPregCitation];
  } else {
    delete verified.pregnancy_fda;
  }

  // 6. Lactation (deterministic source fidelity: LactMed E4 vs openFDA E1_LACT)
  if (resolvedLactationProfile.source === "lactmed") {
    const lactMedCitation = registeredToSectionCitation(evidenceRegistry.E4);
    if (lactMedCitation) {
      verified.lactation = dedupeSectionCitations([
        lactMedCitation,
        ...(verified.lactation ?? []),
      ]);
    } else {
      delete verified.lactation;
    }
  } else if (resolvedLactationProfile.source === "openfda") {
    const fdaLactCitation = registeredToSectionCitation(evidenceRegistry.E1_LACT);
    if (fdaLactCitation) {
      verified.lactation = [fdaLactCitation];
    } else {
      delete verified.lactation;
    }
  } else {
    delete verified.lactation;
  }

  return verified;
}

function mergePregnancyProfile(
  existingProfile: Record<string, unknown> | null,
  openFdaSummary: string | null,
  extractedFda: ExtractedFdaPregnancyProfile | null = null,
  openFdaCitationUrl: string | null = null,
): Record<string, unknown> | null {
  const existingCategory =
    existingProfile !== null &&
    typeof existingProfile.category === "string" &&
    existingProfile.category.trim().length > 0
      ? existingProfile.category.trim()
      : null;

  const isExistingTga =
    existingProfile !== null &&
    typeof existingProfile.source === "string" &&
    existingProfile.source.toLowerCase().includes("tga") &&
    existingCategory !== null;

  const cleanSummary =
    openFdaSummary && openFdaSummary !== MISSING_REFERENCE_FALLBACK
      ? normalizeWhitespace(openFdaSummary)
      : null;

  const effectiveSummary =
    extractedFda?.format === "unavailable" ? null : cleanSummary;

  const fdaPayload: StoredFdaPregnancyProfile | null = extractedFda
    ? {
        format: extractedFda.format,
        category:
          extractedFda.format === "legacy_letter" ? extractedFda.category : null,
        risk_summary_id: effectiveSummary,
        raw_text: extractedFda.raw_text
          ? truncateSection(extractedFda.raw_text, 2000)
          : null,
        source_url: openFdaCitationUrl,
      }
    : null;

  if (isExistingTga) {
    const merged: Record<string, unknown> = {
      ...existingProfile,
    };
    if (effectiveSummary) {
      merged.openfda_summary = effectiveSummary;
    } else if (extractedFda?.format === "unavailable") {
      delete merged.openfda_summary;
    }
    if (fdaPayload) {
      merged.fda = fdaPayload;
    }
    return merged;
  }

  // Jangan pernah mengisi atau fallback kategori TGA dari openFDA/Gemini: category wajib null
  if (effectiveSummary || fdaPayload) {
    return {
      source: "openFDA",
      category: null,
      safety_statement: effectiveSummary,
      ...(fdaPayload ? { fda: fdaPayload } : {}),
    };
  }

  return existingProfile &&
    typeof existingProfile.source === "string" &&
    existingProfile.source.toLowerCase().includes("tga")
    ? existingProfile
    : null;
}

function buildLockKey(
  rxcui: string | null,
  slug: string,
  routeGroup?: RouteGroup,
): string {
  const specificRoute = isSpecificRouteGroup(routeGroup) ? routeGroup : null;
  if (rxcui) {
    return specificRoute ? `rxcui:${rxcui}:${specificRoute}` : `rxcui:${rxcui}`;
  }
  return `generic:${slug}`;
}

async function fetchAndPersistClinicalProfile(params: {
  existing: ActiveIngredientRecord | null;
  query: string;
  canonicalInnName: string;
  usanName: string | null;
  slug: string;
  rxcui: string | null;
  routeGroup?: RouteGroup;
  extraSynonyms: string[];
  preloadedOpenFdaLabel?: OpenFdaLabelData | null;
  deprioritizeModelIds?: readonly string[];
  attemptTimeoutMs?: number;
  deps: DrugLazyCacheDeps;
}): Promise<ActiveIngredientRecord> {
  const {
    existing,
    query,
    canonicalInnName,
    usanName,
    slug,
    rxcui,
    routeGroup,
    extraSynonyms,
    preloadedOpenFdaLabel,
    deprioritizeModelIds,
    attemptTimeoutMs,
    deps,
  } = params;

  const effectiveRouteGroup = normalizeRouteGroup(routeGroup ?? existing?.route_group);
  const specificRoute = isSpecificRouteGroup(effectiveRouteGroup)
    ? effectiveRouteGroup
    : undefined;
  const effectiveRouteLabelId = getRouteLabelId(effectiveRouteGroup);
  const effectiveBaseNameNorm =
    existing?.base_name_norm?.trim().toLowerCase() ||
    normalizeBaseIngredientName(canonicalInnName);
  const effectiveSlug =
    existing?.slug ?? buildRouteSeparatedSlug(slug, effectiveRouteGroup);

  const lookupTerm = usanName ?? canonicalInnName;

  // Pastikan preloadedOpenFdaLabel (mis. dari validasi atau brand global) cocok rute yang diminta
  const usablePreloadedOpenFda =
    preloadedOpenFdaLabel !== undefined &&
    (!specificRoute ||
      preloadedOpenFdaLabel === null ||
      !preloadedOpenFdaLabel.routes ||
      preloadedOpenFdaLabel.routes.length === 0 ||
      matchesOpenFdaLabelRouteGroup(preloadedOpenFdaLabel.routes, specificRoute))
      ? preloadedOpenFdaLabel
      : undefined;

  const [openFda, lactMed, siblingTga] = await Promise.all([
    usablePreloadedOpenFda !== undefined
      ? Promise.resolve(usablePreloadedOpenFda)
      : deps
          .fetchOpenFdaByGeneric(lookupTerm, {
            strictNameValidation: false,
            ...(specificRoute ? { routeGroup: specificRoute } : {}),
          })
          .then(
            (res) =>
              res ??
              (lookupTerm !== canonicalInnName
                ? deps.fetchOpenFdaByGeneric(canonicalInnName, {
                    strictNameValidation: false,
                    ...(specificRoute ? { routeGroup: specificRoute } : {}),
                  })
                : null),
          ),
    deps.fetchLactMed(lookupTerm).then((res) =>
      res ?? (lookupTerm !== canonicalInnName ? deps.fetchLactMed(canonicalInnName) : null),
    ),
    !existing && specificRoute && deps.findSiblingTgaProfile
      ? deps.findSiblingTgaProfile(effectiveBaseNameNorm).catch(() => null)
      : Promise.resolve(null),
  ]);

  const isSingleIngredientQuery = !/\band\b|\/|\+|&|,|;/i.test(canonicalInnName);
  const multiPassInput: MultiPassDosingInput = {
    ingredientId: existing?.id ?? null,
    innName: canonicalInnName,
    usanName: usanName ?? existing?.usan_name ?? null,
    routeGroup: effectiveRouteGroup,
    isSingleIngredientQuery,
    openFda,
    extraDrugNames: dedupeCaseInsensitive([query, ...extraSynonyms]),
  };

  // Backward compatibility: when deps.resolveMultiPassDosing is omitted (e.g. unit test mocks),
  // run Pass 1 openFDA purity/table evaluation with no-op external fetchers (zero network calls).
  const dosingResolution = deps.resolveMultiPassDosing
    ? await deps.resolveMultiPassDosing(multiPassInput)
    : await resolveMultiPassDosingEvidence(multiPassInput, {
        loadCurated: async () => null,
        fetchDrugsComDosage: async () => null,
        fetchSmpcDosage: async () => null,
      });

  const isRejectedMultiIngredientOpenFda =
    dosingResolution.rejectedOpenFdaReason === "multi_ingredient_otc_combination" ||
    dosingResolution.rejectedOpenFdaReason === "multi_ingredient_label";
  const clinicalOpenFda: OpenFdaLabelData | null = isRejectedMultiIngredientOpenFda
    ? null
    : openFda;

  const siblingTgaCitations = (siblingTga?.source_citations ?? []).filter((item) => {
    const src = typeof item?.source === "string" ? item.source.toLowerCase() : "";
    return src.includes("tga");
  });

  const existingClinicalCitations = (existing?.source_citations ?? []).filter((item) => {
    const src = typeof item?.source === "string" ? item.source.toLowerCase() : "";
    return !src.includes("rxnav") && !src.includes("rxnorm");
  });

  const basePregnancyProfile =
    existing?.pregnancy_profile ?? siblingTga?.pregnancy_profile ?? null;

  const extractedFdaPregnancy = extractFdaPregnancyProfile(clinicalOpenFda);
  const extractedFdaLactation = clinicalOpenFda
    ? extractFdaLactationProfile(clinicalOpenFda)
    : null;

  const evidenceRegistry = buildEvidenceRegistry({
    dosingResolution,
    openFda: clinicalOpenFda,
    lactMed,
    extractedFdaPregnancy,
    extractedFdaLactation,
    basePregnancyProfile,
    tgaSourceCitations: [...existingClinicalCitations, ...siblingTgaCitations],
  });

  const { combinedSourceText, nonDosingSourceText } = buildCombinedSourceText({
    drugName: canonicalInnName,
    openFda: clinicalOpenFda,
    lactMed,
    dosingResolution,
    evidenceRegistry,
    routeContext: {
      routeGroup: effectiveRouteGroup,
      routeLabelId: effectiveRouteLabelId,
    },
  });

  const shouldCallGemini = Boolean(
    clinicalOpenFda || lactMed || dosingResolution.dosingEvidence,
  );

  // Total upstream outage guard: never wipe an already-synced cached row or bump
  // monograph_schema_version when every external clinical upstream returned empty
  // (including Pass-0 curated rows that already carry upstream-derived safety data).
  if (
    existing?.clinical_synced_at &&
    !shouldCallGemini &&
    (!dosingResolution.curatedDosing || hasUpstreamClinicalSafetyData(existing))
  ) {
    return existing;
  }

  let summary: ClinicalMonographSummary;
  if (shouldCallGemini) {
    const resolvedApiKey = deps.resolveAiApiKey
      ? await deps.resolveAiApiKey()
      : undefined;
    summary = await deps.summarizeWithGemini({
      drugName: canonicalInnName,
      combinedSourceText,
      routeGroup: effectiveRouteGroup,
      routeLabelId: effectiveRouteLabelId,
      ...(dosingResolution.rxFdcCombinationLabel
        ? { rxFdcCombinationLabel: dosingResolution.rxFdcCombinationLabel }
        : {}),
      apiKey: resolvedApiKey,
      ...(deprioritizeModelIds?.length ? { deprioritizeModelIds } : {}),
      ...(attemptTimeoutMs ? { attemptTimeoutMs } : {}),
    });
  } else {
    summary = {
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
        safety_level: "Data tidak tersedia" as const,
        summary: MISSING_REFERENCE_FALLBACK,
        infant_monitoring: null,
      },
      pregnancy_summary_openfda: null,
      adult_regimens: [],
      pediatric_regimens: [],
    };
  }

  // Finalize dosing fields & StructuredDosingProfile deterministically by tier:
  // - Pass 0 (curated_local): deterministic pharmacist override (NEVER overwritten by Gemini!)
  // - Pass 1 / 2A / 2B: Gemini-translated prose + structured regimens grounded in dosingSourceText
  // - Unavailable: enforce MISSING_REFERENCE_FALLBACK when Gemini ran so rejected OTC combos never leak
  let finalAdultDosing = summary.adult_dosing;
  let finalPediatricDosing = summary.pediatric_dosing;
  let finalRenalHepatic = summary.renal_hepatic_adjustment;
  let dosingProfile: StructuredDosingProfile;

  if (dosingResolution.curatedDosing) {
    const curated = dosingResolution.curatedDosing;
    finalAdultDosing = curated.adultDosingText ?? MISSING_REFERENCE_FALLBACK;
    finalPediatricDosing = curated.pediatricDosingText ?? MISSING_REFERENCE_FALLBACK;
    finalRenalHepatic = curated.renalHepaticText ?? MISSING_REFERENCE_FALLBACK;
    dosingProfile = {
      ...curated.profile,
      rejectedOpenFdaCombo: dosingResolution.rejectedOpenFdaCombo,
    };
  } else if (dosingResolution.sourceTier === "unavailable") {
    if (shouldCallGemini) {
      finalAdultDosing = MISSING_REFERENCE_FALLBACK;
      finalPediatricDosing = MISSING_REFERENCE_FALLBACK;
      finalRenalHepatic = MISSING_REFERENCE_FALLBACK;
    }
    dosingProfile = {
      sourceTier: "unavailable",
      completeness: "unavailable",
      adultRegimens: [],
      pediatricRegimens: [],
      renalHepaticSummary: null,
      isCuratedVerified: false,
      verifiedBy: null,
      verifiedAt: null,
      rejectedOpenFdaCombo: dosingResolution.rejectedOpenFdaCombo,
    };
  } else {
    const adultRegimens = summary.adult_regimens ?? [];
    const pediatricRegimens = summary.pediatric_regimens ?? [];
    const cleanRenalSummary = isPopulatedClinicalText(finalRenalHepatic)
      ? normalizeWhitespace(finalRenalHepatic)
      : null;
    const hasAnyDosingContent =
      isPopulatedClinicalText(finalAdultDosing) ||
      isPopulatedClinicalText(finalPediatricDosing) ||
      Boolean(cleanRenalSummary) ||
      adultRegimens.length > 0 ||
      pediatricRegimens.length > 0;

    dosingProfile = {
      sourceTier: hasAnyDosingContent ? dosingResolution.sourceTier : "unavailable",
      completeness: hasAnyDosingContent ? dosingResolution.completeness : "unavailable",
      adultRegimens,
      pediatricRegimens,
      renalHepaticSummary: cleanRenalSummary,
      isCuratedVerified: false,
      verifiedBy: null,
      verifiedAt: null,
      rejectedOpenFdaCombo: dosingResolution.rejectedOpenFdaCombo,
    };
  }

  // Numeric Guardrail (AGENTS.md §4.3):
  // - When Pass 0 curated dosing supplied dosing deterministically, validate only Gemini's
  //   non-dosing sections against nonDosingSourceText so curated numbers are never false-flagged.
  // - Otherwise validate BOTH the full grounded corpus (narrative + structured regimens) AND
  //   dosing fields + regimens specifically against dosingResolution.dosingSourceText.
  let needsReview = false;
  if (shouldCallGemini) {
    if (dosingResolution.curatedDosing) {
      const nonDosingGuardrail = validateClinicalNumbers(nonDosingSourceText, {
        drug_class: summary.drug_class,
        indications: summary.indications,
        adverse_effects: summary.adverse_effects,
        lactation_profile: summary.lactation_profile,
        pregnancy_summary_openfda: summary.pregnancy_summary_openfda,
      });
      needsReview = nonDosingGuardrail.needsReview;
    } else {
      const fullGuardrail = validateClinicalNumbers(combinedSourceText, {
        drug_class: summary.drug_class,
        indications: summary.indications,
        adult_dosing: finalAdultDosing,
        pediatric_dosing: finalPediatricDosing,
        renal_hepatic_adjustment: finalRenalHepatic,
        adverse_effects: summary.adverse_effects,
        lactation_profile: summary.lactation_profile,
        pregnancy_summary_openfda: summary.pregnancy_summary_openfda,
        adult_regimens: dosingProfile.adultRegimens,
        pediatric_regimens: dosingProfile.pediatricRegimens,
      });

      const dosingSourceText = dosingResolution.dosingSourceText.trim();
      const dosingGuardrail =
        dosingSourceText.length > 0
          ? validateClinicalNumbers(dosingSourceText, {
              adult_dosing: finalAdultDosing,
              pediatric_dosing: finalPediatricDosing,
              renal_hepatic_adjustment: finalRenalHepatic,
              adult_regimens: dosingProfile.adultRegimens,
              pediatric_regimens: dosingProfile.pediatricRegimens,
            })
          : { needsReview: false };

      needsReview = fullGuardrail.needsReview || dosingGuardrail.needsReview;
    }
  } else {
    needsReview = Boolean(existing?.needs_review);
  }

  const citations: SourceCitation[] = [];
  if (clinicalOpenFda) {
    citations.push({
      source: "openFDA",
      url: clinicalOpenFda.citationUrl,
      note: clinicalOpenFda.setId ? `SPL Set ID: ${clinicalOpenFda.setId}` : "FDA Drug Label API",
    });
  }
  if (lactMed) {
    citations.push({
      source: "NCBI LactMed",
      url: lactMed.citationUrl,
      note: lactMed.accessionId ?? lactMed.title,
    });
  }
  if (dosingResolution.curatedDosing) {
    if (dosingResolution.curatedDosing.citations.length > 0) {
      for (const item of dosingResolution.curatedDosing.citations) {
        citations.push({
          source: item.source,
          url: item.url,
          note: item.sectionLabel,
        });
      }
    } else {
      citations.push({
        source: "Kurasi Klinis Apoteker",
        note: "Dosis Terverifikasi Apoteker",
      });
    }
  }
  if (dosingResolution.dosingEvidence) {
    citations.push({
      source: dosingResolution.dosingEvidence.source,
      url: dosingResolution.dosingEvidence.url,
      note: dosingResolution.dosingEvidence.sectionLabel,
    });
  }
  if (dosingResolution.supplementaryDosingEvidence) {
    citations.push({
      source: dosingResolution.supplementaryDosingEvidence.source,
      url: dosingResolution.supplementaryDosingEvidence.url,
      note: dosingResolution.supplementaryDosingEvidence.sectionLabel,
    });
  }

  const resolvedLactationProfile = buildLactationProfile({
    lactMed,
    openFda: clinicalOpenFda,
    extractedFdaLactation,
    geminiLactation: summary.lactation_profile,
  });

  // In the curated-only persistence path (no external openFDA/LactMed/Tavily upstream),
  // preserve any pre-existing safety fields instead of resetting them to empty/unavailable.
  const isCuratedOnlyNoUpstream =
    !shouldCallGemini && Boolean(dosingResolution.curatedDosing);
  const finalAdverseEffects: Record<string, unknown> =
    isCuratedOnlyNoUpstream && existing?.adverse_effects
      ? existing.adverse_effects
      : summary.adverse_effects;
  const finalLactationProfile: StoredLactationProfile | Record<string, unknown> =
    isCuratedOnlyNoUpstream && existing?.lactation_profile
      ? existing.lactation_profile
      : resolvedLactationProfile;
  const finalPregnancyProfile: Record<string, unknown> | null =
    isCuratedOnlyNoUpstream
      ? basePregnancyProfile
      : mergePregnancyProfile(
          basePregnancyProfile,
          summary.pregnancy_summary_openfda,
          extractedFdaPregnancy,
          clinicalOpenFda?.citationUrl ?? null,
        );

  const sectionCitations = buildFinalSectionCitations({
    rawEvidenceIds: summary.section_evidence_ids,
    evidenceRegistry,
    dosingResolution,
    dosingProfile,
    openFda: clinicalOpenFda,
    extractedFdaPregnancy,
    resolvedLactationProfile,
    finalIndications: summary.indications,
    finalAdultDosing,
    finalPediatricDosing,
    finalRenalHepatic,
    adverseEffects: summary.adverse_effects,
  });

  const syncedAtIso = new Date(deps.now()).toISOString();

  const isRxFdcFallback = Boolean(dosingResolution.rxFdcCombinationLabel);

  const saved = await deps.upsertIngredient({
    id: existing?.id,
    slug: effectiveSlug,
    base_name_norm: effectiveBaseNameNorm,
    route_group: effectiveRouteGroup,
    route_label_id: effectiveRouteLabelId,
    inn_name: existing?.inn_name ?? canonicalInnName,
    usan_name:
      existing?.usan_name ??
      usanName ??
      (isRxFdcFallback ? null : clinicalOpenFda?.genericNames[0] ?? null),
    rxcui:
      existing?.rxcui ??
      rxcui ??
      (isRxFdcFallback ? null : clinicalOpenFda?.rxcui ?? null),
    ...(existing?.atc_code || siblingTga?.atc_code
      ? { atc_code: existing?.atc_code ?? siblingTga?.atc_code ?? null }
      : {}),
    drug_class: summary.drug_class ?? existing?.drug_class ?? clinicalOpenFda?.pharmClass ?? null,
    indications: summary.indications,
    adult_dosing: finalAdultDosing,
    pediatric_dosing: finalPediatricDosing,
    renal_hepatic_adjustment: finalRenalHepatic,
    adverse_effects: finalAdverseEffects,
    pregnancy_profile: finalPregnancyProfile,
    lactation_profile: finalLactationProfile,
    raw_openfda_interactions:
      clinicalOpenFda?.drugInteractions || existing?.raw_openfda_interactions || null,
    source_citations: mergeCitations(
      mergeCitations(existingClinicalCitations, siblingTgaCitations),
      citations,
    ),
    dosing_profile: dosingProfile,
    section_citations: sectionCitations,
    monograph_schema_version: CURRENT_MONOGRAPH_SCHEMA_VERSION,
    needs_review: needsReview,
    clinical_synced_at: syncedAtIso,
  });

  const allSynonyms = dedupeCaseInsensitive(
    [
      query,
      ...(usanName ? [usanName] : []),
      ...extraSynonyms,
      ...(!isRxFdcFallback ? (clinicalOpenFda?.genericNames ?? []) : []),
      ...(!isRxFdcFallback ? (clinicalOpenFda?.substanceNames ?? []) : []),
    ],
    saved.inn_name,
  );

  if (allSynonyms.length > 0) {
    await deps.upsertSynonyms(saved.id, allSynonyms);
  }

  return saved;
}

export class ExternalApiRateLimitError extends Error {
  readonly statusCode = 429;
  readonly url: string;

  constructor(url: string, message?: string) {
    super(message ?? `HTTP 429 Too Many Requests dari ${url}`);
    this.name = "ExternalApiRateLimitError";
    this.url = url;
  }
}

export type RefreshClinicalProfileResult =
  | { status: "updated"; ingredient: ActiveIngredientRecord }
  | { status: "locked" };

export async function refreshIngredientClinicalProfile(
  ingredient: ActiveIngredientRecord,
  deps: DrugLazyCacheDeps,
): Promise<RefreshClinicalProfileResult> {
  const ingredientRoute = normalizeRouteGroup(ingredient.route_group);
  const lockKey = buildLockKey(ingredient.rxcui, ingredient.slug, ingredientRoute);
  const acquired = await deps.acquireLock(lockKey, LOCK_TTL_SECONDS);
  if (!acquired) {
    return { status: "locked" };
  }

  try {
    const canonical = canonicalizeIngredientName(ingredient.inn_name);
    const lookupTerm = ingredient.usan_name ?? canonical.usanName ?? ingredient.inn_name;

    let resolvedRxcui = ingredient.rxcui;
    let rxNavSynonyms: string[] = [];
    if (!resolvedRxcui) {
      let rxNav = await deps.validateWithRxNav(lookupTerm);
      if (!rxNav && lookupTerm.toLowerCase() !== ingredient.inn_name.toLowerCase()) {
        rxNav = await deps.validateWithRxNav(ingredient.inn_name);
      }
      if (rxNav) {
        resolvedRxcui = rxNav.rxcui;
        rxNavSynonyms = rxNav.synonyms;
      }
    }

    const updated = await fetchAndPersistClinicalProfile({
      existing: ingredient,
      query: ingredient.inn_name,
      canonicalInnName: ingredient.inn_name,
      usanName: ingredient.usan_name ?? canonical.usanName,
      slug: ingredient.slug,
      rxcui: resolvedRxcui,
      routeGroup: ingredientRoute,
      extraSynonyms: dedupeCaseInsensitive([...canonical.synonyms, ...rxNavSynonyms]),
      deps,
    });

    return { status: "updated", ingredient: updated };
  } finally {
    await deps.releaseLock(lockKey);
  }
}

export async function refreshStaleIngredientInBackground(
  ingredient: ActiveIngredientRecord,
  deps: DrugLazyCacheDeps,
): Promise<void> {
  try {
    // Pembaruan cache >180 hari di latar belakang menggunakan server key agar tidak memotong kuota / BYOK user
    const backgroundDeps: DrugLazyCacheDeps = {
      ...deps,
      resolveAiApiKey: undefined,
    };
    await refreshIngredientClinicalProfile(ingredient, backgroundDeps);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[drug-lazy-cache] Background refresh gagal untuk ${ingredient.slug}:`, message);
  }
}

async function upgradeExistingCachedIngredient(params: {
  existing: ActiveIngredientRecord;
  query: string;
  requestedRoute?: RouteGroup;
  options: DiscoveryOptions;
  deps: DrugLazyCacheDeps;
}): Promise<GenericDiscoveryResult> {
  const { existing, query, requestedRoute, options, deps } = params;

  // Check read-only AI access BEFORE acquiring distributed locks or calling paid/external APIs
  // (RxNav, openFDA, LactMed, Tavily).
  if (deps.preflightAiAccess) {
    await deps.preflightAiAccess();
  }

  const effectiveRouteGroup: RouteGroup =
    requestedRoute ?? normalizeRouteGroup(existing.route_group);
  const canonical = canonicalizeIngredientName(existing.inn_name);
  const lookupTerm = existing.usan_name ?? canonical.usanName ?? existing.inn_name;

  let resolvedRxcui = existing.rxcui;
  let rxNavSynonyms: string[] = [];
  if (!resolvedRxcui) {
    let rxNav = await deps.validateWithRxNav(lookupTerm);
    if (!rxNav && lookupTerm.toLowerCase() !== existing.inn_name.toLowerCase()) {
      rxNav = await deps.validateWithRxNav(existing.inn_name);
    }
    if (rxNav) {
      resolvedRxcui = rxNav.rxcui;
      rxNavSynonyms = rxNav.synonyms;
    }
  }

  const lockKey = buildLockKey(resolvedRxcui, existing.slug, effectiveRouteGroup);
  const acquired = await deps.acquireLock(lockKey, LOCK_TTL_SECONDS);

  if (!acquired) {
    const maxAttempts = deps.maxPollAttempts ?? 10;
    const pollIntervalMs = deps.pollIntervalMs ?? 1_000;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      await deps.sleep(pollIntervalMs);
      const refreshed = await deps.findLocalIngredientById(existing.id);
      if (!refreshed || !refreshed.clinical_synced_at) continue;

      const upgradeDone = options.forceRefresh
        ? refreshed.clinical_synced_at !== existing.clinical_synced_at
        : !needsMonographSchemaUpgrade(refreshed);

      if (upgradeDone) {
        return {
          found: true,
          mode: "generic",
          source: "cache_after_wait",
          refreshTriggered: false,
          ingredient: refreshed,
        };
      }
    }

    if (options.forceRefresh) {
      return {
        found: false,
        mode: "generic",
        httpStatus: 503,
        query,
        error:
          "Data klinis obat sedang diperbarui permintaan lain. Silakan coba kembali beberapa detik lagi.",
      };
    }

    // For lazy schema upgrade, serve the existing cached monograph safely instead of failing with 503
    return {
      found: true,
      mode: "generic",
      source: "cache",
      refreshTriggered: false,
      ingredient: existing,
    };
  }

  try {
    const saved = await fetchAndPersistClinicalProfile({
      existing,
      query,
      canonicalInnName: existing.inn_name,
      usanName: existing.usan_name ?? canonical.usanName,
      slug: existing.slug,
      rxcui: resolvedRxcui,
      routeGroup: effectiveRouteGroup,
      extraSynonyms: dedupeCaseInsensitive([
        query,
        ...canonical.synonyms,
        ...rxNavSynonyms,
      ]),
      preloadedOpenFdaLabel: options.preloadedOpenFdaLabel,
      deprioritizeModelIds: options.deprioritizeModelIds,
      attemptTimeoutMs: options.attemptTimeoutMs,
      deps,
    });

    const wasUnchanged =
      saved === existing ||
      (saved.clinical_synced_at === existing.clinical_synced_at &&
        needsMonographSchemaUpgrade(saved));

    return {
      found: true,
      mode: "generic",
      source: wasUnchanged ? "cache" : "upgraded",
      refreshTriggered: false,
      ingredient: saved,
    };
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
  const requestedRoute = isSpecificRouteGroup(options.routeGroup)
    ? options.routeGroup
    : undefined;

  // 1. Check local database first (isolated by routeGroup when requested)
  let existing = requestedRoute
    ? await deps.findLocalIngredient(query, undefined, requestedRoute)
    : await deps.findLocalIngredient(query);
  if (!existing && canonical.innName.toLowerCase() !== query.toLowerCase()) {
    existing = requestedRoute
      ? await deps.findLocalIngredient(canonical.innName, undefined, requestedRoute)
      : await deps.findLocalIngredient(canonical.innName);
  }

  // 1a. Cached row with clinical data already present
  if (existing && existing.clinical_synced_at) {
    options.onCachedRowMatched?.(existing);

    const shouldUpgradeExisting = Boolean(
      options.forceRefresh ||
        (options.upgradeIfOutdated && needsMonographSchemaUpgrade(existing)),
    );

    if (shouldUpgradeExisting) {
      return upgradeExistingCachedIngredient({
        existing,
        query,
        requestedRoute,
        options,
        deps,
      });
    }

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
  const searchCandidate = canonical.usanName ?? existing?.usan_name ?? canonical.innName;
  let rxNavResult = await deps.validateWithRxNav(searchCandidate);
  if (!rxNavResult && searchCandidate.toLowerCase() !== query.toLowerCase()) {
    rxNavResult = await deps.validateWithRxNav(query);
  }

  let preloadedOpenFda: OpenFdaLabelData | null | undefined = options.preloadedOpenFdaLabel;
  if (!rxNavResult && !existing) {
    // Fallback validation via openFDA strict generic/substance match
    const fdaCheck =
      preloadedOpenFda ??
      (await deps.fetchOpenFdaByGeneric(searchCandidate, {
        strictNameValidation: true,
        ...(requestedRoute ? { routeGroup: requestedRoute } : {}),
      })) ??
      (searchCandidate.toLowerCase() !== query.toLowerCase()
        ? await deps.fetchOpenFdaByGeneric(query, {
            strictNameValidation: true,
            ...(requestedRoute ? { routeGroup: requestedRoute } : {}),
          })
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
    existing = requestedRoute
      ? await deps.findLocalIngredient(
          resolvedCanonical.innName,
          resolvedRxcui,
          requestedRoute,
        )
      : await deps.findLocalIngredient(resolvedCanonical.innName, resolvedRxcui);
    if (existing && existing.clinical_synced_at) {
      options.onCachedRowMatched?.(existing);

      const shouldUpgradeExisting = Boolean(
        options.forceRefresh ||
          (options.upgradeIfOutdated && needsMonographSchemaUpgrade(existing)),
      );

      if (shouldUpgradeExisting) {
        return upgradeExistingCachedIngredient({
          existing,
          query,
          requestedRoute,
          options: {
            ...options,
            preloadedOpenFdaLabel: preloadedOpenFda,
          },
          deps,
        });
      }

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

  // 4. Acquire distributed lock on ingredient_fetch_locks (Anti-Thundering Herd, isolated per route)
  const effectiveRouteGroup: RouteGroup =
    requestedRoute ?? normalizeRouteGroup(existing?.route_group);
  const targetSlug =
    existing?.slug ?? buildRouteSeparatedSlug(resolvedCanonical.slug, effectiveRouteGroup);
  const lockKey = buildLockKey(resolvedRxcui, targetSlug, effectiveRouteGroup);
  const acquired = await deps.acquireLock(lockKey, LOCK_TTL_SECONDS);

  if (!acquired) {
    // Another request holds the active lock (< 30s) -> short poll until populated
    const maxAttempts = deps.maxPollAttempts ?? 10;
    const pollIntervalMs = deps.pollIntervalMs ?? 1_000;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      await deps.sleep(pollIntervalMs);
      const refreshed = existing
        ? await deps.findLocalIngredientById(existing.id)
        : requestedRoute
          ? await deps.findLocalIngredient(
              resolvedCanonical.innName,
              resolvedRxcui,
              requestedRoute,
            )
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
      slug: targetSlug,
      rxcui: resolvedRxcui,
      routeGroup: effectiveRouteGroup,
      extraSynonyms: dedupeCaseInsensitive([
        query,
        ...resolvedCanonical.synonyms,
        ...(rxNavResult?.synonyms ?? []),
      ]),
      preloadedOpenFdaLabel: preloadedOpenFda,
      deprioritizeModelIds: options.deprioritizeModelIds,
      attemptTimeoutMs: options.attemptTimeoutMs,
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
  const brandRoutes = mapOpenFdaRoutesToGroups(fdaBrandLabel.routes);
  const inferredBrandRoute =
    brandRoutes.length === 1
      ? brandRoutes[0]
      : mapIndonesianDosageFormToRouteGroup(fdaBrandLabel.dosageForm);
  const resolvedBrandRoute = isSpecificRouteGroup(inferredBrandRoute)
    ? inferredBrandRoute
    : undefined;
  const resolvedIngredients: ActiveIngredientRecord[] = [];

  for (const substance of substances) {
    const genericResult = await discoverGenericDrug(substance, deps, {
      scheduleBackground: options.scheduleBackground,
      preloadedOpenFdaLabel: isSingleIngredient ? fdaBrandLabel : undefined,
      ...(resolvedBrandRoute ? { routeGroup: resolvedBrandRoute } : {}),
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
    if (response.status === 429) {
      throw new ExternalApiRateLimitError(url);
    }
    if (!response.ok) {
      return null;
    }
    return (await response.json()) as T;
  } catch (error: unknown) {
    if (error instanceof ExternalApiRateLimitError) {
      throw error;
    }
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
    if (response.status === 429) {
      throw new ExternalApiRateLimitError(url);
    }
    if (!response.ok) {
      return null;
    }
    return await response.text();
  } catch (error: unknown) {
    if (error instanceof ExternalApiRateLimitError) {
      throw error;
    }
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

export interface RawOpenFdaResult {
  set_id?: string;
  openfda?: {
    product_type?: string[];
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
  dosage_and_administration_table?: string[];
  dosage_forms_and_strengths?: string[];
  pediatric_use?: string[];
  geriatric_use?: string[];
  use_in_specific_populations?: string[];
  adverse_reactions?: string[];
  pregnancy?: string[];
  teratogenic_effects?: string[];
  pregnancy_or_breast_feeding?: string[];
  nursing_mothers?: string[];
  lactation?: string[];
  drug_interactions?: string[];
}

function mapRawOpenFdaLabel(raw: RawOpenFdaResult, fallbackQueryUrl: string): OpenFdaLabelData {
  const setId = raw.set_id ?? null;
  const citationUrl = setId
    ? `https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=${encodeURIComponent(setId)}`
    : fallbackQueryUrl;

  return {
    setId,
    citationUrl,
    productType: raw.openfda?.product_type?.[0] ?? null,
    routes: raw.openfda?.route ?? [],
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
    dosageAndAdministration: joinOpenFdaField(raw.dosage_and_administration, 9000),
    dosageAndAdministrationTable: extractHtmlTableToClinicalText(
      raw.dosage_and_administration_table,
      4000,
    ),
    pediatricUse: joinOpenFdaField(raw.pediatric_use, 2000),
    geriatricUse: joinOpenFdaField(raw.geriatric_use, 1500),
    specificPopulations: joinOpenFdaField(raw.use_in_specific_populations, 2500),
    adverseReactions: joinOpenFdaField(raw.adverse_reactions, 2500),
    pregnancy: joinOpenFdaField(raw.pregnancy, 2500),
    teratogenicEffects: joinOpenFdaField(raw.teratogenic_effects, 2000),
    pregnancyOrBreastFeeding: joinOpenFdaField(raw.pregnancy_or_breast_feeding, 2000),
    lactation: joinOpenFdaField(raw.lactation, 2500),
    nursingMothers: joinOpenFdaField(raw.nursing_mothers, 2500),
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

export function isPrescriptionOpenFdaLabel(raw: RawOpenFdaResult): boolean {
  return Boolean(
    raw.openfda?.product_type?.some((item) =>
      item.toUpperCase().includes("HUMAN PRESCRIPTION DRUG"),
    ),
  );
}

export function isOtcOpenFdaLabel(raw: RawOpenFdaResult): boolean {
  return Boolean(
    raw.openfda?.product_type?.some((item) => item.toUpperCase().includes("HUMAN OTC DRUG")),
  );
}

export function isSingleIngredientOpenFdaLabel(raw: RawOpenFdaResult): boolean {
  const substanceCount = raw.openfda?.substance_name?.length ?? 0;
  if (substanceCount > 1) return false;
  if (substanceCount === 1) return true;

  const generics = raw.openfda?.generic_name ?? [];
  if (generics.length === 0) return true;
  return generics.every((g) => !/\band\b|\/|\+|;/i.test(g));
}

export function scoreOpenFdaLabelRichness(raw: RawOpenFdaResult): number {
  let score = 0;

  if (isPrescriptionOpenFdaLabel(raw)) {
    score += 25;
  } else if (isOtcOpenFdaLabel(raw)) {
    score -= 10;
  }

  const substanceCount = raw.openfda?.substance_name?.length ?? 0;
  if (substanceCount === 1) {
    score += 12;
  } else if (substanceCount > 1) {
    score -= 15;
  }

  const pregnancyProfile = extractFdaPregnancyProfile(raw);
  if (pregnancyProfile.format === "legacy_letter" || pregnancyProfile.format === "pllr") {
    score += 6;
  }

  const lactationProfile = extractFdaLactationProfile(raw);
  if (lactationProfile.available) {
    score += lactationProfile.openfda_field === "pregnancy_or_breast_feeding" ? 2 : 6;
  }

  const dosageText = joinOpenFdaField(raw.dosage_and_administration, 1000);
  if (dosageText && !isOtcConsumerBoilerplate(dosageText)) {
    score += 5;
  }

  if (raw.indications_and_usage?.length) score += 2;
  if (raw.drug_interactions?.length) score += 2;
  if (raw.adverse_reactions?.length) score += 1;
  if (raw.use_in_specific_populations?.length) score += 1;

  return score;
}

export function selectBestOpenFdaResult(
  results: RawOpenFdaResult[],
  options?: { preferSingleIngredient?: boolean },
): RawOpenFdaResult | null {
  if (results.length === 0) return null;

  let pool = results;
  if (options?.preferSingleIngredient) {
    const singleOnly = results.filter(isSingleIngredientOpenFdaLabel);
    if (singleOnly.length > 0) {
      pool = singleOnly;
    }
  }

  const rxPool = pool.filter(isPrescriptionOpenFdaLabel);
  const candidates = rxPool.length > 0 ? rxPool : pool;

  const sorted = [...candidates].sort(
    (a, b) => scoreOpenFdaLabelRichness(b) - scoreOpenFdaLabelRichness(a),
  );
  return sorted[0] ?? null;
}

function hasRichClinicalLabel(raw: RawOpenFdaResult): boolean {
  const preg = extractFdaPregnancyProfile(raw);
  const lact = extractFdaLactationProfile(raw);
  return (
    preg.format !== "unavailable" ||
    lact.available ||
    Boolean(raw.dosage_and_administration?.length)
  );
}

export async function fetchOpenFdaLabelByGeneric(
  term: string,
  options?: { strictNameValidation?: boolean; routeGroup?: RouteGroup },
): Promise<OpenFdaLabelData | null> {
  const safe = sanitizeOpenFdaTerm(term);
  if (safe.length < 2) return null;

  const isMultiComponentQuery = /\band\b|\/|\+|&/i.test(safe);
  const openFdaSearchTerm = isMultiComponentQuery
    ? normalizeWhitespace(safe.replace(/\s*(?:\/|\+|&)\s*/g, " and "))
    : safe;
  const comboQueryParts = isMultiComponentQuery
    ? openFdaSearchTerm
        .split(/\s+\band\b\s+/i)
        .map((part) => normalizeWhitespace(part))
        .filter((part) => part.length >= 2)
    : [];
  const preferSingleIngredient = !isMultiComponentQuery;
  const requestedRoute = isSpecificRouteGroup(options?.routeGroup)
    ? options.routeGroup
    : undefined;
  const routeClause = buildOpenFdaRouteFilterClause(requestedRoute);

  const filterMatched = (items: RawOpenFdaResult[]): RawOpenFdaResult[] => {
    const routeFiltered = requestedRoute
      ? items.filter((item) =>
          matchesOpenFdaLabelRouteGroup(item.openfda?.route, requestedRoute),
        )
      : items;

    return options?.strictNameValidation
      ? routeFiltered.filter((item) => {
          const haystack = [
            ...(item.openfda?.generic_name ?? []),
            ...(item.openfda?.substance_name ?? []),
          ];
          if (matchesTermStrictly(haystack, openFdaSearchTerm)) return true;
          if (comboQueryParts.length >= 2) {
            return comboQueryParts.every((part) => matchesTermStrictly(haystack, part));
          }
          return false;
        })
      : routeFiltered;
  };

  const dedupeBySetId = (items: RawOpenFdaResult[]): RawOpenFdaResult[] => {
    const seen = new Set<string>();
    const out: RawOpenFdaResult[] = [];
    for (const item of items) {
      const key = item.set_id ?? JSON.stringify(item.openfda?.generic_name ?? []);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
    return out;
  };

  // Prioritas 1a: Label profesional (HUMAN PRESCRIPTION DRUG) kecocokan persis nama generik + filter rute ketat
  const exactRxBase = `openfda.generic_name.exact:"${openFdaSearchTerm.toUpperCase()}" AND openfda.product_type:"HUMAN PRESCRIPTION DRUG"`;
  const exactRxClause = routeClause ? `${exactRxBase} AND ${routeClause}` : exactRxBase;
  const exactRxJson = await fetchJsonSafe<{ results?: RawOpenFdaResult[] }>(
    buildOpenFdaUrl(exactRxClause, 5),
  );
  const exactRxMatches = filterMatched(exactRxJson?.results ?? []);
  const exactSingleRx = preferSingleIngredient
    ? exactRxMatches.filter(isSingleIngredientOpenFdaLabel)
    : exactRxMatches;

  let rxCandidates = exactSingleRx;
  let winningClause = exactRxClause;

  // Prioritas 1b: Query Rx lebih luas (untuk bentuk garam seperti Cetirizine -> Cetirizine Hydrochloride) bila 1a kosong atau belum kaya data klinis
  const hasRichExactRx = rxCandidates.some(hasRichClinicalLabel);
  if (!hasRichExactRx) {
    const broadRxBase = `(openfda.generic_name:"${openFdaSearchTerm}" OR openfda.substance_name:"${openFdaSearchTerm}") AND openfda.product_type:"HUMAN PRESCRIPTION DRUG"`;
    const broadRxClause = routeClause ? `${broadRxBase} AND ${routeClause}` : broadRxBase;
    const broadRxJson = await fetchJsonSafe<{ results?: RawOpenFdaResult[] }>(
      buildOpenFdaUrl(broadRxClause, 5),
    );
    const broadRxMatches = filterMatched(broadRxJson?.results ?? []);
    const broadSingleRx = preferSingleIngredient
      ? broadRxMatches.filter(isSingleIngredientOpenFdaLabel)
      : broadRxMatches;

    if (broadSingleRx.length > 0) {
      rxCandidates = dedupeBySetId([...rxCandidates, ...broadSingleRx]);
      winningClause = broadRxClause;
    }
  }

  if (rxCandidates.length > 0) {
    const bestRx = selectBestOpenFdaResult(rxCandidates, { preferSingleIngredient });
    if (bestRx) {
      return mapRawOpenFdaLabel(
        bestRx,
        `https://api.fda.gov/drug/label.json?search=${encodeURIComponent(winningClause)}&limit=1`,
      );
    }
  }

  // Prioritas 2: Fallback ke label non-Rx / OTC hanya jika benar-benar tidak ada label Rx zat tunggal
  // WAJIB tetap mempertahankan filter rute agar label oral dan topikal tidak pernah saling menimpa!
  const fallbackBase = `(openfda.generic_name:"${openFdaSearchTerm}" OR openfda.substance_name:"${openFdaSearchTerm}")`;
  const fallbackClause = routeClause
    ? `${fallbackBase} AND ${routeClause}`
    : `openfda.generic_name:"${openFdaSearchTerm}" OR openfda.substance_name:"${openFdaSearchTerm}"`;
  const fallbackJson = await fetchJsonSafe<{ results?: RawOpenFdaResult[] }>(
    buildOpenFdaUrl(fallbackClause, 5),
  );
  const fallbackMatched = filterMatched(fallbackJson?.results ?? []);
  const bestFallback = selectBestOpenFdaResult(fallbackMatched, { preferSingleIngredient });
  if (!bestFallback) return null;

  return mapRawOpenFdaLabel(
    bestFallback,
    `https://api.fda.gov/drug/label.json?search=${encodeURIComponent(fallbackClause)}&limit=1`,
  );
}

export async function fetchOpenFdaLabelByBrand(
  brandName: string,
): Promise<OpenFdaLabelData | null> {
  const safe = sanitizeOpenFdaTerm(brandName);
  if (safe.length < 2) return null;

  // Prioritaskan label Rx terlebih dahulu untuk merek global
  const rxClause = `openfda.brand_name:"${safe}" AND openfda.product_type:"HUMAN PRESCRIPTION DRUG"`;
  const rxJson = await fetchJsonSafe<{ results?: RawOpenFdaResult[] }>(
    buildOpenFdaUrl(rxClause, 5),
  );
  const rxMatched = (rxJson?.results ?? []).filter((item) =>
    matchesTermStrictly(item.openfda?.brand_name ?? [], safe),
  );
  const bestRx = selectBestOpenFdaResult(rxMatched);
  if (bestRx) {
    return mapRawOpenFdaLabel(
      bestRx,
      `https://api.fda.gov/drug/label.json?search=${encodeURIComponent(rxClause)}&limit=1`,
    );
  }

  const searchClause = `openfda.brand_name:"${safe}"`;
  const url = buildOpenFdaUrl(searchClause, 5);
  const json = await fetchJsonSafe<{ results?: RawOpenFdaResult[] }>(url);
  const results = json?.results ?? [];
  if (results.length === 0) return null;

  const matched = results.filter((item) =>
    matchesTermStrictly(item.openfda?.brand_name ?? [], safe),
  );
  const best = selectBestOpenFdaResult(matched);
  if (!best) return null;

  return mapRawOpenFdaLabel(
    best,
    `https://api.fda.gov/drug/label.json?search=${encodeURIComponent(searchClause)}&limit=1`,
  );
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;|&apos;/gi, "'")
    .replace(/&ndash;|&#8211;/gi, "–")
    .replace(/&mdash;|&#8212;/gi, "—")
    .replace(/&micro;|&#181;/gi, "µ")
    .replace(/&le;|&#8804;/gi, "≤")
    .replace(/&ge;|&#8805;/gi, "≥");
}

function stripXmlTags(xml: string): string {
  const withoutScriptsOrStyles = xml
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, " ");
  return normalizeWhitespace(
    decodeHtmlEntities(withoutScriptsOrStyles.replace(/<[^>]+>/g, " ")),
  );
}

/**
 * Mengekstrak bagian profesional "Summary of Use during Lactation" dari XML/HTML NCBI Bookshelf
 * atau teks LactMed secara deterministik. Mengembalikan string kosong untuk `<IdList>` maupun
 * halaman tantangan bot/reCAPTCHA.
 */
export function parseLactMedXmlSummary(content: string): string {
  if (!content || !content.trim()) return "";

  // Abaikan halaman tantangan reCAPTCHA / bot page
  if (/RecaptchaChallengePageUi|recaptcha\/challengepage/i.test(content)) {
    return "";
  }

  // NCBI Bookshelf efetch sering mengembalikan wrapper <IdList><Id>...</Id></IdList> tanpa teks bab.
  if (/<IdList\b/i.test(content) && !/<sec\b/i.test(content) && !/<p\b/i.test(content)) {
    return "";
  }

  // 1. Format XML JATS/Bookshelf: <sec><title>Summary of Use during Lactation</title>...</sec>
  const xmlSectionMatch = content.match(
    /<sec[^>]*>\s*<title[^>]*>[^<]*Summary of Use during Lactation[^<]*<\/title>([\s\S]*?)<\/sec>/i,
  );
  if (xmlSectionMatch) {
    return truncateSection(stripXmlTags(xmlSectionMatch[1]), 2500);
  }

  // 2. Format HTML Bookshelf: <h2 ...>Summary of Use during Lactation</h2> ... hingga heading/section berikutnya
  const htmlHeadingMatch = content.match(
    /<h[1-4][^>]*>[\s\S]*?Summary of Use during Lactation[\s\S]*?<\/h[1-4]>([\s\S]*?)(?=<h[1-4]\b|<\/section\b|<div[^>]+(?:class|id)=["'][^"']*(?:sec|section|drug-levels)[^"']*["']|$)/i,
  );
  if (htmlHeadingMatch) {
    const cleaned = stripXmlTags(htmlHeadingMatch[1]);
    if (cleaned.length >= 20) {
      return truncateSection(cleaned, 2500);
    }
  }

  // 3. Format teks berpenanda (mis. PubChem/LactMed bullet "◉ Summary of Use during Lactation")
  const plainHeadingMatch = content.match(
    /Summary of Use during Lactation\s*[:\n\r]+\s*([\s\S]*?)(?=\n\s*(?:◉|Drug Levels|Effects in Breastfed Infants|Effects on Lactation)|$)/i,
  );
  if (plainHeadingMatch) {
    const cleaned = stripXmlTags(plainHeadingMatch[1]);
    if (cleaned.length >= 20) {
      return truncateSection(cleaned, 2500);
    }
  }

  // 4. Fallback paragraf XML Bookshelf asli (hindari menangkap HTML halaman non-monografi)
  if (/<(?:book-part|sec)\b/i.test(content) && /<p\b/i.test(content)) {
    return truncateSection(stripXmlTags(content.slice(0, 8000)), 2500);
  }

  return "";
}

export function extractLactMedSummaryFromHtml(html: string): string {
  return parseLactMedXmlSummary(html);
}

/**
 * Mengekstrak bagian profesional "Summary of Use during Lactation" (dan ringkas
 * "Effects in Breastfed Infants" bila muat) dari array StringWithMarkup resmi PubChem PUG-View (LactMed).
 */
export function parseLactMedSummaryFromPubChemStrings(strings: readonly string[]): string {
  const cleanedLines = strings
    .map((line) => normalizeWhitespace(line))
    .filter((line) => line.length > 0);

  if (cleanedLines.length === 0) return "";

  const summaryParts: string[] = [];
  const infantEffectParts: string[] = [];
  let activeSection: "none" | "summary" | "infant" | "other" = "none";

  for (const line of cleanedLines) {
    const isHeading = /^◉\s*/.test(line);
    const headingText = line.replace(/^◉\s*/, "").trim();

    if (/^Summary of Use during Lactation\b/i.test(headingText)) {
      activeSection = "summary";
      const remainder = headingText.replace(/^Summary of Use during Lactation\s*[:\-–—]?\s*/i, "").trim();
      if (remainder) summaryParts.push(remainder);
      continue;
    }

    if (/^Effects in Breastfed Infants\b/i.test(headingText)) {
      activeSection = "infant";
      const remainder = headingText.replace(/^Effects in Breastfed Infants\s*[:\-–—]?\s*/i, "").trim();
      if (remainder) infantEffectParts.push(remainder);
      continue;
    }

    if (isHeading) {
      activeSection = "other";
      continue;
    }

    if (activeSection === "summary") {
      summaryParts.push(line);
    } else if (activeSection === "infant" && infantEffectParts.length < 2) {
      infantEffectParts.push(line);
    }
  }

  if (summaryParts.length === 0) {
    return "";
  }

  const summaryBlock = summaryParts.join(" ");
  if (infantEffectParts.length > 0 && summaryBlock.length < 1800) {
    return truncateSection(
      `${summaryBlock}\n\nEffects in Breastfed Infants: ${infantEffectParts.join(" ")}`,
      2500,
    );
  }

  return truncateSection(summaryBlock, 2500);
}

interface PubChemStringWithMarkup {
  String?: string;
}

interface PubChemInformationItem {
  ReferenceNumber?: number;
  Value?: {
    StringWithMarkup?: PubChemStringWithMarkup[];
  };
}

interface PubChemSectionNode {
  Information?: PubChemInformationItem[];
  Section?: PubChemSectionNode[];
}

interface PubChemReferenceItem {
  ReferenceNumber?: number;
  SourceName?: string;
  SourceID?: string;
  Name?: string;
  URL?: string;
}

interface PubChemViewResponse {
  Record?: {
    Reference?: PubChemReferenceItem[];
    Section?: PubChemSectionNode[];
  };
}

export function parseLactMedSummaryFromPubChemView(
  viewJson: unknown,
): { summaryText: string; sourceId: string | null; url: string | null; title: string | null } | null {
  if (!viewJson || typeof viewJson !== "object") return null;
  const record = (viewJson as PubChemViewResponse).Record;
  if (!record) return null;

  const lactMedRefs = (record.Reference ?? []).filter(
    (ref) => typeof ref.SourceName === "string" && /lactmed/i.test(ref.SourceName),
  );
  if (lactMedRefs.length === 0) return null;

  const refNumbers = new Set(
    lactMedRefs
      .map((ref) => ref.ReferenceNumber)
      .filter((num): num is number => typeof num === "number"),
  );

  const collectedStrings: string[] = [];
  const walk = (section: PubChemSectionNode): void => {
    for (const info of section.Information ?? []) {
      if (typeof info.ReferenceNumber === "number" && refNumbers.has(info.ReferenceNumber)) {
        for (const item of info.Value?.StringWithMarkup ?? []) {
          if (typeof item.String === "string" && item.String.trim()) {
            collectedStrings.push(item.String);
          }
        }
      }
    }
    for (const child of section.Section ?? []) {
      walk(child);
    }
  };

  for (const sec of record.Section ?? []) {
    walk(sec);
  }

  const summaryText = parseLactMedSummaryFromPubChemStrings(collectedStrings);
  if (!summaryText) return null;

  const primaryRef = lactMedRefs[0];
  return {
    summaryText,
    sourceId: primaryRef.SourceID ?? null,
    url: primaryRef.URL ?? null,
    title: primaryRef.Name ?? null,
  };
}

interface PubChemLactMedAnnotationEntry {
  summaryText: string;
  sourceId: string | null;
  url: string | null;
  name: string;
}

interface PubChemLactMedIndexCache {
  expiresAt: number;
  bySourceId: Map<string, PubChemLactMedAnnotationEntry>;
  byName: Map<string, PubChemLactMedAnnotationEntry>;
}

const PUBCHEM_LACTMED_INDEX_TTL_MS = 24 * 60 * 60 * 1000;
let lactMedAnnotationsCache: PubChemLactMedIndexCache | null = null;
let lactMedAnnotationsInFlight: Promise<PubChemLactMedIndexCache | null> | null = null;

async function loadPubChemLactMedAnnotationsIndex(): Promise<PubChemLactMedIndexCache | null> {
  if (lactMedAnnotationsCache && Date.now() < lactMedAnnotationsCache.expiresAt) {
    return lactMedAnnotationsCache;
  }
  if (lactMedAnnotationsInFlight) {
    return lactMedAnnotationsInFlight;
  }

  lactMedAnnotationsInFlight = (async () => {
    try {
      const bySourceId = new Map<string, PubChemLactMedAnnotationEntry>();
      const byName = new Map<string, PubChemLactMedAnnotationEntry>();

      const baseUrl =
        "https://pubchem.ncbi.nlm.nih.gov/rest/pug_view/annotations/heading/JSON?source=Drugs+and+Lactation+Database+(LactMed)&heading_type=Compound&heading=Effects+During+Pregnancy+and+Lactation";

      const ingestPage = (
        annotations: Array<{
          Name?: string;
          SourceID?: string;
          URL?: string;
          Data?: Array<{ Value?: { StringWithMarkup?: PubChemStringWithMarkup[] } }>;
        }>,
      ) => {
        for (const ann of annotations) {
          const name = typeof ann.Name === "string" ? normalizeWhitespace(ann.Name) : "";
          const rawStrings = (ann.Data ?? []).flatMap((d) =>
            (d.Value?.StringWithMarkup ?? [])
              .map((m) => m.String)
              .filter((s): s is string => typeof s === "string" && s.trim().length > 0),
          );
          const summaryText = parseLactMedSummaryFromPubChemStrings(rawStrings);
          if (!summaryText) continue;

          const entry: PubChemLactMedAnnotationEntry = {
            summaryText,
            sourceId: typeof ann.SourceID === "string" ? ann.SourceID.trim() : null,
            url: typeof ann.URL === "string" ? ann.URL.trim() : null,
            name,
          };

          if (entry.sourceId) {
            bySourceId.set(entry.sourceId.toLowerCase(), entry);
          }
          if (name) {
            byName.set(name.toLowerCase(), entry);
          }
        }
      };

      const page1 = await fetchJsonSafe<{
        Annotations?: {
          TotalPages?: number;
          Annotation?: Array<{
            Name?: string;
            SourceID?: string;
            URL?: string;
            Data?: Array<{ Value?: { StringWithMarkup?: PubChemStringWithMarkup[] } }>;
          }>;
        };
      }>(`${baseUrl}&page=1`);

      if (!page1?.Annotations?.Annotation?.length) {
        return null;
      }
      ingestPage(page1.Annotations.Annotation);

      const totalPages = Math.min(page1.Annotations.TotalPages ?? 1, 5);
      for (let page = 2; page <= totalPages; page++) {
        const nextPage = await fetchJsonSafe<{
          Annotations?: {
            Annotation?: Array<{
              Name?: string;
              SourceID?: string;
              URL?: string;
              Data?: Array<{ Value?: { StringWithMarkup?: PubChemStringWithMarkup[] } }>;
            }>;
          };
        }>(`${baseUrl}&page=${page}`);
        if (nextPage?.Annotations?.Annotation?.length) {
          ingestPage(nextPage.Annotations.Annotation);
        }
      }

      const built: PubChemLactMedIndexCache = {
        expiresAt: Date.now() + PUBCHEM_LACTMED_INDEX_TTL_MS,
        bySourceId,
        byName,
      };
      lactMedAnnotationsCache = built;
      return built;
    } finally {
      lactMedAnnotationsInFlight = null;
    }
  })();

  return lactMedAnnotationsInFlight;
}

async function fetchLactMedFromPubChemCompound(
  drugName: string,
): Promise<{ summaryText: string; sourceId: string | null; url: string | null; title: string | null } | null> {
  const cidJson = await fetchJsonSafe<{
    IdentifierList?: { CID?: number[] };
  }>(
    `https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/name/${encodeURIComponent(drugName)}/cids/JSON`,
  );
  const cid = cidJson?.IdentifierList?.CID?.[0];
  if (!cid) return null;

  const viewJson = await fetchJsonSafe<PubChemViewResponse>(
    `https://pubchem.ncbi.nlm.nih.gov/rest/pug_view/data/compound/${cid}/JSON?heading=Effects+During+Pregnancy+and+Lactation`,
  );
  return parseLactMedSummaryFromPubChemView(viewJson);
}

function extractLactMedChapterSourceId(bookEntryId: string | undefined): string | null {
  if (!bookEntryId) return null;
  const match = bookEntryId.match(/lactmed\/chapter\/([^/]+)/i);
  return match?.[1]?.trim() || null;
}

export async function fetchNcbiLactMed(drugName: string): Promise<LactMedData | null> {
  const safe = sanitizeOpenFdaTerm(drugName);
  if (safe.length < 2) return null;

  const apiKey = process.env.NCBI_API_KEY?.trim();
  const keyParam = apiKey ? `&api_key=${encodeURIComponent(apiKey)}` : "";

  // 1. Cari entri resmi LactMed di NCBI Bookshelf E-utilities untuk memperoleh NBK Accession ID & URL
  const searchTerm = `"${safe}"[Title] AND lactmed[Book]`;
  const searchUrl = `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=books&term=${encodeURIComponent(searchTerm)}&retmode=json&retmax=3${keyParam}`;
  const searchJson = await fetchJsonSafe<{
    esearchresult?: { idlist?: string[] };
  }>(searchUrl);

  const uid = searchJson?.esearchresult?.idlist?.[0] ?? null;

  let accessionId: string | null = null;
  let title = safe;
  let citationUrl = "https://www.ncbi.nlm.nih.gov/books/NBK501922/";
  let chapterSourceId: string | null = null;

  if (uid) {
    const summaryUrl = `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=books&id=${encodeURIComponent(uid)}&retmode=json${keyParam}`;
    const summaryJson = await fetchJsonSafe<{
      result?: Record<
        string,
        { id?: string; title?: string; accessionid?: string; chapteraccessionid?: string }
      >;
    }>(summaryUrl);

    const entry = summaryJson?.result?.[uid];
    accessionId = entry?.accessionid ?? entry?.chapteraccessionid ?? null;
    title = entry?.title ?? safe;
    chapterSourceId = extractLactMedChapterSourceId(entry?.id);
    if (accessionId) {
      citationUrl = `https://www.ncbi.nlm.nih.gov/books/${encodeURIComponent(accessionId)}/`;
    }
  }

  // 2. Ambil teks profesional asli "Summary of Use during Lactation" melalui REST JSON resmi NLM PubChem PUG-View (bebas CAPTCHA & tanpa HTML scraping)
  let summaryText = "";
  let pubChemUrl: string | null = null;

  const compoundHit =
    (await fetchLactMedFromPubChemCompound(title)) ??
    (title.toLowerCase() !== safe.toLowerCase()
      ? await fetchLactMedFromPubChemCompound(safe)
      : null);

  if (compoundHit?.summaryText) {
    summaryText = compoundHit.summaryText;
    pubChemUrl = compoundHit.url;
    if (!uid && compoundHit.title) {
      title = compoundHit.title;
    }
  }

  // 3. Fallback ke indeks resmi PubChem PUG-View LactMed Annotations (mencakup garam/entri seperti Ibuprofen LM142 & Tirzepatide)
  if (!summaryText) {
    const index = await loadPubChemLactMedAnnotationsIndex();
    if (index) {
      const matched =
        (chapterSourceId ? index.bySourceId.get(chapterSourceId.toLowerCase()) : undefined) ??
        index.byName.get(title.toLowerCase()) ??
        index.byName.get(safe.toLowerCase());

      if (matched?.summaryText) {
        summaryText = matched.summaryText;
        pubChemUrl = matched.url;
        if (!uid && matched.name) {
          title = matched.name;
        }
      }
    }
  }

  // 4. Fallback tambahan ke efetch XML NCBI Bookshelf bila tersedia
  if (!summaryText && uid) {
    const efetchUrl = `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=books&id=${encodeURIComponent(uid)}&retmode=xml${keyParam}`;
    const xml = await fetchTextSafe(efetchUrl);
    if (xml) {
      summaryText = parseLactMedXmlSummary(xml);
    }
  }

  if (!uid && !summaryText) {
    return null;
  }

  return {
    accessionId,
    title,
    summaryText,
    citationUrl: accessionId ? citationUrl : (pubChemUrl ?? citationUrl),
  };
}

export {
  DEFAULT_GEMINI_FLASH_MODELS,
  isRecoverableGeminiModelError,
  runWithGeminiModelFallback,
};

const GEMINI_ATTEMPT_TIMEOUT_MS = 18_000;

export function resolveGeminiApiKey(
  env: Record<string, string | undefined> = process.env,
): string | null {
  return resolveServerGeminiApiKey(env);
}

export function resolveGeminiFlashModelCandidates(
  env: Record<string, string | undefined> = process.env,
): string[] {
  return resolveGeminiModelCandidates("monograph", env);
}

export function buildClinicalMonographPrompts(input: {
  drugName: string;
  combinedSourceText: string;
  routeGroup?: RouteGroup;
  routeLabelId?: string;
  rxFdcCombinationLabel?: string | null;
}): { systemPrompt: string; userPrompt: string } {
  const effectiveRouteGroup = normalizeRouteGroup(input.routeGroup);
  const hasSpecificRoute = isSpecificRouteGroup(effectiveRouteGroup);
  const resolvedRouteLabel =
    input.routeLabelId?.trim() || getRouteLabelId(effectiveRouteGroup);
  const isLocalRoute = isLocalOrMinimalSystemicRoute(effectiveRouteGroup);

  const routeSafetyRules = hasSpecificRoute
    ? [
        `9. ISOLASI RUTE PEMBERIAN KETAT (Rute Sediaan: ${resolvedRouteLabel}):`,
        `   - Seluruh ringkasan indikasi, dosis dewasa, dosis pediatrik, penyesuaian ginjal/hati, efek samping, kehamilan, serta menyusui WAJIB ketat mengikuti Rute Sediaan: ${resolvedRouteLabel}.`,
        "   - DILARANG mencampurkan teks indikasi, dosis, peringatan, kehamilan, atau menyusui dari rute pemberian lain (misalnya memasukkan dosis tablet/sistemik oral ke monografi topikal/oftalmik, atau sebaliknya).",
        ...(isLocalRoute
          ? [
              `   - Karena ini adalah sediaan lokal (${resolvedRouteLabel}), jelaskan secara eksplisit mengenai absorpsi sistemik minimal serta batas area/durasi aplikasi bila memang tercantum pada teks referensi resmi.`,
            ]
          : []),
      ]
    : [];

  const rxFdcLabel = input.rxFdcCombinationLabel?.trim() || "";
  const rxFdcRuleNumber = hasSpecificRoute ? 10 : 9;
  const rxFdcSafetyRules = rxFdcLabel
    ? [
        `${rxFdcRuleNumber}. KONTEKS KOMBINASI TETAP RESEP (Rx FDC: ${rxFdcLabel}):`,
        `   - Zat aktif "${input.drugName}" tidak memiliki monografi monoterapi terpisah; teks referensi resmi berasal dari label kombinasi tetap ${rxFdcLabel}.`,
        `   - Tetap ekstrak seluruh indikasi, dosis dewasa, dosis pediatrik, penyesuaian ginjal/hati, efek samping, dan profil kehamilan secara lengkap sesuai referensi, DAN nyatakan secara eksplisit dalam Bahasa Indonesia bahwa dosis/profil klinis tersebut berlaku pada kombinasi tetap ${rxFdcLabel} (bukan monoterapi).`,
      ]
    : [];

  const systemPrompt = [
    "Anda adalah apoteker klinis senior yang menyusun ringkasan monografi obat untuk sistem pendukung keputusan klinis (CDSS) dalam Bahasa Indonesia baku kefarmasian.",
    "AUDIENS & GAYA BAHASA PROFESIONAL (WAJIB):",
    "- Audiens adalah APOTEKER dan TENAGA MEDIS (bukan pasien awam). Tulis ringkasan klinis yang padat, objektif, terstruktur, dan langsung dapat dipakai di praktik klinis.",
    "- DILARANG merangkum bagian monografi, kehamilan, maupun menyusui hanya menjadi imbauan awam generik seperti 'konsultasikan dengan dokter/apoteker/tenaga kesehatan sebelum penggunaan' atau 'tanyakan kepada tenaga medis jika hamil/menyusui'.",
    "- Fokuskan ringkasan secara spesifik pada fakta klinis dari sumber: transfer plasenta/ekskresi ke ASI, kadar obat di ASI atau paparan bayi, data studi manusia/hewan, risiko spesifik per trimester (mis. penutupan duktus arteriosus, oligohidramnion), penyesuaian dosis ginjal/hati, serta parameter pemantauan klinis.",
    "ATURAN KESELAMATAN MUTLAK:",
    "1. Gunakan HANYA fakta yang tertulis eksplisit di dalam teks referensi resmi yang diberikan (Kurasi Apoteker, US FDA / DailyMed, Drugs.com Dosage, SmPC UK/EMA, dan NCBI LactMed).",
    `2. Jika suatu bagian tidak tersedia pada referensi (atau hanya berupa peringatan kemasan konsumen tanpa data klinis), kembalikan tepat string: "${MISSING_REFERENCE_FALLBACK}" (atau null pada field nullable). Dilarang mengarang informasi dari memori.`,
    "3. Pertahankan SEMUA angka dosis, rentang, interval, dan satuan klinis (mg, mcg, g, mL, IU, jam, /kg, dosis maksimal harian/tunggal) secara PERSIS tanpa membulatkan atau mengubah digit.",
    "4. Jangan menambahkan angka dosis baru yang tidak ada di referensi sumber.",
    "5. DILARANG mengarang, menebak, atau mengonversi narasi PLLR menjadi huruf kategori kehamilan US FDA (A, B, C, D, X) maupun TGA Australia (A, B1, B2, B3, C, D, X). Ringkaslah isi teks kehamilan openFDA secara faktual tanpa menciptakan huruf kategori.",
    "6. Untuk profil menyusui (lactation_profile), prioritaskan teks NCBI LactMed jika tersedia; jika tidak tersedia, ringkas/terjemahkan teks menyusui klinis dari openFDA secara faktual tanpa mengubah angka klinis. DILARANG menandai 'Aman' apabila data keberadaan obat pada ASI belum tersedia atau belum diketahui, dan kembalikan 'Data tidak tersedia' beserta pesan fallback bila keduanya kosong.",
    "7. REGIMEN DOSIS TERSTRUKTUR LENGKAP (adult_regimens & pediatric_regimens): Bila referensi memuat dosis dewasa atau pediatrik, WAJIB ekstrak SEMUA indikasi/regimen dosis yang tersedia tanpa membatasi jumlahnya dan tanpa menghapus indikasi sekunder (mis. bila ada 8–15 indikasi di Drugs.com, masukkan semuanya ke dalam array). Pertahankan SEMUA angka, rentang, interval, dan satuan klinis secara persis tanpa menghitung ulang. Kembalikan array kosong [] hanya bila sama sekali tidak ada data dosis pada seluruh sumber. Apabila bagian PEDIATRIC USE (E1_DOS / openFDA) hanya memuat disclaimer seperti 'have not been conducted' / 'has not been established' tanpa angka dosis, tetapi SUPPLEMENTARY DOSING (E2 / Drugs.com) memuat dosis pediatrik konkret, WAJIB gunakan dosis pediatrik dari E2 untuk pediatric_dosing & pediatric_regimens dan petakan section_evidence_ids.pediatric_dosing ke ['E2'] (bukan E1_DOS). Seluruh ringkasan teks klinis (adult_dosing, pediatric_dosing, renal_hepatic_adjustment) WAJIB ditulis dalam Bahasa Indonesia — dilarang menyalin kalimat bahasa Inggris mentah.",
    "8. SITASI BERBASIS EVIDENCE ID (section_evidence_ids — ZERO URL HALLUCINATION): Untuk setiap bagian (indications, adult_dosing, pediatric_dosing, renal_hepatic_adjustment, adverse_effects, pregnancy_fda, lactation), pilih HANYA kode ID bukti yang tertulis pada tag [EVIDENCE ID: ...] di dalam <REFERENCE_DATA> (mis. E0, E1_IND, E1_DOS, E1_AE, E1_PREG, E1_LACT, E2, E3, E4). DILARANG KERAS menulis URL, tautan, atau ID yang tidak ada pada <REFERENCE_DATA>. Kosongkan array [] bila bagian tersebut tidak tersedia pada referensi.",
    ...routeSafetyRules,
    ...rxFdcSafetyRules,
  ].join("\n");

  const routeHeaderLine = hasSpecificRoute
    ? `Rute Sediaan: ${resolvedRouteLabel}\n`
    : "";

  const userPrompt = `${routeHeaderLine}Susun ringkasan monografi klinis Bahasa Indonesia untuk zat aktif "${input.drugName}"${hasSpecificRoute ? ` khusus rute sediaan ${resolvedRouteLabel}` : ""} berdasarkan referensi resmi berikut:\n\n<REFERENCE_DATA>\n${input.combinedSourceText}\n</REFERENCE_DATA>`;

  return { systemPrompt, userPrompt };
}

export async function summarizeClinicalMonographWithGemini(input: {
  drugName: string;
  combinedSourceText: string;
  routeGroup?: RouteGroup;
  routeLabelId?: string;
  rxFdcCombinationLabel?: string | null;
  apiKey?: string | null;
  deprioritizeModelIds?: readonly string[];
  attemptTimeoutMs?: number;
}): Promise<ClinicalMonographSummary> {
  const dynamicKey = input.apiKey?.trim();
  const apiKey = dynamicKey || resolveServerGeminiApiKey();
  if (!apiKey) {
    throw new Error(
      "Kunci Gemini API belum tersedia untuk menyusun ringkasan monografi klinis.",
    );
  }

  const googleProvider = createGeminiGoogleProvider(apiKey);
  const { systemPrompt, userPrompt } = buildClinicalMonographPrompts(input);
  const timeoutMs = input.attemptTimeoutMs ?? GEMINI_ATTEMPT_TIMEOUT_MS;

  return runGeminiProfileWithFallback(
    "monograph",
    async ({ modelId, thinkingConfig }) => {
      const result = await generateText({
        model: googleProvider(modelId),
        temperature: 0,
        maxRetries: 0,
        abortSignal: AbortSignal.timeout(timeoutMs),
        providerOptions: thinkingConfig
          ? { google: { thinkingConfig } }
          : undefined,
        output: Output.object({
          schema: clinicalMonographSummarySchema,
        }),
        system: systemPrompt,
        prompt: userPrompt,
      });

      return result.output;
    },
    {
      logTag: "drug-lazy-cache",
      deprioritizeModelIds: input.deprioritizeModelIds,
    },
  );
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
  "id, slug, base_name_norm, route_group, route_label_id, inn_name, usan_name, rxcui, atc_code, drug_class, indications, adult_dosing, pediatric_dosing, renal_hepatic_adjustment, adverse_effects, pregnancy_profile, lactation_profile, raw_openfda_interactions, source_citations, dosing_profile, section_citations, monograph_schema_version, needs_review, clinical_synced_at";

export function createDefaultDrugLazyCacheDeps(
  supabaseAdmin: SupabaseClient,
  options?: {
    resolveAiApiKey?: () => Promise<string>;
    preflightAiAccess?: () => Promise<void>;
  },
): DrugLazyCacheDeps {
  return {
    async findLocalIngredient(
      query: string,
      rxcui?: string | null,
      routeGroup?: RouteGroup,
    ) {
      const specificRoute = isSpecificRouteGroup(routeGroup) ? routeGroup : null;
      const baseNameNorm = normalizeBaseIngredientName(query);
      const baseSlug = slugify(query);
      const candidateSlug = specificRoute
        ? buildRouteSeparatedSlug(baseSlug, specificRoute)
        : baseSlug;
      const escaped = escapeIlikePattern(query);

      if (specificRoute) {
        if (baseNameNorm) {
          const { data: byBaseRoute, error: baseRouteError } = await supabaseAdmin
            .from("active_ingredients")
            .select(INGREDIENT_SELECT_COLUMNS)
            .eq("base_name_norm", baseNameNorm)
            .eq("route_group", specificRoute)
            .limit(1)
            .maybeSingle();

          if (baseRouteError) {
            throw new Error(
              `Gagal mencari active_ingredients via (base_name_norm, route_group): ${baseRouteError.message}`,
            );
          }
          if (byBaseRoute) return byBaseRoute as unknown as ActiveIngredientRecord;
        }

        if (candidateSlug) {
          const { data: bySlug, error: slugError } = await supabaseAdmin
            .from("active_ingredients")
            .select(INGREDIENT_SELECT_COLUMNS)
            .eq("slug", candidateSlug)
            .eq("route_group", specificRoute)
            .limit(1)
            .maybeSingle();

          if (slugError) {
            throw new Error(`Gagal mencari active_ingredients via slug rute: ${slugError.message}`);
          }
          if (bySlug) return bySlug as unknown as ActiveIngredientRecord;
        }

        if (rxcui) {
          const { data: byRxcui, error: rxcuiError } = await supabaseAdmin
            .from("active_ingredients")
            .select(INGREDIENT_SELECT_COLUMNS)
            .eq("rxcui", rxcui)
            .eq("route_group", specificRoute)
            .limit(1)
            .maybeSingle();

          if (rxcuiError) {
            throw new Error(`Gagal mencari active_ingredients via rxcui rute: ${rxcuiError.message}`);
          }
          if (byRxcui) return byRxcui as unknown as ActiveIngredientRecord;
        }

        const quotedEscaped = `"${escaped.replace(/"/g, '\\"')}"`;
        const { data: direct, error: directError } = await supabaseAdmin
          .from("active_ingredients")
          .select(INGREDIENT_SELECT_COLUMNS)
          .eq("route_group", specificRoute)
          .or(`inn_name.ilike.${quotedEscaped},usan_name.ilike.${quotedEscaped}`)
          .limit(1)
          .maybeSingle();

        if (directError) {
          throw new Error(`Gagal mencari active_ingredients rute lokal: ${directError.message}`);
        }
        if (direct) return direct as unknown as ActiveIngredientRecord;

        return null;
      }

      if (rxcui) {
        const { data, error } = await supabaseAdmin
          .from("active_ingredients")
          .select(INGREDIENT_SELECT_COLUMNS)
          .eq("rxcui", rxcui)
          .limit(1)
          .maybeSingle();
        if (error) {
          throw new Error(`Gagal mencari active_ingredients via rxcui: ${error.message}`);
        }
        if (data) return data as unknown as ActiveIngredientRecord;
      }

      if (candidateSlug) {
        const { data: bySlug, error: slugError } = await supabaseAdmin
          .from("active_ingredients")
          .select(INGREDIENT_SELECT_COLUMNS)
          .eq("slug", candidateSlug)
          .limit(1)
          .maybeSingle();

        if (slugError) {
          throw new Error(`Gagal mencari active_ingredients via slug: ${slugError.message}`);
        }
        if (bySlug) return bySlug as unknown as ActiveIngredientRecord;
      }

      const quotedEscaped = `"${escaped.replace(/"/g, '\\"')}"`;
      const { data: direct, error: directError } = await supabaseAdmin
        .from("active_ingredients")
        .select(INGREDIENT_SELECT_COLUMNS)
        .or(`inn_name.ilike.${quotedEscaped},usan_name.ilike.${quotedEscaped}`)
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

    async findSiblingTgaProfile(baseNameNorm: string) {
      const norm = normalizeWhitespace(baseNameNorm).toLowerCase();
      if (!norm) return null;

      type TgaCandidateRow = {
        base_name_norm?: string | null;
        pregnancy_profile: Record<string, unknown> | null;
        source_citations: SourceCitation[] | null;
        atc_code: string | null;
        route_group: string | null;
      };

      const pickBestTgaRow = (rows: TgaCandidateRow[]): TgaCandidateRow | null => {
        return (
          rows.find(
            (row) =>
              row.route_group === "unspecified" &&
              typeof row.pregnancy_profile?.source === "string" &&
              row.pregnancy_profile.source.toLowerCase().includes("tga"),
          ) ??
          rows.find(
            (row) =>
              typeof row.pregnancy_profile?.source === "string" &&
              row.pregnancy_profile.source.toLowerCase().includes("tga"),
          ) ??
          null
        );
      };

      // 1. Prioritas mutlak: kecocokan persis `base_name_norm`
      const { data, error } = await supabaseAdmin
        .from("active_ingredients")
        .select("base_name_norm, pregnancy_profile, source_citations, atc_code, route_group")
        .eq("base_name_norm", norm)
        .not("pregnancy_profile", "is", null)
        .limit(10);

      let tgaRow: TgaCandidateRow | null =
        !error && Array.isArray(data)
          ? pickBestTgaRow(data as TgaCandidateRow[])
          : null;

      // 2. Fallback bentuk garam TGA (mis. "ruxolitinib" <-> "ruxolitinib phosphate",
      //    "sildenafil" <-> "sildenafil citrate") sambil menolak kombinasi multi-zat
      if (!tgaRow) {
        const moleculeKey = resolveMoleculeBaseKey(norm);
        if (moleculeKey) {
          const escapedCore = escapeIlikePattern(moleculeKey);
          const quotedExact = `"${escapedCore.replace(/"/g, '\\"')}"`;
          const quotedSaltPrefix = `"${escapedCore.replace(/"/g, '\\"')} %"`;
          const { data: saltData, error: saltError } = await supabaseAdmin
            .from("active_ingredients")
            .select("base_name_norm, pregnancy_profile, source_citations, atc_code, route_group")
            .or(`base_name_norm.eq.${quotedExact},base_name_norm.ilike.${quotedSaltPrefix}`)
            .not("pregnancy_profile", "is", null)
            .limit(20);

          if (!saltError && Array.isArray(saltData)) {
            const sameMoleculeRows = (saltData as TgaCandidateRow[]).filter(
              (row) =>
                typeof row.base_name_norm === "string" &&
                resolveMoleculeBaseKey(row.base_name_norm) === moleculeKey,
            );
            tgaRow = pickBestTgaRow(sameMoleculeRows);
          }
        }
      }

      if (!tgaRow?.pregnancy_profile) return null;

      // Salin HANYA profil TGA (buang field `fda` / `openfda_summary` dari sibling rute lain)
      const cleanedTga: Record<string, unknown> = {
        ...tgaRow.pregnancy_profile,
      };
      delete cleanedTga.fda;
      delete cleanedTga.openfda_summary;

      return {
        pregnancy_profile: cleanedTga,
        source_citations: Array.isArray(tgaRow.source_citations)
          ? tgaRow.source_citations
          : [],
        atc_code: tgaRow.atc_code,
      };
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
          id, slug, source_key, source_type, source_origin, source_url, kfa_code, verified_at, brand_name, manufacturer,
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

      if (!error) {
        return data as unknown as ActiveIngredientRecord;
      }

      // Jika terjadi benturan unik (base_name_norm, route_group) dengan slug berbeda, perbarui baris tersebut secara idempotent
      if (
        error.code === "23505" &&
        columns.base_name_norm &&
        columns.route_group
      ) {
        const { slug: _ignoredSlug, ...updateCols } = columns;
        void _ignoredSlug;
        const { data: updated, error: updateError } = await supabaseAdmin
          .from("active_ingredients")
          .update(updateCols)
          .eq("base_name_norm", columns.base_name_norm)
          .eq("route_group", columns.route_group)
          .select(INGREDIENT_SELECT_COLUMNS)
          .single();

        if (!updateError && updated) {
          return updated as unknown as ActiveIngredientRecord;
        }
      }

      throw new Error(`Gagal menyimpan active_ingredients: ${error.message}`);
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
          "id, slug, source_key, source_type, source_origin, source_url, kfa_code, verified_at, brand_name, manufacturer, dosage_form, packaging, nie_bpom, is_generic_branded, registration_status",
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
    resolveMultiPassDosing: (input) =>
      resolveMultiPassDosingEvidence(input, {
        fetchDrugsComDosage: (drugNames, routeGroup) =>
          fetchTavilyDrugsComDosage(drugNames, routeGroup),
        fetchSmpcDosage: (drugNames, routeGroup) =>
          fetchTavilySmpcDosage(drugNames, routeGroup),
      }),
    summarizeWithGemini: summarizeClinicalMonographWithGemini,
    resolveAiApiKey: options?.resolveAiApiKey,
    preflightAiAccess: options?.preflightAiAccess,
    sleep: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
  };
}
