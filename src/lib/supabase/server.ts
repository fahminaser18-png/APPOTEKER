import { createServerClient } from "@supabase/ssr";
import { createClient, type User } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { z } from "zod";
import { createSupabaseAdminClient } from "./admin";

const publicSupabaseEnvSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z
    .string()
    .url("NEXT_PUBLIC_SUPABASE_URL harus berupa URL Supabase yang valid."),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z
    .string()
    .min(1, "NEXT_PUBLIC_SUPABASE_ANON_KEY wajib dikonfigurasi."),
});

function getPublicSupabaseEnv() {
  const parsed = publicSupabaseEnvSchema.safeParse({
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL?.trim(),
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim(),
  });

  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; ");
    throw new Error(`Konfigurasi Supabase SSR tidak valid: ${details}`);
  }

  return parsed.data;
}

export async function createServerSupabaseClient() {
  const env = getPublicSupabaseEnv();
  const cookieStore = await cookies();

  return createServerClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, options);
          }
        } catch {
          // Called from a Server Component where setting cookies is not allowed.
        }
      },
    },
  });
}

export function createPublicSupabaseClient() {
  const env = getPublicSupabaseEnv();
  return createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}

/**
 * Membuat klien Supabase yang berjalan sebagai role `authenticated` di PostgreSQL
 * (menghormati kebijakan RLS `TO authenticated`), mendukung cookie SSR maupun Bearer JWT.
 */
export async function createAuthenticatedSupabaseClient(request?: Request) {
  const authHeader = request?.headers.get("authorization");
  if (authHeader && /^Bearer\s+\S+/i.test(authHeader)) {
    const env = getPublicSupabaseEnv();
    return createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
      global: {
        headers: {
          Authorization: authHeader.trim(),
        },
      },
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });
  }

  return createServerSupabaseClient();
}

export async function getAuthenticatedUser(request?: Request): Promise<User | null> {
  // Support Bearer JWT tokens for API clients as well as cookie-based browser sessions.
  const authHeader = request?.headers.get("authorization");
  if (authHeader && /^Bearer\s+/i.test(authHeader)) {
    const token = authHeader.replace(/^Bearer\s+/i, "").trim();
    if (token) {
      const admin = createSupabaseAdminClient();
      const { data, error } = await admin.auth.getUser(token);
      if (!error && data.user) {
        return data.user;
      }
      return null;
    }
  }

  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) {
    return null;
  }
  return data.user;
}

export type AdminAuthResult =
  | { ok: true; user: User }
  | { ok: false; status: 401 | 403; error: string };

export async function requireAdminUser(request?: Request): Promise<AdminAuthResult> {
  const user = await getAuthenticatedUser(request);
  if (!user) {
    return {
      ok: false,
      status: 401,
      error: "Autentikasi diperlukan untuk mengakses endpoint moderasi Admin.",
    };
  }

  const admin = createSupabaseAdminClient();
  const { data: profile, error } = await admin
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .maybeSingle();

  if (error) {
    throw new Error(`Gagal memverifikasi role admin pada profiles: ${error.message}`);
  }

  if (!profile || profile.role !== "admin") {
    return {
      ok: false,
      status: 403,
      error: "Akses ditolak. Endpoint ini hanya dapat diakses oleh Admin.",
    };
  }

  return { ok: true, user };
}
