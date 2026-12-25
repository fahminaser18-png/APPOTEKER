import type { SupabaseClient } from "@supabase/supabase-js";
import {
  normalizeDrugIngredient,
  stripPharmaceuticalSalts,
} from "@/lib/clinical/drug-name-aliases";
import {
  dosingRegimenEntrySchema,
  isVerifiedHttpUrl,
  type DosingCompleteness,
  type DosingRegimenEntry,
  type DosingSourceTier,
  type RegisteredEvidenceSource,
  type SectionCitation,
  type StructuredDosingProfile,
} from "@/lib/clinical/monograph-dosing";
import {
  isSpecificRouteGroup,
  normalizeRouteGroup,
  type RouteGroup,
} from "@/lib/clinical/route-taxonomy";
import { normalizeWhitespace } from "@/lib/drugs/normalize";
import type { OpenFdaLabelData } from "@/lib/services/drug-lazy-cache";
import { resolveTavilyApiKey } from "@/lib/services/interaction-lazy-cache";

export const TAVILY_SEARCH_ENDPOINT = "https://api.tavily.com/search";
export const SMPC_ALLOWED_DOMAINS = [
  "medicines.org.uk",
  "ema.europa.eu",
  "products.mhra.gov.uk",
] as const;

const TAVILY_TIMEOUT_MS = 8_000;
const TAVILY_QUOTA_STATUSES = new Set([401, 402, 429, 432]);
const DEFAULT_TARGETED_MAX_CHARS = 20_000;
const MAX_QUOTE_SNIPPET_CHARS = 220;

const DRUGS_COM_DISALLOWED_SEGMENTS = [
  "/international/",
  "/mtm/",
  "/cdi/",
  "/sfx/",
  "/answers/",
  "/news/",
] as const;

const DRUGS_COM_DOSAGE_PATH_REGEX = /^\/(?:dosage|pro)\/([a-z0-9-]+)\.html$/i;

const OTC_COMBO_TEXT_PATTERN =
  /\b(?:night\s+severe\s+cold|day\s+cold\s*&?\s*flu|cold\s*&?\s*flu|multi[-\s]?symptom|sinus\s*&?\s*allergy\s+caplets?|do\s+not\s+take\s+more\s+than\s+\d+\s+(?:caplets?|liquicaps?|gelcaps?)\s+in\s+24\s+hours\s+for\s+(?:day|night))\b/i;

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#8805;|&ge;/gi, ">=")
    .replace(/&#8804;|&le;/gi, "<=")
    .replace(/&#8211;|&ndash;/gi, "-")
    .replace(/&#8212;|&mdash;/gi, "-");
}

/**
 * Converts openFDA HTML dosage_and_administration_table fragments into
 * pipe-delimited clinical text lines while preserving inequalities and numbers.
 */
export function extractHtmlTableToClinicalText(
  htmlTables: string[] | undefined,
  maxChars = 4000,
): string {
  if (!Array.isArray(htmlTables) || htmlTables.length === 0) return "";

  const lines: string[] = [];
  for (const rawTable of htmlTables) {
    if (typeof rawTable !== "string" || !rawTable.trim()) continue;
    const rowMatches = rawTable.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi) ?? [];
    for (const rowHtml of rowMatches) {
      const cellMatches = rowHtml.match(/<(?:th|td)\b[^>]*>[\s\S]*?<\/(?:th|td)>/gi) ?? [];
      const cells = cellMatches
        .map((cell) =>
          normalizeWhitespace(
            decodeHtmlEntities(cell.replace(/<[^>]+>/g, " ")),
          ),
        )
        .filter((cell) => cell.length > 0);
      if (cells.length > 0) {
        lines.push(cells.join(" | "));
      }
    }
  }

  const joined = lines.join("\n").trim();
  if (!joined) return "";
  if (maxChars <= 3) return joined.slice(0, Math.max(0, maxChars));
  return joined.length <= maxChars ? joined : `${joined.slice(0, maxChars - 3).trim()}...`;
}

/**
 * Rejects multi-ingredient labels, OTC Cold & Flu caplet boilerplate, and
 * strengthless OTC unit dosing when synthesizing single-ingredient monographs.
 */
export function isUsableSingleIngredientDosingLabel(
  label: OpenFdaLabelData,
  isSingleIngredientQuery: boolean,
  targetDrugName?: string,
): { usable: boolean; reason: string | null } {
  if (!isSingleIngredientQuery) {
    return { usable: true, reason: null };
  }

  const isOtc = (label.productType ?? "").toUpperCase().includes("OTC");
  if (label.substanceNames.length > 1) {
    return {
      usable: false,
      reason: isOtc ? "multi_ingredient_otc_combination" : "multi_ingredient_label",
    };
  }

  const hasMultiGeneric = label.genericNames.some((g) => /\band\b|\/|\+|;|,/i.test(g));
  if (hasMultiGeneric) {
    return {
      usable: false,
      reason: isOtc ? "multi_ingredient_otc_combination" : "multi_ingredient_label",
    };
  }

  const combinedDosage = `${label.brandNames.join(" ")} ${label.dosageAndAdministration}`;
  if (OTC_COMBO_TEXT_PATTERN.test(combinedDosage)) {
    return { usable: false, reason: "multi_ingredient_otc_combination" };
  }

  // If OTC caplet/tablet unit-only dosing lacks mg/mcg/mL concentration for the single ingredient
  if (
    isOtc &&
    /\b\d+\s+(?:caplets?|liquicaps?|gelcaps?)\b/i.test(label.dosageAndAdministration) &&
    !/\b\d+(?:\.\d+)?\s*(?:mg|mcg|g|mL|IU)\b/i.test(label.dosageAndAdministration)
  ) {
    return { usable: false, reason: "otc_unit_only_without_strength" };
  }

  void targetDrugName;
  return { usable: true, reason: null };
}

/**
 * Builds a canonical DailyMed drugInfo URL from setId, falling back when absent.
 */
export function buildDailyMedSectionUrl(
  setId: string | null,
  fallbackUrl: string,
): string {
  if (setId && setId.trim()) {
    return `https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=${encodeURIComponent(setId.trim())}`;
  }
  return fallbackUrl;
}

// ============================================================================
// Types — Multi-Pass Dosing Grounding (Pass 0 -> Pass 1 -> Pass 2A -> Pass 2B)
// ============================================================================

export interface LoadCuratedLocalDosingParams {
  ingredientId: string;
  routeGroup?: RouteGroup | null;
}

export interface CuratedLocalDosingResult {
  profile: StructuredDosingProfile;
  adultDosingText: string | null;
  pediatricDosingText: string | null;
  renalHepaticText: string | null;
  citations: SectionCitation[];
  evidenceSources: RegisteredEvidenceSource[];
  sourceText: string;
}

export interface ExternalDosingEvidence {
  tier: "drugs_com" | "smpc_uk_ema";
  source: string;
  sectionLabel: string;
  url: string;
  text: string;
  completeness: DosingCompleteness;
  quoteSnippet: string;
}

export interface TavilyDosingFetchOptions {
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxChars?: number;
}

export interface MultiPassDosingInput {
  ingredientId: string | null;
  innName: string;
  usanName: string | null;
  routeGroup?: RouteGroup | null;
  isSingleIngredientQuery: boolean;
  openFda: OpenFdaLabelData | null;
  extraDrugNames?: string[];
}

export interface MultiPassDosingDeps {
  supabaseAdmin?: SupabaseClient;
  loadCurated?: (
    params: LoadCuratedLocalDosingParams,
  ) => Promise<CuratedLocalDosingResult | null>;
  fetchDrugsComDosage?: (
    drugNames: string[],
    routeGroup?: RouteGroup,
  ) => Promise<ExternalDosingEvidence | null>;
  fetchSmpcDosage?: (
    drugNames: string[],
    routeGroup?: RouteGroup,
  ) => Promise<ExternalDosingEvidence | null>;
}

export interface MultiPassDosingResolution {
  sourceTier: DosingSourceTier;
  completeness: DosingCompleteness;
  rejectedOpenFdaCombo: boolean;
  rejectedOpenFdaReason: string | null;
  curatedDosing: CuratedLocalDosingResult | null;
  openFdaUsableForDosing: boolean;
  dosingEvidence: ExternalDosingEvidence | null;
  supplementaryDosingEvidence: ExternalDosingEvidence | null;
  dosingSourceText: string;
  evidenceSources: RegisteredEvidenceSource[];
  /**
   * Terisi bila monografi jatuh ke Pass 3 (label resmi Rx Fixed-Dose Combination)
   * karena zat aktif tidak memiliki monografi tunggal (mis. Sacubitril -> "Sacubitril / Valsartan").
   */
  rxFdcCombinationLabel?: string | null;
}

interface RawCuratedDosingRow {
  id: string;
  ingredient_id: string;
  population: string;
  route_group?: string | null;
  dosing_text_id?: string | null;
  regimens?: unknown;
  renal_hepatic_note?: string | null;
  reference_source?: string | null;
  reference_url?: string | null;
  min_mg_per_kg_day?: number | string | null;
  max_mg_per_kg_day?: number | string | null;
  max_single_dose_mg?: number | string | null;
  max_daily_dose_mg?: number | string | null;
  frequency_options?: unknown;
  verified_by?: string | null;
  verified_at?: string | null;
}

interface RawTavilyResult {
  title?: unknown;
  url?: unknown;
  content?: unknown;
  raw_content?: unknown;
  score?: unknown;
}

// ============================================================================
// URL Normalization & Domain Gates
// ============================================================================

function toSlugToken(input: string): string {
  return input
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function toSpaceNormalized(input: string): string {
  return input
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const MULTI_COMPONENT_SPLIT_REGEX = /\s*(?:\/|\+|&)\s*|\s+\band\b\s+/i;

function buildComponentSlugVariants(component: string): string[] {
  const variants = new Set<string>();
  const addSlug = (value: string | null | undefined) => {
    if (!value) return;
    const slug = toSlugToken(value);
    if (slug.length >= 2) variants.add(slug);
  };

  addSlug(component);
  const stripped = stripPharmaceuticalSalts(component);
  if (stripped) addSlug(stripped);

  const normalized = normalizeDrugIngredient(component);
  if (normalized) {
    addSlug(normalized.usanName);
    addSlug(normalized.norm);
    addSlug(normalized.displayName);
  }

  return Array.from(variants).slice(0, 4);
}

function buildNormalizedDrugCandidates(drugNames: string[]): {
  slugs: string[];
  phrases: string[];
} {
  const slugSet = new Set<string>();
  const phraseSet = new Set<string>();

  const pushCandidate = (value: string | null | undefined) => {
    if (!value) return;
    const slug = toSlugToken(value);
    const phrase = toSpaceNormalized(value);
    if (slug.length >= 2) slugSet.add(slug);
    if (phrase.length >= 2) phraseSet.add(phrase);
  };

  for (const rawName of drugNames) {
    if (typeof rawName !== "string") continue;
    const trimmed = normalizeWhitespace(rawName);
    if (!trimmed) continue;

    pushCandidate(trimmed);

    const comboParts = MULTI_COMPONENT_SPLIT_REGEX.test(trimmed)
      ? trimmed
          .split(MULTI_COMPONENT_SPLIT_REGEX)
          .map((part) => normalizeWhitespace(part))
          .filter((part) => part.length >= 2)
      : [];

    if (comboParts.length >= 2) {
      const partVariantLists = comboParts.map(buildComponentSlugVariants);
      const emitAndJoined = (orderedLists: string[][]) => {
        let combos: string[] = [""];
        for (const variants of orderedLists) {
          if (variants.length === 0) return;
          const next: string[] = [];
          for (const prefix of combos) {
            for (const variant of variants) {
              next.push(prefix ? `${prefix}-and-${variant}` : variant);
              if (next.length >= 24) break;
            }
            if (next.length >= 24) break;
          }
          combos = next;
        }
        for (const joinedSlug of combos) {
          slugSet.add(joinedSlug);
          phraseSet.add(joinedSlug.replace(/-/g, " "));
        }
      };

      emitAndJoined(partVariantLists);
      if (partVariantLists.length === 2) {
        emitAndJoined([partVariantLists[1]!, partVariantLists[0]!]);
      }
      continue;
    }

    const stripped = stripPharmaceuticalSalts(trimmed);
    if (stripped) {
      pushCandidate(stripped);
    }

    const normalized = normalizeDrugIngredient(trimmed);
    if (normalized) {
      pushCandidate(normalized.norm);
      pushCandidate(normalized.displayName);
      pushCandidate(normalized.usanName);
      for (const term of normalized.searchTerms) {
        pushCandidate(term);
      }
    }
  }

  return {
    slugs: Array.from(slugSet),
    phrases: Array.from(phraseSet),
  };
}

const ALLOWED_SINGLE_INGREDIENT_SLUG_QUALIFIERS = new Set([
  // Pharmaceutical salts / esters / hydrates
  "hcl",
  "hydrochloride",
  "sodium",
  "potassium",
  "calcium",
  "magnesium",
  "maleate",
  "tartrate",
  "citrate",
  "sulfate",
  "sulphate",
  "phosphate",
  "besylate",
  "besilate",
  "fumarate",
  "succinate",
  "mesylate",
  "mesilate",
  "acetate",
  "nitrate",
  "dipropionate",
  "propionate",
  "furoate",
  "valerate",
  "butyrate",
  "bromide",
  "hydrobromide",
  "chloride",
  "gluconate",
  "lactate",
  "carbonate",
  "bicarbonate",
  "benzoate",
  "oxalate",
  "stearate",
  "palmitate",
  "trihydrate",
  "dihydrate",
  "monohydrate",
  "hydrate",
  "anhydrous",
  "tromethamine",
  "trometamol",
  "olamine",
  "ethanolamine",
  "diethanolamine",
  "meglumine",
  "arginine",
  "lysine",
  "pamoate",
  "tosylate",
  "estolate",
  "ethylsuccinate",
  "lactobionate",
  "axetil",
  "proxetil",
  "medoxomil",
  "pivoxil",
  "disoproxil",
  "alafenamide",
  "cilexetil",
  "teoclate",
  // Routes
  "oral",
  "topical",
  "ophthalmic",
  "otic",
  "nasal",
  "intranasal",
  "rectal",
  "vaginal",
  "inhalation",
  "inhaled",
  "injection",
  "injectable",
  "intravenous",
  "intramuscular",
  "subcutaneous",
  "iv",
  "im",
  "sc",
  "sq",
  "sublingual",
  "buccal",
  "transdermal",
  "parenteral",
  "systemic",
  "intraarticular",
  "epidural",
  "intrathecal",
  "nebulizer",
  "nebulization",
  // Dosage forms
  "tablet",
  "tablets",
  "capsule",
  "capsules",
  "caplet",
  "caplets",
  "syrup",
  "solution",
  "suspension",
  "elixir",
  "liquid",
  "powder",
  "granules",
  "cream",
  "ointment",
  "gel",
  "lotion",
  "foam",
  "shampoo",
  "drops",
  "drop",
  "spray",
  "inhaler",
  "patch",
  "suppository",
  "enema",
  "lozenge",
  "lozenges",
  "chewable",
  "effervescent",
  "film",
  "strip",
  // Release modifiers & populations
  "er",
  "xr",
  "sr",
  "cr",
  "dr",
  "ir",
  "xl",
  "la",
  "cd",
  "mr",
  "ec",
  "odt",
  "extended",
  "release",
  "delayed",
  "sustained",
  "controlled",
  "modified",
  "immediate",
  "long",
  "acting",
  "pediatric",
  "paediatric",
  "adult",
  "adults",
  "children",
  "infant",
  "infants",
  "neonatal",
]);

const SMPC_NON_DRUG_SLASH_TOKENS = new Set([
  "w",
  "v",
  "mg",
  "mcg",
  "ug",
  "ml",
  "dl",
  "kg",
  "iu",
  "dose",
  "doses",
  "puff",
  "puffs",
  "spray",
  "sprays",
  "actuation",
  "actuations",
  "drop",
  "drops",
  "tablet",
  "tablets",
  "capsule",
  "capsules",
  "sachet",
  "vial",
  "ampoule",
  "smpc",
  "pil",
  "epar",
  "mhra",
  "emc",
  "uk",
  "eu",
  "ema",
  "oral",
  "iv",
  "im",
  "sc",
  "injection",
  "infusion",
  "eye",
  "ear",
  "nasal",
  "topical",
  "rectal",
  "vaginal",
  "solution",
  "suspension",
  "cream",
  "ointment",
  "gel",
  "adult",
  "adults",
  "pediatric",
  "paediatric",
  "day",
  "night",
  "hour",
  "hr",
  "and",
  "or",
]);

const BP_CO_COMBO_PREFIX_REGEX =
  /\bco-(?:amoxiclav|trimoxazole|codamol|dydramol|careldopa|beneldopa|fluampicil|amilozide|amilofruse|triamterzide|tenidone|zidocapt|magaldox|danthramer|danthrusate|proxamol|cyprindiol|simalcite)\b/i;

const MASS_RATIO_COMBO_REGEX =
  /\b\d+(?:\.\d+)?\s*(?:mg|mcg|µg|ug|g|IU)\s*[/+]\s*\d+(?:\.\d+)?\s*(?:mg|mcg|µg|ug|g|IU)\b/i;

function isMultiIngredientQuery(drugNames: string[]): boolean {
  return drugNames.some((name) => /\band\b|\/|\+|&/i.test(name));
}

function matchDrugsComSlug(
  slug: string,
  candidateSlugs: string[],
  multiIngredientQuery: boolean,
): { matched: boolean; exact: boolean } {
  if (!multiIngredientQuery && slug.includes("-and-")) {
    return { matched: false, exact: false };
  }

  for (const candidate of candidateSlugs) {
    if (slug === candidate) {
      return { matched: true, exact: true };
    }
  }

  const slugTokens = slug.split("-").filter(Boolean);
  for (const candidate of candidateSlugs) {
    if (candidate.length < 3) continue;
    const candTokens = candidate.split("-").filter(Boolean);
    if (candTokens.length === 0 || candTokens.length > slugTokens.length) {
      continue;
    }

    for (let i = 0; i <= slugTokens.length - candTokens.length; i += 1) {
      let segmentMatches = true;
      for (let j = 0; j < candTokens.length; j += 1) {
        if (slugTokens[i + j] !== candTokens[j]) {
          segmentMatches = false;
          break;
        }
      }
      if (!segmentMatches) continue;

      if (multiIngredientQuery) {
        return { matched: true, exact: false };
      }

      const remainingTokens = [
        ...slugTokens.slice(0, i),
        ...slugTokens.slice(i + candTokens.length),
      ];
      if (
        remainingTokens.length > 0 &&
        remainingTokens.every((tok) =>
          ALLOWED_SINGLE_INGREDIENT_SLUG_QUALIFIERS.has(tok),
        )
      ) {
        return { matched: true, exact: false };
      }
    }
  }

  return { matched: false, exact: false };
}

function isMultiIngredientSmpcHeader(
  titleOrHeader: string | undefined,
  drugNames: string[],
): boolean {
  if (!titleOrHeader?.trim()) return false;
  if (isMultiIngredientQuery(drugNames)) return false;

  // Inspect only the product-name portion before trailing SmPC boilerplate.
  const productHeader = titleOrHeader
    .replace(
      /\s*[-–—]\s*(?:summary\s+of\s+product\s+characteristics|smpc|emc|epar).*$/i,
      "",
    )
    .trim();
  if (!productHeader) return false;

  if (MASS_RATIO_COMBO_REGEX.test(productHeader)) {
    return true;
  }

  const queryExplicitlyCoCombo = drugNames.some((name) =>
    /\bco-[a-z]{4,}\b/i.test(name),
  );
  if (!queryExplicitlyCoCombo && BP_CO_COMBO_PREFIX_REGEX.test(productHeader)) {
    return true;
  }

  if (/[a-z]{3,}\s*\+\s*[a-z]{3,}/i.test(productHeader)) {
    return true;
  }

  const slashPairs = productHeader.matchAll(
    /\b([a-z]{3,})\s*\/\s*([a-z]{3,})\b/gi,
  );
  for (const pair of slashPairs) {
    const left = (pair[1] ?? "").toLowerCase();
    const right = (pair[2] ?? "").toLowerCase();
    if (
      left &&
      right &&
      !SMPC_NON_DRUG_SLASH_TOKENS.has(left) &&
      !SMPC_NON_DRUG_SLASH_TOKENS.has(right)
    ) {
      return true;
    }
  }

  return false;
}

function hostMatchesDomain(hostname: string, domain: string): boolean {
  const lowerHost = hostname.toLowerCase();
  const lowerDomain = domain.toLowerCase();
  return lowerHost === lowerDomain || lowerHost.endsWith(`.${lowerDomain}`);
}

/**
 * Validates that a URL points to a drug-matched Drugs.com /dosage/ or /pro/ monograph
 * and rejects /international/, /mtm/, /cdi/, /sfx/, /answers/, /news/, multi-drug combo slugs,
 * and unrelated drugs.
 */
export function isSpecificDrugsComDosageUrl(
  url: string,
  drugNames: string[],
): boolean {
  if (!isVerifiedHttpUrl(url)) return false;

  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return false;
  }

  if (!hostMatchesDomain(parsed.hostname, "drugs.com")) {
    return false;
  }

  const pathnameLower = parsed.pathname.toLowerCase();
  for (const blocked of DRUGS_COM_DISALLOWED_SEGMENTS) {
    if (pathnameLower.includes(blocked)) {
      return false;
    }
  }

  const match = DRUGS_COM_DOSAGE_PATH_REGEX.exec(parsed.pathname);
  if (!match || !match[1]) {
    return false;
  }

  const slug = match[1].toLowerCase();
  const { slugs } = buildNormalizedDrugCandidates(drugNames);
  if (slugs.length === 0) return false;

  return matchDrugsComSlug(slug, slugs, isMultiIngredientQuery(drugNames))
    .matched;
}

/**
 * Validates that a URL points to an authorized UK/EMA SmPC reference
 * (medicines.org.uk/emc/.../smpc, ema.europa.eu, or products.mhra.gov.uk),
 * matches at least one normalized drug name token in the URL or title/product header,
 * and rejects multi-ingredient SmPC titles for single-ingredient queries.
 */
export function isSpecificSmpcUrl(
  url: string,
  drugNames: string[],
  titleOrContent?: string,
): boolean {
  if (!isVerifiedHttpUrl(url)) return false;

  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return false;
  }

  const hostname = parsed.hostname.toLowerCase();
  const pathnameLower = parsed.pathname.toLowerCase();

  let domainAccepted = false;
  if (hostMatchesDomain(hostname, "medicines.org.uk")) {
    domainAccepted = /\/smpc(?:\/|$)/i.test(pathnameLower);
  } else if (hostMatchesDomain(hostname, "ema.europa.eu")) {
    domainAccepted =
      /\/(?:documents\/product-information|medicines)\//i.test(pathnameLower) ||
      /\.pdf$/i.test(pathnameLower);
  } else if (hostMatchesDomain(hostname, "products.mhra.gov.uk")) {
    domainAccepted = pathnameLower.length > 1 || parsed.search.length > 1;
  }

  if (!domainAccepted) return false;

  if (isMultiIngredientSmpcHeader(titleOrContent, drugNames)) {
    return false;
  }

  const { phrases } = buildNormalizedDrugCandidates(drugNames);
  if (phrases.length === 0) return false;

  let decodedUrlText = `${parsed.pathname} ${parsed.search}`;
  try {
    decodedUrlText = decodeURIComponent(decodedUrlText);
  } catch {
    decodedUrlText = `${parsed.pathname} ${parsed.search}`;
  }

  const normalizedHaystack = ` ${toSpaceNormalized(`${decodedUrlText} ${titleOrContent ?? ""}`)} `;

  return phrases.some((phrase) => normalizedHaystack.includes(` ${phrase} `));
}

// ============================================================================
// Targeted Dosage Chunk Extraction
// ============================================================================

type ChunkCategory =
  | "adult_posology"
  | "pediatric"
  | "renal_hepatic_max"
  | "supplementary";

const CHUNK_CATEGORY_ORDER: readonly ChunkCategory[] = [
  "adult_posology",
  "pediatric",
  "renal_hepatic_max",
  "supplementary",
];

const CHUNK_CATEGORY_WEIGHTS: Readonly<Record<ChunkCategory, number>> = {
  adult_posology: 42,
  pediatric: 24,
  renal_hepatic_max: 24,
  supplementary: 10,
};

const CHUNK_MARKER_RULES: ReadonlyArray<{
  category: ChunkCategory;
  pattern: RegExp;
}> = [
  {
    category: "adult_posology",
    pattern:
      /(?:^|\n)[ \t]*#{0,6}[ \t]*(?:\*{1,3}|_{1,3})?[ \t]*usual\s+adult\s+dose[^\n]*/gi,
  },
  {
    category: "adult_posology",
    pattern:
      /(?:^|\n)[ \t]*#{0,6}[ \t]*(?:\*{1,3}|_{1,3})?[ \t]*(?:4\.2\.?\s+posology|posology\s+and\s+method\s+of\s+administration)[^\n]*/gi,
  },
  {
    category: "pediatric",
    pattern:
      /(?:^|\n)[ \t]*#{0,6}[ \t]*(?:\*{1,3}|_{1,3})?[ \t]*usual\s+pediatric\s+dose[^\n]*/gi,
  },
  {
    category: "pediatric",
    pattern:
      /(?:^|\n)[ \t]*#{0,6}[ \t]*(?:\*{1,3}|_{1,3})?[ \t]*(?:paediatric|pediatric)\s+(?:population|dosage|dosing|dose(?:\s+for|\s*:))[^\n]*/gi,
  },
  {
    category: "pediatric",
    pattern:
      /(?:^|\n)[ \t]*#{0,6}[ \t]*(?:\*{1,3}|_{1,3})?[ \t]*(?:dosage|dosing)\s+(?:for|in)\s+(?:children|pediatrics?|paediatrics?|infants?)[^\n]*/gi,
  },
  {
    category: "renal_hepatic_max",
    pattern:
      /(?:^|\n)[ \t]*#{0,6}[ \t]*(?:\*{1,3}|_{1,3})?[ \t]*(?:renal\s+dose\s+adjustments?|renal\s+impairment)[^\n]*/gi,
  },
  {
    category: "renal_hepatic_max",
    pattern:
      /(?:^|\n)[ \t]*#{0,6}[ \t]*(?:\*{1,3}|_{1,3})?[ \t]*(?:liver\s+dose\s+adjustments?|hepatic\s+dose\s+adjustments?|hepatic\s+impairment)[^\n]*/gi,
  },
  {
    category: "renal_hepatic_max",
    pattern:
      /(?:^|\n)[ \t]*#{0,6}[ \t]*(?:\*{1,3}|_{1,3})?[ \t]*dose\s+adjustments?[^\n]*/gi,
  },
  {
    category: "renal_hepatic_max",
    pattern: /\bmaximum\s+(?:daily\s+|single\s+)?dose\b[^\n]*/gi,
  },
  {
    category: "supplementary",
    pattern:
      /(?:^|\n)[ \t]*#{0,6}[ \t]*(?:\*{1,3}|_{1,3})?[ \t]*4\.1\.?\s+therapeutic\s+indications?[^\n]*/gi,
  },
  {
    category: "supplementary",
    pattern:
      /(?:^|\n)[ \t]*#{0,6}[ \t]*(?:\*{1,3}|_{1,3})?[ \t]*4\.8\.?\s+undesirable\s+effects?[^\n]*/gi,
  },
];

const MAX_SINGLE_SPAN_CHARS = 6_000;

const NAMED_SECTION_BOUNDARY_REGEX = new RegExp(
  "\\n[ \\t]*(?:#{0,6}[ \\t]*)?(?:\\*{1,3}|_{1,3})?[ \\t]*(?:usual\\s+(?:adult|pediatric)\\s+dose|(?:renal|liver|hepatic)\\s+dose\\s+adjustments?|(?:renal|hepatic)\\s+impairment|(?:paediatric|pediatric)\\s+population|dose\\s+adjustments?|precautions|dialysis|other\\s+comments)\\b",
  "i",
);

function buildSectionBoundaryRegex(headingLevel: number): RegExp {
  const headingPattern =
    headingLevel > 0 ? `#{1,${headingLevel}}\\s` : `#{1,6}\\s`;
  const optPrefix = "(?:#{0,6}[ \\t]*)?(?:\\*{1,3}|_{1,3})?[ \\t]*";
  // Keep numbered SmPC section checks case-sensitive (and 3+ letter titles)
  // so wrapped dosage lines like "\n4.2 mg" never falsely terminate a chunk.
  return new RegExp(
    `\\n[ \\t]*(?:${headingPattern}|${optPrefix}(?:4\\.\\d+|5\\.\\d+)\\.?\\s+[A-Z][A-Za-z]{2,})`,
  );
}

function findNextSectionBoundaryIndex(
  rest: string,
  headingLevel: number,
): number | null {
  const structuralMatch = buildSectionBoundaryRegex(headingLevel).exec(rest);
  const namedMatch = NAMED_SECTION_BOUNDARY_REGEX.exec(rest);

  if (structuralMatch && namedMatch) {
    return Math.min(structuralMatch.index, namedMatch.index);
  }
  return structuralMatch?.index ?? namedMatch?.index ?? null;
}

interface TextSpan {
  category: ChunkCategory;
  start: number;
  end: number;
}

function truncateCleanly(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (maxChars <= 0) return "";
  if (trimmed.length <= maxChars) return trimmed;
  if (maxChars <= 3) return trimmed.slice(0, maxChars);
  return `${trimmed.slice(0, maxChars - 3).trim()}...`;
}

/**
 * Extracts high-value clinical dosing chunks (Adult, Pediatric, Renal/Hepatic,
 * Max Dose, 4.2 Posology) ahead of page navigation boilerplate so CrCl cutoffs
 * and daily limits survive even inside 30,000+ character web documents.
 */
export function extractTargetedDosageChunks(
  rawText: string,
  maxChars = DEFAULT_TARGETED_MAX_CHARS,
): string {
  if (typeof rawText !== "string") return "";
  const cleaned = rawText
    .replace(/\r\n?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (!cleaned) return "";
  if (maxChars <= 3) return cleaned.slice(0, Math.max(0, maxChars));
  if (cleaned.length <= maxChars) return cleaned;

  const rawSpans: TextSpan[] = [];

  for (const rule of CHUNK_MARKER_RULES) {
    const regex = new RegExp(rule.pattern.source, rule.pattern.flags);
    let match: RegExpExecArray | null = regex.exec(cleaned);
    while (match !== null) {
      const matchStart =
        match[0].startsWith("\n") ? match.index + 1 : match.index;
      const lineStart = cleaned.lastIndexOf("\n", matchStart - 1) + 1;
      const lineEndIdx = cleaned.indexOf("\n", matchStart);
      const afterHeaderPos = lineEndIdx === -1 ? cleaned.length : lineEndIdx;
      const headerLine = cleaned.slice(lineStart, afterHeaderPos).trimStart();
      const headingMatch = /^(#{1,6})\s/.exec(headerLine);
      const headingLevel = headingMatch ? headingMatch[1]!.length : 0;

      const rest = cleaned.slice(
        afterHeaderPos,
        Math.min(cleaned.length, lineStart + MAX_SINGLE_SPAN_CHARS),
      );
      const boundaryIndex = findNextSectionBoundaryIndex(rest, headingLevel);
      const spanEnd =
        boundaryIndex !== null
          ? afterHeaderPos + boundaryIndex
          : Math.min(cleaned.length, lineStart + MAX_SINGLE_SPAN_CHARS);

      if (spanEnd > lineStart) {
        rawSpans.push({
          category: rule.category,
          start: lineStart,
          end: spanEnd,
        });
      }

      if (match.index === regex.lastIndex) {
        regex.lastIndex += 1;
      }
      match = regex.exec(cleaned);
    }
  }

  if (rawSpans.length === 0) {
    return truncateCleanly(cleaned, maxChars);
  }

  // Sort by category priority first, then document order; deduplicate covered ranges.
  const categoryRank = (cat: ChunkCategory) => CHUNK_CATEGORY_ORDER.indexOf(cat);
  rawSpans.sort((a, b) => {
    const rankDiff = categoryRank(a.category) - categoryRank(b.category);
    return rankDiff !== 0 ? rankDiff : a.start - b.start;
  });

  const accepted: TextSpan[] = [];
  for (const span of rawSpans) {
    const coveredByHigherOrSame = accepted.some(
      (existing) => span.start >= existing.start && span.start < existing.end,
    );
    if (coveredByHigherOrSame) continue;

    // Trim end if it would overlap the start of an already-accepted span.
    let adjustedEnd = span.end;
    for (const existing of accepted) {
      if (existing.start > span.start && existing.start < adjustedEnd) {
        adjustedEnd = existing.start;
      }
    }
    if (adjustedEnd > span.start) {
      accepted.push({
        category: span.category,
        start: span.start,
        end: adjustedEnd,
      });
    }
  }

  // Group cleaned text by category while keeping natural document order within each category.
  const byCategory = new Map<ChunkCategory, string>();
  for (const cat of CHUNK_CATEGORY_ORDER) {
    const catSpans = accepted
      .filter((s) => s.category === cat)
      .sort((a, b) => a.start - b.start);
    if (catSpans.length === 0) continue;
    const text = catSpans
      .map((s) => cleaned.slice(s.start, s.end).trim())
      .filter(Boolean)
      .join("\n\n");
    if (text) {
      byCategory.set(cat, text);
    }
  }

  const presentCategories = CHUNK_CATEGORY_ORDER.filter((cat) =>
    byCategory.has(cat),
  );
  if (presentCategories.length === 0) {
    return truncateCleanly(cleaned, maxChars);
  }

  const separatorOverhead = (presentCategories.length - 1) * 2;
  const usableBudget = Math.max(0, maxChars - separatorOverhead);

  // Water-filling proportional budget allocation so shorter categories never waste space
  // and renal/pediatric sections are never starved by long adult dosing prose.
  const allocated = new Map<ChunkCategory, number>();
  let remainingBudget = usableBudget;
  let unsettled = [...presentCategories];

  while (unsettled.length > 0 && remainingBudget > 0) {
    const totalWeight = unsettled.reduce(
      (sum, cat) => sum + CHUNK_CATEGORY_WEIGHTS[cat],
      0,
    );
    let progressed = false;
    const nextUnsettled: ChunkCategory[] = [];

    for (const cat of unsettled) {
      const fullLen = (byCategory.get(cat) ?? "").length;
      const already = allocated.get(cat) ?? 0;
      const need = fullLen - already;
      const share = Math.max(
        1,
        Math.floor((remainingBudget * CHUNK_CATEGORY_WEIGHTS[cat]) / totalWeight),
      );

      if (need <= share) {
        allocated.set(cat, fullLen);
        remainingBudget -= need;
        progressed = true;
      } else {
        nextUnsettled.push(cat);
      }
    }

    if (!progressed) {
      const finalWeight = nextUnsettled.reduce(
        (sum, cat) => sum + CHUNK_CATEGORY_WEIGHTS[cat],
        0,
      );
      for (let i = 0; i < nextUnsettled.length; i += 1) {
        const cat = nextUnsettled[i]!;
        const already = allocated.get(cat) ?? 0;
        const share =
          i === nextUnsettled.length - 1
            ? remainingBudget
            : Math.floor(
                (remainingBudget * CHUNK_CATEGORY_WEIGHTS[cat]) / finalWeight,
              );
        allocated.set(cat, already + Math.max(0, share));
        remainingBudget -= Math.max(0, share);
      }
      break;
    }

    unsettled = nextUnsettled;
  }

  const finalChunks = presentCategories
    .map((cat) => {
      const text = byCategory.get(cat) ?? "";
      const limit = allocated.get(cat) ?? 0;
      return limit > 0 ? truncateCleanly(text, limit) : "";
    })
    .filter(Boolean);

  return truncateCleanly(finalChunks.join("\n\n"), maxChars);
}

// ============================================================================
// Pass 0 — Curated Local Dosing (`essential_dosing_rules`, verified_at NOT NULL)
// ============================================================================

function parseCuratedRegimens(raw: unknown): DosingRegimenEntry[] {
  if (!Array.isArray(raw)) return [];
  const valid: DosingRegimenEntry[] = [];
  for (const item of raw) {
    const parsed = dosingRegimenEntrySchema.safeParse(item);
    if (parsed.success) {
      valid.push(parsed.data);
    }
  }
  return valid;
}

function formatRegimensToIndonesianText(regimens: DosingRegimenEntry[]): string | null {
  if (regimens.length === 0) return null;
  const lines = regimens.map((r) => {
    const routePart = r.route ? ` (${r.route})` : "";
    const intervalPart = r.interval ? ` ${r.interval}` : "";
    const maxPart = r.maxDose ? `; maks ${r.maxDose}` : "";
    const notesPart = r.notes ? `. ${r.notes}` : "";
    return `${r.indication}${routePart}: ${r.dose}${intervalPart}${maxPart}${notesPart}`;
  });
  return lines.join("\n");
}

function formatNumericRuleFallbackText(row: RawCuratedDosingRow): string | null {
  const parts: string[] = [];
  const minKg = row.min_mg_per_kg_day;
  const maxKg = row.max_mg_per_kg_day;
  if (minKg !== null && minKg !== undefined && maxKg !== null && maxKg !== undefined) {
    parts.push(`${minKg}–${maxKg} mg/kg/hari`);
  } else if (minKg !== null && minKg !== undefined) {
    parts.push(`minimal ${minKg} mg/kg/hari`);
  } else if (maxKg !== null && maxKg !== undefined) {
    parts.push(`hingga ${maxKg} mg/kg/hari`);
  }
  if (row.max_single_dose_mg !== null && row.max_single_dose_mg !== undefined) {
    parts.push(`maks dosis tunggal ${row.max_single_dose_mg} mg`);
  }
  if (row.max_daily_dose_mg !== null && row.max_daily_dose_mg !== undefined) {
    parts.push(`maks harian ${row.max_daily_dose_mg} mg/hari`);
  }
  if (Array.isArray(row.frequency_options) && row.frequency_options.length > 0) {
    const freqText = row.frequency_options
      .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      .join(", ");
    if (freqText) {
      parts.push(`frekuensi: ${freqText}`);
    }
  }
  return parts.length > 0 ? parts.join("; ") : null;
}

function classifyCuratedPopulation(
  population: string,
): "adult" | "pediatric" | "renal_hepatic" {
  const normalized = population.trim().toLowerCase();
  if (
    /^(?:pediatric|paediatric|child|children|anak|infant|neonate|bayi)/.test(
      normalized,
    )
  ) {
    return "pediatric";
  }
  if (
    /^(?:renal|hepatic|ginjal|hati|renal_hepatic|elderly|geriatric)/.test(
      normalized,
    )
  ) {
    return "renal_hepatic";
  }
  return "adult";
}

function dedupeParagraphs(items: Array<string | null | undefined>): string | null {
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const item of items) {
    const trimmed = item?.trim();
    if (!trimmed) continue;
    const key = normalizeWhitespace(trimmed).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    clean.push(trimmed);
  }
  return clean.length > 0 ? clean.join("\n") : null;
}

/**
 * Loads deterministic pharmacist-curated dosing from `essential_dosing_rules`
 * where `verified_at IS NOT NULL`. Returns null if no verified rules exist.
 */
export async function loadCuratedLocalDosing(
  supabaseAdmin: SupabaseClient,
  params: LoadCuratedLocalDosingParams,
): Promise<CuratedLocalDosingResult | null> {
  const ingredientId = params.ingredientId?.trim();
  if (!ingredientId) return null;

  const normalizedRoute = params.routeGroup
    ? normalizeRouteGroup(params.routeGroup)
    : undefined;

  try {
    let query = supabaseAdmin
      .from("essential_dosing_rules")
      .select(
        "id, ingredient_id, population, route_group, dosing_text_id, regimens, renal_hepatic_note, reference_source, reference_url, min_mg_per_kg_day, max_mg_per_kg_day, max_single_dose_mg, max_daily_dose_mg, frequency_options, verified_by, verified_at",
      )
      .eq("ingredient_id", ingredientId)
      .not("verified_at", "is", null);

    if (isSpecificRouteGroup(normalizedRoute)) {
      query = query.eq("route_group", normalizedRoute);
    }

    const { data, error } = await query;
    if (error) {
      console.warn(
        `[dosing-grounding] Gagal memuat kurasi lokal untuk ingredient ${ingredientId}: ${error.message}`,
      );
      return null;
    }

    const rows = Array.isArray(data) ? (data as RawCuratedDosingRow[]) : [];
    if (rows.length === 0) return null;

    const adultRegimens: DosingRegimenEntry[] = [];
    const pediatricRegimens: DosingRegimenEntry[] = [];
    const adultTexts: Array<string | null> = [];
    const pediatricTexts: Array<string | null> = [];
    const renalHepaticTexts: Array<string | null> = [];

    let latestVerifiedAt: string | null = null;
    let latestVerifiedBy: string | null = null;
    let latestVerifiedMs = -Infinity;

    const citations: SectionCitation[] = [];
    const seenCitationKeys = new Set<string>();

    for (const row of rows) {
      const bucket = classifyCuratedPopulation(row.population ?? "adult");
      const parsedRegimens = parseCuratedRegimens(row.regimens);
      const rowText =
        row.dosing_text_id?.trim() ||
        formatRegimensToIndonesianText(parsedRegimens) ||
        formatNumericRuleFallbackText(row);

      if (bucket === "adult") {
        adultRegimens.push(...parsedRegimens);
        adultTexts.push(rowText);
      } else if (bucket === "pediatric") {
        pediatricRegimens.push(...parsedRegimens);
        pediatricTexts.push(rowText);
      } else {
        renalHepaticTexts.push(rowText);
      }

      if (row.renal_hepatic_note?.trim()) {
        renalHepaticTexts.push(row.renal_hepatic_note.trim());
      }

      if (row.verified_at) {
        const ms = Date.parse(row.verified_at);
        if (
          (Number.isFinite(ms) && ms > latestVerifiedMs) ||
          latestVerifiedAt === null
        ) {
          latestVerifiedMs = Number.isFinite(ms) ? ms : latestVerifiedMs;
          latestVerifiedAt = row.verified_at;
          latestVerifiedBy = row.verified_by?.trim() || latestVerifiedBy;
        }
      }

      if (isVerifiedHttpUrl(row.reference_url)) {
        const cleanUrl = row.reference_url.trim();
        const sourceName =
          row.reference_source?.trim() || "Kurasi Klinis Apoteker";
        const sectionLabel = "Dosis Terverifikasi Apoteker";
        const dedupeKey = `${cleanUrl.replace(/\/+$/, "").toLowerCase()}|${sectionLabel.toLowerCase()}`;

        if (!seenCitationKeys.has(dedupeKey)) {
          seenCitationKeys.add(dedupeKey);
          const quoteCandidate = rowText ?? row.renal_hepatic_note?.trim() ?? null;
          citations.push({
            source: sourceName,
            sectionLabel,
            url: cleanUrl,
            tier: "curated_local",
            ...(quoteCandidate
              ? {
                  quoteSnippet: truncateCleanly(
                    normalizeWhitespace(quoteCandidate),
                    MAX_QUOTE_SNIPPET_CHARS,
                  ),
                }
              : {}),
            ...(row.verified_at ? { verifiedAt: row.verified_at } : {}),
          });
        }
      }
    }

    const adultDosingText = dedupeParagraphs(adultTexts);
    const pediatricDosingText = dedupeParagraphs(pediatricTexts);
    const renalHepaticText = dedupeParagraphs(renalHepaticTexts);

    if (
      !adultDosingText &&
      !pediatricDosingText &&
      !renalHepaticText &&
      adultRegimens.length === 0 &&
      pediatricRegimens.length === 0
    ) {
      return null;
    }

    const profile: StructuredDosingProfile = {
      sourceTier: "curated_local",
      completeness: "complete",
      adultRegimens,
      pediatricRegimens,
      renalHepaticSummary: renalHepaticText,
      isCuratedVerified: true,
      verifiedBy: latestVerifiedBy,
      verifiedAt: latestVerifiedAt,
      rejectedOpenFdaCombo: false,
    };

    const evidenceSources: RegisteredEvidenceSource[] = citations.map(
      (citation, index) => ({
        id: index === 0 ? "E0" : `E0_${index}`,
        source: citation.source,
        sectionLabel: citation.sectionLabel,
        url: citation.url,
        tier: "curated_local",
        ...(citation.quoteSnippet ? { quoteSnippet: citation.quoteSnippet } : {}),
        ...(citation.verifiedAt ? { verifiedAt: citation.verifiedAt } : {}),
      }),
    );

    const sourceTextParts = [
      adultDosingText ? `Dosis Dewasa:\n${adultDosingText}` : null,
      pediatricDosingText ? `Dosis Pediatrik:\n${pediatricDosingText}` : null,
      renalHepaticText ? `Penyesuaian Ginjal & Hati:\n${renalHepaticText}` : null,
      adultRegimens.length > 0
        ? `Regimen Dewasa:\n${formatRegimensToIndonesianText(adultRegimens)}`
        : null,
      pediatricRegimens.length > 0
        ? `Regimen Pediatrik:\n${formatRegimensToIndonesianText(pediatricRegimens)}`
        : null,
    ].filter((part): part is string => Boolean(part));

    return {
      profile,
      adultDosingText,
      pediatricDosingText,
      renalHepaticText,
      citations,
      evidenceSources,
      sourceText: sourceTextParts.join("\n\n"),
    };
  } catch (error) {
    console.warn(
      `[dosing-grounding] Error tidak terduga saat memuat kurasi lokal untuk ${ingredientId}:`,
      error instanceof Error ? error.message : String(error),
    );
    return null;
  }
}

// ============================================================================
// Pass 2A & Pass 2B — Tavily Grounding (Drugs.com Dosage & UK/EMA SmPC)
// ============================================================================

const ROUTE_QUERY_HINT: Readonly<Record<RouteGroup, string>> = {
  oral: "",
  topical: "topical",
  parenteral: "injection intravenous",
  ophthalmic: "ophthalmic eye drops",
  otic: "otic ear drops",
  inhalation: "inhalation inhaler",
  nasal: "nasal spray",
  rectal_vaginal: "suppository",
  unspecified: "",
};

const CLINICAL_DOSE_VALUE_REGEX =
  /\b\d+(?:\.\d+)?\s*(?:(?:mg|mcg|µg|ug|g|mL|IU|drops?|puffs?|sprays?|units?)\b|%)/i;

function buildQuoteSnippet(text: string): string {
  const lines = text
    .split(/\n+/)
    .map((line) =>
      normalizeWhitespace(
        line.replace(/^#+\s*/, "").replace(/\*{1,3}|_{1,3}/g, ""),
      ),
    )
    .filter((line) => line.length >= 12);

  const preferred = lines.find((line) => CLINICAL_DOSE_VALUE_REGEX.test(line));
  const candidate = preferred ?? lines[0] ?? normalizeWhitespace(text);
  return truncateCleanly(candidate, MAX_QUOTE_SNIPPET_CHARS);
}

function assessDosingTextCompleteness(
  text: string,
  hasRawContent: boolean,
): DosingCompleteness {
  const trimmed = text.trim();
  if (!trimmed) return "unavailable";
  if (!hasRawContent) return "partial";

  const hasAdultOrPosologyMarker =
    /\b(?:usual\s+adult\s+dose|adults?\b|4\.2\.?\s*posology|posology|recommended\s+dose|initial\s+dose|maintenance\s+dose)\b/i.test(
      trimmed,
    );
  const hasClinicalNumber = CLINICAL_DOSE_VALUE_REGEX.test(trimmed);
  const hasMaxOrIntervalMarker =
    /\b(?:max(?:imum)?|not\s+exceed|every\s+\d+|once\s+daily|twice\s+daily|three\s+times|four\s+times|daily|per\s+day|\/day|q\d+h|hours?)\b/i.test(
      trimmed,
    );

  if (hasAdultOrPosologyMarker && hasClinicalNumber && hasMaxOrIntervalMarker) {
    return "complete";
  }
  return "partial";
}

function pickPrimaryDrugQueryName(
  drugNames: string[],
  preferUsan: boolean,
): string | null {
  const cleaned = drugNames
    .map((name) => normalizeWhitespace(name))
    .filter((name) => name.length >= 2);
  if (cleaned.length === 0) return null;

  const first = cleaned[0]!;
  if (MULTI_COMPONENT_SPLIT_REGEX.test(first)) {
    const parts = first
      .split(MULTI_COMPONENT_SPLIT_REGEX)
      .map((part) => normalizeWhitespace(part))
      .filter((part) => part.length >= 2);
    if (parts.length >= 2) {
      const normalizedParts = parts.map((part) => {
        const norm = normalizeDrugIngredient(part);
        if (norm) {
          return preferUsan ? norm.usanName : norm.displayName;
        }
        return stripPharmaceuticalSalts(part) || part;
      });
      return normalizedParts.join("/");
    }
  }

  const normalized = normalizeDrugIngredient(first);
  if (normalized) {
    return preferUsan ? normalized.usanName : normalized.displayName;
  }
  return stripPharmaceuticalSalts(first) || first;
}

async function executeTavilySearch(params: {
  query: string;
  includeDomains: readonly string[];
  logTag: string;
  options?: TavilyDosingFetchOptions;
}): Promise<RawTavilyResult[] | null> {
  const apiKey = resolveTavilyApiKey(params.options?.env);
  if (!apiKey) return null;

  const fetchImpl = params.options?.fetchImpl ?? fetch;
  const timeoutMs = params.options?.timeoutMs ?? TAVILY_TIMEOUT_MS;

  try {
    const response = await fetchImpl(TAVILY_SEARCH_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        query: params.query,
        search_depth: "advanced",
        include_domains: [...params.includeDomains],
        include_raw_content: "markdown",
        include_answer: false,
        max_results: 4,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (TAVILY_QUOTA_STATUSES.has(response.status)) {
      console.warn(
        `[${params.logTag}] Tavily mengembalikan HTTP ${response.status} (kuota/auth tidak tersedia); degradasi aman.`,
      );
      return null;
    }

    if (!response.ok) {
      console.warn(
        `[${params.logTag}] Tavily gagal dengan HTTP ${response.status}; degradasi aman.`,
      );
      return null;
    }

    const payload = (await response.json()) as {
      results?: unknown;
    };
    return Array.isArray(payload.results)
      ? (payload.results as RawTavilyResult[])
      : [];
  } catch (error) {
    console.warn(
      `[${params.logTag}] Panggilan Tavily gagal atau timeout:`,
      error instanceof Error ? error.message : String(error),
    );
    return null;
  }
}

const COMPLETENESS_RANK: Readonly<Record<DosingCompleteness, number>> = {
  complete: 0,
  partial: 1,
  unavailable: 2,
};

function extractSmpcProductHeader(rawContent: string): string {
  const trimmed = rawContent.trim();
  if (!trimmed) return "";
  const head = trimmed.slice(0, 350);
  const stopIdx = head.search(
    /\n[ \t]*(?:#{0,6}[ \t]*)?(?:\*{1,3}|_{1,3})?[ \t]*(?:4\.[1-9]\b|therapeutic\s+indications|contraindications|interaction\s+with\s+other\s+medicinal)/i,
  );
  return stopIdx >= 0 ? head.slice(0, stopIdx).trim() : head.trim();
}

/**
 * Pass 2A: Queries Tavily restricted to `drugs.com` (filtered strictly to `/dosage/` or `/pro/`)
 * and extracts targeted adult/pediatric/renal/max-dose chunks. Never throws.
 */
export async function fetchTavilyDrugsComDosage(
  drugNames: string[],
  routeGroup?: RouteGroup,
  options?: TavilyDosingFetchOptions,
): Promise<ExternalDosingEvidence | null> {
  const primaryName = pickPrimaryDrugQueryName(drugNames, true);
  if (!primaryName) return null;

  const routeHint = routeGroup
    ? ROUTE_QUERY_HINT[normalizeRouteGroup(routeGroup)]
    : "";
  const query = normalizeWhitespace(
    `"${primaryName}" usual adult pediatric dose dosage ${routeHint}`,
  );

  const rawResults = await executeTavilySearch({
    query,
    includeDomains: ["drugs.com"],
    logTag: "dosing-grounding:pass2a-drugs-com",
    options,
  });
  if (!rawResults || rawResults.length === 0) return null;

  const maxChars = options?.maxChars ?? DEFAULT_TARGETED_MAX_CHARS;
  const { slugs: candidateSlugs } = buildNormalizedDrugCandidates(drugNames);
  const multiIngredient = isMultiIngredientQuery(drugNames);

  interface Candidate {
    url: string;
    isExactSlugMatch: boolean;
    isDosagePath: boolean;
    score: number;
    text: string;
    completeness: DosingCompleteness;
  }

  const candidates: Candidate[] = [];
  for (const item of rawResults) {
    const url = typeof item.url === "string" ? item.url.trim() : "";
    if (!url || !isSpecificDrugsComDosageUrl(url, drugNames)) continue;

    let isExactSlugMatch = false;
    try {
      const parsed = new URL(url);
      const slugMatch = DRUGS_COM_DOSAGE_PATH_REGEX.exec(parsed.pathname);
      if (slugMatch?.[1]) {
        isExactSlugMatch = matchDrugsComSlug(
          slugMatch[1].toLowerCase(),
          candidateSlugs,
          multiIngredient,
        ).exact;
      }
    } catch {
      isExactSlugMatch = false;
    }

    const rawContent =
      typeof item.raw_content === "string" ? item.raw_content.trim() : "";
    const snippet =
      typeof item.content === "string" ? item.content.trim() : "";
    const hasRawContent = rawContent.length > 0;
    const text = hasRawContent
      ? extractTargetedDosageChunks(rawContent, maxChars)
      : extractTargetedDosageChunks(snippet, maxChars);

    if (!text) continue;

    const completeness = assessDosingTextCompleteness(text, hasRawContent);
    const score = typeof item.score === "number" ? item.score : 0;
    const isDosagePath = /\/dosage\//i.test(url);

    candidates.push({
      url,
      isExactSlugMatch,
      isDosagePath,
      score,
      text,
      completeness,
    });
  }

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => {
    if (a.completeness !== b.completeness) {
      return COMPLETENESS_RANK[a.completeness] - COMPLETENESS_RANK[b.completeness];
    }
    if (a.isExactSlugMatch !== b.isExactSlugMatch) {
      return a.isExactSlugMatch ? -1 : 1;
    }
    if (b.score !== a.score) return b.score - a.score;
    if (a.isDosagePath !== b.isDosagePath) return a.isDosagePath ? -1 : 1;
    return 0;
  });

  const best = candidates[0]!;
  const sectionLabel = best.isDosagePath
    ? "Usual Adult & Pediatric Dose"
    : "Professional Monograph Dosage";

  return {
    tier: "drugs_com",
    source: "Drugs.com Dosage",
    sectionLabel,
    url: best.url,
    text: best.text,
    completeness: best.completeness,
    quoteSnippet: buildQuoteSnippet(best.text),
  };
}

/**
 * Pass 2B: Queries Tavily restricted strictly to UK/EMA official SmPC domains
 * (`medicines.org.uk`, `ema.europa.eu`, `products.mhra.gov.uk`). Never calls
 * `pionas.pom.go.id` or `bnf.nice.org.uk`, and never throws.
 */
export async function fetchTavilySmpcDosage(
  drugNames: string[],
  routeGroup?: RouteGroup,
  options?: TavilyDosingFetchOptions,
): Promise<ExternalDosingEvidence | null> {
  const primaryName = pickPrimaryDrugQueryName(drugNames, false);
  if (!primaryName) return null;

  const routeHint = routeGroup
    ? ROUTE_QUERY_HINT[normalizeRouteGroup(routeGroup)]
    : "";
  const query = normalizeWhitespace(
    `"${primaryName}" "4.2 Posology" SmPC dosage ${routeHint}`,
  );

  const rawResults = await executeTavilySearch({
    query,
    includeDomains: SMPC_ALLOWED_DOMAINS,
    logTag: "dosing-grounding:pass2b-smpc",
    options,
  });
  if (!rawResults || rawResults.length === 0) return null;

  const maxChars = options?.maxChars ?? DEFAULT_TARGETED_MAX_CHARS;

  interface Candidate {
    url: string;
    isEmcSmpc: boolean;
    hasRawContent: boolean;
    hasPosologyMarker: boolean;
    score: number;
    text: string;
    completeness: DosingCompleteness;
  }

  const candidates: Candidate[] = [];
  for (const item of rawResults) {
    const url = typeof item.url === "string" ? item.url.trim() : "";
    const title = typeof item.title === "string" ? item.title.trim() : "";
    const snippet =
      typeof item.content === "string" ? item.content.trim() : "";
    const rawContent =
      typeof item.raw_content === "string" ? item.raw_content.trim() : "";

    // Strictly validate SmPC identity against URL + title (or top Section 1 product header
    // only when title is empty). Never pass arbitrary body snippets to prevent interaction
    // mentions of the target drug inside another drug's SmPC from bypassing the gate.
    const identityContext = title || extractSmpcProductHeader(rawContent);
    if (!url || !isSpecificSmpcUrl(url, drugNames, identityContext)) continue;

    const hasRawContent = rawContent.length > 0;
    const text = hasRawContent
      ? extractTargetedDosageChunks(rawContent, maxChars)
      : extractTargetedDosageChunks(snippet, maxChars);

    if (!text) continue;

    const completeness = assessDosingTextCompleteness(text, hasRawContent);
    const score = typeof item.score === "number" ? item.score : 0;
    const isEmcSmpc = /medicines\.org\.uk/i.test(url) && /\/smpc/i.test(url);
    const hasPosologyMarker = /\b(?:4\.2|posology)\b/i.test(text);

    candidates.push({
      url,
      isEmcSmpc,
      hasRawContent,
      hasPosologyMarker,
      score,
      text,
      completeness,
    });
  }

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => {
    if (a.completeness !== b.completeness) {
      return COMPLETENESS_RANK[a.completeness] - COMPLETENESS_RANK[b.completeness];
    }
    if (a.isEmcSmpc !== b.isEmcSmpc) return a.isEmcSmpc ? -1 : 1;
    if (a.hasRawContent !== b.hasRawContent) return a.hasRawContent ? -1 : 1;
    if (a.hasPosologyMarker !== b.hasPosologyMarker) {
      return a.hasPosologyMarker ? -1 : 1;
    }
    return b.score - a.score;
  });

  const best = candidates[0]!;
  let sectionLabel = "Section 4.2 Posology";
  if (/ema\.europa\.eu/i.test(best.url)) {
    sectionLabel = "EPAR Product Information (Section 4.2 Posology)";
  } else if (/products\.mhra\.gov\.uk/i.test(best.url)) {
    sectionLabel = "MHRA SmPC (Section 4.2 Posology)";
  }

  return {
    tier: "smpc_uk_ema",
    source: "SmPC UK/EMA",
    sectionLabel,
    url: best.url,
    text: best.text,
    completeness: best.completeness,
    quoteSnippet: buildQuoteSnippet(best.text),
  };
}

// ============================================================================
// 4-Pass Orchestrator: Pass 0 -> Pass 1 -> Pass 2A -> Pass 2B
// ============================================================================

function dedupeDrugNameList(values: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const val of values) {
    const trimmed = val ? normalizeWhitespace(val) : "";
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

function buildOpenFdaDosingText(label: OpenFdaLabelData): string {
  const sections = [
    label.dosageAndAdministration?.trim()
      ? `Dosage and Administration:\n${label.dosageAndAdministration.trim()}`
      : null,
    label.dosageAndAdministrationTable?.trim()
      ? `Dosage Table:\n${label.dosageAndAdministrationTable.trim()}`
      : null,
    label.pediatricUse?.trim()
      ? `Pediatric Use:\n${label.pediatricUse.trim()}`
      : null,
    label.geriatricUse?.trim()
      ? `Geriatric Use:\n${label.geriatricUse.trim()}`
      : null,
    label.specificPopulations?.trim()
      ? `Use in Specific Populations:\n${label.specificPopulations.trim()}`
      : null,
  ].filter((part): part is string => Boolean(part));
  return sections.join("\n\n");
}

const PEDIATRIC_NUMERIC_DOSE_REGEX =
  /\b\d+(?:\.\d+)?\s*(?:mg|mcg|µg|ug|g|mL|ml|IU)(?:\s*\/\s*kg(?:\s*\/\s*day)?)?\b/i;

const PEDIATRIC_DISCLAIMER_REGEX =
  /\b(?:have\s+not\s+been\s+conducted|has\s+not\s+been\s+established|have\s+not\s+been\s+established|not\s+(?:yet\s+)?established|not\s+been\s+studied|insufficient\s+data)\b/i;

/**
 * Returns true when an openFDA pediatricUse section contains no concrete numeric
 * dose or only states a clinical-trial disclaimer (e.g. "have not been conducted").
 */
export function isPediatricDisclaimerWithoutDose(
  text: string | null | undefined,
): boolean {
  const cleaned = text?.trim() ?? "";
  if (!cleaned) return true;
  const hasNumericDose = PEDIATRIC_NUMERIC_DOSE_REGEX.test(cleaned);
  if (hasNumericDose) return false;
  return PEDIATRIC_DISCLAIMER_REGEX.test(cleaned) || cleaned.length < 30;
}

function openFdaNeedsPediatricOrRenalEnrichment(
  label: OpenFdaLabelData,
  combinedDosingText: string,
): boolean {
  const pediatricFieldHasConcreteDose = Boolean(
    label.pediatricUse?.trim() &&
      PEDIATRIC_NUMERIC_DOSE_REGEX.test(label.pediatricUse),
  );
  const pediatricFieldIsDisclaimer = Boolean(
    label.pediatricUse?.trim() &&
      PEDIATRIC_DISCLAIMER_REGEX.test(label.pediatricUse) &&
      !pediatricFieldHasConcreteDose,
  );
  const combinedHasPediatricDose =
    !pediatricFieldIsDisclaimer &&
    /\b(?:pediatric|paediatric|children|child|infant|neonate|years?\s+of\s+age)\b/i.test(
      combinedDosingText,
    ) &&
    /\b(?:mg\/kg|\d+(?:\.\d+)?\s*(?:mg|mcg|µg|ug|g|mL|ml|IU)\b)/i.test(
      combinedDosingText,
    );
  const hasPediatricDetail =
    pediatricFieldHasConcreteDose || combinedHasPediatricDose;
  const hasRenalDetail =
    /\b(?:renal|creatinine\s+clearance|crcl|gfr|egfr|hemodialysis|dialysis|kidney)\b/i.test(
      combinedDosingText,
    );
  return !hasPediatricDetail || !hasRenalDetail;
}

function toTitleCaseClinicalName(raw: string): string {
  return normalizeWhitespace(raw)
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(" ");
}

function formatRxFdcCombinationLabel(label: OpenFdaLabelData): string {
  const genericCandidate = label.genericNames.find((name) =>
    /\s+\band\b\s+|\/|\+|,|;/i.test(name),
  );
  const rawComponents = genericCandidate
    ? genericCandidate.split(/\s+\band\b\s+|\s*[\/+,;]\s*/i)
    : label.substanceNames;

  const formatted = dedupeDrugNameList(
    rawComponents
      .map((part) => toTitleCaseClinicalName(part))
      .filter((part) => part.length >= 2),
  );

  if (formatted.length > 0) {
    return formatted.join(" / ");
  }
  return toTitleCaseClinicalName(label.genericNames[0] ?? label.brandNames[0] ?? "Kombinasi Tetap");
}

function toRegisteredExternalEvidence(
  id: "E2" | "E3",
  evidence: ExternalDosingEvidence,
): RegisteredEvidenceSource | null {
  if (!isVerifiedHttpUrl(evidence.url)) return null;
  return {
    id,
    source: evidence.source,
    sectionLabel: evidence.sectionLabel,
    url: evidence.url.trim(),
    tier: evidence.tier,
    quoteSnippet: truncateCleanly(
      normalizeWhitespace(evidence.quoteSnippet || evidence.text),
      MAX_QUOTE_SNIPPET_CHARS,
    ),
  };
}

/**
 * Resolves clinical dosing evidence across the 3-pass hierarchy:
 * - Pass 1: openFDA / DailyMed SPL (with HTML table extraction & anti-OTC-combo guard)
 * - Pass 2A: Drugs.com `/dosage/` or `/pro/` (fallback or pediatric/renal enrichment)
 * - Pass 2B: UK/EMA SmPC (`medicines.org.uk`, `ema.europa.eu`, `products.mhra.gov.uk`)
 */
export async function resolveMultiPassDosingEvidence(
  input: MultiPassDosingInput,
  deps: MultiPassDosingDeps = {},
): Promise<MultiPassDosingResolution> {
  const routeGroup = input.routeGroup
    ? normalizeRouteGroup(input.routeGroup)
    : undefined;

  const drugsComNames = dedupeDrugNameList([
    input.usanName,
    input.innName,
    ...(input.extraDrugNames ?? []),
  ]);
  const smpcNames = dedupeDrugNameList([
    input.innName,
    input.usanName,
    ...(input.extraDrugNames ?? []),
  ]);

  const fetchDrugsComFn =
    deps.fetchDrugsComDosage ??
    ((names: string[], route?: RouteGroup) =>
      fetchTavilyDrugsComDosage(names, route));

  const fetchSmpcFn =
    deps.fetchSmpcDosage ??
    ((names: string[], route?: RouteGroup) =>
      fetchTavilySmpcDosage(names, route));

  // Evaluate openFDA purity synchronously so metadata is accurate across all passes.
  const openFdaCheck = input.openFda
    ? isUsableSingleIngredientDosingLabel(
        input.openFda,
        input.isSingleIngredientQuery,
        input.innName,
      )
    : { usable: false, reason: null };

  const rejectedOpenFdaCombo = Boolean(input.openFda && !openFdaCheck.usable);
  const rejectedOpenFdaReason = rejectedOpenFdaCombo ? openFdaCheck.reason : null;
  const openFdaHasDosingContent = Boolean(
    input.openFda &&
      (input.openFda.dosageAndAdministration.trim().length > 0 ||
        (input.openFda.dosageAndAdministrationTable?.trim().length ?? 0) > 0),
  );
  const openFdaUsableForDosing = Boolean(
    input.openFda && openFdaCheck.usable && openFdaHasDosingContent,
  );

  // --- Pass 1: openFDA / DailyMed SPL ---
  if (openFdaUsableForDosing && input.openFda) {
    const openFdaDosingText = buildOpenFdaDosingText(input.openFda);
    const dailyMedUrl = buildDailyMedSectionUrl(
      input.openFda.setId,
      input.openFda.citationUrl,
    );
    const evidenceSources: RegisteredEvidenceSource[] = [];

    if (isVerifiedHttpUrl(dailyMedUrl)) {
      evidenceSources.push({
        id: "E1_DOS",
        source: "US FDA / DailyMed",
        sectionLabel: "Dosage and Administration",
        url: dailyMedUrl,
        tier: "openfda_dailymed",
        quoteSnippet: buildQuoteSnippet(
          input.openFda.dosageAndAdministration ||
            input.openFda.dosageAndAdministrationTable ||
            openFdaDosingText,
        ),
      });
    }

    let supplementaryDosingEvidence: ExternalDosingEvidence | null = null;
    let combinedDosingSourceText = openFdaDosingText;

    if (openFdaNeedsPediatricOrRenalEnrichment(input.openFda, openFdaDosingText)) {
      try {
        const enrichment = await fetchDrugsComFn(drugsComNames, routeGroup);
        if (enrichment) {
          supplementaryDosingEvidence = enrichment;
          combinedDosingSourceText = `${openFdaDosingText}\n\n[Supplementary Drugs.com Dosage]\n${enrichment.text}`;
          const registeredSupp = toRegisteredExternalEvidence("E2", enrichment);
          if (registeredSupp) {
            evidenceSources.push(registeredSupp);
          }
        }
      } catch (error) {
        console.warn(
          `[dosing-grounding] Pass 2A pengayaan pediatrik/ginjal gagal untuk ${input.innName}:`,
          error instanceof Error ? error.message : String(error),
        );
      }
    }

    const completeness: DosingCompleteness =
      openFdaDosingText.length < 60 && !supplementaryDosingEvidence
        ? "partial"
        : "complete";

    return {
      sourceTier: "openfda_dailymed",
      completeness,
      rejectedOpenFdaCombo: false,
      rejectedOpenFdaReason: null,
      curatedDosing: null,
      openFdaUsableForDosing: true,
      dosingEvidence: null,
      supplementaryDosingEvidence,
      dosingSourceText: combinedDosingSourceText,
      evidenceSources,
      rxFdcCombinationLabel: null,
    };
  }

  // --- Pass 2A: Drugs.com Dosage ---
  try {
    const pass2A = await fetchDrugsComFn(drugsComNames, routeGroup);
    if (pass2A) {
      const registered = toRegisteredExternalEvidence("E2", pass2A);
      return {
        sourceTier: "drugs_com",
        completeness: pass2A.completeness,
        rejectedOpenFdaCombo,
        rejectedOpenFdaReason,
        curatedDosing: null,
        openFdaUsableForDosing: false,
        dosingEvidence: pass2A,
        supplementaryDosingEvidence: null,
        dosingSourceText: pass2A.text,
        evidenceSources: registered ? [registered] : [],
        rxFdcCombinationLabel: null,
      };
    }
  } catch (error) {
    console.warn(
      `[dosing-grounding] Pass 2A Drugs.com gagal untuk ${input.innName}:`,
      error instanceof Error ? error.message : String(error),
    );
  }

  // --- Pass 2B: UK/EMA SmPC ---
  try {
    const pass2B = await fetchSmpcFn(smpcNames, routeGroup);
    if (pass2B) {
      const registered = toRegisteredExternalEvidence("E3", pass2B);
      return {
        sourceTier: "smpc_uk_ema",
        completeness: pass2B.completeness,
        rejectedOpenFdaCombo,
        rejectedOpenFdaReason,
        curatedDosing: null,
        openFdaUsableForDosing: false,
        dosingEvidence: pass2B,
        supplementaryDosingEvidence: null,
        dosingSourceText: pass2B.text,
        evidenceSources: registered ? [registered] : [],
        rxFdcCombinationLabel: null,
      };
    }
  } catch (error) {
    console.warn(
      `[dosing-grounding] Pass 2B SmPC UK/EMA gagal untuk ${input.innName}:`,
      error instanceof Error ? error.message : String(error),
    );
  }

  // --- Pass 3: Official Rx Fixed-Dose Combination Fallback ---
  // Aktif HANYA bila zat aktif tidak memiliki monografi tunggal di openFDA (Pass 1),
  // Drugs.com (Pass 2A), maupun SmPC UK/EMA (Pass 2B) — mis. Sacubitril (Sacubitril / Valsartan),
  // Clavulanic acid, Tazobactam, Carbidopa. TETAP memblokir 100% kombinasi OTC.
  const isEligibleRxFdcFallback = Boolean(
    input.openFda &&
      rejectedOpenFdaReason === "multi_ingredient_label" &&
      !(input.openFda.productType ?? "").toUpperCase().includes("OTC") &&
      openFdaHasDosingContent,
  );

  if (isEligibleRxFdcFallback && input.openFda) {
    const rxFdcCombinationLabel = formatRxFdcCombinationLabel(input.openFda);
    const openFdaDosingText = buildOpenFdaDosingText(input.openFda);
    const dailyMedUrl = buildDailyMedSectionUrl(
      input.openFda.setId,
      input.openFda.citationUrl,
    );
    const evidenceSources: RegisteredEvidenceSource[] = [];

    if (isVerifiedHttpUrl(dailyMedUrl)) {
      evidenceSources.push({
        id: "E1_DOS",
        source: "US FDA / DailyMed",
        sectionLabel: "Dosage and Administration",
        url: dailyMedUrl,
        tier: "openfda_dailymed",
        quoteSnippet: buildQuoteSnippet(
          input.openFda.dosageAndAdministration ||
            input.openFda.dosageAndAdministrationTable ||
            openFdaDosingText,
        ),
      });
    }

    let supplementaryDosingEvidence: ExternalDosingEvidence | null = null;
    let combinedDosingSourceText = openFdaDosingText;

    if (openFdaNeedsPediatricOrRenalEnrichment(input.openFda, openFdaDosingText)) {
      const fdcQueryNames = dedupeDrugNameList([
        rxFdcCombinationLabel.replace(/\s*\/\s*/g, "/"),
        rxFdcCombinationLabel.replace(/\s*\/\s*/g, " and "),
      ]);
      if (fdcQueryNames.length > 0) {
        try {
          const enrichment = await fetchDrugsComFn(fdcQueryNames, routeGroup);
          if (enrichment) {
            supplementaryDosingEvidence = enrichment;
            combinedDosingSourceText = `${openFdaDosingText}\n\n[Supplementary Drugs.com Dosage]\n${enrichment.text}`;
            const registeredSupp = toRegisteredExternalEvidence("E2", enrichment);
            if (registeredSupp) {
              evidenceSources.push(registeredSupp);
            }
          }
        } catch (error) {
          console.warn(
            `[dosing-grounding] Pass 3 pengayaan Drugs.com FDC gagal untuk ${rxFdcCombinationLabel}:`,
            error instanceof Error ? error.message : String(error),
          );
        }
      }
    }

    const completeness: DosingCompleteness =
      openFdaDosingText.length < 60 && !supplementaryDosingEvidence
        ? "partial"
        : "complete";

    return {
      sourceTier: "openfda_dailymed",
      completeness,
      rejectedOpenFdaCombo: false,
      rejectedOpenFdaReason: null,
      curatedDosing: null,
      openFdaUsableForDosing: true,
      dosingEvidence: null,
      supplementaryDosingEvidence,
      dosingSourceText: combinedDosingSourceText,
      evidenceSources,
      rxFdcCombinationLabel,
    };
  }

  // --- Fallback: Unavailable ---
  return {
    sourceTier: "unavailable",
    completeness: "unavailable",
    rejectedOpenFdaCombo,
    rejectedOpenFdaReason,
    curatedDosing: null,
    openFdaUsableForDosing: false,
    dosingEvidence: null,
    supplementaryDosingEvidence: null,
    dosingSourceText: "",
    evidenceSources: [],
    rxFdcCombinationLabel: null,
  };
}
