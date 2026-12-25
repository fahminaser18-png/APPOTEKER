import {
  createDefaultDrugLazyCacheDeps,
  resolveGeminiApiKey,
} from "@/lib/services/drug-lazy-cache";
import { createSeedSupabaseAdminClient } from "./lib/seed-utils";
import {
  formatPrewarmUsage,
  loadPrewarmBatchFromSupabase,
  MAX_CONSECUTIVE_RATE_LIMIT_ERRORS,
  parsePrewarmArgs,
  runPrewarmBatch,
  type PrewarmStopReason,
} from "./lib/prewarm-utils";

function formatStopReasonLabel(reason: PrewarmStopReason): string {
  switch (reason) {
    case "completed":
      return "Seluruh kandidat selesai diperiksa";
    case "limit_reached":
      return "Batas --limit tercapai (jalankan ulang untuk melanjutkan secara resumable)";
    case "rate_limit_graceful_stop":
      return `Dihentikan aman (graceful stop) setelah ${MAX_CONSECUTIVE_RATE_LIMIT_ERRORS} error kuota/HTTP 429 berturut-turut`;
    case "interrupted":
      return "Dihentikan oleh pengguna (SIGINT)";
  }
}

async function run(): Promise<void> {
  const options = parsePrewarmArgs(process.argv.slice(2));

  if (options.help) {
    console.log(formatPrewarmUsage());
    return;
  }

  // Muat .env.local & .env secara otomatis lalu inisialisasi Supabase Admin client
  const supabase = createSeedSupabaseAdminClient();

  if (!options.dryRun && !resolveGeminiApiKey()) {
    throw new Error(
      "GEMINI_API_KEY (atau GOOGLE_GENERATIVE_AI_API_KEY) wajib diisi di .env.local sebelum menjalankan pre-warm live.",
    );
  }

  let interrupted = false;
  const onSigInt = () => {
    if (!interrupted) {
      interrupted = true;
      console.warn(
        "\n[prewarm] Menerima sinyal berhenti (Ctrl+C). Menyelesaikan obat aktif lalu mencetak ringkasan...",
      );
    }
  };
  process.on("SIGINT", onSigInt);

  try {
    console.log("==================================================================");
    console.log("Appoteker — CLI Pre-Warm Monografi Obat (Resumable)");
    console.log("==================================================================");
    console.log(
      `Konfigurasi : priority=${options.priority} | limit=${options.limit} | delay=${options.delayMs}ms | refresh-incomplete=${options.refreshIncomplete} | dry-run=${options.dryRun}`,
    );

    const loadedBatch = await loadPrewarmBatchFromSupabase(supabase, {
      priority: options.priority,
      limit: options.limit,
      refreshIncomplete: options.refreshIncomplete,
      allowFullScanFallback: true,
    });
    const candidates = loadedBatch.candidates;
    console.log(
      `Total antrean belum lengkap (${options.priority}) : ${loadedBatch.totalIncomplete} zat aktif | Dimuat batch ini: ${candidates.length} (${loadedBatch.source})`,
    );
    console.log("------------------------------------------------------------------");

    const deps = createDefaultDrugLazyCacheDeps(supabase);

    const summary = await runPrewarmBatch({
      candidates,
      options,
      deps,
      maxConsecutiveRateLimitErrors: MAX_CONSECUTIVE_RATE_LIMIT_ERRORS,
      shouldStop: () => interrupted,
      onItemResult(event) {
        switch (event.outcome) {
          case "skipped":
            console.log(`[SKIP] ${event.queryName} -> Dilewati (${event.detail})`);
            break;
          case "dry_run_queued":
            console.log(
              `[DRY ${event.processedIndex}/${event.limit}] ${event.queryName} -> ${event.detail}`,
            );
            break;
          case "succeeded":
            console.log(
              `[${event.processedIndex}/${event.limit}] ${event.queryName} -> BERHASIL (${event.detail})`,
            );
            break;
          case "not_available":
            console.log(
              `[${event.processedIndex}/${event.limit}] ${event.queryName} -> TIDAK TERSEDIA (${event.detail})`,
            );
            break;
          case "failed_temporary":
            console.warn(
              `[${event.processedIndex}/${event.limit}] ${event.queryName} -> GAGAL SEMENTARA (${event.detail})`,
            );
            break;
        }
      },
    });

    console.log("------------------------------------------------------------------");
    if (summary.stoppedReason === "rate_limit_graceful_stop") {
      console.warn(
        `[prewarm] PERINGATAN: ${formatStopReasonLabel(summary.stoppedReason)}. Jalankan ulang perintah yang sama nanti untuk melanjutkan.`,
      );
    }

    console.log("Ringkasan Akhir Pre-Warm:");
    console.log(`  - Status berhenti                  : ${formatStopReasonLabel(summary.stoppedReason)}`);
    console.log(`  - Total kandidat diperiksa         : ${summary.inspected} / ${summary.totalCandidates}`);
    if (options.dryRun) {
      console.log(`  - Antrean siap diproses (dry-run)  : ${summary.dryRunQueued}`);
      console.log(`  - Dilewati (sudah lengkap)         : ${summary.skipped}`);
    } else {
      console.log(`  - Berhasil                         : ${summary.succeeded}`);
      console.log(`  - Dilewati (sudah lengkap)         : ${summary.skipped}`);
      console.log(`  - Tidak tersedia di RxNav/openFDA  : ${summary.notAvailable}`);
      console.log(`  - Gagal sementara                  : ${summary.failedTemporary}`);
    }
    console.log("==================================================================");
  } finally {
    process.off("SIGINT", onSigInt);
  }
}

run().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[prewarm] ERROR: ${message}`);
  process.exit(1);
});
