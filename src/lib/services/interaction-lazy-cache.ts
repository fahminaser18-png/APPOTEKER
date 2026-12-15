import { generateText } from "ai";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import {
  createGeminiGoogleProvider,
  runGeminiProfileWithFallback,
} from "@/lib/ai/gemini-models";
import type { CanonicalInteractionPair } from "@/lib/clinical/drug-name-aliases";
import { normalizeWhitespace } from "@/lib/drugs/normalize";

export const INTERACTION_CACHE_TTL_DAYS = 180;
export const MAX_GROUNDING_CONCURRENCY = 2;
export const TAVILY_SEARCH_ENDPOINT = "https://api.tavily.com/search";

const DAY_MS = 24 * 60 * 60 * 1000;
const TAVILY_TIMEOUT_MS = 8_000;
const OPENFDA_TIMEOUT_MS = 8_000;
const PUBMED_TIMEOUT_MS = 8_000;
const SYNTHESIS_ATTEMPT_TIMEOUT_MS = 22_000;
const MAX_TAVILY_EVIDENCE_ITEMS = 2;
const MAX_SECONDARY_REFERENCE_LINKS = 3;
const MAX_TAVILY_SNIPPET_CHARS = 1_800;
const MAX_OPENFDA_EXCERPT_CHARS = 2_400;
const MAX_PUBMED_ARTICLES = 5;
const MAX_PUBMED_ABSTRACT_CHARS = 1_200;

export const INTERACTION_SEVERITIES = [
  "major",
  "moderate",
  "minor",
  "none",
  "unknown",
] as const;

export type InteractionSeverity = (typeof INTERACTION_SEVERITIES)[number];

export type InteractionSourceTier = "drugs_com" | "secondary_clinical";

export interface InteractionReferenceLink {
  title: string;
  url: string;
  resolvedUrl?: string;
  domain: string;
  isSpecificInteractionPage: boolean;
  verifiedFromGrounding: true;
}

export interface TavilySearchResultItem {
  title: string;
  url: string;
  content: string;
  score?: number;
}

export interface TavilyPass1Outcome {
  status: "ok" | "skipped" | "empty" | "failed";
  results: TavilySearchResultItem[];
}

export interface ClinicalEvidenceItem {
  sourceKind: "drugs_com" | "openfda" | "pubmed";
  title: string;
  url: string;
  domain: string;
  isSpecificInteractionPage: boolean;
  excerpt: string;
  mentionsPartnerDirectly?: boolean;
}

export interface InteractionSynthesisInput {
  pass: 1 | 2;
  pair: CanonicalInteractionPair;
  apiKey: string;
  system: string;
  prompt: string;
}

export interface CachedDrugInteractionRow {
  id: number;
  drug_a_norm: string;
  drug_b_norm: string;
  drug_a_display: string;
  drug_b_display: string;
  severity: InteractionSeverity;
  summary_id: string | null;
  mechanism_id: string | null;
  clinical_effect_id: string | null;
  management_id: string | null;
  monitoring_parameters: string[];
  reference_links: InteractionReferenceLink[];
  primary_source: string;
  source_tier: InteractionSourceTier;
  verified_at: string;
  updated_at: string;
}

export interface UpsertDrugInteractionPayload {
  drug_a_norm: string;
  drug_b_norm: string;
  drug_a_display: string;
  drug_b_display: string;
  severity: InteractionSeverity;
  summary_id: string | null;
  mechanism_id: string | null;
  clinical_effect_id: string | null;
  management_id: string | null;
  monitoring_parameters: string[];
  reference_links: InteractionReferenceLink[];
  primary_source: string;
  source_tier: InteractionSourceTier;
  verified_at: string;
}

export interface GroundedInteractionResult {
  pairKey: string;
  drugANorm: string;
  drugBNorm: string;
  drugADisplay: string;
  drugBDisplay: string;
  severity: InteractionSeverity;
  verificationStatus: "verified" | "unverified";
  fromCache: boolean;
  summaryId: string | null;
  mechanismId: string | null;
  clinicalEffectId: string | null;
  managementId: string | null;
  monitoringParameters: string[];
  referenceLinks: InteractionReferenceLink[];
  primarySource: string | null;
  sourceTier: InteractionSourceTier | null;
  verifiedAt: string | null;
  unverifiedReason?: string;
}

export interface InteractionLazyCacheDeps {
  searchTavilyDrugsCom: (
    pair: CanonicalInteractionPair,
  ) => Promise<TavilyPass1Outcome>;
  fetchOpenFdaEvidence: (
    pair: CanonicalInteractionPair,
  ) => Promise<ClinicalEvidenceItem[]>;
  fetchPubMedEvidence: (
    pair: CanonicalInteractionPair,
  ) => Promise<ClinicalEvidenceItem[]>;
  synthesizeInteractionJson: (
    input: InteractionSynthesisInput,
  ) => Promise<string>;
  upsertCachedInteraction: (
    payload: UpsertDrugInteractionPayload,
  ) => Promise<CachedDrugInteractionRow>;
  now: () => number;
}

const nullableTrimmedStringSchema = z
  .union([z.string(), z.null(), z.undefined()])
  .transform((value) => {
    if (typeof value !== "string") return null;
    const cleaned = normalizeWhitespace(value);
    return cleaned.length > 0 ? cleaned : null;
  });

const groundedInteractionLlmSchema = z
  .object({
    severity: z
      .string()
      .transform((val) => val.trim().toLowerCase())
      .pipe(z.enum(INTERACTION_SEVERITIES)),
    summary_id: z
      .string()
      .transform((val) => normalizeWhitespace(val))
      .pipe(z.string().min(1)),
    mechanism_id: nullableTrimmedStringSchema,
    clinical_effect_id: nullableTrimmedStringSchema,
    management_id: nullableTrimmedStringSchema,
    monitoring_parameters: z
      .array(
        z
          .string()
          .transform((val) => normalizeWhitespace(val))
          .pipe(z.string().min(1)),
      )
      .optional()
      .default([]),
  })
  .strip();

export type ParsedInteractionGroundingPayload = z.infer<
  typeof groundedInteractionLlmSchema
>;

export function isInteractionCacheStale(
  verifiedAt: string | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (!verifiedAt) return true;
  const parsed = Date.parse(verifiedAt);
  if (!Number.isFinite(parsed)) return true;
  return nowMs - parsed > INTERACTION_CACHE_TTL_DAYS * DAY_MS;
}

export function isGeminiProviderAuthError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const record = error as Record<string, unknown>;
  const code =
    typeof record.statusCode === "number"
      ? record.statusCode
      : typeof record.status === "number"
        ? record.status
        : null;
  if (code === 401 || code === 403) return true;
  if (record.cause && isGeminiProviderAuthError(record.cause)) return true;
  if (record.lastError && isGeminiProviderAuthError(record.lastError)) {
    return true;
  }
  if (error instanceof Error) {
    return /api.?key.*(invalid|expired|not valid)|permission denied|unauthenticated/i.test(
      error.message,
    );
  }
  return false;
}

function stripMarkdownCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const fencedMatch = trimmed.match(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i);
  if (fencedMatch) {
    return fencedMatch[1].trim();
  }

  const inlineFence = trimmed.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/i);
  if (inlineFence) {
    return inlineFence[1].trim();
  }

  return trimmed;
}

/**
 * Membersihkan pagar markdown dan memvalidasi JSON output LLM dengan Zod ketat.
 * Sengaja memakai `.strip()` sehingga field URL/sitasi karangan dari teks LLM dibuang total.
 */
export function parseInteractionGroundingJson(
  rawText: string,
): ParsedInteractionGroundingPayload | null {
  if (!rawText || !rawText.trim()) return null;

  const cleaned = stripMarkdownCodeFences(rawText);

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(cleaned);
  } catch {
    const firstBrace = cleaned.indexOf("{");
    const lastBrace = cleaned.lastIndexOf("}");
    if (firstBrace < 0 || lastBrace <= firstBrace) {
      return null;
    }
    try {
      parsedJson = JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
    } catch {
      return null;
    }
  }

  const validated = groundedInteractionLlmSchema.safeParse(parsedJson);
  if (!validated.success) {
    return null;
  }

  // Deduplikasi monitoring_parameters case-insensitive
  const seenParams = new Set<string>();
  const uniqueParams: string[] = [];
  for (const param of validated.data.monitoring_parameters) {
    const key = param.toLowerCase();
    if (!seenParams.has(key)) {
      seenParams.add(key);
      uniqueParams.push(param);
    }
  }

  return {
    ...validated.data,
    monitoring_parameters: uniqueParams,
  };
}

function parseSafeHttpUrl(raw: string): URL | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function stripCommonHostPrefixes(hostname: string): string {
  return hostname.toLowerCase().replace(/^(?:www|m|mobile)\./, "");
}

function isDrugsComHost(hostname: string): boolean {
  const host = stripCommonHostPrefixes(hostname);
  return host === "drugs.com" || host.endsWith(".drugs.com");
}

const DRUGS_COM_INTERACTION_PATH_REGEX =
  /^\/(?:drug-interactions|interactions)\/([^/]+?)(?:\.html?)?$/i;

type DrugsComInteractionPathKind =
  | "matching_pair"
  | "wrong_pair"
  | "single_product_overview"
  | "not_interaction_path";

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function textMentionsTermBoundary(haystackLower: string, term: string): boolean {
  const escaped = escapeRegExp(term);
  const pattern = new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, "i");
  return pattern.test(haystackLower);
}

function slugSegmentMatchesTerms(
  slugSegment: string,
  terms: readonly string[],
): boolean {
  const spaced = normalizeWhitespace(slugSegment.replace(/-/g, " ")).toLowerCase();
  return terms.some((term) => textMentionsTermBoundary(spaced, term));
}

function isDrugsComDiseaseInteractionPath(pathname: string): boolean {
  return /^\/disease-interactions\//i.test(pathname);
}

/**
 * Mengklasifikasikan halaman `/drug-interactions/<slug>` atau `/interactions/<slug>`:
 * - `"matching_pair"`: URL pasangan 2 obat valid yang mengandung `-with-`, dimana satu sisi
 *   menyebut obat A (`termsA`) dan sisi lainnya menyebut obat B (`termsB`).
 * - `"wrong_pair"`: URL `-with-` untuk pasangan obat lain (mis. `...-with-magnesium-citrate-...`).
 * - `"single_product_overview"`: halaman indeks atau ringkasan 1 produk (tanpa `-with-`, sering
 *   memuat interaksi obat-penyakit seperti gagal ginjal/obstruksi usus, bukan interaksi 2 obat).
 * - `"not_interaction_path"`: halaman Drugs.com lain (mis. `/monograph/...`).
 */
function classifyDrugsComInteractionUrl(
  url: URL,
  termsA: readonly string[],
  termsB: readonly string[],
): DrugsComInteractionPathKind {
  if (!isDrugsComHost(url.hostname)) {
    return "not_interaction_path";
  }

  const match = DRUGS_COM_INTERACTION_PATH_REGEX.exec(url.pathname);
  if (!match) {
    return "not_interaction_path";
  }

  const slug = match[1].toLowerCase();
  if (slug.endsWith("-index")) {
    return "single_product_overview";
  }

  const withParts = slug.split("-with-");
  if (withParts.length !== 2) {
    return "single_product_overview";
  }

  const [leftPart, rightPart] = withParts;
  const leftMatchesA = slugSegmentMatchesTerms(leftPart, termsA);
  const rightMatchesB = slugSegmentMatchesTerms(rightPart, termsB);
  const leftMatchesB = slugSegmentMatchesTerms(leftPart, termsB);
  const rightMatchesA = slugSegmentMatchesTerms(rightPart, termsA);

  if ((leftMatchesA && rightMatchesB) || (leftMatchesB && rightMatchesA)) {
    return "matching_pair";
  }

  return "wrong_pair";
}

function collectDrugMatchTerms(
  usan: string,
  display: string,
  norm: string,
  searchTerms: readonly string[],
): string[] {
  const set = new Set<string>();
  for (const raw of [usan, display, norm, ...searchTerms]) {
    const cleaned = normalizeWhitespace(raw).toLowerCase();
    if (cleaned.length >= 3) {
      set.add(cleaned);
    }
  }
  return Array.from(set);
}

function textMentionsAnyTerm(haystackLower: string, terms: readonly string[]): boolean {
  return terms.some((term) => textMentionsTermBoundary(haystackLower, term));
}

function truncateExcerpt(text: string, maxChars: number): string {
  const cleaned = normalizeWhitespace(text);
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

// ============================================================================
// PASS 1 — Tavily Search (Drugs.com-First, Jaminan Ketat <= 1 Kredit / Pasangan)
// ============================================================================

export function resolveTavilyApiKey(
  env: Record<string, string | undefined> = process.env,
): string | null {
  const key = env.TAVILY_API_KEY?.trim();
  return key && key.length > 0 ? key : null;
}

export function buildTavilyDrugsComQuery(pair: CanonicalInteractionPair): string {
  return `"${pair.drugAUsan}" "${pair.drugBUsan}" drug interactions`;
}

/**
 * Memanggil Tavily Search API TEPAT SATU KALI untuk Pass 1 Drugs.com-First.
 * - Terkunci `search_depth: "basic"` (1 kredit) dan `include_domains: ["drugs.com"]`.
 * - Tanpa retry untuk menjamin maksimal 1 kredit per pasangan cache miss.
 * - Failover sunyi (`status: "skipped" | "failed" | "empty"`) agar langsung turun ke Pass 2.
 */
export async function searchTavilyDrugsCom(
  pair: CanonicalInteractionPair,
  options?: {
    env?: Record<string, string | undefined>;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  },
): Promise<TavilyPass1Outcome> {
  const apiKey = resolveTavilyApiKey(options?.env);
  if (!apiKey) {
    return { status: "skipped", results: [] };
  }

  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? TAVILY_TIMEOUT_MS;

  try {
    const response = await fetchImpl(TAVILY_SEARCH_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        query: buildTavilyDrugsComQuery(pair),
        search_depth: "basic",
        include_domains: ["drugs.com"],
        include_answer: false,
        max_results: 5,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!response.ok) {
      console.warn(
        `[interaction-lazy-cache] Pass 1 Tavily gagal (HTTP ${response.status}) untuk ${pair.pairKey}; lanjut ke Pass 2 fallback.`,
      );
      return { status: "failed", results: [] };
    }

    const payload = (await response.json()) as {
      results?: Array<{
        title?: unknown;
        url?: unknown;
        content?: unknown;
        score?: unknown;
      }>;
    };

    const rawResults = Array.isArray(payload.results) ? payload.results : [];
    const results: TavilySearchResultItem[] = [];

    for (const item of rawResults) {
      if (!item || typeof item !== "object") continue;
      if (typeof item.url !== "string" || !item.url.trim()) continue;
      const content =
        typeof item.content === "string" ? normalizeWhitespace(item.content) : "";
      const title =
        typeof item.title === "string" && normalizeWhitespace(item.title)
          ? normalizeWhitespace(item.title)
          : "Drugs.com";
      results.push({
        title,
        url: item.url.trim(),
        content,
        score: typeof item.score === "number" ? item.score : undefined,
      });
    }

    if (results.length === 0) {
      return { status: "empty", results: [] };
    }

    return { status: "ok", results };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(
      `[interaction-lazy-cache] Pass 1 Tavily tidak dapat dihubungi untuk ${pair.pairKey}: ${message}; lanjut ke Pass 2 fallback.`,
    );
    return { status: "failed", results: [] };
  }
}

const INTERACTION_CONTEXT_REGEX =
  /\b(?:interact\w*|contraindicat\w*|concomitant\w*|coadministrat\w*|concurrent\w*|major|moderate|minor|no interactions?|avoid|monitor\w*)\b/i;

/**
 * Menyaring dan mengurutkan hasil Tavily khusus domain `drugs.com`:
 * - Membuang URL non-`drugs.com`, halaman indeks generik (`-index.html`), serta halaman tanpa konteks interaksi relevan.
 * - Menempatkan halaman spesifik `drugs.com/drug-interactions/...` (`isSpecificInteractionPage: true`) di indeks 0.
 */
export function filterAndRankTavilyDrugsComEvidence(
  results: readonly TavilySearchResultItem[],
  pair: CanonicalInteractionPair,
): ClinicalEvidenceItem[] {
  const termsA = collectDrugMatchTerms(
    pair.drugAUsan,
    pair.drugADisplay,
    pair.drugANorm,
    pair.drugASearchTerms,
  );
  const termsB = collectDrugMatchTerms(
    pair.drugBUsan,
    pair.drugBDisplay,
    pair.drugBNorm,
    pair.drugBSearchTerms,
  );

  const scored: Array<{ item: ClinicalEvidenceItem; priority: number; score: number }> = [];

  for (const raw of results) {
    const parsedUrl = parseSafeHttpUrl(raw.url);
    if (!parsedUrl || !isDrugsComHost(parsedUrl.hostname)) {
      continue;
    }

    if (
      /-index\.html?$/i.test(parsedUrl.pathname) ||
      isDrugsComDiseaseInteractionPath(parsedUrl.pathname)
    ) {
      continue;
    }

    const excerpt = truncateExcerpt(raw.content, MAX_TAVILY_SNIPPET_CHARS);
    if (!excerpt) {
      continue;
    }

    const pathKind = classifyDrugsComInteractionUrl(parsedUrl, termsA, termsB);
    // Tolak keras halaman ringkasan 1 produk (tanpa `-with-`, sering berisi drug-disease)
    // maupun halaman pasangan obat lain (`-with-<obat-ketiga>`) agar tidak memicu sitasi/keparahan palsu.
    if (pathKind === "single_product_overview" || pathKind === "wrong_pair") {
      continue;
    }

    const isSpecific = pathKind === "matching_pair";
    const haystackLower = `${parsedUrl.pathname} ${raw.title} ${excerpt}`.toLowerCase();
    const mentionsA = textMentionsAnyTerm(haystackLower, termsA);
    const mentionsB = textMentionsAnyTerm(haystackLower, termsB);
    const hasInteractionContext = INTERACTION_CONTEXT_REGEX.test(haystackLower);

    // Terima halaman pasangan spesifik `-with-` yang cocok kedua obatnya,
    // atau halaman drugs.com lain (mis. monografi) yang memuat konteks interaksi dan menyebut kedua obat.
    const isRelevant = isSpecific
      ? true
      : hasInteractionContext && mentionsA && mentionsB;

    if (!isRelevant) {
      continue;
    }

    const priority = isSpecific ? 0 : 2;

    scored.push({
      item: {
        sourceKind: "drugs_com",
        title: raw.title || "Drugs.com Drug Interactions",
        url: parsedUrl.toString(),
        domain: "drugs.com",
        isSpecificInteractionPage: isSpecific,
        excerpt,
      },
      priority,
      score: typeof raw.score === "number" ? raw.score : 0,
    });
  }

  scored.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    if (b.score !== a.score) return b.score - a.score;
    return a.item.url.localeCompare(b.item.url);
  });

  // Bila sudah ditemukan halaman interaksi spesifik (drugs.com/drug-interactions/...),
  // buang monografi umum / package insert kombinasi lain agar referensi tetap fokus pada interaksi saja.
  const hasSpecificInteractionPage = scored.some(
    (entry) => entry.item.isSpecificInteractionPage,
  );
  const filteredEntries = hasSpecificInteractionPage
    ? scored.filter((entry) => entry.item.isSpecificInteractionPage)
    : scored;

  const seenUrls = new Set<string>();
  const deduped: ClinicalEvidenceItem[] = [];
  for (const entry of filteredEntries) {
    const key = entry.item.url.replace(/\/+$/, "").toLowerCase();
    if (seenUrls.has(key)) continue;
    seenUrls.add(key);
    deduped.push(entry.item);
    if (deduped.length >= MAX_TAVILY_EVIDENCE_ITEMS) break;
  }

  return deduped;
}

// ============================================================================
// PASS 2 — Fallback Gratis & Resmi: openFDA Rx Label + NCBI PubMed E-utilities
// ============================================================================

interface OpenFdaLabelRow {
  set_id?: string;
  openfda?: {
    generic_name?: string[];
    brand_name?: string[];
    product_type?: string[];
  };
  drug_interactions?: string[];
  contraindications?: string[];
  boxed_warning?: string[];
  warnings_and_cautions?: string[];
  precautions?: string[];
}

function escapeOpenFdaPhrase(value: string): string {
  return value.replace(/["\\]/g, " ").replace(/\s+/g, " ").trim();
}

export function buildDailyMedUrl(setId: string): string {
  return `https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=${encodeURIComponent(setId.trim())}`;
}

export function extractRelevantOpenFdaExcerpt(
  sections: readonly string[],
  partnerTerms: readonly string[],
  maxChars: number = MAX_OPENFDA_EXCERPT_CHARS,
): { excerpt: string; mentionsPartnerDirectly: boolean } {
  const combined = sections
    .map((s) => normalizeWhitespace(s))
    .filter((s) => s.length > 0)
    .join("\n\n");

  if (!combined) {
    return { excerpt: "", mentionsPartnerDirectly: false };
  }

  const sentences = combined
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  const matchedIndices = new Set<number>();
  for (let i = 0; i < sentences.length; i++) {
    const lower = sentences[i].toLowerCase();
    if (textMentionsAnyTerm(lower, partnerTerms)) {
      if (i > 0) matchedIndices.add(i - 1);
      matchedIndices.add(i);
      if (i + 1 < sentences.length) matchedIndices.add(i + 1);
    }
  }

  if (matchedIndices.size > 0) {
    const ordered = Array.from(matchedIndices)
      .sort((a, b) => a - b)
      .map((idx) => sentences[idx]);
    return {
      excerpt: truncateExcerpt(ordered.join(" "), maxChars),
      mentionsPartnerDirectly: true,
    };
  }

  return {
    excerpt: truncateExcerpt(combined, Math.min(maxChars, 1_800)),
    mentionsPartnerDirectly: false,
  };
}

async function queryOpenFdaSingleDrugInteraction(
  drugUsan: string,
  partnerTerms: readonly string[],
  options?: {
    env?: Record<string, string | undefined>;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  },
): Promise<ClinicalEvidenceItem | null> {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? OPENFDA_TIMEOUT_MS;
  const apiKey = options?.env?.OPENFDA_API_KEY?.trim() ?? process.env.OPENFDA_API_KEY?.trim();

  const safeDrug = escapeOpenFdaPhrase(drugUsan);
  if (!safeDrug) return null;

  const primaryPartner = escapeOpenFdaPhrase(partnerTerms[0] ?? "");
  const queries: string[] = [];

  if (primaryPartner) {
    queries.push(
      `(openfda.generic_name:"${safeDrug}" OR openfda.substance_name:"${safeDrug}") AND openfda.product_type:"HUMAN PRESCRIPTION DRUG" AND drug_interactions:"${primaryPartner}"`,
    );
  }
  queries.push(
    `(openfda.generic_name:"${safeDrug}" OR openfda.substance_name:"${safeDrug}") AND openfda.product_type:"HUMAN PRESCRIPTION DRUG" AND _exists_:drug_interactions`,
  );
  queries.push(
    `(openfda.generic_name:"${safeDrug}" OR openfda.substance_name:"${safeDrug}") AND _exists_:drug_interactions`,
  );

  for (const searchClause of queries) {
    const params = new URLSearchParams({
      search: searchClause,
      limit: "3",
      ...(apiKey ? { api_key: apiKey } : {}),
    });

    try {
      const response = await fetchImpl(
        `https://api.fda.gov/drug/label.json?${params.toString()}`,
        { signal: AbortSignal.timeout(timeoutMs) },
      );

      if (!response.ok) {
        continue;
      }

      const json = (await response.json()) as { results?: OpenFdaLabelRow[] };
      const rows = Array.isArray(json.results) ? json.results : [];
      if (rows.length === 0) continue;

      // Pilih label dengan set_id valid dan bagian drug_interactions paling informatif
      const best = rows
        .filter(
          (row) =>
            typeof row.set_id === "string" &&
            row.set_id.trim().length > 0 &&
            Array.isArray(row.drug_interactions) &&
            row.drug_interactions.length > 0,
        )
        .sort((a, b) => {
          const aRx = a.openfda?.product_type?.some((t) =>
            /PRESCRIPTION/i.test(t),
          )
            ? 1
            : 0;
          const bRx = b.openfda?.product_type?.some((t) =>
            /PRESCRIPTION/i.test(t),
          )
            ? 1
            : 0;
          if (bRx !== aRx) return bRx - aRx;
          return (
            (b.drug_interactions?.join(" ").length ?? 0) -
            (a.drug_interactions?.join(" ").length ?? 0)
          );
        })[0];

      if (!best || !best.set_id) continue;

      const primarySections = [
        ...(best.drug_interactions ?? []),
        ...(best.contraindications ?? []),
        ...(best.boxed_warning ?? []),
      ];

      let { excerpt, mentionsPartnerDirectly } = extractRelevantOpenFdaExcerpt(
        primarySections,
        partnerTerms,
        MAX_OPENFDA_EXCERPT_CHARS,
      );

      // Bila nama obat pasangan belum muncul di drug_interactions, cek apakah disebut langsung pada warnings/precautions
      if (!mentionsPartnerDirectly) {
        const extraSections = [
          ...(best.warnings_and_cautions ?? []),
          ...(best.precautions ?? []),
        ];
        if (extraSections.length > 0) {
          const extraCheck = extractRelevantOpenFdaExcerpt(
            extraSections,
            partnerTerms,
            1_200,
          );
          if (extraCheck.mentionsPartnerDirectly && extraCheck.excerpt) {
            excerpt = truncateExcerpt(
              `${extraCheck.excerpt}\n\n${excerpt}`,
              MAX_OPENFDA_EXCERPT_CHARS,
            );
            mentionsPartnerDirectly = true;
          }
        }
      }

      if (!excerpt) continue;

      const genericTitle =
        best.openfda?.generic_name?.[0]?.trim() || drugUsan;

      return {
        sourceKind: "openfda",
        title: `US FDA / DailyMed — ${genericTitle} (Drug Interactions)`,
        url: buildDailyMedUrl(best.set_id),
        domain: "dailymed.nlm.nih.gov",
        isSpecificInteractionPage: false,
        excerpt,
        mentionsPartnerDirectly,
      };
    } catch {
      // Coba query fallback berikutnya atau kembalikan null secara aman
    }
  }

  return null;
}

export async function fetchOpenFdaInteractionEvidence(
  pair: CanonicalInteractionPair,
  options?: {
    env?: Record<string, string | undefined>;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  },
): Promise<ClinicalEvidenceItem[]> {
  const termsA = collectDrugMatchTerms(
    pair.drugAUsan,
    pair.drugADisplay,
    pair.drugANorm,
    pair.drugASearchTerms,
  );
  const termsB = collectDrugMatchTerms(
    pair.drugBUsan,
    pair.drugBDisplay,
    pair.drugBNorm,
    pair.drugBSearchTerms,
  );

  const [resA, resB] = await Promise.allSettled([
    queryOpenFdaSingleDrugInteraction(pair.drugAUsan, termsB, options),
    queryOpenFdaSingleDrugInteraction(pair.drugBUsan, termsA, options),
  ]);

  const items: ClinicalEvidenceItem[] = [];
  if (resA.status === "fulfilled" && resA.value) {
    items.push(resA.value);
  }
  if (resB.status === "fulfilled" && resB.value) {
    items.push(resB.value);
  }

  const seen = new Set<string>();
  return items.filter((item) => {
    const key = item.url.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCharCode(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) =>
      String.fromCharCode(parseInt(hex, 16)),
    );
}

function stripXmlTags(raw: string): string {
  return normalizeWhitespace(decodeXmlEntities(raw.replace(/<[^>]+>/g, " ")));
}

export function buildPubMedUrl(pmid: string): string {
  return `https://pubmed.ncbi.nlm.nih.gov/${pmid.trim()}/`;
}

export function parsePubMedEfetchXml(xml: string): ClinicalEvidenceItem[] {
  const articles: ClinicalEvidenceItem[] = [];
  const articleBlocks = xml.match(/<PubmedArticle\b[\s\S]*?<\/PubmedArticle>/gi) ?? [];

  for (const block of articleBlocks) {
    const pmidMatch = block.match(/<PMID[^>]*>\s*(\d+)\s*<\/PMID>/i);
    if (!pmidMatch) continue;
    const pmid = pmidMatch[1];

    const titleMatch = block.match(/<ArticleTitle[^>]*>([\s\S]*?)<\/ArticleTitle>/i);
    const articleTitle = titleMatch ? stripXmlTags(titleMatch[1]) : `PubMed PMID ${pmid}`;

    const yearMatch =
      block.match(/<PubDate[^>]*>[\s\S]*?<Year>\s*(\d{4})\s*<\/Year>/i) ??
      block.match(/<MedlineDate[^>]*>[\s\S]*?(\d{4})/i);
    const year = yearMatch ? yearMatch[1] : null;

    const journalMatch = block.match(
      /<Journal[^>]*>[\s\S]*?<Title[^>]*>([\s\S]*?)<\/Title>/i,
    );
    const journal = journalMatch ? stripXmlTags(journalMatch[1]) : null;

    const abstractMatches = Array.from(
      block.matchAll(/<AbstractText(?:\s+[^>]*Label="([^"]+)")?[^>]*>([\s\S]*?)<\/AbstractText>/gi),
    );
    const abstractText = abstractMatches
      .map((match) => {
        const label = match[1] ? `${match[1]}: ` : "";
        return `${label}${stripXmlTags(match[2])}`;
      })
      .filter((part) => part.trim().length > 0)
      .join(" ");

    const metaParts = [journal, year].filter(Boolean).join(", ");
    const fullTitle = metaParts ? `${articleTitle} (${metaParts})` : articleTitle;
    const excerpt = truncateExcerpt(
      abstractText || articleTitle,
      MAX_PUBMED_ABSTRACT_CHARS,
    );

    articles.push({
      sourceKind: "pubmed",
      title: fullTitle,
      url: buildPubMedUrl(pmid),
      domain: "ncbi.nlm.nih.gov",
      isSpecificInteractionPage: false,
      excerpt,
    });
  }

  return articles;
}

function buildPubMedTermClause(terms: readonly string[]): string {
  const cleaned = Array.from(
    new Set(
      terms
        .map((t) => t.replace(/["()]/g, " ").replace(/\s+/g, " ").trim())
        .filter((t) => t.length >= 2),
    ),
  ).slice(0, 3);

  if (cleaned.length === 1) {
    return `"${cleaned[0]}"[Title/Abstract]`;
  }
  return `(${cleaned.map((t) => `"${t}"[Title/Abstract]`).join(" OR ")})`;
}

export async function fetchPubMedInteractionEvidence(
  pair: CanonicalInteractionPair,
  options?: {
    env?: Record<string, string | undefined>;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  },
): Promise<ClinicalEvidenceItem[]> {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? PUBMED_TIMEOUT_MS;
  const apiKey = options?.env?.NCBI_API_KEY?.trim() ?? process.env.NCBI_API_KEY?.trim();

  const clauseA = buildPubMedTermClause([
    pair.drugAUsan,
    pair.drugADisplay,
    ...pair.drugASearchTerms,
  ]);
  const clauseB = buildPubMedTermClause([
    pair.drugBUsan,
    pair.drugBDisplay,
    ...pair.drugBSearchTerms,
  ]);

  const term = `${clauseA} AND ${clauseB} AND ("drug interactions"[MeSH Terms] OR interaction[Title/Abstract] OR interactions[Title/Abstract])`;

  try {
    const searchParams = new URLSearchParams({
      db: "pubmed",
      term,
      retmax: String(MAX_PUBMED_ARTICLES),
      retmode: "json",
      sort: "relevance",
      ...(apiKey ? { api_key: apiKey } : {}),
    });

    const esearchRes = await fetchImpl(
      `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?${searchParams.toString()}`,
      { signal: AbortSignal.timeout(timeoutMs) },
    );

    if (!esearchRes.ok) {
      return [];
    }

    const esearchJson = (await esearchRes.json()) as {
      esearchresult?: { idlist?: unknown[] };
    };
    const pmids = (esearchJson.esearchresult?.idlist ?? [])
      .filter((id): id is string => typeof id === "string" && /^\d+$/.test(id.trim()))
      .map((id) => id.trim())
      .slice(0, MAX_PUBMED_ARTICLES);

    if (pmids.length === 0) {
      return [];
    }

    // Ambil abstrak lengkap lewat efetch XML terlebih dahulu
    try {
      const efetchParams = new URLSearchParams({
        db: "pubmed",
        id: pmids.join(","),
        retmode: "xml",
        ...(apiKey ? { api_key: apiKey } : {}),
      });
      const efetchRes = await fetchImpl(
        `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?${efetchParams.toString()}`,
        { signal: AbortSignal.timeout(timeoutMs) },
      );

      if (efetchRes.ok) {
        const xml = await efetchRes.text();
        const parsed = parsePubMedEfetchXml(xml);
        if (parsed.length > 0) {
          return parsed;
        }
      }
    } catch {
      // Fallback ke esummary JSON bila efetch gagal
    }

    // Fallback metadata via esummary JSON
    const esummaryParams = new URLSearchParams({
      db: "pubmed",
      id: pmids.join(","),
      retmode: "json",
      ...(apiKey ? { api_key: apiKey } : {}),
    });
    const esummaryRes = await fetchImpl(
      `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?${esummaryParams.toString()}`,
      { signal: AbortSignal.timeout(timeoutMs) },
    );
    if (!esummaryRes.ok) {
      return [];
    }

    const summaryJson = (await esummaryRes.json()) as {
      result?: Record<
        string,
        {
          title?: string;
          pubdate?: string;
          fulljournalname?: string;
          source?: string;
        }
      >;
    };

    const items: ClinicalEvidenceItem[] = [];
    for (const pmid of pmids) {
      const entry = summaryJson.result?.[pmid];
      if (!entry) continue;
      const title = normalizeWhitespace(entry.title ?? "") || `PubMed PMID ${pmid}`;
      const journal = normalizeWhitespace(
        entry.fulljournalname ?? entry.source ?? "",
      );
      const year = entry.pubdate?.match(/\b(19|20)\d{2}\b/)?.[0] ?? null;
      const meta = [journal, year].filter(Boolean).join(", ");
      const fullTitle = meta ? `${title} (${meta})` : title;
      items.push({
        sourceKind: "pubmed",
        title: fullTitle,
        url: buildPubMedUrl(pmid),
        domain: "ncbi.nlm.nih.gov",
        isSpecificInteractionPage: false,
        excerpt: fullTitle,
      });
    }

    return items;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(
      `[interaction-lazy-cache] Pass 2 PubMed gagal untuk ${pair.pairKey}: ${message}`,
    );
    return [];
  }
}

export function deriveSecondaryPrimarySourceLabel(
  evidence: readonly ClinicalEvidenceItem[],
): string {
  const hasOpenFda = evidence.some((item) => item.sourceKind === "openfda");
  const hasPubMed = evidence.some((item) => item.sourceKind === "pubmed");

  if (hasOpenFda && hasPubMed) return "US FDA & PubMed";
  if (hasOpenFda) return "US FDA / DailyMed";
  if (hasPubMed) return "NCBI PubMed";
  return "Referensi Klinis";
}

export function evidenceItemsToReferenceLinks(
  evidence: readonly ClinicalEvidenceItem[],
): InteractionReferenceLink[] {
  const seen = new Set<string>();
  const links: InteractionReferenceLink[] = [];

  for (const item of evidence) {
    const parsed = parseSafeHttpUrl(item.url);
    if (!parsed) continue;
    const canonical = parsed.toString();
    const key = canonical.replace(/\/+$/, "").toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    links.push({
      title: item.title,
      url: canonical,
      resolvedUrl: canonical,
      domain: item.domain,
      isSpecificInteractionPage: item.isSpecificInteractionPage,
      verifiedFromGrounding: true,
    });
  }

  return links;
}

// ============================================================================
// Prompts & Sintesis Teks Biasa Gemini (Tanpa Tool googleSearch — Free Tier OK)
// ============================================================================

function buildSystemPrompt(): string {
  return [
    "Anda adalah apoteker klinis senior yang menyusun analisis interaksi obat untuk sistem pendukung keputusan klinis (CDSS) profesional berbahasa Indonesia.",
    "ATURAN KETAT KESELAMATAN KLINIS & ANTI-HALUSINASI:",
    "1. Gunakan HANYA bukti klinis yang disertakan pada konteks prompt. Dilarang mengarang keparahan, angka dosis, atau mekanisme di luar bukti yang diberikan.",
    "2. Evaluasi HANYA interaksi OBAT-OBAT (drug-drug interaction) antara DUA zat aktif yang diminta. ABAIKAN sepenuhnya peringatan interaksi obat-penyakit (drug-disease interactions, seperti kontraindikasi gagal ginjal, obstruksi gastrointestinal, atau kehamilan) maupun interaksi dengan obat ketiga di luar pasangan yang diminta. Jika bukti tidak memuat interaksi langsung antar kedua zat aktif tersebut, WAJIB kembalikan `severity: 'unknown'`.",
    "3. Klasifikasi `severity` WAJIB memakai skala standar: `major`, `moderate`, `minor`, `none` (jika bukti menyatakan tidak ada interaksi bermakna atau tidak ada interaksi pada label resmi), atau `unknown` (jika bukti tidak cukup untuk menentukan keparahan interaksi obat-obat).",
    "4. Tulis `summary_id`, `mechanism_id`, `clinical_effect_id`, dan `management_id` dalam Bahasa Indonesia klinis baku untuk apoteker — berupa sintesis orisinal yang padat, objektif, dan dapat langsung dipakai dalam praktik klinis (BUKAN salin-tempel bahasa Inggris dan BUKAN imbauan awam seperti 'konsultasikan ke dokter').",
    "5. Sertakan `monitoring_parameters` sebagai array string parameter lab/klinis konkret yang relevan (atau [] jika severity `none`).",
    "6. DILARANG menyertakan URL apa pun di dalam JSON output. Kembalikan HANYA objek JSON murni yang valid tanpa penjelasan pembuka/penutup di luar JSON.",
  ].join("\n");
}

function formatDrugQueryName(usan: string, searchTerms: string[]): string {
  const extras = searchTerms.filter(
    (term) => term.toLowerCase() !== usan.toLowerCase(),
  );
  if (extras.length === 0) return usan;
  return `${usan} (sinonim: ${extras.join(", ")})`;
}

function formatEvidenceContext(evidence: readonly ClinicalEvidenceItem[]): string {
  return evidence
    .map(
      (item, index) =>
        `[BUKTI ${index + 1} — ${item.sourceKind === "drugs_com" ? "Drugs.com" : item.sourceKind === "openfda" ? "US FDA / DailyMed" : "NCBI PubMed"}]\nJudul: ${item.title}\nCuplikan Bukti: ${item.excerpt}`,
    )
    .join("\n\n");
}

export function buildDrugsComSynthesisPrompt(
  pair: CanonicalInteractionPair,
  evidence: readonly ClinicalEvidenceItem[],
): string {
  const drugALabel = formatDrugQueryName(pair.drugAUsan, pair.drugASearchTerms);
  const drugBLabel = formatDrugQueryName(pair.drugBUsan, pair.drugBSearchTerms);

  return [
    `Analisis interaksi obat antara "${drugALabel}" dan "${drugBLabel}" berdasarkan potongan bukti resmi Drugs.com berikut:`,
    "",
    formatEvidenceContext(evidence),
    "",
    "Gunakan klasifikasi keparahan yang persis sesuai Drugs.com (Major -> 'major', Moderate -> 'moderate', Minor -> 'minor', No interactions found -> 'none').",
    "Fokus HANYA pada interaksi obat-obat antara kedua zat aktif di atas; ABAIKAN interaksi obat-penyakit (drug-disease) atau interaksi dengan obat ketiga. Jika bukti tidak secara jelas membahas interaksi antara kedua zat aktif tersebut, kembalikan severity 'unknown'.",
    "Kembalikan HANYA JSON valid dengan struktur persis berikut:",
    "{",
    '  "severity": "major" | "moderate" | "minor" | "none" | "unknown",',
    '  "summary_id": "Ringkasan klinis interaksi dalam 1-2 kalimat Bahasa Indonesia profesional untuk apoteker.",',
    '  "mechanism_id": "Mekanisme farmakokinetik/farmakodinamik ringkas dalam Bahasa Indonesia (atau null bila none).",',
    '  "clinical_effect_id": "Dampak klinis pada pasien dalam Bahasa Indonesia (atau null bila none).",',
    '  "management_id": "Rekomendasi tata laksana apoteker praktis (penyesuaian dosis, jeda pemberian, alternatif terapi, atau kontraindikasi) dalam Bahasa Indonesia.",',
    '  "monitoring_parameters": ["Parameter lab atau tanda klinis yang dipantau"]',
    "}",
  ].join("\n");
}

export function buildSecondaryClinicalSynthesisPrompt(
  pair: CanonicalInteractionPair,
  evidence: readonly ClinicalEvidenceItem[],
): string {
  const drugALabel = formatDrugQueryName(pair.drugAUsan, pair.drugASearchTerms);
  const drugBLabel = formatDrugQueryName(pair.drugBUsan, pair.drugBSearchTerms);

  return [
    `Analisis interaksi obat antara "${drugALabel}" dan "${drugBLabel}" berdasarkan potongan bukti klinis resmi US FDA (DailyMed) dan/atau NCBI PubMed berikut:`,
    "",
    formatEvidenceContext(evidence),
    "",
    "Evaluasi baik interaksi langsung nama zat aktif maupun interaksi tingkat kelas farmakologi antar kedua obat tersebut yang tercantum dalam bukti. ABAIKAN interaksi obat-penyakit (drug-disease) atau interaksi dengan obat ketiga di luar pasangan ini. Petakan tingkat keparahan secara konservatif ke skala standar: 'major', 'moderate', 'minor', 'none', atau 'unknown'.",
    "Kembalikan HANYA JSON valid dengan struktur persis berikut:",
    "{",
    '  "severity": "major" | "moderate" | "minor" | "none" | "unknown",',
    '  "summary_id": "Ringkasan klinis interaksi dalam 1-2 kalimat Bahasa Indonesia profesional untuk apoteker.",',
    '  "mechanism_id": "Mekanisme farmakokinetik/farmakodinamik ringkas dalam Bahasa Indonesia (atau null bila none).",',
    '  "clinical_effect_id": "Dampak klinis pada pasien dalam Bahasa Indonesia (atau null bila none).",',
    '  "management_id": "Rekomendasi tata laksana apoteker praktis dalam Bahasa Indonesia.",',
    '  "monitoring_parameters": ["Parameter lab atau tanda klinis yang dipantau"]',
    "}",
  ].join("\n");
}

/**
 * Menjalankan generasi teks/JSON biasa pada Gemini (TANPA tool `googleSearch`)
 * agar 100% kompatibel dengan Gemini Free Tier & BYOK Akun Free.
 */
export async function synthesizeInteractionWithGemini(
  input: InteractionSynthesisInput,
): Promise<string> {
  const googleProvider = createGeminiGoogleProvider(input.apiKey);

  return runGeminiProfileWithFallback(
    "reasoning",
    async ({ modelId, thinkingConfig }) => {
      const result = await generateText({
        model: googleProvider(modelId),
        temperature: 0,
        maxRetries: 0,
        abortSignal: AbortSignal.timeout(SYNTHESIS_ATTEMPT_TIMEOUT_MS),
        providerOptions: thinkingConfig
          ? { google: { thinkingConfig } }
          : undefined,
        system: input.system,
        prompt: input.prompt,
      });

      return result.text;
    },
    { logTag: `interaction-synthesis-pass-${input.pass}` },
  );
}

function buildUnverifiedResult(
  pair: CanonicalInteractionPair,
  reason: string,
): GroundedInteractionResult {
  return {
    pairKey: pair.pairKey,
    drugANorm: pair.drugANorm,
    drugBNorm: pair.drugBNorm,
    drugADisplay: pair.drugADisplay,
    drugBDisplay: pair.drugBDisplay,
    severity: "unknown",
    verificationStatus: "unverified",
    fromCache: false,
    summaryId:
      "Interaksi pasangan obat ini belum dapat diverifikasi dari referensi klinis daring saat ini. Lakukan pemeriksaan manual pada Drugs.com, BNF, atau literatur resmi sebelum keputusan klinis.",
    mechanismId: null,
    clinicalEffectId: null,
    managementId:
      "Verifikasi manual interaksi obat dan pantau kondisi klinis pasien secara cermat.",
    monitoringParameters: [],
    referenceLinks: [],
    primarySource: null,
    sourceTier: null,
    verifiedAt: null,
    unverifiedReason: reason,
  };
}

export function mapCachedRowToResult(
  row: CachedDrugInteractionRow,
): GroundedInteractionResult {
  return {
    pairKey: `${row.drug_a_norm}::${row.drug_b_norm}`,
    drugANorm: row.drug_a_norm,
    drugBNorm: row.drug_b_norm,
    drugADisplay: row.drug_a_display,
    drugBDisplay: row.drug_b_display,
    severity: row.severity,
    verificationStatus: "verified",
    fromCache: true,
    summaryId: row.summary_id,
    mechanismId: row.mechanism_id,
    clinicalEffectId: row.clinical_effect_id,
    managementId: row.management_id,
    monitoringParameters: Array.isArray(row.monitoring_parameters)
      ? row.monitoring_parameters
      : [],
    referenceLinks: Array.isArray(row.reference_links)
      ? row.reference_links
      : [],
    primarySource: row.primary_source,
    sourceTier: row.source_tier,
    verifiedAt: row.verified_at,
  };
}

// ============================================================================
// Orkestrator 2-Tahap: Pass 1 Tavily (Drugs.com) -> Pass 2 openFDA + PubMed
// ============================================================================

/**
 * Menjalankan arsitektur 2-Tahap untuk 1 pasangan cache miss (kompatibel Free Tier BYOK):
 * - Pass 1 (Tavily `Drugs.com-First`, ketat 1 kredit): bila ditemukan bukti `drugs.com`
 *   yang relevan -> sintesis via Gemini teks biasa (tanpa `googleSearch`), simpan ke cache
 *   (`source_tier = 'drugs_com'`), lalu SELESAI (0 panggilan ke openFDA/PubMed).
 * - Pass 2 (Fallback Gratis `openFDA` + `NCBI PubMed` paralel): dijalankan otomatis bila
 *   `TAVILY_API_KEY` kosong, Tavily error/kuota habis, atau 0 hasil relevan `drugs.com`.
 *   Bila minimal 1 bukti valid terkumpul -> sintesis via Gemini teks biasa, simpan ke cache
 *   (`source_tier = 'secondary_clinical'`).
 * - Anti-Cache saat gagal: bila kedua pass gagal/0 bukti atau sintesis Gemini gagal ->
 *   DILARANG menyimpan ke cache, kembalikan `unverified`.
 */
export function selectFocusedSecondaryEvidence(
  openFdaEvidence: readonly ClinicalEvidenceItem[],
  pubMedEvidence: readonly ClinicalEvidenceItem[],
  maxLinks: number = MAX_SECONDARY_REFERENCE_LINKS,
): ClinicalEvidenceItem[] {
  const sortedOpenFda = [...openFdaEvidence].sort((a, b) => {
    const aDirect = a.mentionsPartnerDirectly ? 0 : 1;
    const bDirect = b.mentionsPartnerDirectly ? 0 : 1;
    return aDirect - bDirect;
  });

  const selected: ClinicalEvidenceItem[] = [];

  // Prioritaskan label DailyMed yang menyebut obat pasangan langsung (maks. 2)
  const openFdaCap = pubMedEvidence.length > 0 ? Math.min(2, maxLinks - 1) : maxLinks;
  for (const item of sortedOpenFda.slice(0, Math.max(1, openFdaCap))) {
    if (selected.length < maxLinks) {
      selected.push(item);
    }
  }

  // Lengkapi dengan artikel PubMed paling relevan (maks. 2, total keseluruhan maks. maxLinks)
  for (const item of pubMedEvidence.slice(0, 2)) {
    if (selected.length < maxLinks) {
      selected.push(item);
    }
  }

  return selected;
}

export async function resolveInteractionPairWithGrounding(
  pair: CanonicalInteractionPair,
  apiKey: string,
  deps: InteractionLazyCacheDeps,
): Promise<GroundedInteractionResult> {
  const system = buildSystemPrompt();

  // --- PASS 1: TAVILY SEARCH (DRUGS.COM-FIRST, MAKS 1 KREDIT) ---
  let pass1Evidence: ClinicalEvidenceItem[] = [];
  let pass1SpecificUnknownCandidate: {
    parsed: ParsedInteractionGroundingPayload;
    links: InteractionReferenceLink[];
  } | null = null;

  try {
    const tavilyOutcome = await deps.searchTavilyDrugsCom(pair);
    if (tavilyOutcome.status === "ok" && tavilyOutcome.results.length > 0) {
      pass1Evidence = filterAndRankTavilyDrugsComEvidence(
        tavilyOutcome.results,
        pair,
      );
    }
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(
      `[interaction-lazy-cache] Pass 1 Tavily gagal tak terduga untuk ${pair.pairKey}: ${message}; otomatis lanjut ke Pass 2.`,
    );
    pass1Evidence = [];
  }

  if (pass1Evidence.length > 0) {
    const pass1Links = evidenceItemsToReferenceLinks(pass1Evidence);
    if (pass1Links.length > 0) {
      let pass1RawText: string | null = null;
      try {
        pass1RawText = await deps.synthesizeInteractionJson({
          pass: 1,
          pair,
          apiKey,
          system,
          prompt: buildDrugsComSynthesisPrompt(pair, pass1Evidence),
        });
      } catch (error: unknown) {
        if (isGeminiProviderAuthError(error)) {
          throw error;
        }
        const message = error instanceof Error ? error.message : String(error);
        console.warn(
          `[interaction-lazy-cache] Sintesis Gemini Pass 1 gagal untuk ${pair.pairKey}: ${message}; otomatis lanjut ke Pass 2.`,
        );
        pass1RawText = null;
      }

      const parsed = pass1RawText
        ? parseInteractionGroundingJson(pass1RawText)
        : null;

      // Pass 1 dianggap lolos bila menghasilkan klasifikasi tegas (major/moderate/minor/none).
      // Bila hasil Pass 1 masih "unknown" (Bukti Terbatas) atau gagal parse/timeout,
      // otomatis lanjut ke Pass 2 dalam request yang sama tanpa perlu klik "Coba Verifikasi Ulang".
      if (parsed && parsed.severity !== "unknown") {
        const verifiedAt = new Date(deps.now()).toISOString();
        const payload: UpsertDrugInteractionPayload = {
          drug_a_norm: pair.drugANorm,
          drug_b_norm: pair.drugBNorm,
          drug_a_display: pair.drugADisplay,
          drug_b_display: pair.drugBDisplay,
          severity: parsed.severity,
          summary_id: parsed.summary_id,
          mechanism_id: parsed.mechanism_id,
          clinical_effect_id: parsed.clinical_effect_id,
          management_id: parsed.management_id,
          monitoring_parameters: parsed.monitoring_parameters,
          reference_links: pass1Links,
          primary_source: "Drugs.com",
          source_tier: "drugs_com",
          verified_at: verifiedAt,
        };

        const saved = await deps.upsertCachedInteraction(payload);
        return {
          ...mapCachedRowToResult(saved),
          fromCache: false,
        };
      }

      if (
        parsed &&
        parsed.severity === "unknown" &&
        pass1Links.some((link) => link.isSpecificInteractionPage)
      ) {
        pass1SpecificUnknownCandidate = { parsed, links: pass1Links };
      }
    }
  }

  // --- PASS 2: FALLBACK OTOMATIS PARALEL OPENFDA + NCBI PUBMED (0 KREDIT) ---
  const [openFdaSettled, pubMedSettled] = await Promise.allSettled([
    deps.fetchOpenFdaEvidence(pair),
    deps.fetchPubMedEvidence(pair),
  ]);

  const openFdaEvidence =
    openFdaSettled.status === "fulfilled" ? openFdaSettled.value : [];
  const pubMedEvidence =
    pubMedSettled.status === "fulfilled" ? pubMedSettled.value : [];

  if (openFdaSettled.status === "rejected") {
    const msg =
      openFdaSettled.reason instanceof Error
        ? openFdaSettled.reason.message
        : String(openFdaSettled.reason);
    console.warn(
      `[interaction-lazy-cache] Pass 2 openFDA gagal untuk ${pair.pairKey}: ${msg}`,
    );
  }
  if (pubMedSettled.status === "rejected") {
    const msg =
      pubMedSettled.reason instanceof Error
        ? pubMedSettled.reason.message
        : String(pubMedSettled.reason);
    console.warn(
      `[interaction-lazy-cache] Pass 2 PubMed gagal untuk ${pair.pairKey}: ${msg}`,
    );
  }

  const pass2AllEvidence: ClinicalEvidenceItem[] = [
    ...openFdaEvidence,
    ...pubMedEvidence,
  ];
  const pass2FocusedEvidence = selectFocusedSecondaryEvidence(
    openFdaEvidence,
    pubMedEvidence,
  );
  const pass2Links = evidenceItemsToReferenceLinks(pass2FocusedEvidence);

  if (pass2AllEvidence.length > 0 && pass2Links.length > 0) {
    let pass2RawText: string | null = null;
    try {
      pass2RawText = await deps.synthesizeInteractionJson({
        pass: 2,
        pair,
        apiKey,
        system,
        prompt: buildSecondaryClinicalSynthesisPrompt(pair, pass2AllEvidence),
      });
    } catch (error: unknown) {
      if (isGeminiProviderAuthError(error)) {
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      console.warn(
        `[interaction-lazy-cache] Sintesis Gemini Pass 2 gagal untuk ${pair.pairKey}: ${message}`,
      );
      pass2RawText = null;
    }

    const pass2Parsed = pass2RawText
      ? parseInteractionGroundingJson(pass2RawText)
      : null;

    if (pass2Parsed) {
      const verifiedAt = new Date(deps.now()).toISOString();
      const payload: UpsertDrugInteractionPayload = {
        drug_a_norm: pair.drugANorm,
        drug_b_norm: pair.drugBNorm,
        drug_a_display: pair.drugADisplay,
        drug_b_display: pair.drugBDisplay,
        severity: pass2Parsed.severity,
        summary_id: pass2Parsed.summary_id,
        mechanism_id: pass2Parsed.mechanism_id,
        clinical_effect_id: pass2Parsed.clinical_effect_id,
        management_id: pass2Parsed.management_id,
        monitoring_parameters: pass2Parsed.monitoring_parameters,
        reference_links: pass2Links,
        primary_source: deriveSecondaryPrimarySourceLabel(pass2FocusedEvidence),
        source_tier: "secondary_clinical",
        verified_at: verifiedAt,
      };

      const saved = await deps.upsertCachedInteraction(payload);
      return {
        ...mapCachedRowToResult(saved),
        fromCache: false,
      };
    }
  }

  // Jika Pass 2 kosong/gagal tetapi Pass 1 memiliki halaman interaksi spesifik Drugs.com
  if (pass1SpecificUnknownCandidate) {
    const verifiedAt = new Date(deps.now()).toISOString();
    const payload: UpsertDrugInteractionPayload = {
      drug_a_norm: pair.drugANorm,
      drug_b_norm: pair.drugBNorm,
      drug_a_display: pair.drugADisplay,
      drug_b_display: pair.drugBDisplay,
      severity: pass1SpecificUnknownCandidate.parsed.severity,
      summary_id: pass1SpecificUnknownCandidate.parsed.summary_id,
      mechanism_id: pass1SpecificUnknownCandidate.parsed.mechanism_id,
      clinical_effect_id: pass1SpecificUnknownCandidate.parsed.clinical_effect_id,
      management_id: pass1SpecificUnknownCandidate.parsed.management_id,
      monitoring_parameters:
        pass1SpecificUnknownCandidate.parsed.monitoring_parameters,
      reference_links: pass1SpecificUnknownCandidate.links,
      primary_source: "Drugs.com",
      source_tier: "drugs_com",
      verified_at: verifiedAt,
    };
    const saved = await deps.upsertCachedInteraction(payload);
    return {
      ...mapCachedRowToResult(saved),
      fromCache: false,
    };
  }

  return buildUnverifiedResult(pair, "NO_VERIFIED_CLINICAL_SOURCE");
}

/**
 * Menjalankan resolusi untuk daftar pasangan cache miss dengan batas
 * konkurensi aman (default maksimal 2 pasangan paralel untuk melindungi RPM BYOK).
 */
export async function resolveMissingPairsWithConcurrency(
  pairs: readonly CanonicalInteractionPair[],
  apiKey: string,
  deps: InteractionLazyCacheDeps,
  maxConcurrency: number = MAX_GROUNDING_CONCURRENCY,
): Promise<GroundedInteractionResult[]> {
  if (pairs.length === 0) return [];

  const limit = Math.max(1, Math.min(maxConcurrency, pairs.length));
  const results = new Array<GroundedInteractionResult>(pairs.length);
  let nextIndex = 0;
  let fatalAuthError: unknown = null;

  const workers = Array.from({ length: limit }, async () => {
    while (true) {
      if (fatalAuthError !== null) return;
      const current = nextIndex;
      nextIndex += 1;
      if (current >= pairs.length) return;

      try {
        results[current] = await resolveInteractionPairWithGrounding(
          pairs[current],
          apiKey,
          deps,
        );
      } catch (error: unknown) {
        if (isGeminiProviderAuthError(error)) {
          fatalAuthError = error;
          return;
        }
        const message = error instanceof Error ? error.message : String(error);
        console.warn(
          `[interaction-lazy-cache] Kesalahan tak terduga untuk ${pairs[current].pairKey}: ${message}`,
        );
        results[current] = buildUnverifiedResult(
          pairs[current],
          "GROUNDING_UNEXPECTED_ERROR",
        );
      }
    }
  });

  await Promise.all(workers);

  if (fatalAuthError !== null) {
    throw fatalAuthError;
  }

  return results;
}

const INTERACTION_SELECT_COLUMNS =
  "id, drug_a_norm, drug_b_norm, drug_a_display, drug_b_display, severity, summary_id, mechanism_id, clinical_effect_id, management_id, monitoring_parameters, reference_links, primary_source, source_tier, verified_at, updated_at";

export function normalizeCachedInteractionRow(
  raw: Record<string, unknown>,
): CachedDrugInteractionRow {
  const severityRaw =
    typeof raw.severity === "string" ? raw.severity.toLowerCase() : "unknown";
  const severity: InteractionSeverity = (
    INTERACTION_SEVERITIES as readonly string[]
  ).includes(severityRaw)
    ? (severityRaw as InteractionSeverity)
    : "unknown";

  const sourceTier: InteractionSourceTier =
    raw.source_tier === "drugs_com" ? "drugs_com" : "secondary_clinical";

  const monitoringParameters = Array.isArray(raw.monitoring_parameters)
    ? raw.monitoring_parameters.filter(
        (item): item is string =>
          typeof item === "string" && item.trim().length > 0,
      )
    : [];

  const referenceLinks = Array.isArray(raw.reference_links)
    ? (raw.reference_links.filter(
        (item): item is InteractionReferenceLink =>
          Boolean(
            item &&
              typeof item === "object" &&
              typeof (item as InteractionReferenceLink).url === "string" &&
              typeof (item as InteractionReferenceLink).domain === "string" &&
              (item as InteractionReferenceLink).verifiedFromGrounding === true,
          ),
      ) as InteractionReferenceLink[])
    : [];

  return {
    id: Number(raw.id),
    drug_a_norm: String(raw.drug_a_norm),
    drug_b_norm: String(raw.drug_b_norm),
    drug_a_display: String(raw.drug_a_display),
    drug_b_display: String(raw.drug_b_display),
    severity,
    summary_id: typeof raw.summary_id === "string" ? raw.summary_id : null,
    mechanism_id:
      typeof raw.mechanism_id === "string" ? raw.mechanism_id : null,
    clinical_effect_id:
      typeof raw.clinical_effect_id === "string"
        ? raw.clinical_effect_id
        : null,
    management_id:
      typeof raw.management_id === "string" ? raw.management_id : null,
    monitoring_parameters: monitoringParameters,
    reference_links: referenceLinks,
    primary_source:
      typeof raw.primary_source === "string" && raw.primary_source.trim()
        ? raw.primary_source.trim()
        : "Referensi Klinis",
    source_tier: sourceTier,
    verified_at:
      typeof raw.verified_at === "string"
        ? raw.verified_at
        : new Date().toISOString(),
    updated_at:
      typeof raw.updated_at === "string"
        ? raw.updated_at
        : new Date().toISOString(),
  };
}

export function createDefaultInteractionLazyCacheDeps(
  supabaseAdmin: SupabaseClient,
): InteractionLazyCacheDeps {
  return {
    searchTavilyDrugsCom: (pair) => searchTavilyDrugsCom(pair),
    fetchOpenFdaEvidence: (pair) => fetchOpenFdaInteractionEvidence(pair),
    fetchPubMedEvidence: (pair) => fetchPubMedInteractionEvidence(pair),
    synthesizeInteractionJson: (input) => synthesizeInteractionWithGemini(input),
    async upsertCachedInteraction(payload: UpsertDrugInteractionPayload) {
      const { data, error } = await supabaseAdmin
        .from("drug_interactions")
        .upsert(payload, { onConflict: "drug_a_norm,drug_b_norm" })
        .select(INTERACTION_SELECT_COLUMNS)
        .single();

      if (error) {
        throw new Error(
          `Gagal menyimpan cache drug_interactions (${payload.drug_a_norm} + ${payload.drug_b_norm}): ${error.message}`,
        );
      }

      return normalizeCachedInteractionRow(
        data as unknown as Record<string, unknown>,
      );
    },
    now: () => Date.now(),
  };
}
