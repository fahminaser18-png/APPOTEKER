import {
  type PrewarmBatchOptions,
  type PrewarmPriority,
} from "@/lib/services/drug-prewarm";

export {
  ACTIVE_INGREDIENT_PREWARM_COLUMNS,
  buildPopularPrewarmRpcEntries,
  buildPrioritizedPrewarmCandidates,
  formatIngredientStatusDetail,
  hasExternalClinicalReference,
  inspectIngredientCompleteness,
  isIndonesianOrEnglishOtcBoilerplate,
  isQuotaOrRateLimitError,
  loadPrewarmBatchFromSupabase,
  loadPrewarmCandidatesFromSupabase,
  MAX_CONSECUTIVE_RATE_LIMIT_ERRORS,
  POPULAR_INDONESIAN_DRUGS,
  PrewarmRpcMissingError,
  runPrewarmBatch,
  type BuildPrewarmCandidatesParams,
  type IncompleteReason,
  type IngredientCompletenessAssessment,
  type IngredientSynonymLink,
  type PopularPrewarmRpcEntry,
  type PrewarmBatchLoadOptions,
  type PrewarmBatchLoadResult,
  type PrewarmBatchOptions,
  type PrewarmBatchSummary,
  type PrewarmCandidate,
  type PrewarmCandidateTier,
  type PrewarmItemEvent,
  type PrewarmItemOutcome,
  type PrewarmPriority,
  type PrewarmStopReason,
  type RunPrewarmBatchParams,
} from "@/lib/services/drug-prewarm";

export interface PrewarmCliOptions extends PrewarmBatchOptions {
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

const VALID_PRIORITIES = new Set<PrewarmPriority>(["popular", "linked", "all"]);

export function formatPrewarmUsage(): string {
  return [
    "Penggunaan: npm run prewarm:drugs -- [opsi]",
    "",
    "Opsi:",
    "  --priority=popular|linked|all   Prioritas daftar obat (default: popular)",
    "                                    - popular : 75 zat aktif paling sering dicari di apotek Indonesia",
    "                                    - linked  : zat aktif yang terhubung ke katalog merek lokal",
    "                                    - all     : linked -> 75 zat aktif populer -> sisa active_ingredients (TGA)",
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
