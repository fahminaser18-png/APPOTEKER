import { NextResponse } from "next/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getAuthenticatedUser, requireAdminUser } from "@/lib/supabase/server";
import {
  createBrandRequestSchema,
  listBrandRequests,
  listBrandRequestsQuerySchema,
  submitBrandRequest,
} from "@/lib/services/brand-requests";
import {
  brandRequestRateLimiter,
  extractClientIp,
} from "@/lib/services/rate-limit";

/**
 * POST /api/drugs/brand-requests
 * Pengguna terautentikasi mengirimkan usulan merek lokal baru (status selalu 'pending').
 */
export async function POST(request: Request) {
  const authUser = await getAuthenticatedUser(request);
  if (!authUser) {
    return NextResponse.json(
      {
        code: "AUTH_REQUIRED",
        error: "Masuk ke akun Appoteker terlebih dahulu untuk mengusulkan merek obat baru.",
      },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  const clientIp = extractClientIp(request.headers);
  const decision = brandRequestRateLimiter.check(clientIp);
  const rateHeaders: Record<string, string> = {
    "X-RateLimit-Limit": String(decision.limit),
    "X-RateLimit-Remaining": String(decision.remaining),
    "X-RateLimit-Reset": String(Math.ceil(decision.resetAtMs / 1000)),
  };

  if (!decision.allowed) {
    return NextResponse.json(
      {
        error: "Terlalu banyak pengajuan usulan merek dari alamat IP ini. Silakan coba beberapa saat lagi.",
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

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Body JSON tidak valid." },
      { status: 400, headers: rateHeaders },
    );
  }

  const parsed = createBrandRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Data usulan merek obat tidak valid.",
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
    const created = await submitBrandRequest(
      parsed.data,
      authUser.id,
      supabaseAdmin,
    );

    return NextResponse.json(
      {
        request: created,
        message: "Usulan merek obat berhasil dikirim dan menunggu verifikasi Admin.",
      },
      { status: 201, headers: rateHeaders },
    );
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Terjadi kesalahan internal.";
    console.error("[POST /api/drugs/brand-requests] Error:", message);
    return NextResponse.json(
      { error: "Gagal menyimpan usulan merek obat." },
      { status: 500, headers: rateHeaders },
    );
  }
}

/**
 * GET /api/drugs/brand-requests
 * Admin-only: daftar antrean usulan merek lokal baru untuk /admin/drugs.
 */
export async function GET(request: Request) {
  try {
    const auth = await requireAdminUser(request);
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const { searchParams } = new URL(request.url);
    const parsedQuery = listBrandRequestsQuerySchema.safeParse({
      status: searchParams.get("status") ?? undefined,
      limit: searchParams.get("limit") ?? undefined,
      offset: searchParams.get("offset") ?? undefined,
    });

    if (!parsedQuery.success) {
      return NextResponse.json(
        {
          error: "Parameter filter antrean tidak valid.",
          details: parsedQuery.error.issues.map((issue) => ({
            field: issue.path.join("."),
            message: issue.message,
          })),
        },
        { status: 400 },
      );
    }

    const supabaseAdmin = createSupabaseAdminClient();
    const result = await listBrandRequests(parsedQuery.data, supabaseAdmin);

    return NextResponse.json(
      {
        items: result.items,
        total: result.total,
        status: parsedQuery.data.status,
        limit: parsedQuery.data.limit,
        offset: parsedQuery.data.offset,
      },
      { status: 200 },
    );
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Terjadi kesalahan internal.";
    console.error("[GET /api/drugs/brand-requests] Error:", message);
    return NextResponse.json(
      { error: "Gagal memuat daftar usulan merek obat." },
      { status: 500 },
    );
  }
}
