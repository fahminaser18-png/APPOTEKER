import { NextResponse } from "next/server";
import {
  loadDailyFeatureUsageSummary,
  loadOrEnsureUserProfile,
  toClientAccountUser,
} from "@/lib/auth/profile";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getAuthenticatedUser } from "@/lib/supabase/server";

/**
 * GET /api/auth/me
 * Mengembalikan ringkasan sesi akun, tier, role, dan kuota harian per fitur (WIB) untuk UI App Shell.
 */
export async function GET(request: Request) {
  try {
    const authUser = await getAuthenticatedUser(request);

    if (!authUser) {
      return NextResponse.json(
        { authenticated: false, user: null },
        {
          status: 200,
          headers: { "Cache-Control": "no-store" },
        },
      );
    }

    const fullNameMeta =
      typeof authUser.user_metadata?.full_name === "string"
        ? authUser.user_metadata.full_name
        : typeof authUser.user_metadata?.name === "string"
          ? authUser.user_metadata.name
          : null;

    const supabaseAdmin = createSupabaseAdminClient();
    const [profile, dailyUsage] = await Promise.all([
      loadOrEnsureUserProfile(authUser.id, supabaseAdmin, fullNameMeta),
      loadDailyFeatureUsageSummary(authUser.id, supabaseAdmin),
    ]);

    const accountUser = toClientAccountUser(
      {
        id: authUser.id,
        email: authUser.email,
        fullNameFallback: fullNameMeta,
      },
      profile,
      dailyUsage,
    );

    return NextResponse.json(
      {
        authenticated: true,
        user: accountUser,
      },
      {
        status: 200,
        headers: { "Cache-Control": "no-store" },
      },
    );
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[GET /api/auth/me] Gagal membaca status akun:", message);
    return NextResponse.json(
      {
        authenticated: false,
        user: null,
        error: "Status akun sementara tidak dapat dimuat.",
      },
      {
        status: 500,
        headers: { "Cache-Control": "no-store" },
      },
    );
  }
}
