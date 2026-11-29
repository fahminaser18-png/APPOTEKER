import type { SupabaseClient } from "@supabase/supabase-js";
import {
  createDefaultDrugLazyCacheDeps,
  resolveGeminiApiKey,
  type ActiveIngredientRecord,
} from "@/lib/services/drug-lazy-cache";
import { canonicalizeIngredientName, slugify } from "@/lib/drugs/normalize";
import { createSeedSupabaseAdminClient } from "./lib/seed-utils";
import {
  formatPrewarmUsage,
  MAX_CONSECUTIVE_RATE_LIMIT_ERRORS,
  parsePrewarmArgs,
  POPULAR_INDONESIAN_DRUGS,
  runPrewarmBatch,
  type PrewarmCandidate,
  type PrewarmPriority,
  type PrewarmStopReason,
} from "./lib/prewarm-utils";

const ACTIVE_INGREDIENT_COLUMNS =
  "id, slug, inn_name, usan_name, rxcui, atc_code, drug_class, indications, adult_dosing, pediatric_dosing, renal_hepatic_adjustment, adverse_effects, pregnancy_profile, lactation_profile, raw_openfda_interactions, source_citations, needs_review, clinical_synced_at";

async function fetchAllActiveIngredients(
  supabase: SupabaseClient,
): Promise<ActiveIngredientRecord[]> {
  const pageSize = 1000;
  const rows: ActiveIngredientRecord[] = [];
  let from = 0;

  while (true) {
    const { data, error } = await supabase
      .from("active_ingredients")
      .select(ACTIVE_INGREDIENT_COLUMNS)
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
): Promise<Array<{ ingredient_id: string; synonym_term: string }>> {
  const pageSize = 1000;
  const rows: Array<{ ingredient_id: string; synonym_term: string }> = [];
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

    const batch = (data ?? []) as Array<{ ingredient_id: string; synonym_term: string }>;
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

async function loadCandidatesForPriority(
  supabase: SupabaseClient,
  priority: PrewarmPriority,
): Promise<PrewarmCandidate[]> {
  if (priority === "popular") {
    const [allIngredients, allSynonyms] = await Promise.all([
      fetchAllActiveIngredients(supabase),
      fetchAllSynonyms(supabase),
    ]);

    const byId = new Map<string, ActiveIngredientRecord>();
    const bySlug = new Map<string, ActiveIngredientRecord>();
    const byLowerName = new Map<string, ActiveIngredientRecord>();
    const byLowerSynonym = new Map<string, ActiveIngredientRecord>();

    for (const row of allIngredients) {
      byId.set(row.id, row);
      bySlug.set(row.slug.toLowerCase(), row);
      byLowerName.set(row.inn_name.toLowerCase(), row);
      if (row.usan_name) {
        byLowerName.set(row.usan_name.toLowerCase(), row);
      }
    }

    for (const syn of allSynonyms) {
      const target = byId.get(syn.ingredient_id);
      if (target) {
        byLowerSynonym.set(syn.synonym_term.toLowerCase(), target);
      }
    }

    const seenKeys = new Set<string>();
    const candidates: PrewarmCandidate[] = [];

    for (const rawName of POPULAR_INDONESIAN_DRUGS) {
      const canonical = canonicalizeIngredientName(rawName);
      const matched =
        bySlug.get(slugify(rawName)) ??
        bySlug.get(canonical.slug) ??
        byLowerName.get(rawName.toLowerCase()) ??
        byLowerName.get(canonical.innName.toLowerCase()) ??
        (canonical.usanName ? byLowerName.get(canonical.usanName.toLowerCase()) : undefined) ??
        byLowerSynonym.get(rawName.toLowerCase()) ??
        null;

      const dedupeKey = matched ? `id:${matched.id}` : `slug:${canonical.slug}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);

      candidates.push({
        queryName: rawName,
        existing: matched,
      });
    }

    return candidates;
  }

  const [allIngredients, linkCounts] = await Promise.all([
    fetchAllActiveIngredients(supabase),
    fetchLinkedIngredientCounts(supabase),
  ]);

  if (priority === "linked") {
    return allIngredients
      .filter((row) => (linkCounts.get(row.id) ?? 0) > 0)
      .sort((a, b) => {
        const countDiff = (linkCounts.get(b.id) ?? 0) - (linkCounts.get(a.id) ?? 0);
        if (countDiff !== 0) return countDiff;
        return a.inn_name.localeCompare(b.inn_name);
      })
      .map((row) => ({ queryName: row.inn_name, existing: row }));
  }

  // priority === "all": prioritaskan yang terhubung ke merek lokal terlebih dahulu,
  // lalu lanjutkan seluruh sisa active_ingredients (termasuk daftar TGA).
  return [...allIngredients]
    .sort((a, b) => {
      const countA = linkCounts.get(a.id) ?? 0;
      const countB = linkCounts.get(b.id) ?? 0;
      if (countA !== countB) return countB - countA;
      return a.inn_name.localeCompare(b.inn_name);
    })
    .map((row) => ({ queryName: row.inn_name, existing: row }));
}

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

    const candidates = await loadCandidatesForPriority(supabase, options.priority);
    console.log(`Total kandidat (${options.priority}) : ${candidates.length} zat aktif`);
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
