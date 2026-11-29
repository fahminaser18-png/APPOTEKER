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
 * Daftar jalur publik Fitur 1 & SEO yang WAJIB tetap 100% dapat diakses tanpa login.
 */
export function isPublicFeatureOnePath(pathname: string): boolean {
  if (
    pathname === "/" ||
    pathname === "/robots.txt" ||
    pathname === "/sitemap.xml"
  ) {
    return true;
  }

  return (
    pathname.startsWith("/obat/merek/") ||
    pathname.startsWith("/obat/generik/") ||
    pathname.startsWith("/api/drugs/search") ||
    pathname.startsWith("/api/drugs/discover") ||
    pathname.startsWith("/api/drugs/brand-requests")
  );
}

/**
 * Menyegarkan sesi cookie Supabase SSR secara aman tanpa pernah memblokir rute publik Fitur 1.
 * Proteksi role Admin untuk /admin/drugs ditegakkan secara ketat di server page & API route.
 */
export async function updateSupabaseSession(
  request: NextRequest,
): Promise<NextResponse> {
  let response = NextResponse.next({
    request,
  });

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();

  if (!supabaseUrl || !supabaseAnonKey) {
    return response;
  }

  // Optimasi untuk pengunjung publik / crawler SEO tanpa cookie sesi:
  // lewati pemanggilan jaringan Supabase Auth agar rute publik tetap instan.
  if (!hasSupabaseAuthCookie(request.cookies.getAll())) {
    return response;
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

  try {
    await supabase.auth.getUser();
  } catch {
    // Jangan pernah menggagalkan pemuatan halaman bila layanan refresh sesi sementara tidak terjangkau
  }

  return response;
}
