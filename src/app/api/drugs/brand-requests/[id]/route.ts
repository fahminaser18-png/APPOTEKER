import { NextResponse } from "next/server";
import { z } from "zod";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { requireAdminUser } from "@/lib/supabase/server";
import {
  approveBrandRequest,
  getBrandRequestById,
  moderateBrandRequestSchema,
  rejectBrandRequest,
} from "@/lib/services/brand-requests";

const uuidParamSchema = z.string().uuid("ID usulan merek harus berupa UUID yang valid.");

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * GET /api/drugs/brand-requests/[id]
 * Admin-only: melihat detail satu usulan merek lokal baru.
 */
export async function GET(request: Request, context: RouteContext) {
  try {
    const auth = await requireAdminUser(request);
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const { id } = await context.params;
    const parsedId = uuidParamSchema.safeParse(id);
    if (!parsedId.success) {
      return NextResponse.json(
        { error: parsedId.error.issues[0]?.message ?? "ID tidak valid." },
        { status: 400 },
      );
    }

    const supabaseAdmin = createSupabaseAdminClient();
    const record = await getBrandRequestById(parsedId.data, supabaseAdmin);
    if (!record) {
      return NextResponse.json(
        { error: "Usulan merek obat tidak ditemukan." },
        { status: 404 },
      );
    }

    return NextResponse.json({ request: record }, { status: 200 });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Terjadi kesalahan internal.";
    console.error("[GET /api/drugs/brand-requests/[id]] Error:", message);
    return NextResponse.json(
      { error: "Gagal memuat detail usulan merek obat." },
      { status: 500 },
    );
  }
}

/**
 * PATCH /api/drugs/brand-requests/[id]
 * Admin-only: 1-Click Approve (upsert drug_products source_type='admin_verified' + product_ingredients)
 * atau Reject usulan merek lokal baru.
 */
export async function PATCH(request: Request, context: RouteContext) {
  try {
    const auth = await requireAdminUser(request);
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const { id } = await context.params;
    const parsedId = uuidParamSchema.safeParse(id);
    if (!parsedId.success) {
      return NextResponse.json(
        { error: parsedId.error.issues[0]?.message ?? "ID tidak valid." },
        { status: 400 },
      );
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Body JSON tidak valid." }, { status: 400 });
    }

    const parsedBody = moderateBrandRequestSchema.safeParse(body);
    if (!parsedBody.success) {
      return NextResponse.json(
        {
          error: "Payload moderasi tidak valid.",
          details: parsedBody.error.issues.map((issue) => ({
            field: issue.path.join("."),
            message: issue.message,
          })),
        },
        { status: 400 },
      );
    }

    const supabaseAdmin = createSupabaseAdminClient();

    if (parsedBody.data.action === "approve") {
      const result = await approveBrandRequest(
        parsedId.data,
        parsedBody.data,
        supabaseAdmin,
      );
      if (!result.ok) {
        return NextResponse.json({ error: result.error }, { status: result.status });
      }
      return NextResponse.json(
        {
          status: "approved",
          request_id: result.request_id,
          product_id: result.product_id,
          slug: result.slug,
          source_type: result.source_type,
          linked_ingredients_count: result.linked_ingredients_count,
        },
        { status: 200 },
      );
    }

    const rejectResult = await rejectBrandRequest(
      parsedId.data,
      parsedBody.data.admin_notes,
      supabaseAdmin,
    );
    if (!rejectResult.ok) {
      return NextResponse.json(
        { error: rejectResult.error },
        { status: rejectResult.status },
      );
    }

    return NextResponse.json(
      {
        status: "rejected",
        request: rejectResult.request,
      },
      { status: 200 },
    );
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Terjadi kesalahan internal.";
    console.error("[PATCH /api/drugs/brand-requests/[id]] Error:", message);
    return NextResponse.json(
      { error: "Gagal memproses moderasi usulan merek obat." },
      { status: 500 },
    );
  }
}
