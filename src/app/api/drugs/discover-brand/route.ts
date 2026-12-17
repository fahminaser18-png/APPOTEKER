import { after, NextResponse } from "next/server";
import {
  AiAccessDeniedError,
  createAiAccessErrorResponse,
  resolveAiAccess,
} from "@/lib/auth/ai-access";
import {
  brandDiscoveryInputSchema,
  createDefaultBrandLazyDiscoveryDeps,
  discoverBrandWithLazyCache,
  type BrandDiscoveryAiAccess,
} from "@/lib/services/brand-lazy-discovery";
import { isGeminiProviderAuthError } from "@/lib/services/interaction-lazy-cache";
import {
  drugDiscoveryRateLimiter,
  extractClientIp,
} from "@/lib/services/rate-limit";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getAuthenticatedUser } from "@/lib/supabase/server";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

class BrandDiscoveryRateLimitError extends Error {
  readonly headers: Record<string, string>;
  readonly retryAfterSeconds: number;

  constructor(decision: {
    limit: number;
    remaining: number;
    resetAtMs: number;
    retryAfterSeconds: number;
  }) {
    super("Batas pencarian merek baru tercapai.");
    this.name = "BrandDiscoveryRateLimitError";
    this.retryAfterSeconds = decision.retryAfterSeconds;
    this.headers = {
      "Cache-Control": "no-store",
      "X-RateLimit-Limit": String(decision.limit),
      "X-RateLimit-Remaining": String(decision.remaining),
      "X-RateLimit-Reset": String(Math.ceil(decision.resetAtMs / 1000)),
      ...(decision.retryAfterSeconds > 0
        ? { "Retry-After": String(decision.retryAfterSeconds) }
        : {}),
    };
  }
}

export async function POST(request: Request) {
  // 1. Wajib sesi login Supabase aktif
  const authUser = await getAuthenticatedUser(request);
  if (!authUser) {
    return NextResponse.json(
      {
        code: "AUTH_REQUIRED",
        action: "LOGIN",
        featureKey: "drug_info",
        error:
          "Masuk ke akun Appoteker terlebih dahulu untuk mencari profil merek obat.",
      },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  // 2. Validasi payload JSON (menerima `query` atau alias `q`)
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Body JSON tidak valid." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const record =
    body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const rawQuery = record.query !== undefined ? record.query : record.q;
  const parsed = brandDiscoveryInputSchema.safeParse({ query: rawQuery });

  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Parameter pencarian merek tidak valid.",
        details: parsed.error.issues.map((issue) => ({
          field: issue.path.join("."),
          message: issue.message,
        })),
      },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const clientIp = extractClientIp(request.headers);
  const startedAtMs = Date.now();

  try {
    const supabaseAdmin = createSupabaseAdminClient();

    // Memoized per-request: hanya dipanggil pada cache miss (0 kuota & tanpa BYOK untuk cache hit)
    let cachedAiPromise: Promise<BrandDiscoveryAiAccess> | null = null;
    let rateHeaders: Record<string, string> = { "Cache-Control": "no-store" };

    const resolveMemoizedAiAccess = (): Promise<BrandDiscoveryAiAccess> => {
      if (!cachedAiPromise) {
        cachedAiPromise = (async () => {
          const rateDecision = drugDiscoveryRateLimiter.check(clientIp);
          rateHeaders = {
            "Cache-Control": "no-store",
            "X-RateLimit-Limit": String(rateDecision.limit),
            "X-RateLimit-Remaining": String(rateDecision.remaining),
            "X-RateLimit-Reset": String(Math.ceil(rateDecision.resetAtMs / 1000)),
          };

          if (!rateDecision.allowed) {
            throw new BrandDiscoveryRateLimitError(rateDecision);
          }

          const access = await resolveAiAccess({
            featureKey: "drug_info",
            request,
          });

          if (!access.ok) {
            throw new AiAccessDeniedError(access);
          }

          return {
            apiKey: access.apiKey,
            quota: access.quota,
          };
        })();
      }
      return cachedAiPromise;
    };

    const deps = createDefaultBrandLazyDiscoveryDeps(supabaseAdmin, {
      resolveAiAccess: resolveMemoizedAiAccess,
    });

    const scheduleBackground = (task: () => Promise<void>) => {
      after(async () => {
        await task();
      });
    };

    const result = await discoverBrandWithLazyCache(parsed.data.query, deps, {
      scheduleBackground,
    });

    if (result.status === "not_found") {
      console.warn("[POST /api/drugs/discover-brand] Merek tidak ditemukan:", {
        query: parsed.data.query,
        reason: result.reason,
        elapsedMs: Date.now() - startedAtMs,
      });
    }

    return NextResponse.json(result, {
      status: 200,
      headers: rateHeaders,
    });
  } catch (error: unknown) {
    if (error instanceof BrandDiscoveryRateLimitError) {
      return NextResponse.json(
        {
          code: "RATE_LIMITED",
          error:
            "Batas pencarian merek baru tercapai (maksimal 10 permintaan per menit). Silakan coba lagi sebentar.",
          retryAfterSeconds: error.retryAfterSeconds,
        },
        { status: 429, headers: error.headers },
      );
    }

    if (error instanceof AiAccessDeniedError) {
      return createAiAccessErrorResponse(error.denied, {
        "Cache-Control": "no-store",
      });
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
        { status: 403, headers: { "Cache-Control": "no-store" } },
      );
    }

    const message =
      error instanceof Error ? error.message : "Terjadi kesalahan internal.";
    console.error("[POST /api/drugs/discover-brand] Error:", message);
    return NextResponse.json(
      {
        error:
          "Gagal menelusuri komposisi merek obat saat ini. Silakan coba kembali sebentar lagi.",
      },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
