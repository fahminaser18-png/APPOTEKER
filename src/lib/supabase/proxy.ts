import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

const SUPABASE_AUTH_COOKIE_PATTERN = /^sb-[^-]+-auth-token(?:\.\d+)?$/;

export function hasSupabaseAuthCookie(
  cookies: ReadonlyArray<{ name: string }>,
): boolean {
  return cookies.some((cookie) =>
    SUPABASE_AUTH_COOKIE_PATTERN.test(cookie.name),
  );
}

/**
 * Daftar jalur halaman/file yang diizinkan tanpa sesi login Supabase.
 * Sesuai kebijakan Wajib Login penuh: HANYA /login, /register, /auth/callback,
 * /robots.txt, aset statis Next.js, helper sesi /api/auth/me & /api/auth/logout,
 * serta endpoint cron server-to-server /api/cron/prewarm (dilindungi CRON_SECRET sendiri).
 */
export function isUnauthenticatedAllowedPath(pathname: string): boolean {
  if (
    pathname === "/login" ||
    pathname === "/register" ||
    pathname === "/auth/callback" ||
    pathname === "/robots.txt" ||
    pathname === "/api/auth/me" ||
    pathname === "/api/auth/logout" ||
    pathname === "/api/cron/prewarm"
  ) {
    return true;
  }

  return (
    pathname.startsWith("/_next/") ||
    pathname === "/favicon.ico"
  );
}

export function buildLoginRedirectUrl(request: NextRequest): URL {
  const loginUrl = new URL("/login", request.url);
  const originalPath = `${request.nextUrl.pathname}${request.nextUrl.search}`;
  if (originalPath && originalPath !== "/login" && originalPath !== "/register") {
    loginUrl.searchParams.set("next", originalPath);
  }
  return loginUrl;
}

/**
 * Menyegarkan sesi cookie Supabase SSR dan menegakkan proteksi Wajib Login
 * pada seluruh halaman aplikasi serta endpoint /api/* (selain allowlist auth).
 */
export async function updateSupabaseSession(
  request: NextRequest,
): Promise<NextResponse> {
  const pathname = request.nextUrl.pathname;
  // Rute cron server-to-server memakai autentikasi CRON_SECRET sendiri (tanpa sesi cookie user)
  if (pathname === "/api/cron/prewarm") {
    return NextResponse.next({ request });
  }

  const isAllowedWithoutLogin = isUnauthenticatedAllowedPath(pathname);
  const isApiRoute = pathname.startsWith("/api/");

  // Izinkan klien API berbasis Bearer JWT melanjutkan ke validasi token pada Route Handler
  const authHeader = request.headers.get("authorization");
  const hasBearerHeader = Boolean(authHeader && /^Bearer\s+\S+/i.test(authHeader));
  if (isApiRoute && hasBearerHeader) {
    return NextResponse.next({ request });
  }

  let response = NextResponse.next({
    request,
  });

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();

  if (!supabaseUrl || !supabaseAnonKey) {
    if (isAllowedWithoutLogin) {
      return response;
    }
    if (isApiRoute) {
      return NextResponse.json(
        {
          code: "AUTH_REQUIRED",
          error: "Sesi login diperlukan untuk mengakses layanan Appoteker.",
        },
        { status: 401, headers: { "Cache-Control": "no-store" } },
      );
    }
    return NextResponse.redirect(buildLoginRedirectUrl(request));
  }

  // Untuk halaman allowlist (mis. /login, /register) tanpa cookie sesi, tidak perlu round-trip jaringan
  const hasCookie = hasSupabaseAuthCookie(request.cookies.getAll());
  if (!hasCookie) {
    if (isAllowedWithoutLogin) {
      return response;
    }
    if (isApiRoute) {
      return NextResponse.json(
        {
          code: "AUTH_REQUIRED",
          error: "Masuk ke akun Appoteker terlebih dahulu untuk mengakses layanan ini.",
        },
        { status: 401, headers: { "Cache-Control": "no-store" } },
      );
    }
    return NextResponse.redirect(buildLoginRedirectUrl(request));
  }

  const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) {
          request.cookies.set(name, value);
        }

        response = NextResponse.next({
          request,
        });

        for (const { name, value, options } of cookiesToSet) {
          response.cookies.set(name, value, options);
        }
      },
    },
  });

  let isAuthenticated = false;
  try {
    const { data, error } = await supabase.auth.getUser();
    isAuthenticated = Boolean(!error && data.user);
  } catch {
    isAuthenticated = false;
  }

  if (!isAuthenticated && !isAllowedWithoutLogin) {
    if (isApiRoute) {
      return NextResponse.json(
        {
          code: "AUTH_REQUIRED",
          error: "Sesi akun Anda telah berakhir. Silakan masuk kembali.",
        },
        { status: 401, headers: { "Cache-Control": "no-store" } },
      );
    }

    const redirectResponse = NextResponse.redirect(buildLoginRedirectUrl(request));
    // Teruskan pembersihan cookie sesi kedaluwarsa jika Supabase mengaturnya
    for (const cookie of response.cookies.getAll()) {
      redirectResponse.cookies.set(cookie);
    }
    return redirectResponse;
  }

  return response;
}
