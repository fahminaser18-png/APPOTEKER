import { NextResponse } from "next/server";
import { z } from "zod";
import { extractByokKeyFromHeaders } from "@/lib/auth/ai-access";
import { verifyGeminiByokKey } from "@/lib/auth/byok-verify";
import {
  byokVerifyRateLimiter,
  extractClientIp,
} from "@/lib/services/rate-limit";
import { getAuthenticatedUser } from "@/lib/supabase/server";

const verifyBodySchema = z.object({
  apiKey: z.string().optional(),
});

/**
 * POST /api/ai/byok/verify
 * Wajib login. Memverifikasi validitas Gemini API Key pengguna secara live sebelum disimpan di localStorage browser.
 * Rate-limited per IP, tanpa penyimpanan server, dan tanpa mencatat (logging) kunci ke console.
 */
export async function POST(request: Request) {
  const authUser = await getAuthenticatedUser(request);
  if (!authUser) {
    return NextResponse.json(
      {
        valid: false,
        code: "AUTH_REQUIRED",
        error: "Masuk ke akun Appoteker terlebih dahulu untuk menguji kunci API Gemini.",
      },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  const clientIp = extractClientIp(request.headers);
  const decision = byokVerifyRateLimiter.check(clientIp);
  const rateHeaders: Record<string, string> = {
    "Cache-Control": "no-store",
    "X-RateLimit-Limit": String(decision.limit),
    "X-RateLimit-Remaining": String(decision.remaining),
    "X-RateLimit-Reset": String(Math.ceil(decision.resetAtMs / 1000)),
  };

  if (!decision.allowed) {
    return NextResponse.json(
      {
        valid: false,
        code: "RATE_LIMITED",
        error:
          "Terlalu banyak percobaan verifikasi kunci dalam satu menit. Tunggu sebentar lalu coba lagi.",
        retryAfterSeconds: decision.retryAfterSeconds,
      },
      {
        status: 429,
        headers: {
          ...rateHeaders,
          "Retry-After": String(decision.retryAfterSeconds),
        },
      },
    );
  }

  let rawKey = extractByokKeyFromHeaders(request.headers);

  if (!rawKey) {
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      rawBody = null;
    }

    const parsedBody = verifyBodySchema.safeParse(rawBody);
    if (parsedBody.success && parsedBody.data.apiKey?.trim()) {
      rawKey = parsedBody.data.apiKey.trim();
    }
  }

  if (!rawKey) {
    return NextResponse.json(
      {
        valid: false,
        code: "INVALID_FORMAT",
        error: "Masukkan Gemini API Key terlebih dahulu sebelum melakukan pengujian.",
      },
      { status: 400, headers: rateHeaders },
    );
  }

  const verification = await verifyGeminiByokKey(rawKey);

  if (verification.valid) {
    return NextResponse.json(
      {
        valid: true,
        message: verification.message,
      },
      { status: 200, headers: rateHeaders },
    );
  }

  return NextResponse.json(
    {
      valid: false,
      code: verification.code,
      error: verification.error,
    },
    { status: verification.status, headers: rateHeaders },
  );
}
