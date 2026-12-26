import { generateText } from "ai";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import {
  createGeminiGoogleProvider,
  runGeminiProfileWithFallback,
} from "@/lib/ai/gemini-models";
import {
  CONTEXTUAL_INTERACTION_CATEGORIES,
  CONTEXTUAL_OVERALL_STATUSES,
  normalizeContextualEntries,
  type ContextualDrugOutcome,
  type ContextualInteractionEntry,
  type ContextualInteractionType,
  type ContextualOverallStatus,
  type PendingContextualDrug,
} from "@/lib/clinical/contextual-interactions";
import { normalizeWhitespace } from "@/lib/drugs/normalize";
import {
  INTERACTION_CACHE_TTL_DAYS,
  INTERACTION_SEVERITIES,
  isGeminiProviderAuthError,
  MAX_GROUNDING_CONCURRENCY,
  resolveTavilyApiKey,
  TAVILY_SEARCH_ENDPOINT,
  type InteractionReferenceLink,
  type InteractionSourceTier,
} from "@/lib/services/interaction-lazy-cache";

const DAY_MS = 24 * 60 * 60 * 1000;
const TAVILY_TIMEOUT_MS = 9_000;
const OPENFDA_TIMEOUT_MS = 8_000;
const SYNTHESIS_TIMEOUT_MS = 22_000;
const MAX_DRUGS_COM_CHARS = 14_000;
const MAX_OPENFDA_CHARS = 7_000;
const MAX_SMPC_CHARS = 8_000;

export interface ContextualEvidenceItem {
  sourceKind: "drugs_com" | "openfda" | "smpc";
  title: string;
  url: string;
  domain: string;
  isSpecificInteractionPage: boolean;
  excerpt: string;
}

export interface CachedContextualInteractionRow {
  id: number;
  drug_norm: string;
  drug_display: string;
  interaction_type: ContextualInteractionType;
  overall_status: ContextualOverallStatus;
  entries: ContextualInteractionEntry[];
  reference_links: InteractionReferenceLink[];
  primary_source: string;
  source_tier: InteractionSourceTier;
  verified_at: string;
  updated_at: string;
}

export interface UpsertContextualInteractionPayload {
  drug_norm: string;
  drug_display: string;
  interaction_type: ContextualInteractionType;
  overall_status: ContextualOverallStatus;
  entries: ContextualInteractionEntry[];
  reference_links: InteractionReferenceLink[];
  primary_source: string;
  source_tier: InteractionSourceTier;
  verified_at: string;
}

export interface ContextualLazyCacheDeps {
  searchDrugsCom: (
    drug: PendingContextualDrug,
    type: ContextualInteractionType,
  ) => Promise<ContextualEvidenceItem[]>;
  fetchOpenFda: (
    drugUsan: string,
    type: ContextualInteractionType,
  ) => Promise<ContextualEvidenceItem[]>;
  searchSmpc: (
    drug: PendingContextualDrug,
    type: ContextualInteractionType,
  ) => Promise<ContextualEvidenceItem[]>;
  synthesize: (input: {
    apiKey: string;
    system: string;
    prompt: string;
  }) => Promise<string>;
  upsertCacheRow: (payload: UpsertContextualInteractionPayload) => Promise<void>;
  now: () => number;
}

const llmContextualEntrySchema = z.object({
  target_label_id: z.string().min(2).max(160),
  category: z.enum(CONTEXTUAL_INTERACTION_CATEGORIES),
  severity: z.enum(INTERACTION_SEVERITIES),
  summary_id: z.string().min(4).max(1200),
  mechanism_id: z.string().max(1000).nullable().optional(),
  clinical_effect_id: z.string().max(1000).nullable().optional(),
  management_id: z.string().min(4).max(1200),
  monitoring_parameters: z.array(z.string().max(120)).max(8).default([]),
});

const llmContextualOutputSchema = z.object({
  overall_status: z.enum(CONTEXTUAL_OVERALL_STATUSES),
  entries: z.array(llmContextualEntrySchema).max(20).default([]),
});

function parseSafeHttpUrl(raw: string): URL | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed;
  } catch {
    return null;
  }
}

function toSlugToken(input: string): string {
  return input
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

const DRUGS_COM_SINGLE_DRUG_QUALIFIERS = new Set<string>([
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
  "acetate",
  "nitrate",
  "bromide",
  "chloride",
  "oxide",
  "oral",
  "topical",
  "ophthalmic",
  "nasal",
  "injection",
  "intravenous",
  "extended",
  "release",
  "er",
  "xr",
  "sr",
  "cr",
  "dr",
  "tablets",
  "capsules",
  "cream",
  "gel",
  "ointment",
  "suspension",
  "solution",
  "syrup",
  "drops",
  "inhalation",
]);

function redactSensitiveErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, "[REDACTED_KEY]")
    .replace(/\b((?:api_key|key)=)[^&\s]+/gi, "$1[REDACTED]");
}

function truncateCleanly(text: string, maxChars: number): string {
  const cleaned = normalizeWhitespace(text);
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

/**
 * Strict Drugs.com URL gate:
 * - `food`: ONLY `/food-interactions/<slug>.html` matching the target drug
 * - `disease`: ONLY `/disease-interactions/<slug>.html` matching the target drug
 */
export function isSpecificDrugsComContextualUrl(
  rawUrl: string,
  type: ContextualInteractionType,
  drugTerms: readonly string[],
): boolean {
  const parsed = parseSafeHttpUrl(rawUrl);
  if (!parsed) return false;
  const host = parsed.hostname.toLowerCase().replace(/^(?:www|m|mobile)\./, "");
  if (host !== "drugs.com" && !host.endsWith(".drugs.com")) return false;

  const expectedPrefix =
    type === "food" ? "/food-interactions/" : "/disease-interactions/";
  const pathLower = parsed.pathname.toLowerCase();
  if (!pathLower.startsWith(expectedPrefix)) return false;

  const slugMatch = /^\/(?:food|disease)-interactions\/([^/]+?)(?:\.html?)?$/i.exec(
    pathLower,
  );
  if (!slugMatch?.[1]) return false;

  const slug = slugMatch[1].replace(/-index$/i, "");
  if (!slug || slug.includes("-and-") || slug.includes("-with-")) {
    return false;
  }

  const candidateSlugs = new Set(
    drugTerms.map(toSlugToken).filter((token) => token.length >= 3),
  );
  if (candidateSlugs.has(slug)) return true;

  for (const cand of candidateSlugs) {
    const prefix = `${cand}-`;
    if (!slug.startsWith(prefix)) continue;
    const trailingTokens = slug.slice(prefix.length).split("-").filter(Boolean);
    if (
      trailingTokens.length > 0 &&
      trailingTokens.every((token) => DRUGS_COM_SINGLE_DRUG_QUALIFIERS.has(token))
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Checks whether a cached contextual interaction record is missing or older than the 180-day TTL.
 */
export function isContextualCacheStale(
  verifiedAt: string | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (!verifiedAt) return true;
  const parsed = Date.parse(verifiedAt);
  if (Number.isNaN(parsed)) return true;
  return nowMs - parsed > INTERACTION_CACHE_TTL_DAYS * DAY_MS;
}

/**
 * Pass 1 grounding: queries Tavily strictly on drugs.com for drug-food or drug-disease pages.
 */
export async function searchTavilyDrugsComContextual(
  drug: PendingContextualDrug,
  type: ContextualInteractionType,
  options?: {
    env?: Record<string, string | undefined>;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  },
): Promise<ContextualEvidenceItem[]> {
  const apiKey = resolveTavilyApiKey(options?.env);
  if (!apiKey) return [];

  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? TAVILY_TIMEOUT_MS;
  const query =
    type === "food"
      ? `"${drug.usanName}" food alcohol interactions`
      : `"${drug.usanName}" disease interactions`;

  try {
    const response = await fetchImpl(TAVILY_SEARCH_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        query,
        search_depth: "advanced",
        include_domains: ["drugs.com"],
        include_raw_content: "markdown",
        include_answer: false,
        max_results: 4,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!response.ok) return [];
    const payload = (await response.json()) as {
      results?: Array<{
        title?: unknown;
        url?: unknown;
        content?: unknown;
        raw_content?: unknown;
      }>;
    };

    const matchTerms = [drug.usanName, drug.displayName, drug.drugNorm, ...drug.searchTerms];
    const items: ContextualEvidenceItem[] = [];

    for (const raw of payload.results ?? []) {
      const url = typeof raw.url === "string" ? raw.url.trim() : "";
      if (!url || !isSpecificDrugsComContextualUrl(url, type, matchTerms)) continue;

      const bodyText =
        typeof raw.raw_content === "string" && raw.raw_content.trim().length > 120
          ? raw.raw_content
          : typeof raw.content === "string"
            ? raw.content
            : "";
      if (bodyText.trim().length < 40) continue;

      items.push({
        sourceKind: "drugs_com",
        title:
          typeof raw.title === "string" && raw.title.trim()
            ? normalizeWhitespace(raw.title)
            : `${drug.displayName} — Drugs.com`,
        url,
        domain: "drugs.com",
        isSpecificInteractionPage: true,
        excerpt: truncateCleanly(bodyText, MAX_DRUGS_COM_CHARS),
      });
      break;
    }

    return items;
  } catch (error: unknown) {
    console.warn(
      `[contextual-interaction-lazy-cache] Pass 1 Tavily Drugs.com gagal untuk ${drug.drugNorm} (${type}): ${redactSensitiveErrorMessage(error)}`,
    );
    return [];
  }
}

const FOOD_SENTENCE_REGEX =
  /\b(?:food|meal|meals|empty\s+stomach|alcohol|ethanol|grapefruit|citrus|milk|dairy|calcium|iron|caffeine|coffee|tea|vitamin\s*k|cranberry|tyramine|potassium|salt\s+substitute|high[- ]fat|juice|beverage|dietary|supplement)\b/i;

function filterFoodRelevantParagraphs(rawBlocks: string[]): string {
  const sentences: string[] = [];
  for (const block of rawBlocks) {
    const parts = block
      .split(/(?<=[.!?])\s+|\n+/)
      .map((s) => normalizeWhitespace(s))
      .filter((s) => s.length >= 20 && FOOD_SENTENCE_REGEX.test(s));
    sentences.push(...parts);
  }
  return truncateCleanly(sentences.join(" "), MAX_OPENFDA_CHARS);
}

/**
 * Pass 2 fallback: extracts food-relevant or disease-contraindication excerpts from openFDA Drug Label API.
 */
export async function extractOpenFdaContextualEvidence(
  drugUsan: string,
  type: ContextualInteractionType,
  options?: {
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  },
): Promise<ContextualEvidenceItem[]> {
  const safe = normalizeWhitespace(drugUsan).replace(/["\\]/g, "");
  if (safe.length < 2) return [];

  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? OPENFDA_TIMEOUT_MS;
  const apiKey = process.env.OPENFDA_API_KEY?.trim();
  const keyParam = apiKey ? `&api_key=${encodeURIComponent(apiKey)}` : "";

  const searchClause = `openfda.generic_name:"${safe}" AND openfda.product_type:"HUMAN PRESCRIPTION DRUG"`;
  const url = `https://api.fda.gov/drug/label.json?search=${encodeURIComponent(searchClause)}&limit=3${keyParam}`;

  try {
    let response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) {
      const broadClause = `openfda.generic_name:"${safe}"`;
      response = await fetchImpl(
        `https://api.fda.gov/drug/label.json?search=${encodeURIComponent(broadClause)}&limit=3${keyParam}`,
        { signal: AbortSignal.timeout(timeoutMs) },
      );
      if (!response.ok) return [];
    }

    const json = (await response.json()) as {
      results?: Array<{
        set_id?: string;
        openfda?: { generic_name?: string[]; substance_name?: string[] };
        dosage_and_administration?: string[];
        drug_interactions?: string[];
        information_for_patients?: string[];
        contraindications?: string[];
        warnings_and_precautions?: string[];
        warnings?: string[];
        use_in_specific_populations?: string[];
      }>;
    };

    const best =
      (json.results ?? []).find(
        (r) => (r.openfda?.substance_name?.length ?? 1) === 1,
      ) ?? json.results?.[0];
    if (!best) return [];

    const setId = best.set_id?.trim();
    const citationUrl = setId
      ? `https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=${encodeURIComponent(setId)}`
      : `https://api.fda.gov/drug/label.json?search=${encodeURIComponent(`openfda.generic_name:"${safe}"`)}&limit=1`;

    let excerpt = "";
    if (type === "food") {
      const rawBlocks = [
        ...(best.drug_interactions ?? []),
        ...(best.dosage_and_administration ?? []),
        ...(best.information_for_patients ?? []),
      ];
      excerpt = filterFoodRelevantParagraphs(rawBlocks);
    } else {
      const sections = [
        best.contraindications?.length
          ? `CONTRAINDICATIONS: ${best.contraindications.join(" ")}`
          : "",
        best.warnings_and_precautions?.length
          ? `WARNINGS AND PRECAUTIONS: ${best.warnings_and_precautions.join(" ")}`
          : best.warnings?.length
            ? `WARNINGS: ${best.warnings.join(" ")}`
            : "",
        best.use_in_specific_populations?.length
          ? `USE IN SPECIFIC POPULATIONS: ${best.use_in_specific_populations.join(" ")}`
          : "",
      ].filter(Boolean);
      excerpt = truncateCleanly(sections.join("\n\n"), MAX_OPENFDA_CHARS);
    }

    if (excerpt.length < 30) return [];

    return [
      {
        sourceKind: "openfda",
        title: `${safe} — US FDA / DailyMed`,
        url: citationUrl,
        domain: setId ? "dailymed.nlm.nih.gov" : "api.fda.gov",
        isSpecificInteractionPage: false,
        excerpt,
      },
    ];
  } catch (error: unknown) {
    console.warn(
      `[contextual-interaction-lazy-cache] Pass 2 openFDA gagal untuk ${safe} (${type}): ${redactSensitiveErrorMessage(error)}`,
    );
    return [];
  }
}

/**
 * Pass 2 secondary fallback: queries Tavily on UK EMC / EMA SmPC documents.
 */
export async function searchTavilySmpcContextual(
  drug: PendingContextualDrug,
  type: ContextualInteractionType,
  options?: {
    env?: Record<string, string | undefined>;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  },
): Promise<ContextualEvidenceItem[]> {
  const apiKey = resolveTavilyApiKey(options?.env);
  if (!apiKey) return [];

  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? TAVILY_TIMEOUT_MS;
  const query =
    type === "food"
      ? `"${drug.displayName}" SmPC "4.5" food alcohol interaction`
      : `"${drug.displayName}" SmPC "4.3" contraindications "4.4" warnings`;

  try {
    const response = await fetchImpl(TAVILY_SEARCH_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        query,
        search_depth: "basic",
        include_domains: ["medicines.org.uk", "ema.europa.eu"],
        include_raw_content: "markdown",
        include_answer: false,
        max_results: 3,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!response.ok) return [];
    const payload = (await response.json()) as {
      results?: Array<{
        title?: unknown;
        url?: unknown;
        content?: unknown;
        raw_content?: unknown;
      }>;
    };

    const lowerTerms = [drug.displayName, drug.usanName, drug.drugNorm].map((t) =>
      t.toLowerCase(),
    );
    for (const raw of payload.results ?? []) {
      const url = typeof raw.url === "string" ? raw.url.trim() : "";
      const parsed = parseSafeHttpUrl(url);
      if (!parsed) continue;
      const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
      if (
        host !== "medicines.org.uk" &&
        !host.endsWith(".medicines.org.uk") &&
        host !== "ema.europa.eu" &&
        !host.endsWith(".ema.europa.eu")
      ) {
        continue;
      }
      const title = typeof raw.title === "string" ? normalizeWhitespace(raw.title) : "";
      const text =
        typeof raw.raw_content === "string" && raw.raw_content.trim().length > 100
          ? raw.raw_content
          : typeof raw.content === "string"
            ? raw.content
            : "";
      if (text.trim().length < 40) continue;
      const headerLower = `${title} ${text.slice(0, 300)}`.toLowerCase();
      if (!lowerTerms.some((term) => term.length >= 3 && headerLower.includes(term))) {
        continue;
      }
      return [
        {
          sourceKind: "smpc",
          title: title || `${drug.displayName} — SmPC UK/EMA`,
          url,
          domain: host,
          isSpecificInteractionPage: false,
          excerpt: truncateCleanly(text, MAX_SMPC_CHARS),
        },
      ];
    }

    return [];
  } catch (error: unknown) {
    console.warn(
      `[contextual-interaction-lazy-cache] Pass 2 Tavily SmPC gagal untuk ${drug.drugNorm} (${type}): ${redactSensitiveErrorMessage(error)}`,
    );
    return [];
  }
}

function buildContextualSystemPrompt(type: ContextualInteractionType): string {
  const focusLabel =
    type === "food"
      ? "interaksi OBAT–MAKANAN, minuman, alkohol, kafein, dan suplemen nutrisi"
      : "interaksi OBAT–PENYAKIT (kontraindikasi dan perhatian klinis pada kondisi/penyakit pasien)";

  return [
    "Anda adalah apoteker klinis senior yang menyusun analisis interaksi obat untuk sistem pendukung keputusan klinis (CDSS) dalam Bahasa Indonesia baku kefarmasian.",
    "ATURAN KESELAMATAN MUTLAK:",
    `1. Evaluasi HANYA ${focusLabel} berdasarkan bukti resmi yang disertakan pada prompt. ABAIKAN interaksi antar-obat (drug-drug) karena sudah ditangani pada tab terpisah.`,
    "2. Ekstrak SEMUA item interaksi yang tertulis secara eksplisit pada bukti (tanpa mengarang di luar sumber). Pertahankan SEMUA angka klinis (jeda jam, ambang CrCl/eGFR, dosis, kadar lab) secara persis.",
    "3. Gunakan skala keparahan standar: 'major' (kontraindikasi / hindari kombinasi / risiko tinggi), 'moderate' (perlu penyesuaian/pemantauan ketat), 'minor' (risiko ringan), 'none', atau 'unknown'.",
    "4. Bila bukti secara eksplisit menyatakan tidak ada interaksi makanan/penyakit bermakna (mis. 'No food interactions were found'), kembalikan `overall_status: 'none'` dan `entries: []`.",
    "5. Bila bukti tidak memuat data interaksi langsung yang memadai, kembalikan `overall_status: 'unknown'` dan `entries: []`.",
    "6. Tulis seluruh teks dalam Bahasa Indonesia profesional untuk apoteker (bukan imbauan awam seperti 'konsultasikan dengan dokter').",
    "7. DILARANG menyertakan URL apa pun di dalam output JSON. Kembalikan HANYA objek JSON murni yang valid.",
  ].join("\n");
}

function buildContextualUserPrompt(
  drug: PendingContextualDrug,
  type: ContextualInteractionType,
  evidence: readonly ContextualEvidenceItem[],
): string {
  const contextText = evidence
    .map((item, idx) => `[BUKTI ${idx + 1} — ${item.title}]\n${item.excerpt}`)
    .join("\n\n");

  const allowedCategory =
    type === "food"
      ? '"food" | "beverage" | "alcohol" | "supplement"'
      : '"disease"';

  return [
    `Susun daftar interaksi ${type === "food" ? "OBAT–MAKANAN / MINUMAN / ALKOHOL" : "OBAT–PENYAKIT / KONDISI KLINIS"} untuk zat aktif "${drug.displayName}" (USAN: "${drug.usanName}") dari bukti resmi berikut:`,
    "",
    contextText,
    "",
    "Kembalikan HANYA JSON valid dengan struktur persis berikut:",
    "{",
    '  "overall_status": "has_interactions" | "none" | "unknown",',
    '  "entries": [',
    "    {",
    `      "target_label_id": "${type === "food" ? "Nama makanan/minuman/alkohol dalam Bahasa Indonesia" : "Nama penyakit/kondisi klinis dalam Bahasa Indonesia"}",`,
    `      "category": ${allowedCategory},`,
    '      "severity": "major" | "moderate" | "minor" | "none" | "unknown",',
    '      "summary_id": "Ringkasan klinis 1-2 kalimat Bahasa Indonesia.",',
    '      "mechanism_id": "Mekanisme singkat (atau null).",',
    '      "clinical_effect_id": "Dampak klinis (atau null).",',
    '      "management_id": "Rekomendasi praktis apoteker (jeda minum, pantau parameter, atau hindari).",',
    '      "monitoring_parameters": ["Parameter lab atau gejala yang dipantau"]',
    "    }",
    "  ]",
    "}",
  ].join("\n");
}

function parseLlmContextualJson(
  rawText: string,
  drugNorm: string,
  type: ContextualInteractionType,
): {
  overallStatus: ContextualOverallStatus;
  entries: ContextualInteractionEntry[];
} | null {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    try {
      parsed = JSON.parse(cleaned.slice(start, end + 1));
    } catch {
      return null;
    }
  }

  const validated = llmContextualOutputSchema.safeParse(parsed);
  if (!validated.success) return null;

  const mappedEntries = validated.data.entries.map((item) => ({
    targetLabelId: item.target_label_id,
    category: item.category,
    severity: item.severity,
    summaryId: item.summary_id,
    mechanismId: item.mechanism_id?.trim() || null,
    clinicalEffectId: item.clinical_effect_id?.trim() || null,
    managementId: item.management_id,
    monitoringParameters: item.monitoring_parameters
      .map((param) => param.trim())
      .filter((param) => param.length > 0),
  }));

  const normalizedEntries = normalizeContextualEntries(drugNorm, type, mappedEntries);
  const overallStatus: ContextualOverallStatus =
    normalizedEntries.length > 0
      ? "has_interactions"
      : validated.data.overall_status === "has_interactions"
        ? "unknown"
        : validated.data.overall_status;

  return { overallStatus, entries: normalizedEntries };
}

function buildReferenceLinksFromEvidence(
  evidence: readonly ContextualEvidenceItem[],
): InteractionReferenceLink[] {
  const seen = new Set<string>();
  const links: InteractionReferenceLink[] = [];
  for (const item of evidence) {
    const parsed = parseSafeHttpUrl(item.url);
    if (!parsed) continue;
    const href = parsed.toString();
    const key = href.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    links.push({
      title: item.title,
      url: href,
      resolvedUrl: href,
      domain: item.domain,
      isSpecificInteractionPage: item.isSpecificInteractionPage,
      verifiedFromGrounding: true,
    });
  }
  return links;
}

/**
 * Maps a cached `drug_contextual_interactions` row into a `ContextualDrugOutcome`.
 */
export function mapCachedContextualRowToOutcome(
  row: CachedContextualInteractionRow,
  drug: PendingContextualDrug,
): ContextualDrugOutcome {
  return {
    drugNorm: row.drug_norm,
    drugDisplay: drug.displayName || row.drug_display,
    drugUsan: drug.usanName,
    interactionType: row.interaction_type,
    overallStatus: row.overall_status,
    verificationStatus: "verified",
    entries: normalizeContextualEntries(row.drug_norm, row.interaction_type, row.entries),
    sourceBrands: drug.sourceBrands,
    referenceLinks: Array.isArray(row.reference_links) ? row.reference_links : [],
    primarySource: row.primary_source,
    sourceTier: row.source_tier,
    fromCache: true,
    verifiedAt: row.verified_at,
  };
}

function buildUnverifiedContextualOutcome(
  drug: PendingContextualDrug,
  type: ContextualInteractionType,
): ContextualDrugOutcome {
  return {
    drugNorm: drug.drugNorm,
    drugDisplay: drug.displayName,
    drugUsan: drug.usanName,
    interactionType: type,
    overallStatus: "unknown",
    verificationStatus: "unverified",
    entries: [],
    sourceBrands: drug.sourceBrands,
    referenceLinks: [],
    primarySource: "Belum Terverifikasi",
    sourceTier: null,
    fromCache: false,
    verifiedAt: null,
  };
}

/**
 * Executes 2-pass grounding (Pass 1 Drugs.com -> Pass 2 openFDA / SmPC) followed by
 * temperature-0 Gemini synthesis and deterministic cache upsert for a single drug.
 */
export async function resolveContextualDrugWithLazyCache(params: {
  drug: PendingContextualDrug;
  type: ContextualInteractionType;
  apiKey: string;
  deps: ContextualLazyCacheDeps;
}): Promise<ContextualDrugOutcome> {
  const { drug, type, apiKey, deps } = params;

  let evidence = await deps.searchDrugsCom(drug, type);
  let sourceTier: InteractionSourceTier = "drugs_com";
  let primarySource = "Drugs.com";

  if (evidence.length === 0) {
    sourceTier = "secondary_clinical";
    const openFdaEvidence = await deps.fetchOpenFda(drug.usanName, type);
    if (openFdaEvidence.length > 0) {
      evidence = openFdaEvidence;
      primarySource = "US FDA / DailyMed";
    } else {
      const smpcEvidence = await deps.searchSmpc(drug, type);
      if (smpcEvidence.length > 0) {
        evidence = smpcEvidence;
        primarySource = "SmPC UK/EMA";
      }
    }
  }

  if (evidence.length === 0) {
    return buildUnverifiedContextualOutcome(drug, type);
  }

  let rawJson: string;
  try {
    rawJson = await deps.synthesize({
      apiKey,
      system: buildContextualSystemPrompt(type),
      prompt: buildContextualUserPrompt(drug, type, evidence),
    });
  } catch (error) {
    if (isGeminiProviderAuthError(error)) {
      throw error;
    }
    console.warn(
      `[contextual-interaction-lazy-cache] Sintesis Gemini gagal untuk ${drug.drugNorm} (${type}): ${redactSensitiveErrorMessage(error)}`,
    );
    return buildUnverifiedContextualOutcome(drug, type);
  }

  const parsed = parseLlmContextualJson(rawJson, drug.drugNorm, type);
  if (!parsed) {
    return buildUnverifiedContextualOutcome(drug, type);
  }

  const referenceLinks = buildReferenceLinksFromEvidence(evidence);
  const verifiedAt = new Date(deps.now()).toISOString();

  await deps.upsertCacheRow({
    drug_norm: drug.drugNorm,
    drug_display: drug.displayName,
    interaction_type: type,
    overall_status: parsed.overallStatus,
    entries: parsed.entries,
    reference_links: referenceLinks,
    primary_source: primarySource,
    source_tier: sourceTier,
    verified_at: verifiedAt,
  });

  return {
    drugNorm: drug.drugNorm,
    drugDisplay: drug.displayName,
    drugUsan: drug.usanName,
    interactionType: type,
    overallStatus: parsed.overallStatus,
    verificationStatus: "verified",
    entries: parsed.entries,
    sourceBrands: drug.sourceBrands,
    referenceLinks,
    primarySource,
    sourceTier,
    fromCache: false,
    verifiedAt,
  };
}

/**
 * Resolves multiple pending drugs concurrently up to `MAX_GROUNDING_CONCURRENCY` (default 2).
 */
export async function resolveContextualDrugsWithConcurrency(params: {
  drugs: readonly PendingContextualDrug[];
  type: ContextualInteractionType;
  apiKey: string;
  deps: ContextualLazyCacheDeps;
  concurrency?: number;
}): Promise<ContextualDrugOutcome[]> {
  const { drugs, type, apiKey, deps } = params;
  if (drugs.length === 0) return [];
  const limit = Math.max(1, params.concurrency ?? MAX_GROUNDING_CONCURRENCY);
  const results = new Array<ContextualDrugOutcome>(drugs.length);
  let cursor = 0;

  const worker = async () => {
    while (cursor < drugs.length) {
      const idx = cursor;
      cursor += 1;
      results[idx] = await resolveContextualDrugWithLazyCache({
        drug: drugs[idx]!,
        type,
        apiKey,
        deps,
      });
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(limit, drugs.length) }, () => worker()),
  );
  return results;
}

/**
 * Fetches cached contextual interaction records in bulk for a list of normalized drug names.
 */
export async function fetchCachedContextualBatch(
  supabaseAdmin: SupabaseClient,
  type: ContextualInteractionType,
  drugNorms: readonly string[],
): Promise<CachedContextualInteractionRow[]> {
  if (drugNorms.length === 0) return [];
  const { data, error } = await supabaseAdmin
    .from("drug_contextual_interactions")
    .select(
      "id, drug_norm, drug_display, interaction_type, overall_status, entries, reference_links, primary_source, source_tier, verified_at, updated_at",
    )
    .eq("interaction_type", type)
    .in("drug_norm", [...drugNorms]);

  if (error) {
    console.warn(
      "[contextual-interaction-lazy-cache] Gagal baca cache Supabase:",
      error.message,
    );
    return [];
  }
  if (!Array.isArray(data)) return [];
  return data as CachedContextualInteractionRow[];
}

/**
 * Builds default production dependencies for contextual interaction grounding and Supabase caching.
 */
export function createDefaultContextualLazyCacheDeps(
  supabaseAdmin: SupabaseClient,
): ContextualLazyCacheDeps {
  return {
    searchDrugsCom: (drug, type) => searchTavilyDrugsComContextual(drug, type),
    fetchOpenFda: (drugUsan, type) => extractOpenFdaContextualEvidence(drugUsan, type),
    searchSmpc: (drug, type) => searchTavilySmpcContextual(drug, type),
    synthesize: async ({ apiKey, system, prompt }) => {
      const googleProvider = createGeminiGoogleProvider(apiKey);
      return runGeminiProfileWithFallback(
        "reasoning",
        async ({ modelId, thinkingConfig }) => {
          const response = await generateText({
            model: googleProvider(modelId),
            temperature: 0,
            maxRetries: 0,
            abortSignal: AbortSignal.timeout(SYNTHESIS_TIMEOUT_MS),
            providerOptions: thinkingConfig
              ? { google: { thinkingConfig } }
              : undefined,
            system,
            prompt,
          });
          return response.text;
        },
        { logTag: "contextual-interaction-lazy-cache" },
      );
    },
    upsertCacheRow: async (payload) => {
      const { error } = await supabaseAdmin
        .from("drug_contextual_interactions")
        .upsert(payload, { onConflict: "drug_norm,interaction_type" });
      if (error) {
        console.warn(
          `[contextual-interaction-lazy-cache] Gagal simpan cache ${payload.drug_norm} (${payload.interaction_type}):`,
          error.message,
        );
      }
    },
    now: () => Date.now(),
  };
}
