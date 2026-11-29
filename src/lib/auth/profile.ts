import type { SupabaseClient } from "@supabase/supabase-js";

export type UserRole = "user" | "admin";
export type ProfileTier = "free" | "pro";

export interface UserProfileRecord {
  id: string;
  full_name: string | null;
  role: UserRole;
  tier: ProfileTier;
  free_ai_quota_used: number;
  free_ai_quota_limit: number;
  pro_expires_at: string | null;
}

export interface ClientAccountUser {
  id: string;
  email: string | null;
  fullName: string | null;
  role: UserRole;
  tier: ProfileTier;
  isProActive: boolean;
  freeAiQuotaUsed: number;
  freeAiQuotaLimit: number;
  freeAiQuotaRemaining: number;
  proExpiresAt: string | null;
}

export const DEFAULT_FREE_AI_QUOTA_LIMIT = 3;

export function isProTierActive(
  profile: Pick<UserProfileRecord, "tier" | "pro_expires_at">,
  nowMs: number = Date.now(),
): boolean {
  const expiresAtMs = profile.pro_expires_at
    ? Date.parse(profile.pro_expires_at)
    : Number.NaN;
  const hasValidExpiry = Number.isFinite(expiresAtMs);

  if (hasValidExpiry) {
    return expiresAtMs > nowMs;
  }

  return profile.tier === "pro";
}

function normalizeRole(raw: unknown): UserRole {
  return raw === "admin" ? "admin" : "user";
}

function normalizeTier(raw: unknown): ProfileTier {
  return raw === "pro" ? "pro" : "free";
}

function normalizeNonNegativeInt(raw: unknown, fallback: number): number {
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) {
    return Math.floor(raw);
  }
  return fallback;
}

export function mapRawProfileRow(
  id: string,
  row: Record<string, unknown> | null | undefined,
): UserProfileRecord {
  const legacyCredits = normalizeNonNegativeInt(row?.tester_credits_used, 0);
  const usedRaw =
    typeof row?.free_ai_quota_used === "number"
      ? normalizeNonNegativeInt(row.free_ai_quota_used, legacyCredits)
      : legacyCredits;
  const limitRaw = normalizeNonNegativeInt(
    row?.free_ai_quota_limit,
    DEFAULT_FREE_AI_QUOTA_LIMIT,
  );

  return {
    id,
    full_name:
      typeof row?.full_name === "string" && row.full_name.trim().length > 0
        ? row.full_name.trim()
        : null,
    role: normalizeRole(row?.role),
    tier: normalizeTier(row?.tier),
    free_ai_quota_used: usedRaw,
    free_ai_quota_limit: limitRaw,
    pro_expires_at:
      typeof row?.pro_expires_at === "string" ? row.pro_expires_at : null,
  };
}

export function toClientAccountUser(
  authUser: { id: string; email?: string | null; fullNameFallback?: string | null },
  profile: UserProfileRecord,
  nowMs: number = Date.now(),
): ClientAccountUser {
  const proActive = isProTierActive(profile, nowMs);
  const limit = Math.max(0, profile.free_ai_quota_limit);
  const used = Math.min(Math.max(0, profile.free_ai_quota_used), limit);
  const remaining = Math.max(0, limit - used);

  return {
    id: authUser.id,
    email: authUser.email ?? null,
    fullName: profile.full_name ?? authUser.fullNameFallback ?? null,
    role: profile.role,
    tier: proActive ? "pro" : "free",
    isProActive: proActive,
    freeAiQuotaUsed: used,
    freeAiQuotaLimit: limit,
    freeAiQuotaRemaining: remaining,
    proExpiresAt: profile.pro_expires_at,
  };
}

/**
 * Memuat baris profil pengguna via service_role.
 * Bila akun terdaftar sebelum trigger 005 berjalan, otomatis memastikan baris profil tersedia secara idempotent.
 */
export async function loadOrEnsureUserProfile(
  userId: string,
  supabaseAdmin: SupabaseClient,
  fullNameFallback?: string | null,
): Promise<UserProfileRecord> {
  const { data, error } = await supabaseAdmin
    .from("profiles")
    .select(
      "id, full_name, role, tier, free_ai_quota_used, free_ai_quota_limit, tester_credits_used, pro_expires_at",
    )
    .eq("id", userId)
    .maybeSingle();

  if (error) {
    // Fallback selektif bila migrasi 005 belum dijalankan di DB sehingga kolom baru belum ada
    if (/column .* does not exist/i.test(error.message)) {
      const legacy = await supabaseAdmin
        .from("profiles")
        .select("id, role, tester_credits_used, pro_expires_at")
        .eq("id", userId)
        .maybeSingle();

      if (legacy.error) {
        throw new Error(`Gagal memuat profil pengguna: ${legacy.error.message}`);
      }

      return mapRawProfileRow(
        userId,
        legacy.data as Record<string, unknown> | null,
      );
    }

    throw new Error(`Gagal memuat profil pengguna: ${error.message}`);
  }

  if (data) {
    return mapRawProfileRow(userId, data as Record<string, unknown>);
  }

  // Baris profil belum ada (idempotent insert)
  const cleanName = fullNameFallback?.trim() || null;
  const { data: inserted, error: insertError } = await supabaseAdmin
    .from("profiles")
    .upsert(
      {
        id: userId,
        full_name: cleanName,
        role: "user",
        tier: "free",
        free_ai_quota_used: 0,
        free_ai_quota_limit: DEFAULT_FREE_AI_QUOTA_LIMIT,
        tester_credits_used: 0,
      },
      { onConflict: "id", ignoreDuplicates: true },
    )
    .select(
      "id, full_name, role, tier, free_ai_quota_used, free_ai_quota_limit, tester_credits_used, pro_expires_at",
    )
    .maybeSingle();

  if (insertError) {
    // Jika terjadi race condition upsert, coba baca ulang sekali
    const retry = await supabaseAdmin
      .from("profiles")
      .select(
        "id, full_name, role, tier, free_ai_quota_used, free_ai_quota_limit, tester_credits_used, pro_expires_at",
      )
      .eq("id", userId)
      .maybeSingle();

    if (retry.data) {
      return mapRawProfileRow(userId, retry.data as Record<string, unknown>);
    }

    throw new Error(`Gagal menginisialisasi profil pengguna: ${insertError.message}`);
  }

  if (inserted) {
    return mapRawProfileRow(userId, inserted as Record<string, unknown>);
  }

  const refetched = await supabaseAdmin
    .from("profiles")
    .select(
      "id, full_name, role, tier, free_ai_quota_used, free_ai_quota_limit, tester_credits_used, pro_expires_at",
    )
    .eq("id", userId)
    .maybeSingle();

  return mapRawProfileRow(
    userId,
    refetched.data as Record<string, unknown> | null,
  );
}
