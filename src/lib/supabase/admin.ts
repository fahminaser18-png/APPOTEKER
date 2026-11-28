import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

const adminEnvSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z
    .string()
    .url("NEXT_PUBLIC_SUPABASE_URL harus berupa URL Supabase yang valid."),
  SUPABASE_SERVICE_ROLE_KEY: z
    .string()
    .min(1, "SUPABASE_SERVICE_ROLE_KEY wajib dikonfigurasi di environment server."),
});

let cachedAdminClient: SupabaseClient | null = null;

export function createSupabaseAdminClient(): SupabaseClient {
  if (cachedAdminClient) {
    return cachedAdminClient;
  }

  const parsed = adminEnvSchema.safeParse({
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL?.trim(),
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY?.trim(),
  });

  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; ");
    throw new Error(`Konfigurasi Supabase Admin tidak valid: ${details}`);
  }

  if (parsed.data.SUPABASE_SERVICE_ROLE_KEY.startsWith("sbp_")) {
    throw new Error(
      'SUPABASE_SERVICE_ROLE_KEY berawalan "sbp_" (Personal Access Token), bukan service_role / Secret Key proyek.',
    );
  }

  cachedAdminClient = createClient(
    parsed.data.NEXT_PUBLIC_SUPABASE_URL,
    parsed.data.SUPABASE_SERVICE_ROLE_KEY,
    {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    },
  );

  return cachedAdminClient;
}

export function resetSupabaseAdminClientForTests(): void {
  cachedAdminClient = null;
}
