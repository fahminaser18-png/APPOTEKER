import { MISSING_REFERENCE_FALLBACK } from "@/lib/ai/schemas";
import {
  discoverGenericDrug,
  isClinicalSyncStale,
  isOtcConsumerBoilerplate,
  refreshIngredientClinicalProfile,
  type ActiveIngredientRecord,
  type DrugLazyCacheDeps,
} from "@/lib/services/drug-lazy-cache";

export type PrewarmPriority = "popular" | "linked" | "all";

export interface PrewarmCliOptions {
  priority: PrewarmPriority;
  limit: number;
  delayMs: number;
  refreshIncomplete: boolean;
  dryRun: boolean;
  help: boolean;
}

export const DEFAULT_PREWARM_OPTIONS: PrewarmCliOptions = {
  priority: "popular",
  limit: 50,
  delayMs: 3000,
  refreshIncomplete: false,
  dryRun: false,
  help: false,
};

export const MAX_CONSECUTIVE_RATE_LIMIT_ERRORS = 3;

/**
 * Daftar 75 zat aktif paling sering dicari di apotek, klinik, dan puskesmas Indonesia.
 * Digunakan sebagai prioritas bawaan (`--priority=popular`).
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

const VALID_PRIORITIES = new Set<PrewarmPriority>(["popular", "linked", "all"]);

export function formatPrewarmUsage(): string {
  return [
    "Penggunaan: npm run prewarm:drugs -- [opsi]",
    "",
    "Opsi:",
    "  --priority=popular|linked|all   Prioritas daftar obat (default: popular)",
    "                                    - popular : 75 zat aktif paling sering dicari di apotek Indonesia",
    "                                    - linked  : zat aktif yang terhubung ke katalog merek lokal",
    "                                    - all     : seluruh sisa zat aktif di active_ingredients (termasuk TGA)",
    "  --limit=<angka>                 Batas jumlah obat yang diproses per eksekusi (default: 50)",
    "  --delay=<ms>                    Jeda aman antarobat dalam milidetik (default: 3000)",
    "  --refresh-incomplete            Segarkan ulang obat yang sudah ter-cache tetapi belum lengkap",
    "                                  (belum punya data FDA pregnancy, teks LactMed/menyusui belum lengkap,",
    "                                  atau masih mengandung boilerplate konsumen OTC)",
    "  --dry-run                       Simulasi daftar kandidat & status kelengkapan tanpa memanggil API",
    "  --help, -h                      Tampilkan panduan ini",
  ].join("\n");
}

function parseStrictNonNegativeInt(raw: string, flagName: string, minValue: number): number {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Nilai ${flagName} harus berupa bilangan bulat >= ${minValue}, diterima "${raw}".`);
  }
  const value = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(value) || value < minValue) {
    throw new Error(`Nilai ${flagName} harus >= ${minValue}, diterima "${raw}".`);
  }
  return value;
}

export function parsePrewarmArgs(argv: readonly string[]): PrewarmCliOptions {
  const options: PrewarmCliOptions = { ...DEFAULT_PREWARM_OPTIONS };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") continue;

    if (arg === "--help" || arg === "-h") {
      options.help = true;
      continue;
    }

    if (arg === "--refresh-incomplete") {
      options.refreshIncomplete = true;
      continue;
    }

    if (arg === "--dry-run") {
      options.dryRun = true;
      continue;
    }

    if (arg.startsWith("--priority=")) {
      const value = arg.slice("--priority=".length).trim().toLowerCase() as PrewarmPriority;
      if (!VALID_PRIORITIES.has(value)) {
        throw new Error(
          `Nilai --priority tidak valid: "${value}". Pilih salah satu: popular, linked, all.`,
        );
      }
      options.priority = value;
      continue;
    }

    if (arg === "--priority") {
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        throw new Error("Opsi --priority membutuhkan nilai (popular | linked | all).");
      }
      const value = next.trim().toLowerCase() as PrewarmPriority;
      if (!VALID_PRIORITIES.has(value)) {
        throw new Error(
          `Nilai --priority tidak valid: "${value}". Pilih salah satu: popular, linked, all.`,
        );
      }
      options.priority = value;
      i++;
      continue;
    }

    if (arg.startsWith("--limit=")) {
      options.limit = parseStrictNonNegativeInt(arg.slice("--limit=".length), "--limit", 1);
      continue;
    }

    if (arg === "--limit") {
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        throw new Error("Opsi --limit membutuhkan angka bulat positif (>= 1).");
      }
      options.limit = parseStrictNonNegativeInt(next, "--limit", 1);
      i++;
      continue;
    }

    if (arg.startsWith("--delay=")) {
      options.delayMs = parseStrictNonNegativeInt(arg.slice("--delay=".length), "--delay", 0);
      continue;
    }

    if (arg === "--delay") {
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        throw new Error("Opsi --delay membutuhkan angka milidetik (>= 0).");
      }
      options.delayMs = parseStrictNonNegativeInt(next, "--delay", 0);
      i++;
      continue;
    }

    throw new Error(`Argumen CLI tidak dikenal: "${arg}". Gunakan --help untuk melihat opsi valid.`);
  }

  return options;
}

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
}

export type PrewarmItemOutcome =
  | "succeeded"
  | "skipped"
  | "not_available"
  | "failed_temporary"
  | "dry_run_queued";

export interface PrewarmItemEvent {
  queryName: string;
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
  options: PrewarmCliOptions;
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
    const assessment = inspectIngredientCompleteness(existing, {
      nowMs: deps.now(),
      refreshIncomplete: options.refreshIncomplete,
    });

    if (assessment.complete) {
      summary.skipped++;
      onItemResult?.({
        queryName: existing?.inn_name ?? candidate.queryName,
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
          // Jangan fire-and-forget di CLI; jika stale ditangani branch refresh di atas
          scheduleBackground: () => {},
        },
      );

      summary.consecutiveRateLimitErrors = 0;

      if (!discovery.found) {
        if (discovery.httpStatus === 404) {
          summary.notAvailable++;
          onItemResult?.({
            queryName: existing?.inn_name ?? candidate.queryName,
            outcome: "not_available",
            processedIndex: summary.processed,
            limit: options.limit,
            detail: discovery.error,
          });
        } else {
          summary.failedTemporary++;
          onItemResult?.({
            queryName: existing?.inn_name ?? candidate.queryName,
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
