import { after, NextResponse } from "next/server";
import {
  AiAccessDeniedError,
  createAiAccessErrorResponse,
  resolveAiAccess,
} from "@/lib/auth/ai-access";
import type { DailyFeatureQuotaSnapshot } from "@/lib/auth/features";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getAuthenticatedUser } from "@/lib/supabase/server";
import {
  createDefaultDrugLazyCacheDeps,
  discoverBrandDrug,
  discoverGenericDrug,
  drugDiscoverInputSchema,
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

async function handleDiscover(
  request: Request,
  rawInput: { mode?: unknown; q?: unknown; route?: unknown },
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

  try {
    const supabaseAdmin = createSupabaseAdminClient();

    // Memoized per-request: hanya memanggil resolveAiAccess({ featureKey: "drug_info" })
    // apabila obat BELUM ada di cache Supabase dan benar-benar membutuhkan ringkasan Gemini.
    let cachedAiPromise: Promise<string> | null = null;
    let latestQuota: DailyFeatureQuotaSnapshot | null = null;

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
          latestQuota = access.quota;
          return access.apiKey;
        })();
      }
      return cachedAiPromise;
    };

    const deps = createDefaultDrugLazyCacheDeps(supabaseAdmin, {
      resolveAiApiKey,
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
        latestQuota ? { ...result, quota: latestQuota } : result,
        { status: 200, headers: rateHeaders },
      );
    }

    const result = await discoverGenericDrug(parsed.data.q, deps, {
      scheduleBackground,
      routeGroup: parsed.data.route,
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
      latestQuota ? { ...result, quota: latestQuota } : result,
      { status: 200, headers: rateHeaders },
    );
  } catch (error: unknown) {
    if (error instanceof AiAccessDeniedError) {
      return createAiAccessErrorResponse(error.denied, rateHeaders);
    }

    if (isGeminiProviderAuthError(error)) {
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
  });
}
