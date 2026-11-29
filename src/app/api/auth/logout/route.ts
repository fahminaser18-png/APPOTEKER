import { NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";

/**
 * POST /api/auth/logout
 * Mengakhiri sesi autentikasi Supabase SSR dan menghapus cookie sesi dengan bersih.
 */
export async function POST() {
  try {
    const supabase = await createServerSupabaseClient();
    const { error } = await supabase.auth.signOut();

    if (error) {
      console.error("[POST /api/auth/logout] Gagal keluar sesi:", error.message);
      return NextResponse.json(
        { ok: false, error: "Gagal mengakhiri sesi akun. Silakan coba lagi." },
        { status: 500, headers: { "Cache-Control": "no-store" } },
      );
    }

    return NextResponse.json(
      { ok: true },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[POST /api/auth/logout] Error:", message);
    return NextResponse.json(
      { ok: false, error: "Terjadi kendala saat keluar dari akun." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
