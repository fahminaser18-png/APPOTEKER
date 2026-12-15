import { NextResponse } from "next/server";
import { resolveServerGeminiApiKey } from "@/lib/ai/gemini-models";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getAuthenticatedUser } from "@/lib/supabase/server";
import {
  FREE_DAILY_FEATURE_LIMIT,
  QUOTA_RESET_AT_LABEL,
  type AiFeatureKey,
  type DailyFeatureQuotaSnapshot,
} from "./features";
import {
  isProTierActive,
  loadOrEnsureUserProfile,
  type UserProfileRecord,
  type UserRole,
} from "./profile";

export const BYOK_GEMINI_HEADER = "x-byok-gemini-key";
export const LEGACY_BYOK_GEMINI_HEADER = "x-gemini-api-key";

const MIN_GEMINI_KEY_LENGTH = 10;
const MAX_GEMINI_KEY_LENGTH = 256;

export type AiAccessSource = "byok" | "admin_server" | "pro_server";

export interface AiAccessGrantedResult {
  ok: true;
  source: AiAccessSource;
  /** Hidup hanya di memori selama request berjalan — DILARANG dicatat ke log atau disimpan ke DB. */
  apiKey: string;
  userId: string;
  role: UserRole;
  tier: "admin" | "pro" | "free";
  featureKey: AiFeatureKey;
  quota: DailyFeatureQuotaSnapshot | null;
}

export type AiAccessErrorCode =
  | "AUTH_REQUIRED"
  | "BYOK_REQUIRED"
  | "INVALID_BYOK_KEY"
  | "DAILY_FEATURE_QUOTA_EXCEEDED"
  | "SERVER_AI_UNAVAILABLE";

export type AiAccessRecommendedAction =
  | "LOGIN"
  | "OPEN_BYOK_MODAL"
  | "QUOTA_EXCEEDED";

export interface AiAccessDeniedResult {
  ok: false;
  status: 400 | 401 | 403 | 429 | 503;
  code: AiAccessErrorCode;
  action: AiAccessRecommendedAction;
  featureKey: AiFeatureKey;
  error: string;
  limit?: number;
  resetAt?: string;
  resetDate?: string | null;
  quota: DailyFeatureQuotaSnapshot | null;
}

export type AiAccessResult = AiAccessGrantedResult | AiAccessDeniedResult;

export class AiAccessDeniedError extends Error {
  readonly denied: AiAccessDeniedResult;

  constructor(denied: AiAccessDeniedResult) {
    super(denied.error);
    this.name = "AiAccessDeniedError";
    this.denied = denied;
  }
}

export interface DailyFeatureQuotaConsumption {
  allowed: boolean;
  used: number;
  remaining: number;
  limit: number;
  resetDate: string | null;
}

export interface ResolveAiAccessParams {
  featureKey: AiFeatureKey;
  request: Request;
  dailyLimit?: number;
  /**
   * Hanya boleh dipakai oleh endpoint batch lanjutan yang telah lolos verifikasi
   * HMAC continuation token agar 1 sesi pemeriksaan tidak memotong kuota berkali-kali.
   */
  skipQuotaConsumption?: boolean;
}

export interface ResolveAiAccessDeps {
  getAuthenticatedUser?: (
    request: Request,
  ) => Promise<{
    id: string;
    email?: string | null;
    user_metadata?: Record<string, unknown>;
  } | null>;
  getUserProfile?: (
    userId: string,
    fullNameFallback?: string | null,
  ) => Promise<UserProfileRecord>;
  consumeDailyFeatureQuota?: (
    userId: string,
    featureKey: AiFeatureKey,
    dailyLimit: number,
  ) => Promise<DailyFeatureQuotaConsumption>;
  getServerGeminiApiKey?: () => string | null;
  now?: () => number;
}

export function isSyntacticallyValidGeminiKey(raw: string): boolean {
  const trimmed = raw.trim();
  if (
    trimmed.length < MIN_GEMINI_KEY_LENGTH ||
    trimmed.length > MAX_GEMINI_KEY_LENGTH
  ) {
    return false;
  }
  if (/[\s\u0000-\u001f\u007f]/.test(trimmed)) {
    return false;
  }
  return true;
}

export function extractByokKeyFromHeaders(headers: Headers): string | null {
  const primary = headers.get(BYOK_GEMINI_HEADER);
  if (primary !== null && primary.trim().length > 0) {
    return primary.trim();
  }

  const legacy = headers.get(LEGACY_BYOK_GEMINI_HEADER);
  if (legacy !== null && legacy.trim().length > 0) {
    return legacy.trim();
  }

  return null;
}

async function defaultConsumeDailyFeatureQuota(
  userId: string,
  featureKey: AiFeatureKey,
  dailyLimit: number,
): Promise<DailyFeatureQuotaConsumption> {
  const supabaseAdmin = createSupabaseAdminClient();
  const { data, error } = await supabaseAdmin.rpc(
    "consume_daily_feature_quota",
    {
      p_user_id: userId,
      p_feature_key: featureKey,
      p_daily_limit: dailyLimit,
    },
  );

  if (error) {
    throw new Error(
      `Gagal memproses kuota harian fitur secara atomik: ${error.message}`,
    );
  }

  const row = Array.isArray(data) ? data[0] : data;
  if (!row || typeof row !== "object") {
    return {
      allowed: false,
      used: dailyLimit,
      remaining: 0,
      limit: dailyLimit,
      resetDate: null,
    };
  }

  const record = row as Record<string, unknown>;
  const allowed = Boolean(record.allowed);
  const limit =
    typeof record.limit === "number" && record.limit >= 1
      ? Math.floor(record.limit)
      : dailyLimit;
  const used =
    typeof record.used === "number" && record.used >= 0
      ? Math.floor(record.used)
      : 0;
  const remaining =
    typeof record.remaining === "number" && record.remaining >= 0
      ? Math.floor(record.remaining)
      : Math.max(0, limit - used);
  const resetDate =
    typeof record.reset_date === "string" ? record.reset_date : null;

  return {
    allowed,
    used,
    remaining,
    limit,
    resetDate,
  };
}

function createDefaultDeps(): Required<ResolveAiAccessDeps> {
  return {
    getAuthenticatedUser: async (request) => {
      const user = await getAuthenticatedUser(request);
      if (!user) return null;
      return {
        id: user.id,
        email: user.email,
        user_metadata: user.user_metadata,
      };
    },
    getUserProfile: async (userId, fullNameFallback) => {
      const supabaseAdmin = createSupabaseAdminClient();
      return loadOrEnsureUserProfile(userId, supabaseAdmin, fullNameFallback);
    },
    consumeDailyFeatureQuota: defaultConsumeDailyFeatureQuota,
    getServerGeminiApiKey: () => resolveServerGeminiApiKey(),
    now: () => Date.now(),
  };
}

/**
 * Mesin Gatekeeper Akses AI & Wajib BYOK Appoteker.
 *
 * Aturan Kebijakan Akses:
 * 1. Wajib login: tanpa sesi aktif -> HTTP 401 (`AUTH_REQUIRED`).
 * 2. `role === 'admin'` atau `tier === 'pro'` (aktif):
 *    - Bebas batas kuota harian 3x/fitur/hari.
 *    - Boleh memakai header `x-byok-gemini-key` jika dikirim, atau fallback ke `GEMINI_API_KEY` server.
 * 3. `tier === 'free'`:
 *    - WAJIB membawa header `x-byok-gemini-key` (DILARANG memakai `GEMINI_API_KEY` server).
 *      Jika header kosong -> HTTP 403 (`BYOK_REQUIRED`) memicu Modal BYOK.
 *    - Memanggil RPC atomik `consume_daily_feature_quota(user.id, featureKey, 3)` (WIB).
 *      Jika kuota harian fitur habis (0/3) -> HTTP 429 (`DAILY_FEATURE_QUOTA_EXCEEDED`).
 *    - Kunci BYOK hanya hidup di memori selama request; DILARANG dicatat ke console/database.
 */
export async function resolveAiAccess(
  params: ResolveAiAccessParams,
  overrides: ResolveAiAccessDeps = {},
): Promise<AiAccessResult> {
  const { featureKey, request } = params;
  const dailyLimit = Math.max(1, params.dailyLimit ?? FREE_DAILY_FEATURE_LIMIT);
  const deps: Required<ResolveAiAccessDeps> = {
    ...createDefaultDeps(),
    ...overrides,
  };

  // 1. Wajib Login (hilangkan akses tamu sepenuhnya)
  const user = await deps.getAuthenticatedUser(request);
  if (!user) {
    return {
      ok: false,
      status: 401,
      code: "AUTH_REQUIRED",
      action: "LOGIN",
      featureKey,
      error:
        "Masuk ke akun Appoteker terlebih dahulu untuk menggunakan fitur ini.",
      quota: null,
    };
  }

  const fullNameMeta =
    typeof user.user_metadata?.full_name === "string"
      ? user.user_metadata.full_name
      : typeof user.user_metadata?.name === "string"
        ? user.user_metadata.name
        : null;

  const profile = await deps.getUserProfile(user.id, fullNameMeta);
  const byokKey = extractByokKeyFromHeaders(request.headers);

  if (byokKey !== null && !isSyntacticallyValidGeminiKey(byokKey)) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_BYOK_KEY",
      action: "OPEN_BYOK_MODAL",
      featureKey,
      error:
        "Format kunci API Gemini tidak valid. Pastikan Anda menyalin seluruh kunci tanpa spasi tambahan.",
      quota: null,
    };
  }

  const nowMs = deps.now();
  const isAdmin = profile.role === "admin";
  const isPro = isProTierActive(profile, nowMs);

  // 2. Admin / Pro: bebas batas 3x/hari; boleh BYOK atau fallback server GEMINI_API_KEY
  if (isAdmin || isPro) {
    if (byokKey !== null) {
      return {
        ok: true,
        source: "byok",
        apiKey: byokKey,
        userId: user.id,
        role: profile.role,
        tier: isAdmin ? "admin" : "pro",
        featureKey,
        quota: null,
      };
    }

    const serverKey = deps.getServerGeminiApiKey();
    if (!serverKey) {
      return {
        ok: false,
        status: 503,
        code: "SERVER_AI_UNAVAILABLE",
        action: "OPEN_BYOK_MODAL",
        featureKey,
        error:
          "Layanan AI server sementara belum tersedia. Anda tetap dapat melanjutkan dengan mengatur Gemini API Key pribadi (BYOK).",
        quota: null,
      };
    }

    return {
      ok: true,
      source: isAdmin ? "admin_server" : "pro_server",
      apiKey: serverKey,
      userId: user.id,
      role: profile.role,
      tier: isAdmin ? "admin" : "pro",
      featureKey,
      quota: null,
    };
  }

  // 3. Akun Free: WAJIB BYOK (DILARANG memakai GEMINI_API_KEY server)
  if (byokKey === null) {
    return {
      ok: false,
      status: 403,
      code: "BYOK_REQUIRED",
      action: "OPEN_BYOK_MODAL",
      featureKey,
      error:
        "Akun Free memerlukan Gemini API Key pribadi (BYOK) untuk menjalankan fitur AI. Atur kunci gratis dari Google AI Studio di browser perangkat ini.",
      quota: null,
    };
  }

  if (params.skipQuotaConsumption) {
    return {
      ok: true,
      source: "byok",
      apiKey: byokKey,
      userId: user.id,
      role: profile.role,
      tier: "free",
      featureKey,
      quota: null,
    };
  }

  // 4. Akun Free dengan BYOK: cek & potong kuota harian atomik (3x/fitur/hari, reset 00:00 WIB)
  const consumption = await deps.consumeDailyFeatureQuota(
    user.id,
    featureKey,
    dailyLimit,
  );

  const quotaSnapshot: DailyFeatureQuotaSnapshot = {
    featureKey,
    used: consumption.used,
    remaining: consumption.remaining,
    limit: consumption.limit,
    resetAt: QUOTA_RESET_AT_LABEL,
    resetDate: consumption.resetDate,
  };

  if (!consumption.allowed) {
    return {
      ok: false,
      status: 429,
      code: "DAILY_FEATURE_QUOTA_EXCEEDED",
      action: "QUOTA_EXCEEDED",
      featureKey,
      limit: consumption.limit,
      resetAt: QUOTA_RESET_AT_LABEL,
      resetDate: consumption.resetDate,
      error: `Kuota harian ${consumption.limit}/${consumption.limit} untuk fitur ini hari ini telah terpakai dan akan direset pukul ${QUOTA_RESET_AT_LABEL}.`,
      quota: quotaSnapshot,
    };
  }

  return {
    ok: true,
    source: "byok",
    apiKey: byokKey,
    userId: user.id,
    role: profile.role,
    tier: "free",
    featureKey,
    quota: quotaSnapshot,
  };
}

export function createAiAccessErrorResponse(
  denied: AiAccessDeniedResult,
  extraHeaders?: Record<string, string>,
): NextResponse {
  return NextResponse.json(
    {
      code: denied.code,
      action: denied.action,
      featureKey: denied.featureKey,
      error: denied.error,
      ...(denied.limit !== undefined ? { limit: denied.limit } : {}),
      ...(denied.resetAt !== undefined ? { resetAt: denied.resetAt } : {}),
      ...(denied.resetDate !== undefined
        ? { resetDate: denied.resetDate }
        : {}),
      quota: denied.quota,
    },
    {
      status: denied.status,
      headers: {
        ...extraHeaders,
        "Cache-Control": "no-store",
      },
    },
  );
}
