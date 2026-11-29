import type { EmailOtpType } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { sanitizeNextPath } from "@/lib/auth/redirect";
import { createServerSupabaseClient } from "@/lib/supabase/server";

const ALLOWED_OTP_TYPES = new Set<EmailOtpType>([
  "signup",
  "invite",
  "magiclink",
  "recovery",
  "email_change",
  "email",
]);

/**
 * GET /auth/callback
 * Menyelesaikan verifikasi email / PKCE callback dari Supabase Auth
 * lalu mengarahkan pengguna secara aman ke tujuan `?next=...`.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const tokenHash = url.searchParams.get("token_hash");
  const typeParam = url.searchParams.get("type");
  const safeNext = sanitizeNextPath(url.searchParams.get("next"), "/");

  try {
    const supabase = await createServerSupabaseClient();

    if (code) {
      const { error } = await supabase.auth.exchangeCodeForSession(code);
      if (!error) {
        return NextResponse.redirect(new URL(safeNext, url.origin));
      }
    } else if (
      tokenHash &&
      typeParam &&
      ALLOWED_OTP_TYPES.has(typeParam as EmailOtpType)
    ) {
      const { error } = await supabase.auth.verifyOtp({
        type: typeParam as EmailOtpType,
        token_hash: tokenHash,
      });
      if (!error) {
        return NextResponse.redirect(new URL(safeNext, url.origin));
      }
    }
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[GET /auth/callback] Gagal memverifikasi sesi:", message);
  }

  const loginUrl = new URL("/login", url.origin);
  loginUrl.searchParams.set("error", "auth_callback_failed");
  if (safeNext !== "/") {
    loginUrl.searchParams.set("next", safeNext);
  }
  return NextResponse.redirect(loginUrl);
}
