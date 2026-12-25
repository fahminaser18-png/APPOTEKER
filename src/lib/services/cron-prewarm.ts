import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import {
  createDefaultDrugLazyCacheDeps,
  resolveGeminiApiKey,
  type DrugLazyCacheDeps,
} from "@/lib/services/drug-lazy-cache";
import {
  inspectIngredientCompleteness,
  loadPrewarmBatchFromSupabase,
  PrewarmRpcMissingError,
  runPrewarmBatch,
  type IncompleteReason,
  type PrewarmBatchLoadResult,
  type PrewarmCandidate,
  type PrewarmCandidateTier,
  type PrewarmItemOutcome,
  type PrewarmPriority,
} from "@/lib/services/drug-prewarm";

export const CRON_PREWARM_MIN_LIMIT = 1;
export const CRON_PREWARM_MAX_LIMIT = 3;
export const CRON_PREWARM_DEFAULT_LIMIT = 1;
export const CRON_PREWARM_DEFAULT_DELAY_MS = 500;

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
} as const;

export const cronPrewarmBodySchema = z.object({
  limit: z
    .number({
      error: "Nilai limit harus berupa angka bulat.",
    })
    .int("Nilai limit harus berupa bilangan bulat.")
    .transform((value) =>
      Math.min(CRON_PREWARM_MAX_LIMIT, Math.max(CRON_PREWARM_MIN_LIMIT, value)),
    )
    .default(CRON_PREWARM_DEFAULT_LIMIT),
  priority: z.enum(["all", "linked", "popular"]).default("all"),
  refreshIncomplete: z.boolean().default(true),
});

export type CronPrewarmBody = z.infer<typeof cronPrewarmBodySchema>;

export type CronPrewarmStatus = "completed" | "ok" | "partial" | "rate_limited";

export interface CronPrewarmItemResult {
  drug: string;
  tier?: PrewarmCandidateTier;
  outcome: Exclude<PrewarmItemOutcome, "skipped" | "dry_run_queued">;
  detail: string;
  reasons?: IncompleteReason[];
}

export interface CronPrewarmResponse {
  status: CronPrewarmStatus;
  processed: number;
  remaining: number;
  results: CronPrewarmItemResult[];
}

export type CronAuthResult =
  | { ok: true }
  | { ok: false; status: 401 | 503 };

/**
 * Membandingkan dua string rahasia secara constant-time menggunakan SHA-256 + `crypto.timingSafeEqual`
 * agar tidak membocorkan panjang secret maupun melempar RangeError saat panjang berbeda.
 */
export function timingSafeSecretEqual(provided: string, expected: string): boolean {
  const providedDigest = createHash("sha256").update(provided, "utf8").digest();
  const expectedDigest = createHash("sha256").update(expected, "utf8").digest();

  if (!timingSafeEqual(providedDigest, expectedDigest)) {
    return false;
  }

  const providedBuf = Buffer.from(provided, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }

  return timingSafeEqual(providedBuf, expectedBuf);
}

export function verifyCronSecretAuthorization(
  authorizationHeader: string | null,
  expectedSecret: string | undefined,
): CronAuthResult {
  const secret = expectedSecret?.trim() ?? "";
  if (!secret) {
    return { ok: false, status: 503 };
  }

  const trimmedHeader = authorizationHeader?.trim() ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(trimmedHeader);
  const providedToken = match?.[1]?.trim() ?? "";

  if (!providedToken || !timingSafeSecretEqual(providedToken, secret)) {
    return { ok: false, status: 401 };
  }

  return { ok: true };
}

export type ParseCronPrewarmBodyResult =
  | { ok: true; data: CronPrewarmBody }
  | { ok: false; error: string; details?: Array<{ field: string; message: string }> };

export function parseCronPrewarmBody(rawBody: unknown): ParseCronPrewarmBodyResult {
  const normalizedInput = rawBody === undefined ? {} : rawBody;

  if (
    normalizedInput === null ||
    typeof normalizedInput !== "object" ||
    Array.isArray(normalizedInput)
  ) {
    return {
      ok: false,
      error: "Body JSON harus berupa objek.",
    };
  }

  const parsed = cronPrewarmBodySchema.safeParse(normalizedInput);
  if (!parsed.success) {
    return {
      ok: false,
      error: "Parameter request cron pre-warm tidak valid.",
      details: parsed.error.issues.map((issue) => ({
        field: issue.path.join("."),
        message: issue.message,
      })),
    };
  }

  return { ok: true, data: parsed.data };
}

export interface CronPrewarmHandlerDeps {
  getCronSecret?: () => string | undefined;
  getGeminiApiKey?: () => string | null;
  loadBatch?: (options: CronPrewarmBody) => Promise<PrewarmBatchLoadResult>;
  loadCandidates?: (priority: PrewarmPriority) => Promise<PrewarmCandidate[]>;
  createLazyCacheDeps?: (serverGeminiApiKey: string) => DrugLazyCacheDeps;
  delayMs?: number;
}

export async function executeCronPrewarm(params: {
  options: CronPrewarmBody;
  candidates: readonly PrewarmCandidate[];
  totalIncompleteOverride?: number;
  lazyCacheDeps: DrugLazyCacheDeps;
  delayMs?: number;
}): Promise<CronPrewarmResponse> {
  const {
    options,
    candidates,
    totalIncompleteOverride,
    lazyCacheDeps,
    delayMs = CRON_PREWARM_DEFAULT_DELAY_MS,
  } = params;

  const nowMs = lazyCacheDeps.now();
  const incompleteCandidates = candidates.filter((candidate) => {
    const assessment = inspectIngredientCompleteness(candidate.existing, {
      nowMs,
      refreshIncomplete: options.refreshIncomplete,
    });
    return !assessment.complete;
  });

  const totalIncompleteBefore = Math.max(
    incompleteCandidates.length,
    totalIncompleteOverride ?? incompleteCandidates.length,
  );
  if (totalIncompleteBefore === 0 || incompleteCandidates.length === 0) {
    return {
      status: totalIncompleteBefore === 0 ? "completed" : "ok",
      processed: 0,
      remaining: totalIncompleteBefore,
      results: [],
    };
  }

  const batchCandidates = incompleteCandidates.slice(0, options.limit);
  const results: CronPrewarmItemResult[] = [];
  let resolvedCount = 0;

  const summary = await runPrewarmBatch({
    candidates: batchCandidates,
    options: {
      priority: options.priority,
      limit: options.limit,
      delayMs,
      refreshIncomplete: options.refreshIncomplete,
      dryRun: false,
    },
    deps: lazyCacheDeps,
    onItemResult(event) {
      if (event.outcome === "skipped") {
        resolvedCount++;
        return;
      }

      if (event.outcome === "dry_run_queued") {
        return;
      }

      if (event.outcome === "succeeded") {
        resolvedCount++;
      } else if (event.outcome === "not_available" && event.hadExistingRow) {
        resolvedCount++;
      }

      results.push({
        drug: event.queryName,
        ...(event.tier ? { tier: event.tier } : {}),
        outcome: event.outcome,
        detail: event.detail,
        ...(event.reasons && event.reasons.length > 0 ? { reasons: event.reasons } : {}),
      });
    },
  });

  const remaining = Math.max(0, totalIncompleteBefore - resolvedCount);

  let status: CronPrewarmStatus;
  if (summary.stoppedReason === "rate_limit_graceful_stop") {
    status = "rate_limited";
  } else if (summary.failedTemporary > 0) {
    status = "partial";
  } else if (remaining === 0) {
    status = "completed";
  } else {
    status = "ok";
  }

  return {
    status,
    processed: summary.processed,
    remaining,
    results,
  };
}

function redactSecrets(
  text: string,
  secrets: ReadonlyArray<string | null | undefined>,
): string {
  let sanitized = text;
  for (const secret of secrets) {
    const trimmed = secret?.trim();
    if (trimmed && trimmed.length >= 6) {
      sanitized = sanitized.split(trimmed).join("[REDACTED]");
    }
  }
  return sanitized;
}

export async function handleCronPrewarmPost(
  request: Request,
  deps: CronPrewarmHandlerDeps = {},
): Promise<NextResponse> {
  // 1. Autentikasi ketat server-to-server berbasis CRON_SECRET + crypto.timingSafeEqual
  const expectedSecret = deps.getCronSecret
    ? deps.getCronSecret()
    : process.env.CRON_SECRET;
  const auth = verifyCronSecretAuthorization(
    request.headers.get("authorization"),
    expectedSecret,
  );

  if (!auth.ok) {
    if (auth.status === 503) {
      return NextResponse.json(
        {
          status: "unavailable",
          error: "Layanan cron pre-warm belum dikonfigurasi.",
        },
        { status: 503, headers: NO_STORE_HEADERS },
      );
    }

    return NextResponse.json(
      { error: "Unauthorized" },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  // 2. Parse body JSON opsional dengan validasi Zod & clamping batas aman limit [1..3]
  let rawBody: unknown = undefined;
  const rawText = await request.text();
  if (rawText.trim().length > 0) {
    try {
      rawBody = JSON.parse(rawText);
    } catch {
      return NextResponse.json(
        { error: "Body JSON tidak valid." },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }
  }

  const parsedBody = parseCronPrewarmBody(rawBody);
  if (!parsedBody.ok) {
    return NextResponse.json(
      {
        error: parsedBody.error,
        ...(parsedBody.details ? { details: parsedBody.details } : {}),
      },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  // 3. Pastikan GEMINI_API_KEY server tersedia sebelum menyinkronkan monografi
  const serverGeminiApiKey = deps.getGeminiApiKey
    ? deps.getGeminiApiKey()
    : resolveGeminiApiKey();

  if (!serverGeminiApiKey) {
    return NextResponse.json(
      {
        status: "unavailable",
        error: "Kunci GEMINI_API_KEY server belum dikonfigurasi.",
      },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  try {
    let supabaseAdmin: ReturnType<typeof createSupabaseAdminClient> | null = null;
    const getSupabaseAdmin = () => {
      if (!supabaseAdmin) {
        supabaseAdmin = createSupabaseAdminClient();
      }
      return supabaseAdmin;
    };

    let candidates: PrewarmCandidate[];
    let totalIncompleteOverride: number | undefined;

    if (deps.loadBatch) {
      const batch = await deps.loadBatch(parsedBody.data);
      candidates = batch.candidates;
      totalIncompleteOverride = batch.totalIncomplete;
    } else if (deps.loadCandidates) {
      candidates = await deps.loadCandidates(parsedBody.data.priority);
    } else {
      const batch = await loadPrewarmBatchFromSupabase(getSupabaseAdmin(), {
        priority: parsedBody.data.priority,
        limit: parsedBody.data.limit,
        refreshIncomplete: parsedBody.data.refreshIncomplete,
        allowFullScanFallback: false,
      });
      candidates = batch.candidates;
      totalIncompleteOverride = batch.totalIncomplete;
    }

    const lazyCacheDeps = deps.createLazyCacheDeps
      ? deps.createLazyCacheDeps(serverGeminiApiKey)
      : createDefaultDrugLazyCacheDeps(getSupabaseAdmin(), {
          resolveAiApiKey: async () => serverGeminiApiKey,
        });

    const responsePayload = await executeCronPrewarm({
      options: parsedBody.data,
      candidates,
      totalIncompleteOverride,
      lazyCacheDeps,
      delayMs: deps.delayMs,
    });

    return NextResponse.json(responsePayload, {
      status: 200,
      headers: NO_STORE_HEADERS,
    });
  } catch (error: unknown) {
    if (error instanceof PrewarmRpcMissingError) {
      console.error("[/api/cron/prewarm] RPC belum terpasang:", error.message);
      return NextResponse.json(
        {
          status: "unavailable",
          code: error.code,
          error: error.message,
        },
        { status: 503, headers: NO_STORE_HEADERS },
      );
    }

    const rawMessage =
      error instanceof Error ? error.message : "Terjadi kesalahan internal.";
    const safeMessage = redactSecrets(rawMessage, [
      expectedSecret,
      serverGeminiApiKey,
      process.env.SUPABASE_SERVICE_ROLE_KEY,
    ]);
    console.error("[/api/cron/prewarm] Error:", safeMessage);

    return NextResponse.json(
      {
        status: "error",
        error: "Gagal menjalankan batch pre-warm monografi obat.",
      },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }
}
