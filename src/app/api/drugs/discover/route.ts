import { after, NextResponse } from "next/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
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
    "X-RateLimit-Limit": String(decision.limit),
    "X-RateLimit-Remaining": String(decision.remaining),
    "X-RateLimit-Reset": String(Math.ceil(decision.resetAtMs / 1000)),
  };
  if (decision.retryAfterSeconds > 0) {
    headers["Retry-After"] = String(decision.retryAfterSeconds);
  }
  return headers;
}

async function handleDiscover(request: Request, rawInput: { mode?: unknown; q?: unknown }) {
  const clientIp = extractClientIp(request.headers);
  const rateDecision = drugDiscoveryRateLimiter.check(clientIp);
  const rateHeaders = buildRateLimitHeaders(rateDecision);

  if (!rateDecision.allowed) {
    return NextResponse.json(
      {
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
        error: "Parameter pencarian discovery tidak valid.",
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
    const deps = createDefaultDrugLazyCacheDeps(supabaseAdmin);

    const scheduleBackground = (task: () => Promise<void>) => {
      after(async () => {
        await task();
      });
    };

    if (parsed.data.mode === "brand") {
      const result = await discoverBrandDrug(parsed.data.q, deps, {
        scheduleBackground,
      });
      return NextResponse.json(result, { status: 200, headers: rateHeaders });
    }

    const result = await discoverGenericDrug(parsed.data.q, deps, {
      scheduleBackground,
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

    return NextResponse.json(result, { status: 200, headers: rateHeaders });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Terjadi kesalahan internal.";
    console.error("[/api/drugs/discover] Error:", message);
    return NextResponse.json(
      {
        error: "Gagal mengambil profil klinis obat dari referensi internasional.",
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
  });
}
