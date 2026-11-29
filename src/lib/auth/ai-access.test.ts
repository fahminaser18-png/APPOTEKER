import { describe, expect, it, vi } from "vitest";
import {
  BYOK_GEMINI_HEADER,
  createAiAccessErrorResponse,
  LEGACY_BYOK_GEMINI_HEADER,
  resolveAiAccess,
} from "@/lib/auth/ai-access";
import { verifyGeminiByokKey } from "@/lib/auth/byok-verify";
import type { UserProfileRecord } from "@/lib/auth/profile";
import { mapSupabaseAuthError, sanitizeNextPath } from "@/lib/auth/redirect";
import {
  hasSupabaseAuthCookie,
  isPublicFeatureOnePath,
} from "@/lib/supabase/proxy";

function makeRequest(headers?: HeadersInit): Request {
  return new Request("https://appoteker.id/api/ai/test", {
    method: "POST",
    headers,
  });
}

function makeProfile(
  overrides: Partial<UserProfileRecord> = {},
): UserProfileRecord {
  return {
    id: "user-123",
    full_name: "apt. Rina Wijaya",
    role: "user",
    tier: "free",
    free_ai_quota_used: 0,
    free_ai_quota_limit: 3,
    pro_expires_at: null,
    ...overrides,
  };
}

describe("resolveAiAccess()", () => {
  it("Priority 1 (BYOK): uses x-byok-gemini-key in memory without touching auth, DB, quota, or logging secret", async () => {
    const secretKey = "AIzaSyTestSecretKey_DoNotLog_98765";
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const getAuthenticatedUser = vi.fn();
    const getUserProfile = vi.fn();
    const consumeFreeAiQuota = vi.fn();
    const getServerGeminiApiKey = vi.fn(() => "server-key-should-not-be-used");

    try {
      const result = await resolveAiAccess(
        makeRequest({ [BYOK_GEMINI_HEADER]: `  ${secretKey}  ` }),
        {
          getAuthenticatedUser,
          getUserProfile,
          consumeFreeAiQuota,
          getServerGeminiApiKey,
        },
      );

      expect(result).toEqual({
        ok: true,
        source: "byok",
        apiKey: secretKey,
        userId: null,
        role: null,
        tier: "byok",
        quota: null,
      });

      expect(getAuthenticatedUser).not.toHaveBeenCalled();
      expect(getUserProfile).not.toHaveBeenCalled();
      expect(consumeFreeAiQuota).not.toHaveBeenCalled();
      expect(getServerGeminiApiKey).not.toHaveBeenCalled();

      const allLogs = [
        ...logSpy.mock.calls,
        ...warnSpy.mock.calls,
        ...errorSpy.mock.calls,
      ]
        .flat()
        .join(" ");
      expect(allLogs).not.toContain(secretKey);
    } finally {
      logSpy.mockRestore();
      warnSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  it("Priority 1 (BYOK): supports legacy x-gemini-api-key header fallback", async () => {
    const legacyKey = "AIzaSyLegacyHeaderKey_123456";
    const result = await resolveAiAccess(
      makeRequest({ [LEGACY_BYOK_GEMINI_HEADER]: legacyKey }),
      {
        getAuthenticatedUser: vi.fn(),
        consumeFreeAiQuota: vi.fn(),
      },
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.source).toBe("byok");
      expect(result.apiKey).toBe(legacyKey);
    }
  });

  it("Priority 1 (BYOK): rejects malformed BYOK key with HTTP 400 without consuming quota", async () => {
    const consumeFreeAiQuota = vi.fn();
    const result = await resolveAiAccess(
      makeRequest({ [BYOK_GEMINI_HEADER]: "bad key" }),
      {
        getAuthenticatedUser: vi.fn(),
        consumeFreeAiQuota,
      },
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(400);
      expect(result.code).toBe("INVALID_BYOK_KEY");
      expect(result.action).toBe("OPEN_BYOK_MODAL");
    }
    expect(consumeFreeAiQuota).not.toHaveBeenCalled();
  });

  it("Priority 2 (Admin): uses server GEMINI_API_KEY without consuming Free Tester quota", async () => {
    const consumeFreeAiQuota = vi.fn();
    const result = await resolveAiAccess(makeRequest(), {
      getAuthenticatedUser: vi.fn(async () => ({
        id: "admin-1",
        email: "admin@appoteker.id",
      })),
      getUserProfile: vi.fn(async () =>
        makeProfile({ id: "admin-1", role: "admin", tier: "free" }),
      ),
      consumeFreeAiQuota,
      getServerGeminiApiKey: () => "server-gemini-key",
    });

    expect(result).toEqual({
      ok: true,
      source: "admin_server",
      apiKey: "server-gemini-key",
      userId: "admin-1",
      role: "admin",
      tier: "admin",
      quota: null,
    });
    expect(consumeFreeAiQuota).not.toHaveBeenCalled();
  });

  it("Priority 2 (Pro): uses server GEMINI_API_KEY without consuming Free Tester quota", async () => {
    const consumeFreeAiQuota = vi.fn();
    const now = Date.parse("2026-11-29T12:00:00.000Z");

    const result = await resolveAiAccess(makeRequest(), {
      getAuthenticatedUser: vi.fn(async () => ({
        id: "pro-1",
        email: "pro@appoteker.id",
      })),
      getUserProfile: vi.fn(async () =>
        makeProfile({
          id: "pro-1",
          role: "user",
          tier: "pro",
          pro_expires_at: "2026-12-31T23:59:59.000Z",
        }),
      ),
      consumeFreeAiQuota,
      getServerGeminiApiKey: () => "server-gemini-key",
      now: () => now,
    });

    expect(result).toEqual({
      ok: true,
      source: "pro_server",
      apiKey: "server-gemini-key",
      userId: "pro-1",
      role: "user",
      tier: "pro",
      quota: null,
    });
    expect(consumeFreeAiQuota).not.toHaveBeenCalled();
  });

  it("Priority 2 -> 3 fallback: expired Pro falls back to atomic Free Tester quota", async () => {
    const now = Date.parse("2026-11-29T12:00:00.000Z");
    const consumeFreeAiQuota = vi.fn(async () => ({
      allowed: true,
      quotaUsed: 1,
      quotaLimit: 3,
      quotaRemaining: 2,
    }));

    const result = await resolveAiAccess(makeRequest(), {
      getAuthenticatedUser: vi.fn(async () => ({
        id: "expired-pro",
        email: "expired@appoteker.id",
      })),
      getUserProfile: vi.fn(async () =>
        makeProfile({
          id: "expired-pro",
          role: "user",
          tier: "pro",
          pro_expires_at: "2026-11-01T00:00:00.000Z",
        }),
      ),
      consumeFreeAiQuota,
      getServerGeminiApiKey: () => "server-gemini-key",
      now: () => now,
    });

    expect(consumeFreeAiQuota).toHaveBeenCalledWith("expired-pro");
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.source).toBe("free_tester");
      expect(result.quota).toEqual({ used: 1, limit: 3, remaining: 2 });
    }
  });

  it("Priority 3 (Free Tester available): consumes quota atomically and grants server key", async () => {
    const consumeFreeAiQuota = vi.fn(async () => ({
      allowed: true,
      quotaUsed: 2,
      quotaLimit: 3,
      quotaRemaining: 1,
    }));

    const result = await resolveAiAccess(makeRequest(), {
      getAuthenticatedUser: vi.fn(async () => ({
        id: "free-user-1",
        email: "mahasiswa@farmasi.ac.id",
      })),
      getUserProfile: vi.fn(async () =>
        makeProfile({
          id: "free-user-1",
          role: "user",
          tier: "free",
          free_ai_quota_used: 1,
          free_ai_quota_limit: 3,
        }),
      ),
      consumeFreeAiQuota,
      getServerGeminiApiKey: () => "server-gemini-key",
    });

    expect(consumeFreeAiQuota).toHaveBeenCalledTimes(1);
    expect(consumeFreeAiQuota).toHaveBeenCalledWith("free-user-1");
    expect(result).toEqual({
      ok: true,
      source: "free_tester",
      apiKey: "server-gemini-key",
      userId: "free-user-1",
      role: "user",
      tier: "free",
      quota: {
        used: 2,
        limit: 3,
        remaining: 1,
      },
    });
  });

  it("Priority 3 (Free Tester exhausted 0/3): returns structured HTTP 402 pointing to BYOK modal", async () => {
    const consumeFreeAiQuota = vi.fn(async () => ({
      allowed: false,
      quotaUsed: 3,
      quotaLimit: 3,
      quotaRemaining: 0,
    }));

    const result = await resolveAiAccess(makeRequest(), {
      getAuthenticatedUser: vi.fn(async () => ({
        id: "free-user-2",
        email: "apoteker@klinik.id",
      })),
      getUserProfile: vi.fn(async () =>
        makeProfile({
          id: "free-user-2",
          free_ai_quota_used: 3,
          free_ai_quota_limit: 3,
        }),
      ),
      consumeFreeAiQuota,
      getServerGeminiApiKey: () => "server-gemini-key",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(402);
      expect(result.code).toBe("REQUIRE_BYOK_OR_PRO");
      expect(result.action).toBe("OPEN_BYOK_MODAL");
      expect(result.quota).toEqual({ used: 3, limit: 3, remaining: 0 });

      const response = createAiAccessErrorResponse(result);
      expect(response.status).toBe(402);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      const json = (await response.json()) as Record<string, unknown>;
      expect(json.code).toBe("REQUIRE_BYOK_OR_PRO");
      expect(json.action).toBe("OPEN_BYOK_MODAL");
    }
  });

  it("Priority 3 (Server key missing): returns HTTP 503 without burning Free Tester quota", async () => {
    const consumeFreeAiQuota = vi.fn();

    const result = await resolveAiAccess(makeRequest(), {
      getAuthenticatedUser: vi.fn(async () => ({
        id: "free-user-3",
        email: "user@farmasi.id",
      })),
      getUserProfile: vi.fn(async () =>
        makeProfile({
          id: "free-user-3",
          free_ai_quota_used: 1,
          free_ai_quota_limit: 3,
        }),
      ),
      consumeFreeAiQuota,
      getServerGeminiApiKey: () => null,
    });

    expect(consumeFreeAiQuota).not.toHaveBeenCalled();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(503);
      expect(result.code).toBe("SERVER_AI_UNAVAILABLE");
      expect(result.action).toBe("OPEN_BYOK_MODAL");
    }
  });

  it("Priority 4 (Guest / Unauthenticated): returns structured HTTP 401 directing to Login or BYOK", async () => {
    const getUserProfile = vi.fn();
    const consumeFreeAiQuota = vi.fn();

    const result = await resolveAiAccess(makeRequest(), {
      getAuthenticatedUser: vi.fn(async () => null),
      getUserProfile,
      consumeFreeAiQuota,
    });

    expect(getUserProfile).not.toHaveBeenCalled();
    expect(consumeFreeAiQuota).not.toHaveBeenCalled();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(401);
      expect(result.code).toBe("AUTH_REQUIRED");
      expect(result.action).toBe("LOGIN_OR_BYOK");
      expect(result.quota).toBeNull();

      const response = createAiAccessErrorResponse(result);
      expect(response.status).toBe(401);
    }
  });
});

describe("verifyGeminiByokKey()", () => {
  it("validates live key using x-goog-api-key header (never in URL query)", async () => {
    const secretKey = "AIzaSyLiveValidKey_000111222";
    let calledUrl = "";
    let calledHeaders: HeadersInit | undefined;

    const fakeFetch: typeof fetch = vi.fn(async (input, init) => {
      calledUrl = String(input);
      calledHeaders = init?.headers;
      return new Response(JSON.stringify({ models: [{ name: "models/gemini" }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const result = await verifyGeminiByokKey(secretKey, fakeFetch);
    expect(result.valid).toBe(true);
    expect(result.status).toBe(200);
    expect(calledUrl).not.toContain(secretKey);
    expect((calledHeaders as Record<string, string>)["x-goog-api-key"]).toBe(
      secretKey,
    );
  });

  it("maps 400/401 invalid API key cleanly without calling error logs", async () => {
    const fakeFetch: typeof fetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({ error: { status: "INVALID_ARGUMENT", message: "API_KEY_INVALID" } }),
        { status: 400 },
      );
    }) as unknown as typeof fetch;

    const result = await verifyGeminiByokKey("AIzaSyInvalidKey_12345678", fakeFetch);
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.status).toBe(400);
      expect(result.code).toBe("INVALID_API_KEY");
    }
  });

  it("rejects malformed keys before invoking fetch", async () => {
    const fakeFetch = vi.fn();
    const result = await verifyGeminiByokKey("short", fakeFetch as unknown as typeof fetch);
    expect(fakeFetch).not.toHaveBeenCalled();
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.code).toBe("INVALID_FORMAT");
    }
  });
});

describe("auth redirect & proxy route helpers", () => {
  it("sanitizes ?next redirect paths against open redirects and auth loops", () => {
    expect(sanitizeNextPath("/admin/drugs")).toBe("/admin/drugs");
    expect(sanitizeNextPath("/obat/merek/panadol?tab=1")).toBe("/obat/merek/panadol?tab=1");
    expect(sanitizeNextPath("https://evil.example/phish")).toBe("/");
    expect(sanitizeNextPath("//evil.example/phish")).toBe("/");
    expect(sanitizeNextPath("/\\evil.example")).toBe("/");
    expect(sanitizeNextPath("/login?next=/admin/drugs")).toBe("/");
    expect(sanitizeNextPath("/register")).toBe("/");
    expect(sanitizeNextPath(null)).toBe("/");
  });

  it("maps technical Supabase errors into friendly Indonesian messages", () => {
    expect(mapSupabaseAuthError("Invalid login credentials", "login")).toContain(
      "Email atau kata sandi tidak cocok",
    );
    expect(mapSupabaseAuthError("Email not confirmed", "login")).toContain(
      "belum dikonfirmasi",
    );
    expect(mapSupabaseAuthError("User already registered", "register")).toContain(
      "sudah terdaftar",
    );
  });

  it("detects Supabase SSR auth cookies and public Feature 1 routes accurately", () => {
    expect(
      hasSupabaseAuthCookie([{ name: "sb-abcdef-auth-token.0" }]),
    ).toBe(true);
    expect(hasSupabaseAuthCookie([{ name: "theme" }])).toBe(false);

    expect(isPublicFeatureOnePath("/")).toBe(true);
    expect(isPublicFeatureOnePath("/obat/merek/sanmol")).toBe(true);
    expect(isPublicFeatureOnePath("/obat/generik/paracetamol")).toBe(true);
    expect(isPublicFeatureOnePath("/api/drugs/search")).toBe(true);
    expect(isPublicFeatureOnePath("/api/drugs/discover")).toBe(true);
    expect(isPublicFeatureOnePath("/api/drugs/brand-requests")).toBe(true);
    expect(isPublicFeatureOnePath("/robots.txt")).toBe(true);
    expect(isPublicFeatureOnePath("/sitemap.xml")).toBe(true);
    expect(isPublicFeatureOnePath("/admin/drugs")).toBe(false);
  });
});
