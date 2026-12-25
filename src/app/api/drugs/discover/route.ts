import { after, NextResponse } from "next/server";
import {
  AiAccessDeniedError,
  createAiAccessErrorResponse,
  resolveAiAccess,
} from "@/lib/auth/ai-access";
import {
  FREE_DAILY_FEATURE_LIMIT,
  QUOTA_RESET_AT_LABEL,
  type DailyFeatureQuotaSnapshot,
} from "@/lib/auth/features";
import { loadDailyFeatureUsageSummary } from "@/lib/auth/profile";
import { canonicalizeIngredientName } from "@/lib/drugs/normalize";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getAuthenticatedUser } from "@/lib/supabase/server";
import {
  createDefaultDrugLazyCacheDeps,
  discoverBrandDrug,
  discoverGenericDrug,
  drugDiscoverInputSchema,
  type ActiveIngredientRecord,
  type DrugLazyCacheDeps,
} from "@/lib/services/drug-lazy-cache";
import {
  drugDiscoveryRateLimiter,
  extractClientIp,
} from "@/lib/services/rate-limit";

function buildRateLimitHeaders(decision: {
  limit: number;
  remaining: number;
  resetAtMs: number;
  retryAfterSeconds: number;
}): Record<string, string> {
  const headers: Record<string, string> = {
    "Cache-Control": "no-store",
    "X-RateLimit-Limit": String(decision.limit),
    "X-RateLimit-Remaining": String(decision.remaining),
    "X-RateLimit-Reset": String(Math.ceil(decision.resetAtMs / 1000)),
  };
  if (decision.retryAfterSeconds > 0) {
    headers["Retry-After"] = String(decision.retryAfterSeconds);
  }
  return headers;
}

function isGeminiProviderAuthError(error: unknown): boolean {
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
  if (record.lastError && isGeminiProviderAuthError(record.lastError)) return true;
  if (error instanceof Error) {
    return /api.?key.*(invalid|expired|not valid)|permission denied|unauthenticated/i.test(
      error.message,
    );
  }
  return false;
}

function parseOptionalBooleanQueryParam(raw: string | null): unknown {
  if (raw === null) return undefined;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "true" || normalized === "1") return true;
  if (normalized === "false" || normalized === "0") return false;
  return raw;
}

async function handleDiscover(
  request: Request,
  rawInput: {
    mode?: unknown;
    q?: unknown;
    route?: unknown;
    upgradeIfOutdated?: unknown;
    forceRefresh?: unknown;
  },
) {
  // 1. Wajib login pada seluruh endpoint /api/drugs/*
  const authUser = await getAuthenticatedUser(request);
  if (!authUser) {
    return NextResponse.json(
      {
        code: "AUTH_REQUIRED",
        action: "LOGIN",
        featureKey: "drug_info",
        error:
          "Masuk ke akun Appoteker terlebih dahulu untuk mencari dan memuat profil obat.",
      },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  const clientIp = extractClientIp(request.headers);
  const rateDecision = drugDiscoveryRateLimiter.check(clientIp);
  const rateHeaders = buildRateLimitHeaders(rateDecision);

  if (!rateDecision.allowed) {
    return NextResponse.json(
      {
        code: "RATE_LIMITED",
        error:
          "Batas pencarian referensi internasional tercapai (maksimal 10 permintaan per menit). Silakan coba lagi sebentar.",
        retryAfterSeconds: rateDecision.retryAfterSeconds,
      },
      { status: 429, headers: rateHeaders },
    );
  }

  const parsed = drugDiscoverInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Parameter pencarian tidak valid.",
        details: parsed.error.issues.map((issue) => ({
          field: issue.path.join("."),
          message: issue.message,
        })),
      },
      { status: 400, headers: rateHeaders },
    );
  }

  let deps: DrugLazyCacheDeps | null = null;
  const upgradeState: {
    matchedCachedIngredient: ActiveIngredientRecord | null;
    latestQuota: DailyFeatureQuotaSnapshot | null;
  } = {
    matchedCachedIngredient: null,
    latestQuota: null,
  };

  try {
    const supabaseAdmin = createSupabaseAdminClient();

    // Memoized per-request: hanya memanggil resolveAiAccess({ featureKey: "drug_info" })
    // apabila obat BELUM ada di cache Supabase dan benar-benar membutuhkan ringkasan Gemini.
    let cachedAiPromise: Promise<string> | null = null;
    let cachedPreflightPromise: Promise<void> | null = null;

    // Read-only preflight sebelum v1->v2 upgrade mengambil lock atau memanggil API eksternal/Tavily:
    // memeriksa BYOK & sisa kuota harian tanpa memotong kuota.
    const preflightAiAccess = () => {
      if (!cachedPreflightPromise) {
        cachedPreflightPromise = (async () => {
          const access = await resolveAiAccess({
            featureKey: "drug_info",
            request,
            skipQuotaConsumption: true,
          });
          if (!access.ok) {
            throw new AiAccessDeniedError(access);
          }

          if (access.tier === "free") {
            const usageSummary = await loadDailyFeatureUsageSummary(
              access.userId,
              supabaseAdmin,
              FREE_DAILY_FEATURE_LIMIT,
            );
            const drugInfoQuota = usageSummary.drug_info;
            if (drugInfoQuota && drugInfoQuota.remaining <= 0) {
              const resetAt = drugInfoQuota.resetAt || QUOTA_RESET_AT_LABEL;
              throw new AiAccessDeniedError({
                ok: false,
                status: 429,
                code: "DAILY_FEATURE_QUOTA_EXCEEDED",
                action: "QUOTA_EXCEEDED",
                featureKey: "drug_info",
                limit: drugInfoQuota.limit,
                resetAt,
                resetDate: drugInfoQuota.resetDate,
                error: `Kuota harian ${drugInfoQuota.limit}/${drugInfoQuota.limit} untuk fitur ini hari ini telah terpakai dan akan direset pukul ${resetAt}.`,
                quota: drugInfoQuota,
              });
            }
          }
        })();
      }
      return cachedPreflightPromise;
    };

    const resolveAiApiKey = () => {
      if (!cachedAiPromise) {
        cachedAiPromise = (async () => {
          const access = await resolveAiAccess({
            featureKey: "drug_info",
            request,
          });
          if (!access.ok) {
            throw new AiAccessDeniedError(access);
          }
          upgradeState.latestQuota = access.quota;
          return access.apiKey;
        })();
      }
      return cachedAiPromise;
    };

    deps = createDefaultDrugLazyCacheDeps(supabaseAdmin, {
      resolveAiApiKey,
      preflightAiAccess,
    });

    const scheduleBackground = (task: () => Promise<void>) => {
      after(async () => {
        await task();
      });
    };

    if (parsed.data.mode === "brand") {
      const result = await discoverBrandDrug(parsed.data.q, deps, {
        scheduleBackground,
      });
      return NextResponse.json(
        upgradeState.latestQuota
          ? { ...result, quota: upgradeState.latestQuota }
          : result,
        { status: 200, headers: rateHeaders },
      );
    }

    const result = await discoverGenericDrug(parsed.data.q, deps, {
      scheduleBackground,
      routeGroup: parsed.data.route,
      upgradeIfOutdated: parsed.data.upgradeIfOutdated,
      forceRefresh: parsed.data.forceRefresh,
      onCachedRowMatched: (row) => {
        upgradeState.matchedCachedIngredient = row;
      },
    });

    if (!result.found) {
      return NextResponse.json(
        {
          found: false,
          mode: "generic",
          query: result.query,
          error: result.error,
        },
        { status: result.httpStatus, headers: rateHeaders },
      );
    }

    return NextResponse.json(
      upgradeState.latestQuota
        ? { ...result, quota: upgradeState.latestQuota }
        : result,
      { status: 200, headers: rateHeaders },
    );
  } catch (error: unknown) {
    if (error instanceof AiAccessDeniedError) {
      const isDegradableReason =
        error.denied.code === "BYOK_REQUIRED" ||
        error.denied.code === "DAILY_FEATURE_QUOTA_EXCEEDED" ||
        error.denied.code === "INVALID_BYOK_KEY" ||
        error.denied.code === "SERVER_AI_UNAVAILABLE";

      if (
        parsed.data.mode === "generic" &&
        parsed.data.upgradeIfOutdated &&
        !parsed.data.forceRefresh &&
        isDegradableReason
      ) {
        let cachedFallback: ActiveIngredientRecord | null =
          upgradeState.matchedCachedIngredient;
        if (!cachedFallback && deps) {
          try {
            const canonical = canonicalizeIngredientName(parsed.data.q);
            const requestedRoute = parsed.data.route;
            const byQuery = requestedRoute
              ? await deps.findLocalIngredient(parsed.data.q, undefined, requestedRoute)
              : await deps.findLocalIngredient(parsed.data.q);
            const candidate =
              byQuery ??
              (canonical.innName.toLowerCase() !== parsed.data.q.toLowerCase()
                ? requestedRoute
                  ? await deps.findLocalIngredient(
                      canonical.innName,
                      undefined,
                      requestedRoute,
                    )
                  : await deps.findLocalIngredient(canonical.innName)
                : null);

            if (candidate && candidate.clinical_synced_at) {
              cachedFallback = candidate;
            }
          } catch (lookupError: unknown) {
            console.warn(
              "[/api/drugs/discover] Gagal memuat fallback cache saat degradasi upgrade:",
              lookupError instanceof Error ? lookupError.message : String(lookupError),
            );
          }
        }

        if (cachedFallback && cachedFallback.clinical_synced_at) {
          const upgradeSkippedReason =
            error.denied.code === "DAILY_FEATURE_QUOTA_EXCEEDED"
              ? "quota_exceeded"
              : "byok_required";

          return NextResponse.json(
            {
              found: true,
              mode: "generic",
              source: "cache",
              refreshTriggered: false,
              ingredient: cachedFallback,
              upgradeSkippedReason,
              ...(upgradeState.latestQuota
                ? { quota: upgradeState.latestQuota }
                : {}),
            },
            { status: 200, headers: rateHeaders },
          );
        }
      }

      return createAiAccessErrorResponse(error.denied, rateHeaders);
    }

    if (isGeminiProviderAuthError(error)) {
      const authCachedFallback = upgradeState.matchedCachedIngredient;
      if (
        parsed.data.mode === "generic" &&
        parsed.data.upgradeIfOutdated &&
        !parsed.data.forceRefresh &&
        authCachedFallback &&
        authCachedFallback.clinical_synced_at
      ) {
        return NextResponse.json(
          {
            found: true,
            mode: "generic",
            source: "cache",
            refreshTriggered: false,
            ingredient: authCachedFallback,
            upgradeSkippedReason: "byok_required",
            ...(upgradeState.latestQuota
              ? { quota: upgradeState.latestQuota }
              : {}),
          },
          { status: 200, headers: rateHeaders },
        );
      }

      return NextResponse.json(
        {
          code: "INVALID_BYOK_KEY",
          action: "OPEN_BYOK_MODAL",
          featureKey: "drug_info",
          error:
            "Kunci API Gemini (BYOK) Anda tidak valid atau ditolak oleh Google. Perbarui kunci melalui Pengaturan API Key (BYOK).",
        },
        { status: 403, headers: rateHeaders },
      );
    }

    const message =
      error instanceof Error ? error.message : "Terjadi kesalahan internal.";

    // Degradasi aman pada error upstream sementara (mis. ExternalApiRateLimitError 429)
    // saat lazy schema upgrade agar monografi v1 yang sudah ter-cache tidak gagal dengan HTTP 500.
    const transientCachedFallback = upgradeState.matchedCachedIngredient;
    if (
      parsed.data.mode === "generic" &&
      parsed.data.upgradeIfOutdated &&
      !parsed.data.forceRefresh &&
      transientCachedFallback &&
      transientCachedFallback.clinical_synced_at
    ) {
      console.warn(
        "[/api/drugs/discover] Degradasi aman ke cache karena error sementara saat upgrade:",
        message,
      );
      return NextResponse.json(
        {
          found: true,
          mode: "generic",
          source: "cache",
          refreshTriggered: false,
          ingredient: transientCachedFallback,
          ...(upgradeState.latestQuota
            ? { quota: upgradeState.latestQuota }
            : {}),
        },
        { status: 200, headers: rateHeaders },
      );
    }

    console.error("[/api/drugs/discover] Error:", message);
    return NextResponse.json(
      {
        error:
          "Gagal mengambil profil klinis obat dari referensi internasional.",
      },
      { status: 500, headers: rateHeaders },
    );
  }
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  return handleDiscover(request, {
    mode: searchParams.get("mode") ?? undefined,
    q: searchParams.get("q") ?? "",
    route: searchParams.get("route") ?? undefined,
    upgradeIfOutdated: parseOptionalBooleanQueryParam(
      searchParams.get("upgradeIfOutdated"),
    ),
    forceRefresh: parseOptionalBooleanQueryParam(
      searchParams.get("forceRefresh"),
    ),
  });
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Body JSON tidak valid." },
      { status: 400 },
    );
  }

  const record =
    body && typeof body === "object" ? (body as Record<string, unknown>) : {};

  return handleDiscover(request, {
    mode: record.mode,
    q: record.q,
    route: record.route,
    upgradeIfOutdated: record.upgradeIfOutdated,
    forceRefresh: record.forceRefresh,
  });
}
