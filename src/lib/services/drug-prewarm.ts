import type { SupabaseClient } from "@supabase/supabase-js";
import { MISSING_REFERENCE_FALLBACK } from "@/lib/ai/schemas";
import { CURRENT_MONOGRAPH_SCHEMA_VERSION } from "@/lib/clinical/monograph-dosing";
import { canonicalizeIngredientName, slugify } from "@/lib/drugs/normalize";
import {
  CLINICAL_REFRESH_TTL_DAYS,
  discoverGenericDrug,
  isClinicalSyncStale,
  isOtcConsumerBoilerplate,
  refreshIngredientClinicalProfile,
  type ActiveIngredientRecord,
  type DrugLazyCacheDeps,
} from "@/lib/services/drug-lazy-cache";

export type PrewarmPriority = "popular" | "linked" | "all";
export type PrewarmCandidateTier = "linked" | "popular" | "remaining";

export interface PrewarmBatchOptions {
  priority: PrewarmPriority;
  limit: number;
  delayMs: number;
  refreshIncomplete: boolean;
  dryRun: boolean;
  help?: boolean;
}

export const MAX_CONSECUTIVE_RATE_LIMIT_ERRORS = 3;

export const ACTIVE_INGREDIENT_PREWARM_COLUMNS =
  "id, slug, base_name_norm, route_group, route_label_id, inn_name, usan_name, rxcui, atc_code, drug_class, indications, adult_dosing, pediatric_dosing, renal_hepatic_adjustment, adverse_effects, pregnancy_profile, lactation_profile, raw_openfda_interactions, source_citations, dosing_profile, section_citations, monograph_schema_version, needs_review, clinical_synced_at";

/**
 * Daftar 75 zat aktif paling sering dicari di apotek, klinik, dan puskesmas Indonesia.
 * Digunakan pada mode `popular` dan lapis kedua mode `all` (`linked -> popular -> remaining`).
 */
export const POPULAR_INDONESIAN_DRUGS: readonly string[] = [
  "Paracetamol",
  "Amoxicillin",
  "Amlodipine",
  "Metformin",
  "Omeprazole",
  "Cetirizine",
  "Ibuprofen",
  "Simvastatin",
  "Captopril",
  "Salbutamol",
  "Lansoprazole",
  "Ciprofloxacin",
  "Dexamethasone",
  "Azithromycin",
  "Glimepiride",
  "Candesartan",
  "Bisoprolol",
  "Atorvastatin",
  "Furosemide",
  "Ranitidine",
  "Cefadroxil",
  "Cefixime",
  "Methylprednisolone",
  "Loratadine",
  "Allopurinol",
  "Meloxicam",
  "Diclofenac",
  "Mefenamic acid",
  "Metoclopramide",
  "Ondansetron",
  "Gabapentin",
  "Pregabalin",
  "Clopidogrel",
  "Aspirin",
  "Losartan",
  "Valsartan",
  "Spironolactone",
  "Hydrochlorothiazide",
  "Levofloxacin",
  "Clindamycin",
  "Metronidazole",
  "Acyclovir",
  "Fluconazole",
  "Ketoconazole",
  "Nystatin",
  "Loperamide",
  "Attapulgite",
  "Sucralfate",
  "Esomeprazole",
  "Pantoprazole",
  "Cyanocobalamin",
  "Folic acid",
  "Zinc sulfate",
  "Prednisone",
  "Betahistine",
  "Flunarizine",
  "Alprazolam",
  "Diazepam",
  "Fluoxetine",
  "Sertraline",
  "Domperidone",
  "Ambroxol",
  "Acetylcysteine",
  "Chlorpheniramine",
  "Pseudoephedrine",
  "Guaifenesin",
  "Dextromethorphan",
  "Piroxicam",
  "Ketoprofen",
  "Tramadol",
  "Glibenclamide",
  "Rosuvastatin",
  "Fenofibrate",
  "Nifedipine",
  "Warfarin",
] as const;

const INDONESIAN_OTC_BOILERPLATE_PATTERNS: readonly RegExp[] = [
  /\b(?:jika|apabila|bila)\s+hamil\s+(?:atau|dan)\s+menyusui\s*,?\s*(?:tanyakan|konsultasikan|hubungi)\b/i,
  /\b(?:tanyakan|konsultasikan)\s+(?:kepada|dengan)\s+(?:dokter|apoteker|tenaga\s+(?:medis|kesehatan)|profesional\s+kesehatan)\s+sebelum\s+(?:menggunakan|penggunaan)\b/i,
  /\bhentikan\s+penggunaan\s+dan\s+(?:tanyakan|hubungi)\s+dokter\b/i,
  /\bjauhkan\s+dari\s+jangkauan\s+anak(?:-anak)?\b/i,
];

const INDONESIAN_CLINICAL_SUBSTANCE_PATTERNS: readonly RegExp[] = [
  /\b(?:plasenta|diekskresikan\s+(?:ke\s+)?(?:dalam\s+)?asi|kadar\s+(?:dalam\s+)?asi|studi\s+(?:hewan|manusia|klinis|epidemiologi)|teratogen(?:ik|isitas)?|duktus\s+arteriosus|oligohidramnion|malformasi|cacat\s+lahir|trimester|waktu\s+paruh|farmakokinetik|paparan\s+bayi|dosis\s+relatif\s+bayi|kategori\s+[abcdx]\b|mg\/kg|mcg\/mL|ng\/mL|penyesuaian\s+dosis)\b/i,
];

export function isIndonesianOrEnglishOtcBoilerplate(text: string | null | undefined): boolean {
  if (!text) return false;
  if (isOtcConsumerBoilerplate(text)) return true;

  const cleaned = text.replace(/\s+/g, " ").trim();
  if (!cleaned) return false;

  const hasIdBoilerplate = INDONESIAN_OTC_BOILERPLATE_PATTERNS.some((pattern) =>
    pattern.test(cleaned),
  );
  if (!hasIdBoilerplate) return false;

  const hasIdSubstance = INDONESIAN_CLINICAL_SUBSTANCE_PATTERNS.some((pattern) =>
    pattern.test(cleaned),
  );
  return !hasIdSubstance;
}

function isNonEmptySubstantiveText(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const cleaned = value.replace(/\s+/g, " ").trim();
  if (!cleaned) return false;
  return cleaned.toLowerCase() !== MISSING_REFERENCE_FALLBACK.toLowerCase();
}

export type IncompleteReason =
  | "uncached"
  | "stale_180d"
  | "outdated_schema"
  | "missing_fda_pregnancy"
  | "incomplete_lactation"
  | "otc_boilerplate";

export interface IngredientCompletenessAssessment {
  complete: boolean;
  reasons: IncompleteReason[];
}

export function inspectIngredientCompleteness(
  ingredient: ActiveIngredientRecord | null,
  options: { nowMs?: number; refreshIncomplete: boolean },
): IngredientCompletenessAssessment {
  const nowMs = options.nowMs ?? Date.now();

  if (!ingredient || !ingredient.clinical_synced_at) {
    return { complete: false, reasons: ["uncached"] };
  }

  if (isClinicalSyncStale(ingredient.clinical_synced_at, nowMs)) {
    return { complete: false, reasons: ["stale_180d"] };
  }

  if (!options.refreshIncomplete) {
    return { complete: true, reasons: [] };
  }

  const reasons: IncompleteReason[] = [];

  // 1. Cek kelengkapan struktur FDA Pregnancy (`pregnancy_profile.fda`)
  const pregProfile =
    ingredient.pregnancy_profile && typeof ingredient.pregnancy_profile === "object"
      ? ingredient.pregnancy_profile
      : null;
  const rawFda =
    pregProfile && pregProfile.fda && typeof pregProfile.fda === "object"
      ? (pregProfile.fda as Record<string, unknown>)
      : null;
  const fdaFormat =
    rawFda && typeof rawFda.format === "string" ? rawFda.format.trim().toLowerCase() : "";
  const hasValidFdaStructure =
    rawFda !== null &&
    (fdaFormat === "legacy_letter" || fdaFormat === "pllr" || fdaFormat === "unavailable");

  if (!hasValidFdaStructure) {
    reasons.push("missing_fda_pregnancy");
  }

  // 2. Cek kelengkapan teks `lactation_profile`
  const lactProfile =
    ingredient.lactation_profile && typeof ingredient.lactation_profile === "object"
      ? ingredient.lactation_profile
      : null;
  const lactSource =
    lactProfile && typeof lactProfile.source === "string"
      ? lactProfile.source.trim().toLowerCase()
      : "";
  const lactStatus =
    lactProfile && typeof lactProfile.status === "string"
      ? lactProfile.status.trim().toLowerCase()
      : "";
  const lactSummary =
    lactProfile && typeof lactProfile.summary === "string" ? lactProfile.summary : null;
  const hasLactMedReference = Boolean(
    lactProfile &&
      ((typeof lactProfile.accession_id === "string" && lactProfile.accession_id.trim()) ||
        (typeof lactProfile.lactmed_url === "string" && lactProfile.lactmed_url.trim()) ||
        (typeof lactProfile.url === "string" && /ncbi\.nlm\.nih\.gov\/books\/NBK/i.test(lactProfile.url))),
  );

  const hasModernLactationSchema =
    (lactSource === "lactmed" || lactSource === "openfda" || lactSource === "unavailable") &&
    lactStatus.length > 0;

  let lactationIncomplete = false;
  if (!lactProfile || !hasModernLactationSchema) {
    lactationIncomplete = true;
  } else if (
    (lactSource === "lactmed" || lactSource === "openfda") &&
    !isNonEmptySubstantiveText(lactSummary)
  ) {
    lactationIncomplete = true;
  } else if (hasLactMedReference && lactSource !== "lactmed") {
    // Entri LactMed (NBK) ada, tetapi dulu gagal menarik teks profesionalnya
    lactationIncomplete = true;
  }

  if (lactationIncomplete) {
    reasons.push("incomplete_lactation");
  }

  // 3. Cek apakah masih mengandung boilerplate konsumen OTC
  const textsToCheck: Array<string | null | undefined> = [
    typeof rawFda?.raw_text === "string" ? rawFda.raw_text : null,
    typeof rawFda?.risk_summary_id === "string" ? rawFda.risk_summary_id : null,
    typeof pregProfile?.openfda_summary === "string" ? pregProfile.openfda_summary : null,
    typeof pregProfile?.source === "string" && !pregProfile.source.toLowerCase().includes("tga")
      ? typeof pregProfile.safety_statement === "string"
        ? pregProfile.safety_statement
        : null
      : null,
    typeof lactProfile?.raw_text === "string" ? lactProfile.raw_text : null,
    lactSummary,
    ingredient.indications,
    ingredient.adult_dosing,
  ];

  if (textsToCheck.some((text) => isIndonesianOrEnglishOtcBoilerplate(text))) {
    reasons.push("otc_boilerplate");
  }

  // 4. Cek apakah skema monografi masih versi lama (< CURRENT_MONOGRAPH_SCHEMA_VERSION)
  if (
    typeof ingredient.monograph_schema_version === "number" &&
    ingredient.monograph_schema_version < CURRENT_MONOGRAPH_SCHEMA_VERSION
  ) {
    reasons.push("outdated_schema");
  }

  return {
    complete: reasons.length === 0,
    reasons,
  };
}

export function hasExternalClinicalReference(ingredient: ActiveIngredientRecord): boolean {
  const citations = Array.isArray(ingredient.source_citations)
    ? ingredient.source_citations
    : [];
  const hasOfficialCitation = citations.some((item) => {
    const source = typeof item?.source === "string" ? item.source.toLowerCase() : "";
    return source.includes("openfda") || source.includes("lactmed");
  });

  if (hasOfficialCitation) return true;

  return (
    isNonEmptySubstantiveText(ingredient.indications) ||
    isNonEmptySubstantiveText(ingredient.adult_dosing)
  );
}

function extractStatusCodeDeep(error: unknown, depth = 0): number | null {
  if (!error || typeof error !== "object" || depth > 5) return null;
  const rec = error as Record<string, unknown>;
  if (typeof rec.statusCode === "number") return rec.statusCode;
  if (typeof rec.status === "number") return rec.status;
  if (rec.response && typeof rec.response === "object") {
    const nested = extractStatusCodeDeep(rec.response, depth + 1);
    if (nested !== null) return nested;
  }
  if (rec.lastError) {
    const nested = extractStatusCodeDeep(rec.lastError, depth + 1);
    if (nested !== null) return nested;
  }
  if (rec.cause) {
    return extractStatusCodeDeep(rec.cause, depth + 1);
  }
  return null;
}

const QUOTA_OR_RATE_LIMIT_MESSAGE_PATTERNS: readonly RegExp[] = [
  /\b429\b/,
  /\btoo\s+many\s+requests\b/i,
  /\brate[\s_-]?limit/i,
  /\bresource[_\s-]?exhausted\b/i,
  /\bquota\b/i,
];

export function isQuotaOrRateLimitError(error: unknown): boolean {
  const statusCode = extractStatusCodeDeep(error);
  if (statusCode === 429) return true;

  const messageParts: string[] = [];
  let cursor: unknown = error;
  for (let i = 0; i < 4 && cursor; i++) {
    if (cursor instanceof Error) {
      messageParts.push(cursor.message);
      cursor = (cursor as { cause?: unknown }).cause ?? (cursor as { lastError?: unknown }).lastError;
    } else if (typeof cursor === "string") {
      messageParts.push(cursor);
      break;
    } else if (typeof cursor === "object") {
      const rec = cursor as Record<string, unknown>;
      if (typeof rec.message === "string") messageParts.push(rec.message);
      cursor = rec.cause ?? rec.lastError;
    } else {
      break;
    }
  }

  const combined = messageParts.join(" | ");
  return QUOTA_OR_RATE_LIMIT_MESSAGE_PATTERNS.some((pattern) => pattern.test(combined));
}

export function formatIngredientStatusDetail(ingredient: ActiveIngredientRecord): string {
  const parts: string[] = [];

  const pregProfile =
    ingredient.pregnancy_profile && typeof ingredient.pregnancy_profile === "object"
      ? ingredient.pregnancy_profile
      : null;
  const rawFda =
    pregProfile && pregProfile.fda && typeof pregProfile.fda === "object"
      ? (pregProfile.fda as Record<string, unknown>)
      : null;

  if (rawFda) {
    if (rawFda.format === "legacy_letter" && typeof rawFda.category === "string") {
      parts.push(`FDA: ${rawFda.category}`);
    } else if (rawFda.format === "pllr") {
      parts.push("FDA: PLLR");
    } else {
      parts.push("FDA: -");
    }
  }

  const lactProfile =
    ingredient.lactation_profile && typeof ingredient.lactation_profile === "object"
      ? ingredient.lactation_profile
      : null;
  if (lactProfile) {
    const src = typeof lactProfile.source === "string" ? lactProfile.source : "unknown";
    const level =
      typeof lactProfile.safety_level === "string" ? lactProfile.safety_level : "-";
    parts.push(`Menyusui: ${level} (${src})`);
  }

  if (ingredient.needs_review) {
    parts.push("needs_review=true");
  }

  return parts.join(" | ") || "tersinkron";
}

export interface PrewarmCandidate {
  queryName: string;
  existing: ActiveIngredientRecord | null;
  tier?: PrewarmCandidateTier;
  linkedBrandCount?: number;
}

export interface IngredientSynonymLink {
  ingredient_id: string;
  synonym_term: string;
}

export interface BuildPrewarmCandidatesParams {
  priority: PrewarmPriority;
  allIngredients: readonly ActiveIngredientRecord[];
  allSynonyms: readonly IngredientSynonymLink[];
  linkedBrandCounts: ReadonlyMap<string, number>;
  popularDrugNames?: readonly string[];
}

/**
 * Menyusun antrean kandidat pre-warm secara deterministik tanpa duplikasi:
 * - `linked`: hanya zat aktif yang tertaut ke merek lokal (diurutkan jumlah merek terbanyak -> nama A-Z).
 * - `popular`: 75 zat aktif populer Indonesia (dicocokkan ke DB lokal jika ada).
 * - `all`: `linked` -> 75 zat aktif `popular` (selain yang sudah di `linked`) -> sisa `active_ingredients` (TGA, A-Z).
 */
export function buildPrioritizedPrewarmCandidates(
  params: BuildPrewarmCandidatesParams,
): PrewarmCandidate[] {
  const {
    priority,
    allIngredients,
    allSynonyms,
    linkedBrandCounts,
    popularDrugNames = POPULAR_INDONESIAN_DRUGS,
  } = params;

  const byId = new Map<string, ActiveIngredientRecord>();
  const bySlug = new Map<string, ActiveIngredientRecord>();
  const byLowerName = new Map<string, ActiveIngredientRecord>();
  const byLowerSynonym = new Map<string, ActiveIngredientRecord>();

  for (const row of allIngredients) {
    byId.set(row.id, row);
    bySlug.set(row.slug.toLowerCase(), row);
    byLowerName.set(row.inn_name.toLowerCase(), row);
  }

  for (const row of allIngredients) {
    if (row.usan_name) {
      const lowerUsan = row.usan_name.toLowerCase();
      if (!byLowerName.has(lowerUsan)) {
        byLowerName.set(lowerUsan, row);
      }
    }
  }

  for (const syn of allSynonyms) {
    const target = byId.get(syn.ingredient_id);
    if (target) {
      const lowerSyn = syn.synonym_term.toLowerCase();
      if (!byLowerSynonym.has(lowerSyn)) {
        byLowerSynonym.set(lowerSyn, target);
      }
    }
  }

  const seenIds = new Set<string>();
  const seenSlugs = new Set<string>();

  const markSeen = (row: ActiveIngredientRecord | null, canonicalSlug: string): void => {
    if (row) {
      seenIds.add(row.id);
      seenSlugs.add(row.slug.toLowerCase());
      const rowCanonical = canonicalizeIngredientName(row.inn_name);
      if (rowCanonical.slug) seenSlugs.add(rowCanonical.slug);
    }
    if (canonicalSlug) {
      seenSlugs.add(canonicalSlug);
    }
  };

  const buildLinkedCandidates = (): PrewarmCandidate[] => {
    const sorted = allIngredients
      .filter((row) => (linkedBrandCounts.get(row.id) ?? 0) > 0)
      .sort((a, b) => {
        const countDiff = (linkedBrandCounts.get(b.id) ?? 0) - (linkedBrandCounts.get(a.id) ?? 0);
        if (countDiff !== 0) return countDiff;
        return a.inn_name.localeCompare(b.inn_name);
      });

    const list: PrewarmCandidate[] = [];
    for (const row of sorted) {
      if (seenIds.has(row.id)) continue;
      markSeen(row, row.slug.toLowerCase());
      list.push({
        queryName: row.inn_name,
        existing: row,
        tier: "linked",
        linkedBrandCount: linkedBrandCounts.get(row.id) ?? 0,
      });
    }
    return list;
  };

  const buildPopularCandidates = (): PrewarmCandidate[] => {
    const list: PrewarmCandidate[] = [];
    for (const rawName of popularDrugNames) {
      const canonical = canonicalizeIngredientName(rawName);
      const rawSlug = slugify(rawName);
      const matched =
        bySlug.get(rawSlug) ??
        bySlug.get(canonical.slug) ??
        byLowerName.get(rawName.toLowerCase()) ??
        byLowerName.get(canonical.innName.toLowerCase()) ??
        (canonical.usanName ? byLowerName.get(canonical.usanName.toLowerCase()) : undefined) ??
        byLowerSynonym.get(rawName.toLowerCase()) ??
        null;

      if (matched) {
        if (seenIds.has(matched.id)) continue;
        markSeen(matched, canonical.slug);
        list.push({
          queryName: matched.inn_name,
          existing: matched,
          tier: "popular",
          linkedBrandCount: linkedBrandCounts.get(matched.id) ?? 0,
        });
      } else {
        if (seenSlugs.has(canonical.slug) || seenSlugs.has(rawSlug)) continue;
        markSeen(null, canonical.slug || rawSlug);
        list.push({
          queryName: rawName,
          existing: null,
          tier: "popular",
          linkedBrandCount: 0,
        });
      }
    }
    return list;
  };

  const buildRemainingCandidates = (): PrewarmCandidate[] => {
    const remaining = allIngredients
      .filter((row) => !seenIds.has(row.id))
      .sort((a, b) => a.inn_name.localeCompare(b.inn_name));

    return remaining.map((row) => {
      markSeen(row, row.slug.toLowerCase());
      return {
        queryName: row.inn_name,
        existing: row,
        tier: "remaining",
        linkedBrandCount: linkedBrandCounts.get(row.id) ?? 0,
      };
    });
  };

  if (priority === "linked") {
    return buildLinkedCandidates();
  }

  if (priority === "popular") {
    return buildPopularCandidates();
  }

  return [
    ...buildLinkedCandidates(),
    ...buildPopularCandidates(),
    ...buildRemainingCandidates(),
  ];
}

async function fetchAllActiveIngredients(
  supabase: SupabaseClient,
): Promise<ActiveIngredientRecord[]> {
  const pageSize = 1000;
  const rows: ActiveIngredientRecord[] = [];
  let from = 0;

  while (true) {
    const { data, error } = await supabase
      .from("active_ingredients")
      .select(ACTIVE_INGREDIENT_PREWARM_COLUMNS)
      .order("inn_name", { ascending: true })
      .range(from, from + pageSize - 1);

    if (error) {
      throw new Error(`Gagal memuat tabel active_ingredients: ${error.message}`);
    }

    const batch = (data ?? []) as unknown as ActiveIngredientRecord[];
    rows.push(...batch);
    if (batch.length < pageSize) break;
    from += pageSize;
  }

  return rows;
}

async function fetchAllSynonyms(
  supabase: SupabaseClient,
): Promise<IngredientSynonymLink[]> {
  const pageSize = 1000;
  const rows: IngredientSynonymLink[] = [];
  let from = 0;

  while (true) {
    const { data, error } = await supabase
      .from("ingredient_synonyms")
      .select("ingredient_id, synonym_term")
      .order("id", { ascending: true })
      .range(from, from + pageSize - 1);

    if (error) {
      throw new Error(`Gagal memuat tabel ingredient_synonyms: ${error.message}`);
    }

    const batch = (data ?? []) as IngredientSynonymLink[];
    rows.push(...batch);
    if (batch.length < pageSize) break;
    from += pageSize;
  }

  return rows;
}

async function fetchLinkedIngredientCounts(
  supabase: SupabaseClient,
): Promise<Map<string, number>> {
  const pageSize = 1000;
  const counts = new Map<string, number>();
  let from = 0;

  while (true) {
    const { data, error } = await supabase
      .from("product_ingredients")
      .select("ingredient_id")
      .order("id", { ascending: true })
      .range(from, from + pageSize - 1);

    if (error) {
      throw new Error(`Gagal memuat tabel product_ingredients: ${error.message}`);
    }

    const batch = (data ?? []) as Array<{ ingredient_id: string }>;
    for (const row of batch) {
      counts.set(row.ingredient_id, (counts.get(row.ingredient_id) ?? 0) + 1);
    }

    if (batch.length < pageSize) break;
    from += pageSize;
  }

  return counts;
}

export async function loadPrewarmCandidatesFromSupabase(
  supabase: SupabaseClient,
  priority: PrewarmPriority,
): Promise<PrewarmCandidate[]> {
  const [allIngredients, allSynonyms, linkedBrandCounts] = await Promise.all([
    fetchAllActiveIngredients(supabase),
    priority === "linked" ? Promise.resolve<IngredientSynonymLink[]>([]) : fetchAllSynonyms(supabase),
    priority === "popular"
      ? Promise.resolve<Map<string, number>>(new Map())
      : fetchLinkedIngredientCounts(supabase),
  ]);

  return buildPrioritizedPrewarmCandidates({
    priority,
    allIngredients,
    allSynonyms,
    linkedBrandCounts,
  });
}

export interface PopularPrewarmRpcEntry {
  ord: number;
  query_name: string;
  raw_slug: string;
  canonical_slug: string;
  inn_lower: string;
  usan_lower: string;
}

export interface PrewarmBatchLoadOptions {
  priority: PrewarmPriority;
  limit: number;
  refreshIncomplete: boolean;
  staleDays?: number;
  targetSchemaVersion?: number;
  popularDrugNames?: readonly string[];
  allowFullScanFallback?: boolean;
  nowMs?: number;
}

export interface PrewarmBatchLoadResult {
  candidates: PrewarmCandidate[];
  totalIncomplete: number;
  source: "sql_rpc" | "full_scan_fallback";
}

export class PrewarmRpcMissingError extends Error {
  readonly code = "PREWARM_RPC_MISSING" as const;

  constructor(
    message = "Fungsi SQL RPC get_prewarm_candidates belum tersedia di Supabase. Jalankan migrasi supabase/migrations/011_prewarm_candidates_rpc.sql terlebih dahulu agar pre-warm hemat egress.",
  ) {
    super(message);
    this.name = "PrewarmRpcMissingError";
  }
}

interface RawPrewarmRpcRow {
  total_incomplete: number | string | null;
  tier: string | null;
  query_name: string | null;
  linked_brand_count: number | string | null;
  ingredient_id: string | null;
}

export function buildPopularPrewarmRpcEntries(
  popularDrugNames: readonly string[] = POPULAR_INDONESIAN_DRUGS,
): PopularPrewarmRpcEntry[] {
  return popularDrugNames
    .map((rawName, idx) => {
      const trimmed = rawName.trim();
      const canonical = canonicalizeIngredientName(trimmed);
      return {
        ord: idx + 1,
        query_name: trimmed,
        raw_slug: slugify(trimmed),
        canonical_slug: canonical.slug,
        inn_lower: canonical.innName.toLowerCase(),
        usan_lower: (canonical.usanName ?? "").toLowerCase(),
      };
    })
    .filter((entry) => entry.query_name.length > 0);
}

function isMissingPrewarmRpcError(
  error: { code?: string | null; message?: string | null } | null | undefined,
): boolean {
  if (!error) return false;
  const code = (error.code ?? "").toUpperCase();
  if (code === "42883" || code === "PGRST202") {
    return true;
  }
  const msg = (error.message ?? "").toLowerCase();
  return (
    msg.includes("get_prewarm_candidates") &&
    (msg.includes("could not find the function") ||
      msg.includes("does not exist") ||
      msg.includes("schema cache"))
  );
}

function normalizePrewarmTier(raw: string | null | undefined): PrewarmCandidateTier {
  if (raw === "linked" || raw === "popular" || raw === "remaining") {
    return raw;
  }
  return "remaining";
}

async function fetchActiveIngredientsByIds(
  supabase: SupabaseClient,
  ids: readonly string[],
): Promise<Map<string, ActiveIngredientRecord>> {
  const byId = new Map<string, ActiveIngredientRecord>();
  const uniqueIds = Array.from(new Set(ids.filter(Boolean)));
  if (uniqueIds.length === 0) {
    return byId;
  }

  const chunkSize = 100;
  for (let i = 0; i < uniqueIds.length; i += chunkSize) {
    const slice = uniqueIds.slice(i, i + chunkSize);
    const { data, error } = await supabase
      .from("active_ingredients")
      .select(ACTIVE_INGREDIENT_PREWARM_COLUMNS)
      .in("id", slice);

    if (error) {
      throw new Error(`Gagal memuat detail active_ingredients kandidat pre-warm: ${error.message}`);
    }

    for (const row of (data ?? []) as unknown as ActiveIngredientRecord[]) {
      byId.set(row.id, row);
    }
  }

  return byId;
}

/**
 * Memuat hanya `limit` kandidat incomplete melalui SQL RPC `get_prewarm_candidates`
 * (migrasi 011) sehingga tidak pernah menarik seluruh tabel ke Node.js.
 * - Cron WAJIB memakai `allowFullScanFallback: false` (default) agar tidak pernah bocor egress.
 * - CLI lokal boleh memakai `allowFullScanFallback: true` dengan peringatan eksplisit.
 */
export async function loadPrewarmBatchFromSupabase(
  supabase: SupabaseClient,
  options: PrewarmBatchLoadOptions,
): Promise<PrewarmBatchLoadResult> {
  const safeLimit = Math.min(200, Math.max(1, Math.floor(options.limit)));
  const staleDays = options.staleDays ?? CLINICAL_REFRESH_TTL_DAYS;
  const targetSchemaVersion = options.targetSchemaVersion ?? CURRENT_MONOGRAPH_SCHEMA_VERSION;
  const popularEntries =
    options.priority === "linked"
      ? []
      : buildPopularPrewarmRpcEntries(options.popularDrugNames);

  const { data, error } = await supabase.rpc("get_prewarm_candidates", {
    p_priority: options.priority,
    p_limit: safeLimit,
    p_refresh_incomplete: options.refreshIncomplete,
    p_stale_days: staleDays,
    p_target_schema_version: targetSchemaVersion,
    p_popular_entries: popularEntries,
  });

  if (error) {
    if (isMissingPrewarmRpcError(error)) {
      if (!options.allowFullScanFallback) {
        throw new PrewarmRpcMissingError();
      }

      console.warn(
        "[prewarm] Fungsi RPC get_prewarm_candidates belum terpasang; fallback ke full-table scan lokal. Jalankan supabase/migrations/011_prewarm_candidates_rpc.sql agar hemat egress.",
      );
      const allCandidates = await loadPrewarmCandidatesFromSupabase(supabase, options.priority);
      const nowMs = options.nowMs ?? Date.now();
      const incomplete = allCandidates.filter((candidate) => {
        const assessment = inspectIngredientCompleteness(candidate.existing, {
          nowMs,
          refreshIncomplete: options.refreshIncomplete,
        });
        return !assessment.complete;
      });
      return {
        candidates: incomplete.slice(0, safeLimit),
        totalIncomplete: incomplete.length,
        source: "full_scan_fallback",
      };
    }

    throw new Error(`Gagal memuat kandidat pre-warm via RPC: ${error.message}`);
  }

  const rpcRows = (Array.isArray(data) ? data : []) as RawPrewarmRpcRow[];
  if (rpcRows.length === 0) {
    return {
      candidates: [],
      totalIncomplete: 0,
      source: "sql_rpc",
    };
  }

  const parsedTotal = Number(rpcRows[0]?.total_incomplete ?? rpcRows.length);
  const totalIncomplete = Number.isFinite(parsedTotal)
    ? Math.max(rpcRows.length, Math.floor(parsedTotal))
    : rpcRows.length;

  const matchedIds = rpcRows
    .map((row) => (typeof row.ingredient_id === "string" ? row.ingredient_id : ""))
    .filter(Boolean);

  const hydratedById = await fetchActiveIngredientsByIds(supabase, matchedIds);

  const candidates: PrewarmCandidate[] = [];
  for (const row of rpcRows) {
    const queryName = typeof row.query_name === "string" ? row.query_name.trim() : "";
    if (!queryName) continue;
    const existing = row.ingredient_id ? (hydratedById.get(row.ingredient_id) ?? null) : null;
    const parsedBrandCount = Number(row.linked_brand_count ?? 0);
    candidates.push({
      queryName: existing?.inn_name ?? queryName,
      existing,
      tier: normalizePrewarmTier(row.tier),
      linkedBrandCount: Number.isFinite(parsedBrandCount) ? Math.max(0, Math.floor(parsedBrandCount)) : 0,
    });
  }

  return {
    candidates,
    totalIncomplete,
    source: "sql_rpc",
  };
}

export type PrewarmItemOutcome =
  | "succeeded"
  | "skipped"
  | "not_available"
  | "failed_temporary"
  | "dry_run_queued";

export interface PrewarmItemEvent {
  queryName: string;
  tier?: PrewarmCandidateTier;
  hadExistingRow: boolean;
  outcome: PrewarmItemOutcome;
  processedIndex: number;
  limit: number;
  detail: string;
  reasons?: IncompleteReason[];
}

export type PrewarmStopReason =
  | "completed"
  | "limit_reached"
  | "rate_limit_graceful_stop"
  | "interrupted";

export interface PrewarmBatchSummary {
  totalCandidates: number;
  inspected: number;
  processed: number;
  succeeded: number;
  skipped: number;
  notAvailable: number;
  failedTemporary: number;
  dryRunQueued: number;
  consecutiveRateLimitErrors: number;
  stoppedReason: PrewarmStopReason;
}

export interface RunPrewarmBatchParams {
  candidates: readonly PrewarmCandidate[];
  options: PrewarmBatchOptions;
  deps: DrugLazyCacheDeps;
  maxConsecutiveRateLimitErrors?: number;
  shouldStop?: () => boolean;
  onItemResult?: (event: PrewarmItemEvent) => void;
}

export async function runPrewarmBatch(
  params: RunPrewarmBatchParams,
): Promise<PrewarmBatchSummary> {
  const {
    candidates,
    options,
    deps,
    maxConsecutiveRateLimitErrors = MAX_CONSECUTIVE_RATE_LIMIT_ERRORS,
    shouldStop,
    onItemResult,
  } = params;

  const summary: PrewarmBatchSummary = {
    totalCandidates: candidates.length,
    inspected: 0,
    processed: 0,
    succeeded: 0,
    skipped: 0,
    notAvailable: 0,
    failedTemporary: 0,
    dryRunQueued: 0,
    consecutiveRateLimitErrors: 0,
    stoppedReason: "completed",
  };

  let madeExternalCallPreviously = false;

  for (const candidate of candidates) {
    if (shouldStop?.()) {
      summary.stoppedReason = "interrupted";
      break;
    }

    if (summary.processed >= options.limit) {
      summary.stoppedReason = "limit_reached";
      break;
    }

    summary.inspected++;

    // Cek status kelengkapan di DB terlebih dahulu (resumable: lewati yang sudah lengkap)
    const existing = candidate.existing ?? (await deps.findLocalIngredient(candidate.queryName));
    const hadExistingRow = Boolean(existing);
    const assessment = inspectIngredientCompleteness(existing, {
      nowMs: deps.now(),
      refreshIncomplete: options.refreshIncomplete,
    });

    if (assessment.complete) {
      summary.skipped++;
      onItemResult?.({
        queryName: existing?.inn_name ?? candidate.queryName,
        tier: candidate.tier,
        hadExistingRow,
        outcome: "skipped",
        processedIndex: summary.processed,
        limit: options.limit,
        detail: "sudah lengkap",
      });
      continue;
    }

    summary.processed++;

    if (options.dryRun) {
      summary.dryRunQueued++;
      onItemResult?.({
        queryName: existing?.inn_name ?? candidate.queryName,
        tier: candidate.tier,
        hadExistingRow,
        outcome: "dry_run_queued",
        processedIndex: summary.processed,
        limit: options.limit,
        detail: `akan diproses (${assessment.reasons.join(", ")})`,
        reasons: assessment.reasons,
      });
      continue;
    }

    if (madeExternalCallPreviously && options.delayMs > 0) {
      await deps.sleep(options.delayMs);
    }
    madeExternalCallPreviously = true;

    try {
      const needsForcedRefresh = Boolean(existing && existing.clinical_synced_at);

      if (needsForcedRefresh && existing) {
        const refreshed = await refreshIngredientClinicalProfile(existing, deps);
        if (refreshed.status === "locked") {
          summary.consecutiveRateLimitErrors = 0;
          summary.failedTemporary++;
          onItemResult?.({
            queryName: existing.inn_name,
            tier: candidate.tier,
            hadExistingRow,
            outcome: "failed_temporary",
            processedIndex: summary.processed,
            limit: options.limit,
            detail: "sedang dikunci oleh proses lain (ingredient_fetch_locks)",
            reasons: assessment.reasons,
          });
          continue;
        }

        summary.consecutiveRateLimitErrors = 0;
        if (!hasExternalClinicalReference(refreshed.ingredient)) {
          summary.notAvailable++;
          onItemResult?.({
            queryName: refreshed.ingredient.inn_name,
            tier: candidate.tier,
            hadExistingRow: true,
            outcome: "not_available",
            processedIndex: summary.processed,
            limit: options.limit,
            detail: "tidak tersedia di RxNav/openFDA/LactMed",
            reasons: assessment.reasons,
          });
          continue;
        }

        summary.succeeded++;
        onItemResult?.({
          queryName: refreshed.ingredient.inn_name,
          tier: candidate.tier,
          hadExistingRow: true,
          outcome: "succeeded",
          processedIndex: summary.processed,
          limit: options.limit,
          detail: `disegarkan (${assessment.reasons.join(", ")}) -> ${formatIngredientStatusDetail(refreshed.ingredient)}`,
          reasons: assessment.reasons,
        });
        continue;
      }

      // Belum ter-cache (`clinical_synced_at === null` atau baris baru) -> jalankan discoverGenericDrug
      const discovery = await discoverGenericDrug(
        existing?.inn_name ?? candidate.queryName,
        deps,
        {
          // Jangan fire-and-forget di batch; jika stale ditangani branch refresh di atas
          scheduleBackground: () => {},
        },
      );

      summary.consecutiveRateLimitErrors = 0;

      if (!discovery.found) {
        if (discovery.httpStatus === 404) {
          summary.notAvailable++;
          onItemResult?.({
            queryName: existing?.inn_name ?? candidate.queryName,
            tier: candidate.tier,
            hadExistingRow,
            outcome: "not_available",
            processedIndex: summary.processed,
            limit: options.limit,
            detail: discovery.error,
          });
        } else {
          summary.failedTemporary++;
          onItemResult?.({
            queryName: existing?.inn_name ?? candidate.queryName,
            tier: candidate.tier,
            hadExistingRow,
            outcome: "failed_temporary",
            processedIndex: summary.processed,
            limit: options.limit,
            detail: `HTTP ${discovery.httpStatus}: ${discovery.error}`,
          });
        }
        continue;
      }

      if (!hasExternalClinicalReference(discovery.ingredient)) {
        summary.notAvailable++;
        onItemResult?.({
          queryName: discovery.ingredient.inn_name,
          tier: candidate.tier,
          hadExistingRow: true,
          outcome: "not_available",
          processedIndex: summary.processed,
          limit: options.limit,
          detail: "tidak tersedia di RxNav/openFDA/LactMed",
        });
        continue;
      }

      summary.succeeded++;
      onItemResult?.({
        queryName: discovery.ingredient.inn_name,
        tier: candidate.tier,
        hadExistingRow: true,
        outcome: "succeeded",
        processedIndex: summary.processed,
        limit: options.limit,
        detail: `${discovery.source} -> ${formatIngredientStatusDetail(discovery.ingredient)}`,
      });
    } catch (error: unknown) {
      summary.failedTemporary++;
      const message = error instanceof Error ? error.message : String(error);

      if (isQuotaOrRateLimitError(error)) {
        summary.consecutiveRateLimitErrors++;
        onItemResult?.({
          queryName: existing?.inn_name ?? candidate.queryName,
          tier: candidate.tier,
          hadExistingRow,
          outcome: "failed_temporary",
          processedIndex: summary.processed,
          limit: options.limit,
          detail: `ERROR KUOTA/429 (${summary.consecutiveRateLimitErrors}/${maxConsecutiveRateLimitErrors}): ${message}`,
        });

        if (summary.consecutiveRateLimitErrors >= maxConsecutiveRateLimitErrors) {
          summary.stoppedReason = "rate_limit_graceful_stop";
          break;
        }
      } else {
        summary.consecutiveRateLimitErrors = 0;
        onItemResult?.({
          queryName: existing?.inn_name ?? candidate.queryName,
          tier: candidate.tier,
          hadExistingRow,
          outcome: "failed_temporary",
          processedIndex: summary.processed,
          limit: options.limit,
          detail: message,
        });
      }
    }
  }

  return summary;
}
