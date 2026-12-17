import { generateText } from "ai";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import {
  createGeminiGoogleProvider,
  runGeminiProfileWithFallback,
} from "@/lib/ai/gemini-models";
import type { DailyFeatureQuotaSnapshot } from "@/lib/auth/features";
import {
  normalizeDrugIngredient,
  toPhoneticDrugKey,
} from "@/lib/clinical/drug-name-aliases";
import {
  compareRouteGroupPriority,
  getRouteLabelId,
  isSpecificRouteGroup,
  mapIndonesianDosageFormToRouteGroup,
  normalizeBaseIngredientName,
  normalizeRouteGroup,
  type RouteGroup,
} from "@/lib/clinical/route-taxonomy";
import {
  canonicalizeIngredientName,
  generateDeterministicSourceKey,
  normalizeWhitespace,
  slugify,
  type DrugProductSourceOrigin,
  type DrugProductSourceType,
} from "@/lib/drugs/normalize";
import {
  createDefaultDrugLazyCacheDeps,
  discoverGenericDrug,
  type ActiveIngredientRecord,
  type DrugProductRecord,
  type ProductIngredientLinkInput,
} from "@/lib/services/drug-lazy-cache";
import { searchDrugs } from "@/lib/services/drug-search";
import { getBrandDetailBySlug } from "@/lib/services/drug-detail";
import {
  isGeminiProviderAuthError,
  resolveTavilyApiKey,
} from "@/lib/services/interaction-lazy-cache";

export const BRAND_DISCOVERY_TAVILY_ENDPOINT = "https://api.tavily.com/search";
export const KFA_KEMENKES_DOMAIN = "satusehat.kemkes.go.id";
export const BPOM_FALLBACK_DOMAINS = [
  "cekbpom.pom.go.id",
  "pionas.pom.go.id",
  "pom.go.id",
  "kemkes.go.id",
  "mims.com",
  "k24klik.com",
  "halodoc.com",
  "alodokter.com",
] as const;

export const MAX_DISCOVERED_BRAND_VARIANTS = 4;
export const MAX_INGREDIENT_ENRICHMENT_CONCURRENCY = 2;

const TAVILY_TIMEOUT_MS = 8_000;
const EXTRACTION_TIMEOUT_MS = 9_000;
const ENRICHMENT_GEMINI_ATTEMPT_TIMEOUT_MS = 14_000;
const ENRICHMENT_TIME_BUDGET_MS = 45_000;
const MAX_TAVILY_SNIPPET_CHARS = 1_800;
const MAX_TAVILY_EVIDENCE_ITEMS = 5;

const TAVILY_QUOTA_OR_AUTH_STATUSES = new Set([401, 402, 429, 432]);

const DOMAIN_AUTHORITY_RANK: Readonly<Record<string, number>> = {
  "satusehat.kemkes.go.id": 0,
  "kemkes.go.id": 0,
  "cekbpom.pom.go.id": 0,
  "pionas.pom.go.id": 1,
  "pom.go.id": 1,
  "mims.com": 2,
  "k24klik.com": 3,
  "halodoc.com": 4,
  "alodokter.com": 5,
};

const BRAND_QUERY_GENERIC_STOPWORDS = new Set([
  "obat",
  "tablet",
  "kaplet",
  "kapsul",
  "sirup",
  "suspensi",
  "krim",
  "cream",
  "salep",
  "gel",
  "sampo",
  "shampoo",
  "injeksi",
  "infus",
  "tetes",
  "drop",
  "drops",
  "syrup",
  "mg",
  "mcg",
  "ml",
  "gr",
  "gram",
]);

const SPA_BOILERPLATE_ONLY_PATTERNS: readonly RegExp[] = [
  /^(?:kfa\s+browser|satusehat|farmasi|kemkes|kementerian\s+kesehatan)[\s\-–—|]*$/i,
  /\byou\s+need\s+to\s+enable\s+javascript\s+to\s+run\s+this\s+app\b/i,
  /\bplease\s+enable\s+javascript\b/i,
];

function sanitizeControlChars(raw: string): string {
  return normalizeWhitespace(raw.replace(/[\u0000-\u001f\u007f]+/g, " "));
}

export const brandDiscoveryInputSchema = z.object({
  query: z
    .string()
    .transform((val) => sanitizeControlChars(val))
    .pipe(
      z
        .string()
        .min(2, "Nama merek obat minimal 2 karakter.")
        .max(100, "Nama merek obat maksimal 100 karakter."),
    ),
});

export type BrandDiscoveryInput = z.infer<typeof brandDiscoveryInputSchema>;

export interface TavilyBrandEvidenceItem {
  title: string;
  url: string;
  content: string;
  score?: number;
}

export interface TavilyBrandSearchOutcome {
  status: "ok" | "skipped" | "empty" | "quota_exhausted" | "failed";
  results: TavilyBrandEvidenceItem[];
  httpStatus?: number;
}

export interface BrandCompositionExtractionInput {
  pass: 1 | 2;
  brandQuery: string;
  apiKey: string;
  system: string;
  prompt: string;
  deprioritizeModelIds?: readonly string[];
  onModelError?: (modelId: string, error: unknown) => void;
}

export interface BrandDiscoveryAiAccess {
  apiKey: string;
  quota: DailyFeatureQuotaSnapshot | null;
}

export interface UpsertDiscoveredBrandProductPayload {
  slug: string;
  source_key: string;
  source_type: DrugProductSourceType;
  source_origin: DrugProductSourceOrigin;
  source_url: string | null;
  kfa_code: string | null;
  nie_bpom: string | null;
  verified_at: string;
  brand_name: string;
  manufacturer: string | null;
  dosage_form: string | null;
  packaging: string | null;
  is_generic_branded: boolean;
}

export interface DiscoveredBrandIngredientItem {
  strength_value: number | null;
  strength_unit: string | null;
  ingredient: ActiveIngredientRecord;
}

export interface DiscoveredBrandProductVariant {
  product: DrugProductRecord;
  routeGroup: RouteGroup;
  routeLabelId: string;
  ingredients: DiscoveredBrandIngredientItem[];
}

export type BrandLazyDiscoveryNotFoundReason =
  | "TAVILY_UNAVAILABLE"
  | "NO_VERIFIED_EVIDENCE"
  | "COMPOSITION_NOT_FOUND"
  | "INGREDIENT_ENRICHMENT_EMPTY";

export type BrandLazyDiscoveryResult =
  | {
      status: "found";
      fromCache: boolean;
      aiAccessUsed: boolean;
      query: string;
      sourceOrigin: DrugProductSourceOrigin;
      sourceUrl: string | null;
      products: DiscoveredBrandProductVariant[];
      quota?: DailyFeatureQuotaSnapshot | null;
    }
  | {
      status: "not_found";
      fromCache: false;
      aiAccessUsed: boolean;
      query: string;
      sourceOrigin: null;
      sourceUrl: null;
      products: [];
      reason: BrandLazyDiscoveryNotFoundReason;
      quota?: DailyFeatureQuotaSnapshot | null;
    };

export interface BrandLazyDiscoveryDeps {
  findLocalBrands: (query: string) => Promise<DiscoveredBrandProductVariant[]>;
  resolveAiAccess: () => Promise<BrandDiscoveryAiAccess>;
  searchTavilyKfa: (brandQuery: string) => Promise<TavilyBrandSearchOutcome>;
  searchTavilyBpomFallback: (
    brandQuery: string,
  ) => Promise<TavilyBrandSearchOutcome>;
  extractCompositionJson: (
    input: BrandCompositionExtractionInput,
  ) => Promise<string>;
  findLocalIngredientByRoute: (
    baseNameNorm: string,
    routeGroup: RouteGroup,
  ) => Promise<ActiveIngredientRecord | null>;
  enrichIngredientForRoute: (params: {
    lookupName: string;
    usanName: string | null;
    baseNameNorm: string;
    routeGroup: RouteGroup;
    apiKey: string;
    deprioritizeModelIds?: readonly string[];
    scheduleBackground?: (task: () => Promise<void>) => void;
  }) => Promise<ActiveIngredientRecord | null>;
  upsertBrandProduct: (
    payload: UpsertDiscoveredBrandProductPayload,
  ) => Promise<DrugProductRecord>;
  upsertProductIngredients: (
    productId: string,
    links: ProductIngredientLinkInput[],
  ) => Promise<void>;
  now: () => number;
}

export interface DiscoverBrandOptions {
  scheduleBackground?: (task: () => Promise<void>) => void;
  /** Jika route sudah memanggil resolveAiAccess sebelumnya, injeksikan di sini agar tidak dipanggil ulang. */
  preResolvedAiAccess?: BrandDiscoveryAiAccess;
}

// ============================================================================
// Zod Schema Ekstraksi Komposisi (Ketat + .strip() Membuang URL Karangan LLM)
// ============================================================================

function nullableTrimmedString(maxLen: number) {
  return z
    .union([z.string(), z.null(), z.undefined()])
    .transform((value) => {
      if (typeof value !== "string") return null;
      const cleaned = sanitizeControlChars(value);
      return cleaned.length > 0 ? cleaned.slice(0, maxLen) : null;
    });
}

const extractedIngredientSchema = z
  .object({
    nameInn: z
      .string()
      .transform((val) => sanitizeControlChars(val))
      .pipe(z.string().min(2).max(120)),
    nameUsan: nullableTrimmedString(120),
    strength: nullableTrimmedString(60),
  })
  .strip();

const extractedBrandVariantSchema = z
  .object({
    productName: z
      .string()
      .transform((val) => sanitizeControlChars(val))
      .pipe(z.string().min(2).max(150)),
    manufacturer: nullableTrimmedString(150),
    dosageForm: z
      .string()
      .transform((val) => sanitizeControlChars(val))
      .pipe(z.string().min(2).max(80)),
    kfaCode: nullableTrimmedString(60),
    nieBpom: nullableTrimmedString(60),
    ingredients: z.array(extractedIngredientSchema).min(1).max(8),
    evidenceIndex: z
      .unknown()
      .optional()
      .transform((value) => {
        if (typeof value === "number" && Number.isInteger(value) && value >= 1) {
          return value;
        }
        return null;
      }),
  })
  .strip();

const brandExtractionLlmSchema = z
  .object({
    found: z.boolean(),
    variants: z
      .array(extractedBrandVariantSchema)
      .max(MAX_DISCOVERED_BRAND_VARIANTS)
      .optional()
      .default([]),
  })
  .strip();

export type ExtractedBrandVariant = z.infer<typeof extractedBrandVariantSchema>;
export type ParsedBrandExtractionPayload = z.infer<
  typeof brandExtractionLlmSchema
>;

// ============================================================================
// Utility Helpers (URL Safety, Strength Parsing, Anti-Hallucination Checks)
// ============================================================================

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

function stripHostPrefix(hostname: string): string {
  return hostname.toLowerCase().replace(/^(?:www|m|mobile)\./, "");
}

function matchAllowedDomain(
  hostname: string,
  allowedDomains: readonly string[],
): string | null {
  const host = stripHostPrefix(hostname);
  for (const domain of allowedDomains) {
    const cleanDomain = domain.toLowerCase();
    if (host === cleanDomain || host.endsWith(`.${cleanDomain}`)) {
      return cleanDomain;
    }
  }
  return null;
}

function truncateExcerpt(text: string, maxChars: number): string {
  const cleaned = normalizeWhitespace(text);
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

function isSpaShellOnlyContent(content: string): boolean {
  const cleaned = normalizeWhitespace(content);
  if (cleaned.length < 20) return true;
  return SPA_BOILERPLATE_ONLY_PATTERNS.some((pattern) => pattern.test(cleaned));
}

function stripMarkdownCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const fullFence = trimmed.match(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i);
  if (fullFence) {
    return fullFence[1].trim();
  }
  const inlineFence = trimmed.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/i);
  if (inlineFence) {
    return inlineFence[1].trim();
  }
  return trimmed;
}

export function parseBrandExtractionJson(
  rawText: string,
): ParsedBrandExtractionPayload | null {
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

  const validated = brandExtractionLlmSchema.safeParse(parsedJson);
  if (!validated.success) {
    return null;
  }

  return validated.data;
}

/**
 * Mengurai string kekuatan sediaan (mis. "200 mg", "2%", "125 mg/5 mL", "0,5 mg")
 * menjadi pasangan deterministik `{ strengthValue, strengthUnit }`.
 */
export function parseStrengthString(raw: string | null | undefined): {
  strengthValue: number | null;
  strengthUnit: string | null;
} {
  if (!raw) {
    return { strengthValue: null, strengthUnit: null };
  }
  const cleaned = sanitizeControlChars(raw);
  if (!cleaned) {
    return { strengthValue: null, strengthUnit: null };
  }

  const match = cleaned.match(/^(\d+(?:[.,]\d+)?)\s*(.*)$/);
  if (!match) {
    return { strengthValue: null, strengthUnit: cleaned.slice(0, 40) };
  }

  const numericValue = Number(match[1].replace(",", "."));
  const unit = normalizeWhitespace(match[2]).slice(0, 40);

  if (!Number.isFinite(numericValue) || numericValue <= 0) {
    return { strengthValue: null, strengthUnit: unit || null };
  }

  return {
    strengthValue: numericValue,
    strengthUnit: unit || null,
  };
}

function compactAlphaNum(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * Memverifikasi bahwa kode KFA / NIE BPOM yang diekstrak LLM benar-benar muncul
 * pada bukti teks Tavily (mencegah halusinasi nomor registrasi).
 */
function verifyCodePresentInEvidence(
  code: string | null | undefined,
  combinedEvidenceText: string,
): string | null {
  if (!code) return null;
  const cleaned = sanitizeControlChars(code);
  const compactCode = compactAlphaNum(cleaned);
  if (compactCode.length < 4) return null;

  const compactEvidence = compactAlphaNum(combinedEvidenceText);
  if (compactEvidence.includes(compactCode)) {
    return cleaned;
  }
  return null;
}

/**
 * Memverifikasi bahwa nama zat aktif yang diekstrak LLM memiliki bukti tekstual nyata
 * di potongan Tavily (mendukung ejaan Indonesia <-> Inggris lewat kunci fonetik).
 */
function verifyIngredientMentionedInEvidence(
  rawInn: string,
  rawUsan: string | null,
  combinedEvidenceText: string,
): boolean {
  const evidenceLower = combinedEvidenceText.toLowerCase();
  const evidencePhonetic = toPhoneticDrugKey(combinedEvidenceText);

  const normalizedInn = normalizeDrugIngredient(rawInn);
  const normalizedUsan = rawUsan ? normalizeDrugIngredient(rawUsan) : null;
  const canonical = canonicalizeIngredientName(
    normalizedInn?.displayName ?? rawInn,
  );

  const candidateTerms = new Set<string>();
  for (const term of [
    rawInn,
    rawUsan,
    normalizedInn?.norm,
    normalizedInn?.displayName,
    normalizedInn?.usanName,
    ...(normalizedInn?.searchTerms ?? []),
    normalizedUsan?.norm,
    normalizedUsan?.displayName,
    normalizedUsan?.usanName,
    canonical.innName,
    canonical.usanName,
    ...canonical.synonyms,
  ]) {
    if (typeof term === "string") {
      const cleaned = normalizeWhitespace(term).toLowerCase();
      if (cleaned.length >= 3) {
        candidateTerms.add(cleaned);
      }
    }
  }

  for (const term of candidateTerms) {
    if (evidenceLower.includes(term)) {
      return true;
    }
    const phoneticTerm = toPhoneticDrugKey(term);
    if (phoneticTerm.length >= 4 && evidencePhonetic.includes(phoneticTerm)) {
      return true;
    }
  }

  return false;
}

// ============================================================================
// Pass 1 (KFA Kemenkes) & Pass 2 (Fallback Regulasi/Katalog Farmasi Indonesia)
// ============================================================================

function sanitizeTavilyBrandQuery(brandQuery: string): string {
  return sanitizeControlChars(brandQuery).replace(/["\\]/g, " ").trim();
}

export function buildTavilyKfaQuery(brandQuery: string): string {
  const safe = sanitizeTavilyBrandQuery(brandQuery);
  return `"${safe}" kfa farmasi`;
}

export function buildTavilyBpomFallbackQuery(brandQuery: string): string {
  const safe = sanitizeTavilyBrandQuery(brandQuery);
  return `"${safe}" komposisi obat`;
}

async function executeTavilyBrandSearch(params: {
  query: string;
  includeDomains: readonly string[];
  logTag: string;
  options?: {
    env?: Record<string, string | undefined>;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  };
}): Promise<TavilyBrandSearchOutcome> {
  const apiKey = resolveTavilyApiKey(params.options?.env);
  if (!apiKey) {
    return { status: "skipped", results: [] };
  }

  const fetchImpl = params.options?.fetchImpl ?? fetch;
  const timeoutMs = params.options?.timeoutMs ?? TAVILY_TIMEOUT_MS;

  try {
    const response = await fetchImpl(BRAND_DISCOVERY_TAVILY_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        query: params.query,
        search_depth: "basic",
        include_domains: [...params.includeDomains],
        include_answer: false,
        max_results: 5,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (TAVILY_QUOTA_OR_AUTH_STATUSES.has(response.status)) {
      console.warn(
        `[${params.logTag}] Tavily mengembalikan HTTP ${response.status} (kuota/otentikasi tidak tersedia).`,
      );
      return {
        status: "quota_exhausted",
        results: [],
        httpStatus: response.status,
      };
    }

    if (!response.ok) {
      console.warn(
        `[${params.logTag}] Tavily gagal dengan HTTP ${response.status}.`,
      );
      return {
        status: "failed",
        results: [],
        httpStatus: response.status,
      };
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
    const results: TavilyBrandEvidenceItem[] = [];

    for (const item of rawResults) {
      if (!item || typeof item !== "object") continue;
      if (typeof item.url !== "string" || !item.url.trim()) continue;
      const content =
        typeof item.content === "string"
          ? normalizeWhitespace(item.content)
          : "";
      const title =
        typeof item.title === "string" && normalizeWhitespace(item.title)
          ? normalizeWhitespace(item.title)
          : "Katalog Obat";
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
    console.warn(`[${params.logTag}] Tavily tidak dapat dihubungi: ${message}`);
    return { status: "failed", results: [] };
  }
}

/**
 * Pass 1 — Prioritas Mutlak KFA Browser Kemenkes (`satusehat.kemkes.go.id`).
 * Terkunci TEPAT 1 panggilan `search_depth: "basic"` (1 kredit Tavily), tanpa retry.
 */
export async function searchTavilyKfaKemenkes(
  brandQuery: string,
  options?: {
    env?: Record<string, string | undefined>;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  },
): Promise<TavilyBrandSearchOutcome> {
  return executeTavilyBrandSearch({
    query: buildTavilyKfaQuery(brandQuery),
    includeDomains: [KFA_KEMENKES_DOMAIN],
    logTag: "brand-lazy-discovery:pass1-kfa",
    options,
  });
}

/**
 * Pass 2 — Fallback Bersyarat Anti-SPA Kosong ke domain regulasi/katalog farmasi Indonesia.
 * Terkunci MAKSIMAL 1 panggilan `search_depth: "basic"` (1 kredit Tavily), tanpa retry.
 */
export async function searchTavilyBpomFallback(
  brandQuery: string,
  options?: {
    env?: Record<string, string | undefined>;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  },
): Promise<TavilyBrandSearchOutcome> {
  return executeTavilyBrandSearch({
    query: buildTavilyBpomFallbackQuery(brandQuery),
    includeDomains: BPOM_FALLBACK_DOMAINS,
    logTag: "brand-lazy-discovery:pass2-fallback",
    options,
  });
}

export interface VerifiedBrandEvidence {
  title: string;
  url: string;
  domain: string;
  excerpt: string;
  score: number;
}

function evidenceMentionsBrandQuery(
  raw: TavilyBrandEvidenceItem,
  brandQuery: string,
): boolean {
  const normalizedQuery = sanitizeControlChars(brandQuery).toLowerCase();
  if (normalizedQuery.length < 2) return true;

  const combinedText = `${raw.title} ${raw.content} ${raw.url}`;
  const combinedLower = combinedText.toLowerCase();
  if (combinedLower.includes(normalizedQuery)) {
    return true;
  }

  const compactQuery = compactAlphaNum(normalizedQuery);
  if (
    compactQuery.length >= 3 &&
    compactAlphaNum(combinedText).includes(compactQuery)
  ) {
    return true;
  }

  const rawTokens = normalizedQuery
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 2 && !/^\d+$/.test(token));
  const brandTokens = rawTokens.filter(
    (token) => !BRAND_QUERY_GENERIC_STOPWORDS.has(token),
  );
  const primaryToken = brandTokens[0] ?? rawTokens[0];
  if (!primaryToken) return true;

  if (primaryToken.length >= 3 && combinedLower.includes(primaryToken)) {
    return true;
  }

  if (primaryToken.length >= 4) {
    const phoneticToken = toPhoneticDrugKey(primaryToken);
    if (
      phoneticToken.length >= 4 &&
      toPhoneticDrugKey(combinedText).includes(phoneticToken)
    ) {
      return true;
    }
  }

  return false;
}

export function filterTavilyBrandEvidence(
  results: readonly TavilyBrandEvidenceItem[],
  allowedDomains: readonly string[],
  brandQuery?: string,
): VerifiedBrandEvidence[] {
  const scored: Array<{ item: VerifiedBrandEvidence; priority: number }> = [];

  for (const raw of results) {
    const parsedUrl = parseSafeHttpUrl(raw.url);
    if (!parsedUrl) continue;

    const matchedDomain = matchAllowedDomain(parsedUrl.hostname, allowedDomains);
    if (!matchedDomain) continue;

    if (isSpaShellOnlyContent(raw.content)) continue;

    if (brandQuery && !evidenceMentionsBrandQuery(raw, brandQuery)) {
      continue;
    }

    const excerpt = truncateExcerpt(raw.content, MAX_TAVILY_SNIPPET_CHARS);
    if (!excerpt) continue;

    scored.push({
      item: {
        title: raw.title || matchedDomain,
        url: parsedUrl.toString(),
        domain: matchedDomain,
        excerpt,
        score: typeof raw.score === "number" ? raw.score : 0,
      },
      priority: DOMAIN_AUTHORITY_RANK[matchedDomain] ?? 10,
    });
  }

  scored.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    if (b.item.score !== a.item.score) return b.item.score - a.item.score;
    return a.item.url.localeCompare(b.item.url);
  });

  const seenUrls = new Set<string>();
  const deduped: VerifiedBrandEvidence[] = [];
  for (const entry of scored) {
    const key = entry.item.url.replace(/\/+$/, "").toLowerCase();
    if (seenUrls.has(key)) continue;
    seenUrls.add(key);
    deduped.push(entry.item);
    if (deduped.length >= MAX_TAVILY_EVIDENCE_ITEMS) break;
  }

  return deduped;
}

// ============================================================================
// Prompts & Ekstraksi Terstruktur Gemini Teks Biasa (TANPA Tool googleSearch)
// ============================================================================

function buildExtractionSystemPrompt(pass: 1 | 2): string {
  const passSpecificRule =
    pass === 2
      ? "5. BUKTI PASS 2 BERSIFAT IDENTITAS KOMPOSISI SAJA: Ekstrak HANYA nama produk, pabrik, bentuk sediaan, nomor NIE/KFA (jika tertulis), dan daftar zat aktif penyusun beserta kekuatannya. ABAIKAN seluruh teks klinis (indikasi, dosis, efek samping, kehamilan/menyusui) dari situs katalog/komersial tersebut."
      : "5. Prioritaskan data resmi KFA Kemenkes (kode KFA, bentuk sediaan, kekuatan, zat aktif, dan produsen bila tercantum eksplisit).";

  return [
    "Anda adalah apoteker ahli katalog obat Indonesia yang bertugas mengekstrak identitas produk merek obat dan komposisi zat aktif secara presisi ke format JSON.",
    "ATURAN ANTI-HALUSINASI MUTLAK:",
    "1. Gunakan HANYA bukti teks yang diberikan di dalam <EVIDENCE>. DILARANG menebak atau melengkapi zat aktif, pabrik, bentuk sediaan, kode KFA, maupun nomor NIE BPOM dari memori internal.",
    '2. Jika teks bukti tidak secara eksplisit membuktikan zat aktif (komposisi) dari merek obat yang dicari, WAJIB kembalikan tepat: {"found": false, "variants": []}.',
    `3. Pisahkan ke dalam beberapa item variants (maksimal ${MAX_DISCOVERED_BRAND_VARIANTS} varian utama) HANYA bila merek memiliki bentuk sediaan/rute berbeda (misalnya Tablet vs Krim vs Sampo) atau komposisi zat aktif berbeda (misalnya Panadol vs Panadol Extra). Jangan memecah varian hanya karena beda kekuatan dosis (mis. 5 mg, 15 mg, 20 mg) pada bentuk sediaan dan rute yang sama.`,
    "4. Normalisasikan `nameInn` ke nama generik INN standar internasional (mis. 'Paracetamol', 'Ketoconazole', 'Salbutamol', 'Chloramphenicol') dan isi `nameUsan` ke ejaan USAN bila berbeda (mis. 'Acetaminophen', 'Albuterol', atau sama dengan nameInn).",
    passSpecificRule,
    "6. DILARANG menyertakan URL apa pun di dalam JSON output. Kembalikan HANYA objek JSON murni yang valid tanpa teks pembuka atau penutup di luar JSON.",
  ].join("\n");
}

function buildExtractionUserPrompt(
  brandQuery: string,
  evidence: readonly VerifiedBrandEvidence[],
  pass: 1 | 2,
): string {
  const evidenceBlock = evidence
    .map(
      (item, index) =>
        `[BUKTI ${index + 1} — ${item.domain}]\nJudul: ${item.title}\nCuplikan: ${item.excerpt}`,
    )
    .join("\n\n");

  const sourceLabel =
    pass === 1
      ? "KFA Browser Kemenkes (satusehat.kemkes.go.id)"
      : "katalog regulasi/farmasi Indonesia";

  return [
    `Ekstrak identitas produk dan komposisi zat aktif untuk merek obat "${brandQuery}" berdasarkan bukti ${sourceLabel} berikut:`,
    "",
    "<EVIDENCE>",
    evidenceBlock,
    "</EVIDENCE>",
    "",
    "Kembalikan HANYA JSON valid dengan struktur persis berikut:",
    "{",
    '  "found": true | false,',
    '  "variants": [',
    "    {",
    '      "productName": "Nama produk lengkap beserta bentuk sediaan bila ada (mis. Nizoral Tablet, Nizoral Krim)",',
    '      "manufacturer": "Nama industri farmasi bila tertulis eksplisit, atau null",',
    '      "dosageForm": "Bentuk sediaan baku Bahasa Indonesia (mis. Tablet, Kaplet, Kapsul, Sirup, Suspensi, Krim, Salep, Sampo, Tetes Mata, Tetes Telinga, Injeksi, Inhaler)",',
    '      "kfaCode": "Kode KFA bila tertulis eksplisit di bukti, atau null",',
    '      "nieBpom": "Nomor izin edar BPOM bila tertulis eksplisit di bukti, atau null",',
    '      "evidenceIndex": 1,',
    '      "ingredients": [',
    "        {",
    '          "nameInn": "Nama zat aktif INN baku (mis. Ketoconazole)",',
    '          "nameUsan": "Nama zat aktif USAN baku (mis. Ketoconazole atau Acetaminophen), atau null",',
    '          "strength": "Kekuatan sediaan bila tertulis (mis. 200 mg, 2%, 125 mg/5 mL), atau null"',
    "        }",
    "      ]",
    "    }",
    "  ]",
    "}",
  ].join("\n");
}

/**
 * Menjalankan ekstraksi teks/JSON biasa di Gemini melalui `runGeminiProfileWithFallback("reasoning")`
 * TANPA tool `googleSearch` sehingga 100% kompatibel dengan Free Tier BYOK.
 */
export async function extractBrandCompositionWithGemini(
  input: BrandCompositionExtractionInput,
): Promise<string> {
  const googleProvider = createGeminiGoogleProvider(input.apiKey);

  return runGeminiProfileWithFallback(
    "reasoning",
    async ({ modelId, thinkingConfig }) => {
      const result = await generateText({
        model: googleProvider(modelId),
        temperature: 0,
        maxRetries: 0,
        abortSignal: AbortSignal.timeout(EXTRACTION_TIMEOUT_MS),
        providerOptions: thinkingConfig
          ? { google: { thinkingConfig } }
          : undefined,
        system: input.system,
        prompt: input.prompt,
      });

      return result.text;
    },
    {
      logTag: `brand-discovery-pass-${input.pass}`,
      deprioritizeModelIds: input.deprioritizeModelIds,
      onModelError: input.onModelError,
    },
  );
}

// ============================================================================
// Pemetaan Rute, Pengayaan Klinis Terisolasi Rute, & Persistensi Idempotent
// ============================================================================

interface VerifiedCandidateIngredient {
  lookupName: string;
  usanName: string | null;
  baseNameNorm: string;
  strengthValue: number | null;
  strengthUnit: string | null;
}

interface VerifiedCandidateVariant {
  productName: string;
  manufacturer: string | null;
  dosageForm: string;
  packaging: string | null;
  routeGroup: RouteGroup;
  routeLabelId: string;
  kfaCode: string | null;
  nieBpom: string | null;
  verifiedUrl: string;
  ingredients: VerifiedCandidateIngredient[];
}

const EMBEDDED_STRENGTH_TOKEN_REGEX =
  /\b\d+(?:[.,]\d+)?\s*(?:mg\s*\/\s*\d*(?:[.,]\d+)?\s*m?l|mcg\s*\/\s*\d*(?:[.,]\d+)?\s*m?l|mg\s*\/\s*g|mg|mcg|ug|µg|g|gr|ml|iu|ui)\b|\b\d+(?:[.,]\d+)?\s*%/gi;

function stripStrengthTokensFromProductName(productName: string): string {
  const withoutStrength = productName
    .replace(EMBEDDED_STRENGTH_TOKEN_REGEX, " ")
    .replace(/\(\s*\)/g, " ")
    .replace(/\s+[-–—/]\s*$/g, "")
    .replace(/^[-–—/]\s+/g, "");
  return normalizeWhitespace(withoutStrength);
}

function formatCandidateStrengthLabel(
  strengthValue: number | null,
  strengthUnit: string | null,
): string | null {
  if (strengthValue !== null && strengthUnit) {
    return strengthUnit === "%"
      ? `${strengthValue}%`
      : `${strengthValue} ${strengthUnit}`;
  }
  if (strengthValue !== null) {
    return String(strengthValue);
  }
  if (strengthUnit) {
    return strengthUnit;
  }
  return null;
}

function compareStrengthDisplayLabels(a: string, b: string): number {
  const matchA = a.match(/^(\d+(?:[.,]\d+)?)/);
  const matchB = b.match(/^(\d+(?:[.,]\d+)?)/);
  const numA = matchA ? Number(matchA[1].replace(",", ".")) : null;
  const numB = matchB ? Number(matchB[1].replace(",", ".")) : null;
  if (
    numA !== null &&
    numB !== null &&
    Number.isFinite(numA) &&
    Number.isFinite(numB) &&
    numA !== numB
  ) {
    return numA - numB;
  }
  return a.localeCompare(b, "id");
}

/**
 * Menggabungkan beberapa varian yang identik pada (nama dasar merek tanpa angka kekuatan,
 * bentuk sediaan, rute, dan daftar zat aktif) — mis. "Jakavi 5 mg Tablet", "Jakavi 15 mg Tablet",
 * "Jakavi 20 mg Tablet" -> 1 kartu bersih "Jakavi Tablet" dengan `packaging: "Kekuatan tersedia: 5 mg, 15 mg, 20 mg"`.
 * Varian dengan bentuk sediaan/rute atau komposisi berbeda tetap dipisahkan.
 */
function consolidateSameFormMultiStrengthVariants(
  variants: VerifiedCandidateVariant[],
): VerifiedCandidateVariant[] {
  if (variants.length <= 1) return variants;

  const groups = new Map<
    string,
    { strippedName: string; items: VerifiedCandidateVariant[] }
  >();

  for (const variant of variants) {
    const strippedName =
      stripStrengthTokensFromProductName(variant.productName) ||
      variant.productName;
    const ingSignature = variant.ingredients
      .map((ing) => ing.baseNameNorm)
      .sort()
      .join("+");
    const groupKey = `${slugify(strippedName)}::${slugify(variant.dosageForm)}::${variant.routeGroup}::${ingSignature}`;

    const existing = groups.get(groupKey);
    if (existing) {
      existing.items.push(variant);
    } else {
      groups.set(groupKey, { strippedName, items: [variant] });
    }
  }

  const consolidated: VerifiedCandidateVariant[] = [];

  for (const group of groups.values()) {
    if (group.items.length === 1) {
      consolidated.push(group.items[0]);
      continue;
    }

    const first = group.items[0];
    const strengthMap = new Map<string, string>();
    for (const item of group.items) {
      const label =
        item.ingredients.length === 1
          ? formatCandidateStrengthLabel(
              item.ingredients[0].strengthValue,
              item.ingredients[0].strengthUnit,
            )
          : item.ingredients
              .map((ing) =>
                formatCandidateStrengthLabel(ing.strengthValue, ing.strengthUnit),
              )
              .filter((val): val is string => Boolean(val))
              .join(" / ") || null;

      if (label) {
        const key = label.toLowerCase();
        if (!strengthMap.has(key)) {
          strengthMap.set(key, label);
        }
      }
    }

    const sortedStrengths = Array.from(strengthMap.values()).sort(
      compareStrengthDisplayLabels,
    );

    const uniqueKfaCodes = Array.from(
      new Set(
        group.items
          .map((item) => item.kfaCode)
          .filter((val): val is string => Boolean(val)),
      ),
    );
    const uniqueNieCodes = Array.from(
      new Set(
        group.items
          .map((item) => item.nieBpom)
          .filter((val): val is string => Boolean(val)),
      ),
    );

    const mergedManufacturer =
      group.items.find((item) => Boolean(item.manufacturer))?.manufacturer ?? null;

    const mergedIngredients: VerifiedCandidateIngredient[] =
      sortedStrengths.length > 1
        ? first.ingredients.map((ing) => ({
            ...ing,
            strengthValue: null,
            strengthUnit: null,
          }))
        : first.ingredients;

    consolidated.push({
      productName: group.strippedName,
      manufacturer: mergedManufacturer,
      dosageForm: first.dosageForm,
      packaging:
        sortedStrengths.length > 1
          ? `Kekuatan tersedia: ${sortedStrengths.join(", ")}`
          : first.packaging,
      routeGroup: first.routeGroup,
      routeLabelId: first.routeLabelId,
      kfaCode: uniqueKfaCodes.length === 1 ? uniqueKfaCodes[0] : null,
      nieBpom: uniqueNieCodes.length === 1 ? uniqueNieCodes[0] : null,
      verifiedUrl: first.verifiedUrl,
      ingredients: mergedIngredients,
    });
  }

  return consolidated;
}

function buildProductCandidateSlug(
  productName: string,
  dosageForm: string,
): string {
  const nameSlug = slugify(productName);
  const formSlug = slugify(dosageForm);
  if (!nameSlug) return formSlug || "produk-obat";
  if (!formSlug) return nameSlug;
  if (
    nameSlug === formSlug ||
    nameSlug.endsWith(`-${formSlug}`) ||
    nameSlug.includes(`-${formSlug}-`)
  ) {
    return nameSlug;
  }
  return `${nameSlug}-${formSlug}`;
}

function resolveRouteGroupForVariant(
  dosageForm: string,
  productName: string,
): RouteGroup {
  const fromForm = mapIndonesianDosageFormToRouteGroup(dosageForm);
  if (isSpecificRouteGroup(fromForm)) {
    return fromForm;
  }
  return mapIndonesianDosageFormToRouteGroup(productName);
}

function normalizeAndVerifyExtractedVariants(
  parsed: ParsedBrandExtractionPayload,
  evidence: readonly VerifiedBrandEvidence[],
): VerifiedCandidateVariant[] {
  if (!parsed.found || parsed.variants.length === 0 || evidence.length === 0) {
    return [];
  }

  const combinedEvidenceText = evidence
    .map((item) => `${item.title}\n${item.excerpt}`)
    .join("\n\n");

  const dedupedVariants: VerifiedCandidateVariant[] = [];
  const seenVariantKeys = new Set<string>();

  for (const rawVariant of parsed.variants.slice(0, MAX_DISCOVERED_BRAND_VARIANTS)) {
    const routeGroup = resolveRouteGroupForVariant(
      rawVariant.dosageForm,
      rawVariant.productName,
    );
    const routeLabelId = getRouteLabelId(routeGroup);

    const variantKey = `${slugify(rawVariant.productName)}::${slugify(rawVariant.dosageForm)}::${routeGroup}`;
    if (seenVariantKeys.has(variantKey)) continue;

    const evidenceIdx =
      typeof rawVariant.evidenceIndex === "number" &&
      rawVariant.evidenceIndex >= 1 &&
      rawVariant.evidenceIndex <= evidence.length
        ? rawVariant.evidenceIndex - 1
        : 0;
    const verifiedUrl = evidence[evidenceIdx]?.url ?? evidence[0].url;

    const verifiedIngredients: VerifiedCandidateIngredient[] = [];
    const seenIngredientBases = new Set<string>();

    for (const rawIng of rawVariant.ingredients) {
      if (
        !verifyIngredientMentionedInEvidence(
          rawIng.nameInn,
          rawIng.nameUsan,
          combinedEvidenceText,
        )
      ) {
        continue;
      }

      const normalizedAlias =
        normalizeDrugIngredient(rawIng.nameInn) ??
        (rawIng.nameUsan ? normalizeDrugIngredient(rawIng.nameUsan) : null);

      const displayInn = normalizedAlias?.displayName ?? rawIng.nameInn;
      const canonical = canonicalizeIngredientName(displayInn);
      const baseNameNorm = normalizeBaseIngredientName(canonical.innName);
      if (!baseNameNorm || seenIngredientBases.has(baseNameNorm)) continue;
      seenIngredientBases.add(baseNameNorm);

      const usanName =
        normalizedAlias?.usanName ??
        canonical.usanName ??
        rawIng.nameUsan ??
        null;

      const parsedStrength = parseStrengthString(rawIng.strength);
      verifiedIngredients.push({
        lookupName: canonical.innName,
        usanName,
        baseNameNorm,
        strengthValue: parsedStrength.strengthValue,
        strengthUnit: parsedStrength.strengthUnit,
      });
    }

    if (verifiedIngredients.length === 0) {
      continue;
    }

    seenVariantKeys.add(variantKey);
    dedupedVariants.push({
      productName: rawVariant.productName,
      manufacturer: rawVariant.manufacturer,
      dosageForm: rawVariant.dosageForm,
      packaging: null,
      routeGroup,
      routeLabelId,
      kfaCode: verifyCodePresentInEvidence(
        rawVariant.kfaCode,
        combinedEvidenceText,
      ),
      nieBpom: verifyCodePresentInEvidence(
        rawVariant.nieBpom,
        combinedEvidenceText,
      ),
      verifiedUrl,
      ingredients: verifiedIngredients,
    });
  }

  return consolidateSameFormMultiStrengthVariants(dedupedVariants);
}

async function runWithConcurrencyLimit<T, R>(
  items: readonly T[],
  maxConcurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];

  const limit = Math.max(1, Math.min(maxConcurrency, items.length));
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  let fatalAuthError: unknown = null;

  const runners = Array.from({ length: limit }, async () => {
    while (true) {
      if (fatalAuthError !== null) return;
      const current = nextIndex;
      nextIndex += 1;
      if (current >= items.length) return;

      try {
        results[current] = await worker(items[current]);
      } catch (error: unknown) {
        if (isGeminiProviderAuthError(error)) {
          fatalAuthError = error;
          return;
        }
        throw error;
      }
    }
  });

  await Promise.all(runners);

  if (fatalAuthError !== null) {
    throw fatalAuthError;
  }

  return results;
}

// ============================================================================
// Orkestrator Utama Lazy Brand Discovery (Cache -> Pass 1 KFA -> Pass 2 -> Enrich)
// ============================================================================

export async function discoverBrandWithLazyCache(
  rawQuery: string,
  deps: BrandLazyDiscoveryDeps,
  options: DiscoverBrandOptions = {},
): Promise<BrandLazyDiscoveryResult> {
  const parsedInput = brandDiscoveryInputSchema.safeParse({ query: rawQuery });
  if (!parsedInput.success) {
    throw new Error(
      parsedInput.error.issues[0]?.message ?? "Kata kunci merek tidak valid.",
    );
  }

  const query = parsedInput.data.query;
  const startedAtMs = deps.now();

  // 1. Cek Cache Lokal di `drug_products` terlebih dahulu (Idempotent: 0 Tavily, 0 Gemini, 0 Kuota)
  const localProducts = await deps.findLocalBrands(query);
  if (localProducts.length > 0) {
    const primary = localProducts[0];
    return {
      status: "found",
      fromCache: true,
      aiAccessUsed: false,
      query,
      sourceOrigin: primary.product.source_origin ?? "seed_indeks_obat",
      sourceUrl: primary.product.source_url ?? null,
      products: localProducts,
    };
  }

  // 2. Cache miss -> Resolusi Akses AI TEPAT 1 KALI (BYOK untuk Free / server key untuk Pro & Admin)
  const aiAccess = options.preResolvedAiAccess ?? (await deps.resolveAiAccess());
  const apiKey = aiAccess.apiKey;
  const quota = aiAccess.quota;

  let resolvedOrigin: DrugProductSourceOrigin | null = null;
  let verifiedVariants: VerifiedCandidateVariant[] = [];
  let tavilyUnavailable = false;
  let hadAnyEvidence = false;
  let pass2Outcome: TavilyBrandSearchOutcome | null = null;
  const failedGeminiModels = new Set<string>();

  const recordFailedGeminiModel = (modelId: string) => {
    failedGeminiModels.add(modelId);
  };

  // 3. Pass 1 — Prioritas Mutlak KFA Browser Kemenkes (Tepat 1 Kredit Tavily)
  const pass1Outcome = await deps.searchTavilyKfa(query);
  if (
    pass1Outcome.status === "skipped" ||
    pass1Outcome.status === "quota_exhausted"
  ) {
    tavilyUnavailable = true;
  } else if (pass1Outcome.status === "ok" && pass1Outcome.results.length > 0) {
    const pass1Evidence = filterTavilyBrandEvidence(
      pass1Outcome.results,
      [KFA_KEMENKES_DOMAIN],
      query,
    );

    if (pass1Evidence.length > 0) {
      hadAnyEvidence = true;
      let pass1RawJson: string | null = null;
      try {
        pass1RawJson = await deps.extractCompositionJson({
          pass: 1,
          brandQuery: query,
          apiKey,
          system: buildExtractionSystemPrompt(1),
          prompt: buildExtractionUserPrompt(query, pass1Evidence, 1),
          deprioritizeModelIds: Array.from(failedGeminiModels),
          onModelError: recordFailedGeminiModel,
        });
      } catch (error: unknown) {
        if (isGeminiProviderAuthError(error)) {
          throw error;
        }
        const message = error instanceof Error ? error.message : String(error);
        console.warn(
          `[brand-lazy-discovery] Ekstraksi Pass 1 gagal untuk "${query}": ${message}`,
        );
        pass1RawJson = null;
      }

      const pass1Parsed = pass1RawJson
        ? parseBrandExtractionJson(pass1RawJson)
        : null;
      if (pass1Parsed) {
        const candidates = normalizeAndVerifyExtractedVariants(
          pass1Parsed,
          pass1Evidence,
        );
        if (candidates.length > 0) {
          verifiedVariants = candidates;
          resolvedOrigin = "kfa_lazy_cache";
        }
      }
    }
  }

  // 4. Pass 2 — Fallback Bersyarat Anti-SPA Kosong (Maks 1 Kredit Tavily, HANYA bila Pass 1 0 komposisi valid)
  if (verifiedVariants.length === 0 && !tavilyUnavailable) {
    pass2Outcome = await deps.searchTavilyBpomFallback(query);
    if (
      pass2Outcome.status === "skipped" ||
      pass2Outcome.status === "quota_exhausted"
    ) {
      tavilyUnavailable = true;
    } else if (
      pass1Outcome.status === "failed" &&
      pass2Outcome.status === "failed"
    ) {
      tavilyUnavailable = true;
    } else if (pass2Outcome.status === "ok" && pass2Outcome.results.length > 0) {
      const pass2Evidence = filterTavilyBrandEvidence(
        pass2Outcome.results,
        BPOM_FALLBACK_DOMAINS,
        query,
      );

      if (pass2Evidence.length > 0) {
        hadAnyEvidence = true;
        let pass2RawJson: string | null = null;
        try {
          pass2RawJson = await deps.extractCompositionJson({
            pass: 2,
            brandQuery: query,
            apiKey,
            system: buildExtractionSystemPrompt(2),
            prompt: buildExtractionUserPrompt(query, pass2Evidence, 2),
            deprioritizeModelIds: Array.from(failedGeminiModels),
            onModelError: recordFailedGeminiModel,
          });
        } catch (error: unknown) {
          if (isGeminiProviderAuthError(error)) {
            throw error;
          }
          const message = error instanceof Error ? error.message : String(error);
          console.warn(
            `[brand-lazy-discovery] Ekstraksi Pass 2 gagal untuk "${query}": ${message}`,
          );
          pass2RawJson = null;
        }

        const pass2Parsed = pass2RawJson
          ? parseBrandExtractionJson(pass2RawJson)
          : null;
        if (pass2Parsed) {
          const candidates = normalizeAndVerifyExtractedVariants(
            pass2Parsed,
            pass2Evidence,
          );
          if (candidates.length > 0) {
            verifiedVariants = candidates;
            resolvedOrigin = "bpom_fallback_cache";
          }
        }
      }
    }
  }

  // 5. Anti-Cache Kotor: bila tidak ditemukan komposisi valid -> 0 baris disimpan ke DB
  if (verifiedVariants.length === 0 || !resolvedOrigin) {
    return {
      status: "not_found",
      fromCache: false,
      aiAccessUsed: true,
      query,
      sourceOrigin: null,
      sourceUrl: null,
      products: [],
      reason: tavilyUnavailable
        ? "TAVILY_UNAVAILABLE"
        : hadAnyEvidence
          ? "COMPOSITION_NOT_FOUND"
          : "NO_VERIFIED_EVIDENCE",
      quota,
    };
  }

  // 6. Pengayaan Klinis Terisolasi Rute (Sinergi Tahap A) dengan dedup `(base_name_norm, route_group)`
  interface EnrichmentTask {
    key: string;
    lookupName: string;
    usanName: string | null;
    baseNameNorm: string;
    routeGroup: RouteGroup;
  }

  const uniqueTasksMap = new Map<string, EnrichmentTask>();
  for (const variant of verifiedVariants) {
    for (const ing of variant.ingredients) {
      const key = `${ing.baseNameNorm}::${variant.routeGroup}`;
      if (!uniqueTasksMap.has(key)) {
        uniqueTasksMap.set(key, {
          key,
          lookupName: ing.lookupName,
          usanName: ing.usanName,
          baseNameNorm: ing.baseNameNorm,
          routeGroup: variant.routeGroup,
        });
      }
    }
  }

  const resolvedIngredientMap = new Map<string, ActiveIngredientRecord>();
  const uniqueTasks = Array.from(uniqueTasksMap.values());

  await runWithConcurrencyLimit(
    uniqueTasks,
    MAX_INGREDIENT_ENRICHMENT_CONCURRENCY,
    async (task) => {
      // Cek apakah pasangan (base_name_norm, route_group) sudah tersedia lengkap di active_ingredients
      const existing = await deps.findLocalIngredientByRoute(
        task.baseNameNorm,
        task.routeGroup,
      );
      if (existing && existing.clinical_synced_at && existing.indications) {
        resolvedIngredientMap.set(task.key, existing);
        return;
      }

      // Batas anggaran waktu agar seluruh request selesai jauh di bawah 60 detik
      if (deps.now() - startedAtMs > ENRICHMENT_TIME_BUDGET_MS) {
        if (existing) {
          resolvedIngredientMap.set(task.key, existing);
        }
        return;
      }

      try {
        const deprioritizeModelIds = Array.from(failedGeminiModels);
        const enriched = await deps.enrichIngredientForRoute({
          lookupName: task.lookupName,
          usanName: task.usanName,
          baseNameNorm: task.baseNameNorm,
          routeGroup: task.routeGroup,
          apiKey,
          ...(deprioritizeModelIds.length > 0 ? { deprioritizeModelIds } : {}),
          scheduleBackground: options.scheduleBackground,
        });
        if (enriched) {
          resolvedIngredientMap.set(task.key, enriched);
          return;
        }
      } catch (error: unknown) {
        if (isGeminiProviderAuthError(error)) {
          throw error;
        }
        const message = error instanceof Error ? error.message : String(error);
        console.warn(
          `[brand-lazy-discovery] Pengayaan rute (${task.baseNameNorm}, ${task.routeGroup}) gagal: ${message}`,
        );
      }

      if (existing) {
        resolvedIngredientMap.set(task.key, existing);
      }
    },
  );

  // 7. Simpan varian merek terverifikasi secara idempotent ke `drug_products` & `product_ingredients`
  const verifiedAtIso = new Date(deps.now()).toISOString();
  const savedVariants: DiscoveredBrandProductVariant[] = [];

  for (const variant of verifiedVariants) {
    const linkedIngredients: DiscoveredBrandIngredientItem[] = [];
    const seenIds = new Set<string>();

    for (const ing of variant.ingredients) {
      const key = `${ing.baseNameNorm}::${variant.routeGroup}`;
      const record = resolvedIngredientMap.get(key);
      if (!record || seenIds.has(record.id)) continue;
      seenIds.add(record.id);
      linkedIngredients.push({
        strength_value: ing.strengthValue,
        strength_unit: ing.strengthUnit,
        ingredient: record,
      });
    }

    if (linkedIngredients.length === 0) {
      continue;
    }

    const sourceKey = generateDeterministicSourceKey(
      resolvedOrigin,
      variant.productName,
      variant.manufacturer,
      variant.dosageForm,
    );
    const candidateSlug = buildProductCandidateSlug(
      variant.productName,
      variant.dosageForm,
    );

    const savedProduct = await deps.upsertBrandProduct({
      slug: candidateSlug,
      source_key: sourceKey,
      source_type: "indeks_obat_2021",
      source_origin: resolvedOrigin,
      source_url: variant.verifiedUrl,
      kfa_code: variant.kfaCode,
      nie_bpom: variant.nieBpom,
      verified_at: verifiedAtIso,
      brand_name: variant.productName,
      manufacturer: variant.manufacturer,
      dosage_form: variant.dosageForm,
      packaging: variant.packaging,
      is_generic_branded: false,
    });

    await deps.upsertProductIngredients(
      savedProduct.id,
      linkedIngredients.map((item) => ({
        ingredient_id: item.ingredient.id,
        strength_value: item.strength_value,
        strength_unit: item.strength_unit,
      })),
    );

    savedVariants.push({
      product: savedProduct,
      routeGroup: variant.routeGroup,
      routeLabelId: variant.routeLabelId,
      ingredients: linkedIngredients,
    });
  }

  if (savedVariants.length === 0) {
    return {
      status: "not_found",
      fromCache: false,
      aiAccessUsed: true,
      query,
      sourceOrigin: null,
      sourceUrl: null,
      products: [],
      reason: "INGREDIENT_ENRICHMENT_EMPTY",
      quota,
    };
  }

  savedVariants.sort((a, b) => {
    const routeCmp = compareRouteGroupPriority(a.routeGroup, b.routeGroup);
    if (routeCmp !== 0) return routeCmp;
    return a.product.brand_name.localeCompare(b.product.brand_name, "id");
  });

  return {
    status: "found",
    fromCache: false,
    aiAccessUsed: true,
    query,
    sourceOrigin: resolvedOrigin,
    sourceUrl: savedVariants[0].product.source_url ?? null,
    products: savedVariants,
    quota,
  };
}

// ============================================================================
// Default Supabase-backed Dependencies Factory (Service Role Only)
// ============================================================================

const INGREDIENT_SELECT_COLUMNS =
  "id, slug, base_name_norm, route_group, route_label_id, inn_name, usan_name, rxcui, atc_code, drug_class, indications, adult_dosing, pediatric_dosing, renal_hepatic_adjustment, adverse_effects, pregnancy_profile, lactation_profile, raw_openfda_interactions, source_citations, needs_review, clinical_synced_at";

const PRODUCT_SELECT_COLUMNS =
  "id, slug, source_key, source_type, source_origin, source_url, kfa_code, verified_at, brand_name, manufacturer, dosage_form, packaging, nie_bpom, is_generic_branded, registration_status";

export function createDefaultBrandLazyDiscoveryDeps(
  supabaseAdmin: SupabaseClient,
  options: {
    resolveAiAccess: () => Promise<BrandDiscoveryAiAccess>;
    env?: Record<string, string | undefined>;
  },
): BrandLazyDiscoveryDeps {
  return {
    async findLocalBrands(query: string): Promise<DiscoveredBrandProductVariant[]> {
      const searchResult = await searchDrugs(
        { mode: "brand", q: query, limit: 8 },
        supabaseAdmin,
      );

      if (searchResult.mode !== "brand" || searchResult.items.length === 0) {
        return [];
      }

      const details = await Promise.all(
        searchResult.items.slice(0, 6).map((item) =>
          getBrandDetailBySlug(item.slug, supabaseAdmin).catch(() => null),
        ),
      );

      const variants: DiscoveredBrandProductVariant[] = [];
      for (const detail of details) {
        if (!detail) continue;
        variants.push({
          product: detail.product,
          routeGroup: normalizeRouteGroup(detail.inferredRouteGroup),
          routeLabelId:
            detail.inferredRouteLabelId ||
            getRouteLabelId(normalizeRouteGroup(detail.inferredRouteGroup)),
          ingredients: detail.ingredients,
        });
      }

      variants.sort((a, b) => {
        const routeCmp = compareRouteGroupPriority(a.routeGroup, b.routeGroup);
        if (routeCmp !== 0) return routeCmp;
        return a.product.brand_name.localeCompare(b.product.brand_name, "id");
      });

      return variants;
    },

    resolveAiAccess: options.resolveAiAccess,

    searchTavilyKfa: (brandQuery) =>
      searchTavilyKfaKemenkes(brandQuery, { env: options.env }),

    searchTavilyBpomFallback: (brandQuery) =>
      searchTavilyBpomFallback(brandQuery, { env: options.env }),

    extractCompositionJson: (input) => extractBrandCompositionWithGemini(input),

    async findLocalIngredientByRoute(
      baseNameNorm: string,
      routeGroup: RouteGroup,
    ): Promise<ActiveIngredientRecord | null> {
      const norm = normalizeWhitespace(baseNameNorm).toLowerCase();
      if (!norm) return null;

      const { data, error } = await supabaseAdmin
        .from("active_ingredients")
        .select(INGREDIENT_SELECT_COLUMNS)
        .eq("base_name_norm", norm)
        .eq("route_group", routeGroup)
        .limit(1)
        .maybeSingle();

      if (error) {
        throw new Error(
          `Gagal memeriksa active_ingredients (${norm}, ${routeGroup}): ${error.message}`,
        );
      }

      return (data as unknown as ActiveIngredientRecord | null) ?? null;
    },

    async enrichIngredientForRoute({
      lookupName,
      usanName,
      baseNameNorm,
      routeGroup,
      apiKey,
      deprioritizeModelIds,
      scheduleBackground,
    }): Promise<ActiveIngredientRecord | null> {
      // Gunakan kunci API yang sudah diotorisasi dari resolveAiAccess tunggal (0 potongan kuota tambahan)
      const lazyDeps = createDefaultDrugLazyCacheDeps(supabaseAdmin, {
        resolveAiApiKey: async () => apiKey,
      });

      const specificRoute = isSpecificRouteGroup(routeGroup)
        ? routeGroup
        : undefined;

      const discoveryOptions = {
        scheduleBackground,
        ...(specificRoute ? { routeGroup: specificRoute } : {}),
        ...(deprioritizeModelIds?.length ? { deprioritizeModelIds } : {}),
        attemptTimeoutMs: ENRICHMENT_GEMINI_ATTEMPT_TIMEOUT_MS,
      };

      const discovery = await discoverGenericDrug(
        lookupName,
        lazyDeps,
        discoveryOptions,
      );

      if (discovery.found) {
        return discovery.ingredient;
      }

      if (usanName && usanName.toLowerCase() !== lookupName.toLowerCase()) {
        const usanDiscovery = await discoverGenericDrug(
          usanName,
          lazyDeps,
          discoveryOptions,
        );
        if (usanDiscovery.found) {
          return usanDiscovery.ingredient;
        }
      }

      // Fallback terakhir: cek apakah sudah ada baris legacy `unspecified` di active_ingredients
      const { data: legacyRow } = await supabaseAdmin
        .from("active_ingredients")
        .select(INGREDIENT_SELECT_COLUMNS)
        .eq("base_name_norm", baseNameNorm)
        .limit(1)
        .maybeSingle();

      return (legacyRow as unknown as ActiveIngredientRecord | null) ?? null;
    },

    async upsertBrandProduct(
      payload: UpsertDiscoveredBrandProductPayload,
    ): Promise<DrugProductRecord> {
      let finalSlug = payload.slug || `produk-${payload.source_key.slice(-8)}`;

      const { data: slugCollision } = await supabaseAdmin
        .from("drug_products")
        .select("source_key")
        .eq("slug", finalSlug)
        .maybeSingle();

      if (slugCollision && slugCollision.source_key !== payload.source_key) {
        finalSlug = `${finalSlug}-${payload.source_key.slice(-6)}`;
      }

      const attemptUpsert = async (slugToUse: string) =>
        supabaseAdmin
          .from("drug_products")
          .upsert(
            {
              slug: slugToUse,
              source_key: payload.source_key,
              source_type: payload.source_type,
              source_origin: payload.source_origin,
              source_url: payload.source_url,
              kfa_code: payload.kfa_code,
              nie_bpom: payload.nie_bpom,
              verified_at: payload.verified_at,
              brand_name: payload.brand_name,
              manufacturer: payload.manufacturer,
              dosage_form: payload.dosage_form,
              packaging: payload.packaging,
              is_generic_branded: payload.is_generic_branded,
              registration_status: "Aktif",
            },
            { onConflict: "source_key" },
          )
          .select(PRODUCT_SELECT_COLUMNS)
          .single();

      let { data, error } = await attemptUpsert(finalSlug);

      // Pengaman race-condition benturan slug unik
      if (error && error.code === "23505") {
        const retrySlug = `${finalSlug}-${payload.source_key.slice(-6)}`;
        ({ data, error } = await attemptUpsert(retrySlug));
      }

      if (error || !data) {
        throw new Error(
          `Gagal menyimpan drug_products (${payload.source_origin}): ${error?.message ?? "unknown"}`,
        );
      }

      return data as unknown as DrugProductRecord;
    },

    async upsertProductIngredients(
      productId: string,
      links: ProductIngredientLinkInput[],
    ): Promise<void> {
      if (links.length === 0) return;

      const rows = links.map((link) => ({
        product_id: productId,
        ingredient_id: link.ingredient_id,
        strength_value: link.strength_value,
        strength_unit: link.strength_unit,
      }));

      const { error } = await supabaseAdmin
        .from("product_ingredients")
        .upsert(rows, { onConflict: "product_id,ingredient_id" });

      if (error) {
        throw new Error(
          `Gagal menautkan product_ingredients: ${error.message}`,
        );
      }
    },

    now: () => Date.now(),
  };
}
