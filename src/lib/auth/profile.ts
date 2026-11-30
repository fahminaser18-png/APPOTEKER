import type { SupabaseClient } from "@supabase/supabase-js";
import {
  AI_FEATURE_KEYS,
  createEmptyDailyUsageMap,
  FREE_DAILY_FEATURE_LIMIT,
  QUOTA_RESET_AT_LABEL,
  type AiFeatureKey,
  type DailyFeatureQuotaSnapshot,
} from "./features";

export type UserRole = "user" | "admin";
export type ProfileTier = "free" | "pro";

export interface UserProfileRecord {
  id: string;
  full_name: string | null;
  role: UserRole;
  tier: ProfileTier;
  pro_expires_at: string | null;
}

export interface ClientAccountUser {
  id: string;
  email: string | null;
  fullName: string | null;
  role: UserRole;
  tier: ProfileTier;
  isProActive: boolean;
  proExpiresAt: string | null;
  dailyLimit: number;
  resetAt: string;
  dailyUsage: Record<AiFeatureKey, DailyFeatureQuotaSnapshot>;
}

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
  return {
    id,
    full_name:
      typeof row?.full_name === "string" && row.full_name.trim().length > 0
        ? row.full_name.trim()
        : null,
    role: normalizeRole(row?.role),
    tier: normalizeTier(row?.tier),
    pro_expires_at:
      typeof row?.pro_expires_at === "string" ? row.pro_expires_at : null,
  };
}

export function toClientAccountUser(
  authUser: { id: string; email?: string | null; fullNameFallback?: string | null },
  profile: UserProfileRecord,
  dailyUsage: Record<AiFeatureKey, DailyFeatureQuotaSnapshot> = createEmptyDailyUsageMap(),
  nowMs: number = Date.now(),
): ClientAccountUser {
  const proActive = isProTierActive(profile, nowMs);

  return {
    id: authUser.id,
    email: authUser.email ?? null,
    fullName: profile.full_name ?? authUser.fullNameFallback ?? null,
    role: profile.role,
    tier: proActive ? "pro" : "free",
    isProActive: proActive,
    proExpiresAt: profile.pro_expires_at,
    dailyLimit: FREE_DAILY_FEATURE_LIMIT,
    resetAt: QUOTA_RESET_AT_LABEL,
    dailyUsage,
  };
}

function isKnownFeatureKey(value: string): value is AiFeatureKey {
  return (AI_FEATURE_KEYS as readonly string[]).includes(value);
}

/**
 * Memuat ringkasan pemakaian kuota harian seluruh fitur milik user (zona waktu Asia/Jakarta).
 * Aman jika migrasi 006 belum dijalankan (mengembalikan default 0/3 secara aman).
 */
export async function loadDailyFeatureUsageSummary(
  userId: string,
  supabaseAdmin: SupabaseClient,
  dailyLimit: number = FREE_DAILY_FEATURE_LIMIT,
): Promise<Record<AiFeatureKey, DailyFeatureQuotaSnapshot>> {
  const summary = createEmptyDailyUsageMap(dailyLimit);

  const { data, error } = await supabaseAdmin.rpc(
    "get_daily_feature_usage_summary",
    {
      p_user_id: userId,
      p_daily_limit: dailyLimit,
    },
  );

  if (error) {
    // Fallback selektif bila migrasi 006 belum diterapkan di DB
    if (
      error.code === "PGRST202" ||
      error.code === "42883" ||
      error.code === "42P01" ||
      /Could not find the function|does not exist/i.test(error.message)
    ) {
      return summary;
    }
    throw new Error(`Gagal memuat ringkasan kuota harian: ${error.message}`);
  }

  const rows = Array.isArray(data) ? data : [];
  for (const rawRow of rows) {
    if (!rawRow || typeof rawRow !== "object") continue;
    const record = rawRow as Record<string, unknown>;
    const featureKey =
      typeof record.feature_key === "string"
        ? record.feature_key.trim().toLowerCase()
        : "";
    if (!isKnownFeatureKey(featureKey)) continue;

    const limit = normalizeNonNegativeInt(record.limit, dailyLimit);
    const used = Math.min(normalizeNonNegativeInt(record.used, 0), limit);
    const remaining = normalizeNonNegativeInt(
      record.remaining,
      Math.max(0, limit - used),
    );
    const resetDate =
      typeof record.reset_date === "string" ? record.reset_date : null;

    summary[featureKey] = {
      featureKey,
      used,
      remaining,
      limit,
      resetAt: QUOTA_RESET_AT_LABEL,
      resetDate,
    };
  }

  return summary;
}

/**
 * Memuat baris profil pengguna via service_role.
 * Bila akun terdaftar sebelum trigger berjalan, otomatis memastikan baris profil tersedia secara idempotent.
 */
export async function loadOrEnsureUserProfile(
  userId: string,
  supabaseAdmin: SupabaseClient,
  fullNameFallback?: string | null,
): Promise<UserProfileRecord> {
  const { data, error } = await supabaseAdmin
    .from("profiles")
    .select("id, full_name, role, tier, pro_expires_at")
    .eq("id", userId)
    .maybeSingle();

  if (error) {
    if (/column .* does not exist/i.test(error.message)) {
      const legacy = await supabaseAdmin
        .from("profiles")
        .select("id, role, pro_expires_at")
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

  const cleanName = fullNameFallback?.trim() || null;
  const { data: inserted, error: insertError } = await supabaseAdmin
    .from("profiles")
    .upsert(
      {
        id: userId,
        full_name: cleanName,
        role: "user",
        tier: "free",
      },
      { onConflict: "id", ignoreDuplicates: true },
    )
    .select("id, full_name, role, tier, pro_expires_at")
    .maybeSingle();

  if (insertError) {
    const retry = await supabaseAdmin
      .from("profiles")
      .select("id, full_name, role, tier, pro_expires_at")
      .eq("id", userId)
      .maybeSingle();

    if (retry.data) {
      return mapRawProfileRow(userId, retry.data as Record<string, unknown>);
    }

    throw new Error(
      `Gagal menginisialisasi profil pengguna: ${insertError.message}`,
    );
  }

  if (inserted) {
    return mapRawProfileRow(userId, inserted as Record<string, unknown>);
  }

  const refetched = await supabaseAdmin
    .from("profiles")
    .select("id, full_name, role, tier, pro_expires_at")
    .eq("id", userId)
    .maybeSingle();

  return mapRawProfileRow(
    userId,
    refetched.data as Record<string, unknown> | null,
  );
}
