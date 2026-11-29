import { NextResponse } from "next/server";
import { resolveGeminiApiKey } from "@/lib/services/drug-lazy-cache";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getAuthenticatedUser } from "@/lib/supabase/server";
import {
  DEFAULT_FREE_AI_QUOTA_LIMIT,
  isProTierActive,
  loadOrEnsureUserProfile,
  type UserProfileRecord,
  type UserRole,
} from "./profile";

export const BYOK_GEMINI_HEADER = "x-byok-gemini-key";
export const LEGACY_BYOK_GEMINI_HEADER = "x-gemini-api-key";

const MIN_GEMINI_KEY_LENGTH = 10;
const MAX_GEMINI_KEY_LENGTH = 256;

export interface AiQuotaSnapshot {
  used: number;
  limit: number;
  remaining: number;
}

export type AiAccessSource =
  | "byok"
  | "admin_server"
  | "pro_server"
  | "free_tester";

export interface AiAccessGrantedResult {
  ok: true;
  source: AiAccessSource;
  /** Disimpan hanya di memori untuk request ini — DILARANG dicatat ke log atau database. */
  apiKey: string;
  userId: string | null;
  role: UserRole | null;
  tier: "byok" | "admin" | "pro" | "free";
  quota: AiQuotaSnapshot | null;
}

export type AiAccessErrorCode =
  | "AUTH_REQUIRED"
  | "REQUIRE_BYOK_OR_PRO"
  | "INVALID_BYOK_KEY"
  | "SERVER_AI_UNAVAILABLE";

export type AiAccessRecommendedAction =
  | "LOGIN_OR_BYOK"
  | "OPEN_BYOK_MODAL";

export interface AiAccessDeniedResult {
  ok: false;
  status: 400 | 401 | 402 | 503;
  code: AiAccessErrorCode;
  action: AiAccessRecommendedAction;
  error: string;
  quota: AiQuotaSnapshot | null;
}

export type AiAccessResult = AiAccessGrantedResult | AiAccessDeniedResult;

export interface FreeQuotaConsumptionResult {
  allowed: boolean;
  quotaUsed: number;
  quotaLimit: number;
  quotaRemaining: number;
}

export interface ResolveAiAccessDeps {
  getAuthenticatedUser?: (
    request: Request,
  ) => Promise<{ id: string; email?: string | null; user_metadata?: Record<string, unknown> } | null>;
  getUserProfile?: (
    userId: string,
    fullNameFallback?: string | null,
  ) => Promise<UserProfileRecord>;
  consumeFreeAiQuota?: (userId: string) => Promise<FreeQuotaConsumptionResult>;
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
  // Tolak spasi, baris baru, atau karakter kontrol agar tidak menyebabkan header injection/kesalahan salin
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

async function defaultConsumeFreeAiQuota(
  userId: string,
): Promise<FreeQuotaConsumptionResult> {
  const supabaseAdmin = createSupabaseAdminClient();
  const { data, error } = await supabaseAdmin.rpc("consume_free_ai_quota", {
    p_user_id: userId,
  });

  if (error) {
    throw new Error(`Gagal memproses kuota Free Tester secara atomik: ${error.message}`);
  }

  const row = Array.isArray(data) ? data[0] : data;
  if (!row || typeof row !== "object") {
    return {
      allowed: false,
      quotaUsed: DEFAULT_FREE_AI_QUOTA_LIMIT,
      quotaLimit: DEFAULT_FREE_AI_QUOTA_LIMIT,
      quotaRemaining: 0,
    };
  }

  const record = row as Record<string, unknown>;
  const allowed = Boolean(record.allowed);
  const quotaLimit =
    typeof record.quota_limit === "number" && record.quota_limit >= 0
      ? Math.floor(record.quota_limit)
      : DEFAULT_FREE_AI_QUOTA_LIMIT;
  const quotaUsed =
    typeof record.quota_used === "number" && record.quota_used >= 0
      ? Math.floor(record.quota_used)
      : 0;
  const quotaRemaining =
    typeof record.quota_remaining === "number" && record.quota_remaining >= 0
      ? Math.floor(record.quota_remaining)
      : Math.max(0, quotaLimit - quotaUsed);

  return {
    allowed,
    quotaUsed,
    quotaLimit,
    quotaRemaining,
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
    consumeFreeAiQuota: defaultConsumeFreeAiQuota,
    getServerGeminiApiKey: () => resolveGeminiApiKey(),
    now: () => Date.now(),
  };
}

/**
 * Mesin Gatekeeper Akses AI & BYOK untuk seluruh endpoint AI Appoteker.
 *
 * Urutan prioritas mutlak:
 * 1. BYOK (`x-byok-gemini-key`): dipakai langsung di memori tanpa memotong kuota Free Tester
 *    dan TIDAK PERNAH disimpan atau dicatat ke database maupun console.
 * 2. Admin / Pro: memakai `process.env.GEMINI_API_KEY` tanpa memotong kuota tester.
 * 3. Free Tester terdaftar: memanggil RPC atomik `consume_free_ai_quota`; bila habis (0/3),
 *    mengembalikan HTTP 402 terstruktur menuju Modal BYOK.
 * 4. Tamu / belum login: mengembalikan HTTP 401 terstruktur (Masuk 3x Free Tester atau BYOK).
 */
export async function resolveAiAccess(
  request: Request,
  overrides: ResolveAiAccessDeps = {},
): Promise<AiAccessResult> {
  const deps: Required<ResolveAiAccessDeps> = {
    ...createDefaultDeps(),
    ...overrides,
  };

  // Prioritas 1: BYOK (langsung di memori, zero DB write, zero quota burn, zero secret log)
  const byokKey = extractByokKeyFromHeaders(request.headers);
  if (byokKey !== null) {
    if (!isSyntacticallyValidGeminiKey(byokKey)) {
      return {
        ok: false,
        status: 400,
        code: "INVALID_BYOK_KEY",
        action: "OPEN_BYOK_MODAL",
        error:
          "Format kunci API Gemini tidak valid. Pastikan Anda menyalin kunci lengkap tanpa spasi tambahan.",
        quota: null,
      };
    }

    return {
      ok: true,
      source: "byok",
      apiKey: byokKey,
      userId: null,
      role: null,
      tier: "byok",
      quota: null,
    };
  }

  // Periksa sesi pengguna terautentikasi
  const user = await deps.getAuthenticatedUser(request);

  // Prioritas 4: Tamu / Belum Login
  if (!user) {
    return {
      ok: false,
      status: 401,
      code: "AUTH_REQUIRED",
      action: "LOGIN_OR_BYOK",
      error:
        "Masuk ke akun Appoteker untuk klaim 3x kuota percobaan AI gratis, atau masukkan Gemini API Key pribadi (BYOK).",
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
  const nowMs = deps.now();

  // Prioritas 2: Admin atau Pro aktif
  const isAdmin = profile.role === "admin";
  const isPro = isProTierActive(profile, nowMs);

  if (isAdmin || isPro) {
    const serverKey = deps.getServerGeminiApiKey();
    if (!serverKey) {
      return {
        ok: false,
        status: 503,
        code: "SERVER_AI_UNAVAILABLE",
        action: "OPEN_BYOK_MODAL",
        error:
          "Layanan AI server sementara belum tersedia. Anda tetap dapat melanjutkan menggunakan Gemini API Key pribadi (BYOK).",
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
      quota: null,
    };
  }

  // Prioritas 3: Free Tester terdaftar — cek kunci server sebelum memotong kuota
  const serverKey = deps.getServerGeminiApiKey();
  if (!serverKey) {
    return {
      ok: false,
      status: 503,
      code: "SERVER_AI_UNAVAILABLE",
      action: "OPEN_BYOK_MODAL",
      error:
        "Layanan AI server sementara belum tersedia. Anda tetap dapat melanjutkan menggunakan Gemini API Key pribadi (BYOK).",
      quota: {
        used: profile.free_ai_quota_used,
        limit: profile.free_ai_quota_limit,
        remaining: Math.max(
          0,
          profile.free_ai_quota_limit - profile.free_ai_quota_used,
        ),
      },
    };
  }

  const consumption = await deps.consumeFreeAiQuota(user.id);
  const quotaSnapshot: AiQuotaSnapshot = {
    used: consumption.quotaUsed,
    limit: consumption.quotaLimit,
    remaining: consumption.quotaRemaining,
  };

  if (!consumption.allowed) {
    return {
      ok: false,
      status: 402,
      code: "REQUIRE_BYOK_OR_PRO",
      action: "OPEN_BYOK_MODAL",
      error:
        "Kuota gratis 3x percobaan fitur AI Anda sudah habis. Atur Gemini API Key pribadi (BYOK) untuk melanjutkan tanpa batas.",
      quota: quotaSnapshot,
    };
  }

  return {
    ok: true,
    source: "free_tester",
    apiKey: serverKey,
    userId: user.id,
    role: profile.role,
    tier: "free",
    quota: quotaSnapshot,
  };
}

export function createAiAccessErrorResponse(
  denied: AiAccessDeniedResult,
): NextResponse {
  return NextResponse.json(
    {
      code: denied.code,
      action: denied.action,
      error: denied.error,
      quota: denied.quota,
    },
    {
      status: denied.status,
      headers: {
        "Cache-Control": "no-store",
      },
    },
  );
}
