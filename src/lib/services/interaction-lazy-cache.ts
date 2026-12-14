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
const DAY_MS = 24 * 60 * 60 * 1000;
const GROUNDING_ATTEMPT_TIMEOUT_MS = 22_000;
const REDIRECT_RESOLVE_TIMEOUT_MS = 2_500;
const MAX_REDIRECT_HOPS = 3;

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

export interface RawGroundingChunk {
  uri: string;
  title?: string | null;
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

export interface GroundingExecutionInput {
  pass: 1 | 2;
  pair: CanonicalInteractionPair;
  apiKey: string;
  system: string;
  prompt: string;
}

export interface GroundingExecutionOutput {
  text: string;
  groundingChunks: RawGroundingChunk[];
}

export interface InteractionLazyCacheDeps {
  executeGroundedSearch: (
    input: GroundingExecutionInput,
  ) => Promise<GroundingExecutionOutput>;
  resolveRedirectUrl: (uri: string) => Promise<string | undefined>;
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

function isGroundingRedirectHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === "vertexaisearch.cloud.google.com" ||
    host.endsWith(".vertexaisearch.cloud.google.com")
  );
}

/**
 * Me-resolve URL redirect `vertexaisearch.cloud.google.com/...` secara aman
 * memakai `HEAD`/`GET` dengan `redirect: "manual"` dan timeout ketat (default 2,5 detik).
 * Tidak pernah melempar error jika timeout/diblokir (mengembalikan `undefined`).
 */
export async function resolveGroundingRedirectUrl(
  rawUri: string,
  options?: {
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  },
): Promise<string | undefined> {
  const initialUrl = parseSafeHttpUrl(rawUri);
  if (!initialUrl) return undefined;

  if (!isGroundingRedirectHost(initialUrl.hostname)) {
    return initialUrl.toString();
  }

  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? REDIRECT_RESOLVE_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;

  let currentUrl = initialUrl.toString();

  for (let hop = 0; hop < MAX_REDIRECT_HOPS; hop++) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 50) {
      return undefined;
    }

    let nextLocation: string | null = null;

    // 1. Coba HEAD manual redirect terlebih dahulu
    try {
      const headRes = await fetchImpl(currentUrl, {
        method: "HEAD",
        redirect: "manual",
        signal: AbortSignal.timeout(remainingMs),
      });

      if (headRes.status >= 300 && headRes.status < 400) {
        nextLocation = headRes.headers.get("location");
      } else if (
        headRes.status === 405 ||
        headRes.status === 403 ||
        headRes.status === 400 ||
        headRes.status === 501
      ) {
        // 2. Fallback GET manual redirect tanpa mengunduh isi body
        const getRemaining = deadline - Date.now();
        if (getRemaining > 50) {
          const getRes = await fetchImpl(currentUrl, {
            method: "GET",
            redirect: "manual",
            signal: AbortSignal.timeout(getRemaining),
          });
          if (getRes.status >= 300 && getRes.status < 400) {
            nextLocation = getRes.headers.get("location");
          }
          try {
            await getRes.body?.cancel();
          } catch {
            // Abaikan error penutupan stream
          }
        }
      }
    } catch {
      return undefined;
    }

    if (!nextLocation) {
      return undefined;
    }

    try {
      const resolvedNext = new URL(nextLocation, currentUrl);
      if (
        resolvedNext.protocol !== "http:" &&
        resolvedNext.protocol !== "https:"
      ) {
        return undefined;
      }
      currentUrl = resolvedNext.toString();
      if (!isGroundingRedirectHost(resolvedNext.hostname)) {
        return currentUrl;
      }
    } catch {
      return undefined;
    }
  }

  const finalParsed = parseSafeHttpUrl(currentUrl);
  if (finalParsed && !isGroundingRedirectHost(finalParsed.hostname)) {
    return finalParsed.toString();
  }
  return undefined;
}

interface ClinicalDomainRule {
  canonicalDomain: string;
  primarySourceLabel: string;
  priority: number;
  matchesHost: (host: string) => boolean;
}

const CLINICAL_DOMAIN_RULES: readonly ClinicalDomainRule[] = [
  {
    canonicalDomain: "drugs.com",
    primarySourceLabel: "Drugs.com",
    priority: 1,
    matchesHost: (h) => h === "drugs.com" || h.endsWith(".drugs.com"),
  },
  {
    canonicalDomain: "fda.gov",
    primarySourceLabel: "US FDA",
    priority: 2,
    matchesHost: (h) => h === "fda.gov" || h.endsWith(".fda.gov"),
  },
  {
    canonicalDomain: "dailymed.nlm.nih.gov",
    primarySourceLabel: "US FDA",
    priority: 2,
    matchesHost: (h) => h === "dailymed.nlm.nih.gov",
  },
  {
    canonicalDomain: "bnf.nice.org.uk",
    primarySourceLabel: "BNF/NHS",
    priority: 3,
    matchesHost: (h) =>
      h === "bnf.nice.org.uk" || h.endsWith(".bnf.nice.org.uk"),
  },
  {
    canonicalDomain: "nice.org.uk",
    primarySourceLabel: "BNF/NHS",
    priority: 3,
    matchesHost: (h) => h === "nice.org.uk" || h.endsWith(".nice.org.uk"),
  },
  {
    canonicalDomain: "nhs.uk",
    primarySourceLabel: "BNF/NHS",
    priority: 3,
    matchesHost: (h) => h === "nhs.uk" || h.endsWith(".nhs.uk"),
  },
  {
    canonicalDomain: "ncbi.nlm.nih.gov",
    primarySourceLabel: "NCBI/PubMed",
    priority: 4,
    matchesHost: (h) =>
      h === "ncbi.nlm.nih.gov" || h.endsWith(".ncbi.nlm.nih.gov"),
  },
  {
    canonicalDomain: "medscape.com",
    primarySourceLabel: "Medscape",
    priority: 5,
    matchesHost: (h) => h === "medscape.com" || h.endsWith(".medscape.com"),
  },
  {
    canonicalDomain: "ema.europa.eu",
    primarySourceLabel: "EMA",
    priority: 6,
    matchesHost: (h) => h === "ema.europa.eu" || h.endsWith(".ema.europa.eu"),
  },
  {
    canonicalDomain: "medicines.org.uk",
    primarySourceLabel: "EMC/UK",
    priority: 6,
    matchesHost: (h) =>
      h === "medicines.org.uk" || h.endsWith(".medicines.org.uk"),
  },
  {
    canonicalDomain: "who.int",
    primarySourceLabel: "WHO",
    priority: 6,
    matchesHost: (h) => h === "who.int" || h.endsWith(".who.int"),
  },
];

function stripCommonHostPrefixes(hostname: string): string {
  return hostname.toLowerCase().replace(/^(?:www|m|mobile)\./, "");
}

function matchClinicalDomainRule(hostname: string): ClinicalDomainRule | null {
  const clean = stripCommonHostPrefixes(hostname);
  for (const rule of CLINICAL_DOMAIN_RULES) {
    if (rule.matchesHost(clean)) {
      return rule;
    }
  }
  return null;
}

/**
 * Saat URL redirect `vertexaisearch.cloud.google.com` gagal di-resolve (timeout/diblokir),
 * Gemini sering menyertakan nama domain asli pada `web.title` (mis. "drugs.com" atau "fda.gov").
 * Inferensi konservatif ini HANYA digunakan untuk chunk redirect Vertex yang gagal di-resolve.
 */
function inferClinicalRuleFromVertexTitle(
  title: string | null | undefined,
): ClinicalDomainRule | null {
  if (!title) return null;
  const lower = title.trim().toLowerCase();
  if (!lower) return null;

  for (const rule of CLINICAL_DOMAIN_RULES) {
    if (
      lower === rule.canonicalDomain ||
      lower.includes(rule.canonicalDomain) ||
      (rule.canonicalDomain === "drugs.com" && /\bdrugs\.com\b/.test(lower)) ||
      (rule.canonicalDomain === "bnf.nice.org.uk" &&
        /\bbnf\b/.test(lower) &&
        /\bnice\b/.test(lower)) ||
      (rule.canonicalDomain === "ncbi.nlm.nih.gov" &&
        /\bpubmed\b|\bncbi\b/.test(lower))
    ) {
      return rule;
    }
  }

  return null;
}

function isSpecificDrugsComInteractionUrl(url: URL): boolean {
  const host = stripCommonHostPrefixes(url.hostname);
  if (host !== "drugs.com" && !host.endsWith(".drugs.com")) {
    return false;
  }
  return (
    /^\/(?:drug-interactions|interactions)\/[^/]+/i.test(url.pathname) &&
    !/-index\.html?$/i.test(url.pathname)
  );
}

export function derivePrimarySourceLabel(
  link: InteractionReferenceLink | undefined,
): string {
  if (!link) return "Referensi Klinis";
  const rule = matchClinicalDomainRule(link.domain);
  return rule?.primarySourceLabel ?? link.domain;
}

/**
 * Memproses `groundingChunks` dari Gemini Search Grounding:
 * - Me-resolve redirect vertexaisearch secara aman (timeout 2,5 detik)
 * - Mengurutkan prioritas ketat:
 *   1. `drugs.com/drug-interactions/...` (`isSpecificInteractionPage: true`) — indeks 0
 *   2. Halaman `drugs.com/...` lainnya
 *   3. `fda.gov` / `dailymed`, `bnf.nice.org.uk` / `nhs.uk`, `ncbi.nlm.nih.gov`, `medscape.com`, dll.
 *   4. Membuang tautan non-medis/forum/blog acak.
 */
export async function rankAndFilterReferenceLinks(
  chunks: readonly RawGroundingChunk[],
  resolveRedirect: (uri: string) => Promise<string | undefined> = (uri) =>
    resolveGroundingRedirectUrl(uri),
): Promise<InteractionReferenceLink[]> {
  const validChunks = chunks.filter((chunk) => {
    if (!chunk || typeof chunk.uri !== "string") return false;
    return parseSafeHttpUrl(chunk.uri) !== null;
  });

  if (validChunks.length === 0) return [];

  const resolvedList = await Promise.all(
    validChunks.map(async (chunk) => {
      const originalUrl = parseSafeHttpUrl(chunk.uri)!;
      const isVertexRedirect = isGroundingRedirectHost(originalUrl.hostname);

      let resolvedUrl: string | undefined;
      if (isVertexRedirect) {
        try {
          const candidate = await resolveRedirect(chunk.uri);
          const parsedCandidate = candidate ? parseSafeHttpUrl(candidate) : null;
          if (
            parsedCandidate &&
            !isGroundingRedirectHost(parsedCandidate.hostname)
          ) {
            resolvedUrl = parsedCandidate.toString();
          }
        } catch {
          resolvedUrl = undefined;
        }
      } else {
        resolvedUrl = originalUrl.toString();
      }

      const effectiveUrl = resolvedUrl
        ? parseSafeHttpUrl(resolvedUrl)
        : isVertexRedirect
          ? null
          : originalUrl;

      let rule: ClinicalDomainRule | null = null;
      let isSpecific = false;

      if (effectiveUrl) {
        rule = matchClinicalDomainRule(effectiveUrl.hostname);
        isSpecific = isSpecificDrugsComInteractionUrl(effectiveUrl);
      } else if (isVertexRedirect) {
        rule = inferClinicalRuleFromVertexTitle(chunk.title);
      }

      // Buang seluruh domain non-medis / forum / blog acak
      if (!rule) {
        return null;
      }

      const priority =
        rule.canonicalDomain === "drugs.com" && isSpecific ? 0 : rule.priority;

      const cleanTitle =
        typeof chunk.title === "string" && normalizeWhitespace(chunk.title)
          ? normalizeWhitespace(chunk.title)
          : rule.primarySourceLabel;

      const link: InteractionReferenceLink = {
        title: cleanTitle,
        url: resolvedUrl ?? originalUrl.toString(),
        ...(resolvedUrl ? { resolvedUrl } : {}),
        domain: rule.canonicalDomain,
        isSpecificInteractionPage: isSpecific,
        verifiedFromGrounding: true,
      };

      return { link, priority };
    }),
  );

  const ranked = resolvedList
    .filter(
      (
        item,
      ): item is { link: InteractionReferenceLink; priority: number } =>
        item !== null,
    )
    .sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      if (
        a.link.isSpecificInteractionPage !== b.link.isSpecificInteractionPage
      ) {
        return a.link.isSpecificInteractionPage ? -1 : 1;
      }
      return a.link.url.localeCompare(b.link.url);
    });

  // Deduplikasi berdasarkan URL kanonik (mempertahankan entri prioritas tertinggi)
  const seenUrls = new Set<string>();
  const deduped: InteractionReferenceLink[] = [];
  for (const item of ranked) {
    const key = (item.link.resolvedUrl ?? item.link.url)
      .replace(/\/+$/, "")
      .toLowerCase();
    if (seenUrls.has(key)) continue;
    seenUrls.add(key);
    deduped.push(item.link);
  }

  return deduped;
}

function buildSystemPrompt(): string {
  return [
    "Anda adalah apoteker klinis senior yang menyusun analisis interaksi obat untuk sistem pendukung keputusan klinis (CDSS) profesional berbahasa Indonesia.",
    "ATURAN KETAT KESELAMATAN KLINIS & ANTI-HALUSINASI:",
    "1. Gunakan HANYA bukti yang ditemukan melalui pencarian Google Search (grounding). Dilarang mengarang keparahan atau mekanisme di luar hasil pencarian.",
    "2. Klasifikasi `severity` WAJIB mengikuti persis skala Drugs.com: `major`, `moderate`, `minor`, `none` (jika secara eksplisit dinyatakan tidak ada interaksi bermakna), atau `unknown` (jika bukti tidak cukup).",
    "3. Tulis `summary_id`, `mechanism_id`, `clinical_effect_id`, dan `management_id` dalam Bahasa Indonesia klinis baku untuk apoteker — berupa sintesis orisinal yang padat, objektif, dan dapat langsung dipakai dalam praktik klinis (BUKAN salin-tempel bahasa Inggris dan BUKAN imbauan awam seperti 'konsultasikan ke dokter').",
    "4. Sertakan `monitoring_parameters` sebagai array string parameter lab/klinis konkret yang relevan (atau [] jika severity `none`).",
    "5. DILARANG menyertakan URL apa pun di dalam JSON output. Kembalikan HANYA objek JSON murni yang valid tanpa penjelasan pembuka/penutup di luar JSON.",
  ].join("\n");
}

function formatDrugQueryName(usan: string, searchTerms: string[]): string {
  const extras = searchTerms.filter(
    (term) => term.toLowerCase() !== usan.toLowerCase(),
  );
  if (extras.length === 0) return usan;
  return `${usan} (sinonim: ${extras.join(", ")})`;
}

export function buildDrugsComFirstPrompt(
  pair: CanonicalInteractionPair,
): string {
  const drugALabel = formatDrugQueryName(pair.drugAUsan, pair.drugASearchTerms);
  const drugBLabel = formatDrugQueryName(pair.drugBUsan, pair.drugBSearchTerms);

  return [
    `Lakukan pencarian Google Search dengan PRIORITAS MUTLAK pada halaman interaksi spesifik Drugs.com: site:drugs.com/drug-interactions untuk pasangan obat "${pair.drugAUsan}" dan "${pair.drugBUsan}" (kueri rujukan: site:drugs.com/drug-interactions "${pair.drugAUsan}" "${pair.drugBUsan}", dan monografi interaksi profesional drugs.com).`,
    `Konteks nama obat: Obat A = ${drugALabel}; Obat B = ${drugBLabel}.`,
    "Gunakan klasifikasi keparahan yang persis sesuai Drugs.com (Major -> 'major', Moderate -> 'moderate', Minor -> 'minor', No interactions found -> 'none').",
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

export function buildSecondaryClinicalPrompt(
  pair: CanonicalInteractionPair,
): string {
  const drugALabel = formatDrugQueryName(pair.drugAUsan, pair.drugASearchTerms);
  const drugBLabel = formatDrugQueryName(pair.drugBUsan, pair.drugBSearchTerms);

  return [
    `Cari interaksi obat antara "${drugALabel}" dan "${drugBLabel}" pada referensi klinis internasional kredibel berikut: US FDA (fda.gov / dailymed.nlm.nih.gov), BNF NICE (bnf.nice.org.uk), NHS (nhs.uk), NCBI/PubMed (ncbi.nlm.nih.gov), atau Medscape (medscape.com).`,
    "Hindari blog, forum, atau sumber non-medis. Petakan tingkat keparahan klinis secara konservatif ke skala standar: 'major', 'moderate', 'minor', 'none', atau 'unknown'.",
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

/**
 * Menjalankan Strategi 2-Tahap (*Drugs.com-First*) untuk 1 pasangan cache miss:
 * - Pass 1 (Wajib Drugs.com): berhenti segera jika minimal 1 groundingChunk dari `drugs.com`
 *   ditemukan dan output JSON valid -> simpan ke cache (`source_tier = 'drugs_com'`).
 * - Pass 2 (Fallback Sekunder Bersyarat): dijalankan HANYA bila Pass 1 tidak mengembalikan
 *   satupun groundingChunk dari `drugs.com` -> cari referensi klinis kredibel lain dan
 *   simpan ke cache (`source_tier = 'secondary_clinical'`).
 * - Anti-Cache saat gagal: jika grounding gagal (`429`/`503`/timeout/parse gagal) atau
 *   tidak ada bukti sumber klinis terverifikasi -> DILARANG menyimpan ke cache, kembalikan `unverified`.
 */
export async function resolveInteractionPairWithGrounding(
  pair: CanonicalInteractionPair,
  apiKey: string,
  deps: InteractionLazyCacheDeps,
): Promise<GroundedInteractionResult> {
  const system = buildSystemPrompt();

  // --- PASS 1: WAJIB DRUGS.COM ---
  let pass1Output: GroundingExecutionOutput;
  try {
    pass1Output = await deps.executeGroundedSearch({
      pass: 1,
      pair,
      apiKey,
      system,
      prompt: buildDrugsComFirstPrompt(pair),
    });
  } catch (error: unknown) {
    if (isGeminiProviderAuthError(error)) {
      throw error;
    }
    const message = error instanceof Error ? error.message : String(error);
    console.warn(
      `[interaction-lazy-cache] Pass 1 grounding gagal untuk ${pair.pairKey}: ${message}`,
    );
    return buildUnverifiedResult(pair, "GROUNDING_PROVIDER_UNAVAILABLE");
  }

  const pass1Links = await rankAndFilterReferenceLinks(
    pass1Output.groundingChunks,
    deps.resolveRedirectUrl,
  );
  const pass1HasDrugsCom = pass1Links.some(
    (link) => link.domain === "drugs.com",
  );
  const pass1Parsed = parseInteractionGroundingJson(pass1Output.text);

  if (pass1HasDrugsCom) {
    if (!pass1Parsed) {
      return buildUnverifiedResult(pair, "INVALID_GROUNDING_JSON");
    }

    const verifiedAt = new Date(deps.now()).toISOString();
    const payload: UpsertDrugInteractionPayload = {
      drug_a_norm: pair.drugANorm,
      drug_b_norm: pair.drugBNorm,
      drug_a_display: pair.drugADisplay,
      drug_b_display: pair.drugBDisplay,
      severity: pass1Parsed.severity,
      summary_id: pass1Parsed.summary_id,
      mechanism_id: pass1Parsed.mechanism_id,
      clinical_effect_id: pass1Parsed.clinical_effect_id,
      management_id: pass1Parsed.management_id,
      monitoring_parameters: pass1Parsed.monitoring_parameters,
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

  // --- PASS 2: FALLBACK SEKUNDER BERSYARAT (hanya bila Pass 1 tidak mengembalikan chunk drugs.com) ---
  let pass2Output: GroundingExecutionOutput | null = null;
  try {
    pass2Output = await deps.executeGroundedSearch({
      pass: 2,
      pair,
      apiKey,
      system,
      prompt: buildSecondaryClinicalPrompt(pair),
    });
  } catch (error: unknown) {
    if (isGeminiProviderAuthError(error)) {
      throw error;
    }
    const message = error instanceof Error ? error.message : String(error);
    console.warn(
      `[interaction-lazy-cache] Pass 2 grounding gagal untuk ${pair.pairKey}: ${message}`,
    );
    pass2Output = null;
  }

  const pass2Links = pass2Output
    ? await rankAndFilterReferenceLinks(
        pass2Output.groundingChunks,
        deps.resolveRedirectUrl,
      )
    : [];
  const pass2Parsed = pass2Output
    ? parseInteractionGroundingJson(pass2Output.text)
    : null;

  // Pilih hasil Pass 2 bila valid + memiliki bukti sumber klinis; jika Pass 2 kosong tetapi Pass 1
  // sudah memiliki bukti sumber klinis sekunder valid, gunakan hasil Pass 1 sebagai fallback sekunder.
  const finalLinks =
    pass2Parsed && pass2Links.length > 0
      ? pass2Links
      : pass1Parsed && pass1Links.length > 0
        ? pass1Links
        : [];
  const finalParsed =
    pass2Parsed && pass2Links.length > 0
      ? pass2Parsed
      : pass1Parsed && pass1Links.length > 0
        ? pass1Parsed
        : null;

  if (!finalParsed || finalLinks.length === 0) {
    return buildUnverifiedResult(pair, "NO_VERIFIED_CLINICAL_SOURCE");
  }

  const verifiedAt = new Date(deps.now()).toISOString();
  const payload: UpsertDrugInteractionPayload = {
    drug_a_norm: pair.drugANorm,
    drug_b_norm: pair.drugBNorm,
    drug_a_display: pair.drugADisplay,
    drug_b_display: pair.drugBDisplay,
    severity: finalParsed.severity,
    summary_id: finalParsed.summary_id,
    mechanism_id: finalParsed.mechanism_id,
    clinical_effect_id: finalParsed.clinical_effect_id,
    management_id: finalParsed.management_id,
    monitoring_parameters: finalParsed.monitoring_parameters,
    reference_links: finalLinks,
    primary_source: derivePrimarySourceLabel(finalLinks[0]),
    source_tier: "secondary_clinical",
    verified_at: verifiedAt,
  };

  const saved = await deps.upsertCachedInteraction(payload);
  return {
    ...mapCachedRowToResult(saved),
    fromCache: false,
  };
}

/**
 * Menjalankan resolusi grounding untuk daftar pasangan cache miss dengan batas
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

// ============================================================================
// Live Gemini Google Search Grounding & Supabase Default Dependencies
// ============================================================================

function collectChunksFromGroundingMetadata(
  metadata: unknown,
  bucket: RawGroundingChunk[],
): void {
  if (!metadata || typeof metadata !== "object") return;
  const record = metadata as Record<string, unknown>;
  const chunks = record.groundingChunks;
  if (!Array.isArray(chunks)) return;

  for (const chunk of chunks) {
    if (!chunk || typeof chunk !== "object") continue;
    const web = (chunk as { web?: { uri?: unknown; title?: unknown } | null })
      .web;
    if (!web || typeof web.uri !== "string" || !web.uri.trim()) continue;
    bucket.push({
      uri: web.uri.trim(),
      title: typeof web.title === "string" ? web.title.trim() : null,
    });
  }
}

export function extractGroundingChunksFromGenerateTextResult(result: {
  providerMetadata?: Record<string, unknown>;
  sources?: ReadonlyArray<{
    sourceType?: string;
    url?: string;
    title?: string;
  }>;
}): RawGroundingChunk[] {
  const chunks: RawGroundingChunk[] = [];
  const googleMeta = result.providerMetadata?.google as
    | {
        groundingMetadata?: unknown;
        groundingMetadataPerRequest?: unknown[];
      }
    | undefined;

  if (googleMeta) {
    collectChunksFromGroundingMetadata(googleMeta.groundingMetadata, chunks);
    if (Array.isArray(googleMeta.groundingMetadataPerRequest)) {
      for (const reqMeta of googleMeta.groundingMetadataPerRequest) {
        collectChunksFromGroundingMetadata(reqMeta, chunks);
      }
    }
  }

  // Fallback ke `result.sources` (yang di AI SDK Google juga hanya berasal dari groundingChunks)
  if (chunks.length === 0 && Array.isArray(result.sources)) {
    for (const source of result.sources) {
      if (source.sourceType === "url" && typeof source.url === "string") {
        chunks.push({
          uri: source.url.trim(),
          title: typeof source.title === "string" ? source.title.trim() : null,
        });
      }
    }
  }

  const seen = new Set<string>();
  return chunks.filter((chunk) => {
    if (seen.has(chunk.uri)) return false;
    seen.add(chunk.uri);
    return true;
  });
}

export async function executeGeminiGroundedInteractionSearch(
  input: GroundingExecutionInput,
): Promise<GroundingExecutionOutput> {
  const googleProvider = createGeminiGoogleProvider(input.apiKey);

  return runGeminiProfileWithFallback(
    "reasoning",
    async ({ modelId, thinkingConfig }) => {
      const result = await generateText({
        model: googleProvider(modelId),
        temperature: 0,
        maxRetries: 0,
        abortSignal: AbortSignal.timeout(GROUNDING_ATTEMPT_TIMEOUT_MS),
        tools: {
          google_search: googleProvider.tools.googleSearch({}),
        },
        providerOptions: thinkingConfig
          ? { google: { thinkingConfig } }
          : undefined,
        system: input.system,
        prompt: input.prompt,
      });

      return {
        text: result.text,
        groundingChunks: extractGroundingChunksFromGenerateTextResult({
          providerMetadata: result.providerMetadata as
            | Record<string, unknown>
            | undefined,
          sources: result.sources as
            | ReadonlyArray<{
                sourceType?: string;
                url?: string;
                title?: string;
              }>
            | undefined,
        }),
      };
    },
    { logTag: `interaction-grounding-pass-${input.pass}` },
  );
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
    executeGroundedSearch: executeGeminiGroundedInteractionSearch,
    resolveRedirectUrl: (uri) => resolveGroundingRedirectUrl(uri),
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
