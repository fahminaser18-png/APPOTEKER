import { beforeEach, describe, expect, it, vi } from "vitest";
import { AiAccessDeniedError } from "@/lib/auth/ai-access";
import {
  ExternalApiRateLimitError,
  type ActiveIngredientRecord,
} from "@/lib/services/drug-lazy-cache";

const mockGetAuthenticatedUser = vi.fn();
const mockResolveAiAccess = vi.fn();
const mockLoadDailyFeatureUsageSummary = vi.fn();
const mockCreateSupabaseAdminClient = vi.fn();
const mockCreateDefaultDrugLazyCacheDeps = vi.fn();
const mockDiscoverGenericDrug = vi.fn();
const mockDiscoverBrandDrug = vi.fn();
const mockAfter = vi.fn();
const mockRateLimiterCheck = vi.fn();

vi.mock("next/server", async () => {
  const actual = await vi.importActual<typeof import("next/server")>("next/server");
  return {
    ...actual,
    after: (...args: unknown[]) => mockAfter(...args),
  };
});

vi.mock("@/lib/supabase/server", () => ({
  getAuthenticatedUser: (...args: unknown[]) => mockGetAuthenticatedUser(...args),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: (...args: unknown[]) =>
    mockCreateSupabaseAdminClient(...args),
}));

vi.mock("@/lib/auth/ai-access", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth/ai-access")>(
    "@/lib/auth/ai-access",
  );
  return {
    ...actual,
    resolveAiAccess: (...args: unknown[]) => mockResolveAiAccess(...args),
  };
});

vi.mock("@/lib/auth/profile", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth/profile")>(
    "@/lib/auth/profile",
  );
  return {
    ...actual,
    loadDailyFeatureUsageSummary: (...args: unknown[]) =>
      mockLoadDailyFeatureUsageSummary(...args),
  };
});

vi.mock("@/lib/services/rate-limit", () => ({
  extractClientIp: () => "127.0.0.1",
  drugDiscoveryRateLimiter: {
    check: (...args: unknown[]) => mockRateLimiterCheck(...args),
  },
}));

vi.mock("@/lib/services/drug-lazy-cache", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/services/drug-lazy-cache")
  >("@/lib/services/drug-lazy-cache");
  return {
    ...actual,
    createDefaultDrugLazyCacheDeps: (...args: unknown[]) =>
      mockCreateDefaultDrugLazyCacheDeps(...args),
    discoverGenericDrug: (...args: unknown[]) => mockDiscoverGenericDrug(...args),
    discoverBrandDrug: (...args: unknown[]) => mockDiscoverBrandDrug(...args),
  };
});

import { GET, POST } from "@/app/api/drugs/discover/route";

function makeCachedV1Ingredient(
  overrides: Partial<ActiveIngredientRecord> = {},
): ActiveIngredientRecord {
  return {
    id: "ing-paracetamol-v1",
    slug: "paracetamol-oral",
    base_name_norm: "paracetamol",
    route_group: "oral",
    route_label_id: "Oral",
    inn_name: "Paracetamol",
    usan_name: "Acetaminophen",
    rxcui: "161",
    atc_code: "N02BE01",
    drug_class: "Analgesik & Antipiretik",
    indications: "Demam dan nyeri.",
    adult_dosing: "500 mg tiap 4-6 jam.",
    pediatric_dosing: "10-15 mg/kg tiap 4-6 jam.",
    renal_hepatic_adjustment: "Hati-hati gangguan hati.",
    adverse_effects: { common: [], serious: [], summary: "Ringan." },
    pregnancy_profile: { source: "TGA Australia", category: "A" },
    lactation_profile: { source: "lactmed", status: "safe", safety_level: "Aman" },
    raw_openfda_interactions: null,
    source_citations: [{ source: "TGA Australia" }],
    monograph_schema_version: 1,
    needs_review: false,
    clinical_synced_at: "2026-11-20T00:00:00.000Z",
    ...overrides,
  };
}

function makePostRequest(body: unknown): Request {
  return new Request("https://appoteker.id/api/drugs/discover", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("/api/drugs/discover schema v2 auto-upgrade & safe BYOK/quota degradation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetAuthenticatedUser.mockResolvedValue({ id: "user-free-1" });
    mockRateLimiterCheck.mockReturnValue({
      allowed: true,
      limit: 10,
      remaining: 9,
      resetAtMs: Date.now() + 60_000,
      retryAfterSeconds: 0,
    });
    mockCreateSupabaseAdminClient.mockReturnValue({});
    mockCreateDefaultDrugLazyCacheDeps.mockImplementation(
      (_admin: unknown, opts?: { resolveAiApiKey?: () => Promise<string> }) => ({
        findLocalIngredient: vi.fn().mockResolvedValue(null),
        resolveAiApiKey: opts?.resolveAiApiKey,
      }),
    );
  });

  it("gracefully returns HTTP 200 with source='cache' and upgradeSkippedReason='byok_required' when upgradeIfOutdated hits BYOK_REQUIRED on an existing cached v1 row", async () => {
    const cachedV1 = makeCachedV1Ingredient();
    mockCreateDefaultDrugLazyCacheDeps.mockImplementation(
      (_admin: unknown, opts?: { resolveAiApiKey?: () => Promise<string> }) => ({
        findLocalIngredient: vi.fn().mockResolvedValue(cachedV1),
        resolveAiApiKey: opts?.resolveAiApiKey,
      }),
    );
    mockDiscoverGenericDrug.mockRejectedValue(
      new AiAccessDeniedError({
        ok: false,
        status: 403,
        code: "BYOK_REQUIRED",
        action: "OPEN_BYOK_MODAL",
        featureKey: "drug_info",
        error: "BYOK wajib untuk akun Free.",
        quota: null,
      }),
    );

    const res = await POST(
      makePostRequest({
        mode: "generic",
        q: "Paracetamol",
        route: "oral",
        upgradeIfOutdated: true,
      }),
    );

    expect(res.status).toBe(200);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json).toMatchObject({
      found: true,
      mode: "generic",
      source: "cache",
      refreshTriggered: false,
      upgradeSkippedReason: "byok_required",
      ingredient: expect.objectContaining({
        id: "ing-paracetamol-v1",
        monograph_schema_version: 1,
      }),
    });
  });

  it("gracefully returns HTTP 200 with source='cache' and upgradeSkippedReason='quota_exceeded' when upgradeIfOutdated hits DAILY_FEATURE_QUOTA_EXCEEDED on an existing cached v1 row", async () => {
    const cachedV1 = makeCachedV1Ingredient();
    mockCreateDefaultDrugLazyCacheDeps.mockImplementation(
      (_admin: unknown, opts?: { resolveAiApiKey?: () => Promise<string> }) => ({
        findLocalIngredient: vi.fn().mockResolvedValue(cachedV1),
        resolveAiApiKey: opts?.resolveAiApiKey,
      }),
    );
    mockDiscoverGenericDrug.mockRejectedValue(
      new AiAccessDeniedError({
        ok: false,
        status: 429,
        code: "DAILY_FEATURE_QUOTA_EXCEEDED",
        action: "QUOTA_EXCEEDED",
        featureKey: "drug_info",
        error: "Kuota harian 3/3 habis.",
        limit: 3,
        quota: null,
      }),
    );

    const res = await POST(
      makePostRequest({
        mode: "generic",
        q: "Paracetamol",
        upgradeIfOutdated: true,
      }),
    );

    expect(res.status).toBe(200);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json).toMatchObject({
      found: true,
      mode: "generic",
      source: "cache",
      refreshTriggered: false,
      upgradeSkippedReason: "quota_exceeded",
      ingredient: expect.objectContaining({ id: "ing-paracetamol-v1" }),
    });
  });

  it("still returns HTTP 403/429 when forceRefresh=true or on a normal cache-miss even if upgradeIfOutdated=true", async () => {
    const cachedV1 = makeCachedV1Ingredient();
    mockCreateDefaultDrugLazyCacheDeps.mockImplementation(
      (_admin: unknown, opts?: { resolveAiApiKey?: () => Promise<string> }) => ({
        findLocalIngredient: vi.fn().mockResolvedValue(cachedV1),
        resolveAiApiKey: opts?.resolveAiApiKey,
      }),
    );
    mockDiscoverGenericDrug.mockRejectedValue(
      new AiAccessDeniedError({
        ok: false,
        status: 403,
        code: "BYOK_REQUIRED",
        action: "OPEN_BYOK_MODAL",
        featureKey: "drug_info",
        error: "BYOK wajib.",
        quota: null,
      }),
    );

    const forceRes = await POST(
      makePostRequest({
        mode: "generic",
        q: "Paracetamol",
        upgradeIfOutdated: true,
        forceRefresh: true,
      }),
    );
    expect(forceRes.status).toBe(403);

    // Cache-miss (no existing synced row) with upgradeIfOutdated: true -> still 403
    mockCreateDefaultDrugLazyCacheDeps.mockImplementation(
      (_admin: unknown, opts?: { resolveAiApiKey?: () => Promise<string> }) => ({
        findLocalIngredient: vi.fn().mockResolvedValue(null),
        resolveAiApiKey: opts?.resolveAiApiKey,
      }),
    );
    const missRes = await POST(
      makePostRequest({
        mode: "generic",
        q: "Tirzepatide",
        upgradeIfOutdated: true,
      }),
    );
    expect(missRes.status).toBe(403);
  });

  it("forwards upgradeIfOutdated and forceRefresh boolean query params on GET", async () => {
    mockDiscoverGenericDrug.mockResolvedValue({
      found: true,
      mode: "generic",
      source: "upgraded",
      refreshTriggered: false,
      ingredient: makeCachedV1Ingredient({ monograph_schema_version: 2 }),
    });

    const res = await GET(
      new Request(
        "https://appoteker.id/api/drugs/discover?mode=generic&q=Paracetamol&route=oral&upgradeIfOutdated=true&forceRefresh=false",
      ),
    );

    expect(res.status).toBe(200);
    expect(mockDiscoverGenericDrug).toHaveBeenCalledWith(
      "Paracetamol",
      expect.anything(),
      expect.objectContaining({
        routeGroup: "oral",
        upgradeIfOutdated: true,
        forceRefresh: false,
      }),
    );
  });

  it("uses onCachedRowMatched directly without extra DB lookup when discoverGenericDrug matches a cached row before throwing AiAccessDeniedError", async () => {
    const cachedV1 = makeCachedV1Ingredient({ id: "ing-matched-via-hook" });
    const findLocalIngredientMock = vi.fn().mockResolvedValue(null);
    mockCreateDefaultDrugLazyCacheDeps.mockImplementation(
      (_admin: unknown, opts?: { resolveAiApiKey?: () => Promise<string> }) => ({
        findLocalIngredient: findLocalIngredientMock,
        resolveAiApiKey: opts?.resolveAiApiKey,
      }),
    );
    mockDiscoverGenericDrug.mockImplementation(
      async (
        _q: string,
        _deps: unknown,
        options?: { onCachedRowMatched?: (row: ActiveIngredientRecord) => void },
      ) => {
        options?.onCachedRowMatched?.(cachedV1);
        throw new AiAccessDeniedError({
          ok: false,
          status: 403,
          code: "BYOK_REQUIRED",
          action: "OPEN_BYOK_MODAL",
          featureKey: "drug_info",
          error: "BYOK wajib.",
          quota: null,
        });
      },
    );

    const res = await POST(
      makePostRequest({
        mode: "generic",
        q: "Acetaminophen",
        upgradeIfOutdated: true,
      }),
    );

    expect(res.status).toBe(200);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json).toMatchObject({
      found: true,
      source: "cache",
      upgradeSkippedReason: "byok_required",
      ingredient: expect.objectContaining({ id: "ing-matched-via-hook" }),
    });
    expect(findLocalIngredientMock).not.toHaveBeenCalled();
  });

  it("wires read-only preflightAiAccess to reject BYOK_REQUIRED and exhausted Free daily quota without consuming quota", async () => {
    const cachedV1 = makeCachedV1Ingredient({ id: "ing-preflight-quota" });
    mockCreateDefaultDrugLazyCacheDeps.mockImplementation(
      (
        _admin: unknown,
        opts?: {
          resolveAiApiKey?: () => Promise<string>;
          preflightAiAccess?: () => Promise<void>;
        },
      ) => ({
        findLocalIngredient: vi.fn().mockResolvedValue(cachedV1),
        resolveAiApiKey: opts?.resolveAiApiKey,
        preflightAiAccess: opts?.preflightAiAccess,
      }),
    );

    mockDiscoverGenericDrug.mockImplementation(
      async (
        _q: string,
        deps: { preflightAiAccess?: () => Promise<void> },
        options?: { onCachedRowMatched?: (row: ActiveIngredientRecord) => void },
      ) => {
        options?.onCachedRowMatched?.(cachedV1);
        expect(deps.preflightAiAccess).toBeTypeOf("function");
        await deps.preflightAiAccess?.();
        return {
          found: true,
          mode: "generic",
          source: "upgraded",
          refreshTriggered: false,
          ingredient: cachedV1,
        };
      },
    );

    // Case A: Free user missing BYOK -> resolveAiAccess called with skipQuotaConsumption: true -> HTTP 200 byok_required
    mockResolveAiAccess.mockResolvedValueOnce({
      ok: false,
      status: 403,
      code: "BYOK_REQUIRED",
      action: "OPEN_BYOK_MODAL",
      featureKey: "drug_info",
      error: "BYOK wajib.",
      quota: null,
    });

    const byokRes = await POST(
      makePostRequest({
        mode: "generic",
        q: "Paracetamol",
        upgradeIfOutdated: true,
      }),
    );
    expect(byokRes.status).toBe(200);
    expect(await byokRes.json()).toMatchObject({
      found: true,
      source: "cache",
      upgradeSkippedReason: "byok_required",
    });
    expect(mockResolveAiAccess).toHaveBeenCalledWith(
      expect.objectContaining({
        featureKey: "drug_info",
        skipQuotaConsumption: true,
      }),
    );

    // Case B: Free user with BYOK but 0/3 remaining daily quota -> read-only summary triggers quota_exceeded -> HTTP 200
    mockResolveAiAccess.mockResolvedValueOnce({
      ok: true,
      source: "byok",
      apiKey: "AIzaSy-test-user-byok-key-12345",
      userId: "user-free-1",
      role: "user",
      tier: "free",
      featureKey: "drug_info",
      quota: null,
    });
    mockLoadDailyFeatureUsageSummary.mockResolvedValueOnce({
      drug_info: {
        featureKey: "drug_info",
        used: 3,
        remaining: 0,
        limit: 3,
        resetAt: "00:00 WIB",
        resetDate: "2026-12-25",
      },
    });

    const quotaRes = await POST(
      makePostRequest({
        mode: "generic",
        q: "Paracetamol",
        upgradeIfOutdated: true,
      }),
    );
    expect(quotaRes.status).toBe(200);
    expect(await quotaRes.json()).toMatchObject({
      found: true,
      source: "cache",
      upgradeSkippedReason: "quota_exceeded",
    });
    expect(mockLoadDailyFeatureUsageSummary).toHaveBeenCalledWith(
      "user-free-1",
      expect.anything(),
      3,
    );
  });

  it("degrades safely to HTTP 200 cached v1 row on transient upstream errors (e.g. ExternalApiRateLimitError) during lazy upgradeIfOutdated", async () => {
    const cachedV1 = makeCachedV1Ingredient({ id: "ing-transient-429" });
    mockDiscoverGenericDrug.mockImplementation(
      async (
        _q: string,
        _deps: unknown,
        options?: { onCachedRowMatched?: (row: ActiveIngredientRecord) => void },
      ) => {
        options?.onCachedRowMatched?.(cachedV1);
        throw new ExternalApiRateLimitError("https://api.fda.gov/drug/label.json");
      },
    );

    const res = await POST(
      makePostRequest({
        mode: "generic",
        q: "Paracetamol",
        upgradeIfOutdated: true,
      }),
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      found: true,
      mode: "generic",
      source: "cache",
      refreshTriggered: false,
      ingredient: expect.objectContaining({ id: "ing-transient-429" }),
    });

    // When forceRefresh=true, transient upstream error must NOT be silently swallowed
    const forceRes = await POST(
      makePostRequest({
        mode: "generic",
        q: "Paracetamol",
        upgradeIfOutdated: true,
        forceRefresh: true,
      }),
    );
    expect(forceRes.status).toBe(500);
  });

  it("includes latestQuota on the degraded HTTP 200 fallback response if a quota credit was consumed before a transient Gemini error", async () => {
    const cachedV1 = makeCachedV1Ingredient({ id: "ing-quota-before-transient" });
    const quotaSnapshot = {
      featureKey: "drug_info" as const,
      used: 1,
      remaining: 2,
      limit: 3,
      resetAt: "00:00 WIB",
      resetDate: "2026-12-25",
    };

    mockResolveAiAccess.mockResolvedValueOnce({
      ok: true,
      source: "byok",
      apiKey: "AIzaSy-test-user-byok-key-12345",
      userId: "user-free-1",
      role: "user",
      tier: "free",
      featureKey: "drug_info",
      quota: quotaSnapshot,
    });

    mockCreateDefaultDrugLazyCacheDeps.mockImplementation(
      (
        _admin: unknown,
        opts?: {
          resolveAiApiKey?: () => Promise<string>;
          preflightAiAccess?: () => Promise<void>;
        },
      ) => ({
        findLocalIngredient: vi.fn().mockResolvedValue(cachedV1),
        resolveAiApiKey: opts?.resolveAiApiKey,
        preflightAiAccess: opts?.preflightAiAccess,
      }),
    );

    mockDiscoverGenericDrug.mockImplementation(
      async (
        _q: string,
        deps: { resolveAiApiKey?: () => Promise<string> },
        options?: { onCachedRowMatched?: (row: ActiveIngredientRecord) => void },
      ) => {
        options?.onCachedRowMatched?.(cachedV1);
        await deps.resolveAiApiKey?.();
        throw new Error("Gemini 503 transient outage");
      },
    );

    const res = await POST(
      makePostRequest({
        mode: "generic",
        q: "Paracetamol",
        upgradeIfOutdated: true,
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.found).toBe(true);
    expect(body.mode).toBe("generic");
    expect(body.source).toBe("cache");
    expect(body.refreshTriggered).toBe(false);
    expect(body.ingredient).toMatchObject({ id: "ing-quota-before-transient" });
    expect(body.quota).toEqual(quotaSnapshot);
  });

  it("degrades INVALID_BYOK_KEY and SERVER_AI_UNAVAILABLE cleanly to HTTP 200 cache fallback during lazy upgradeIfOutdated (while preserving errors on forceRefresh)", async () => {
    const cachedV1 = makeCachedV1Ingredient({ id: "ing-degrade-auth" });
    const quotaSnapshot = {
      featureKey: "drug_info" as const,
      used: 1,
      remaining: 2,
      limit: 3,
      resetAt: "00:00 WIB",
      resetDate: "2026-12-25",
    };

    // Case 1: AiAccessDeniedError INVALID_BYOK_KEY during lazy upgrade -> HTTP 200
    mockDiscoverGenericDrug.mockImplementationOnce(
      async (
        _q: string,
        _deps: unknown,
        options?: { onCachedRowMatched?: (row: ActiveIngredientRecord) => void },
      ) => {
        options?.onCachedRowMatched?.(cachedV1);
        throw new AiAccessDeniedError({
          ok: false,
          status: 403,
          code: "INVALID_BYOK_KEY",
          action: "OPEN_BYOK_MODAL",
          featureKey: "drug_info",
          error: "Format API key BYOK tidak valid.",
          quota: null,
        });
      },
    );

    const invalidByokRes = await POST(
      makePostRequest({
        mode: "generic",
        q: "Paracetamol",
        upgradeIfOutdated: true,
      }),
    );
    expect(invalidByokRes.status).toBe(200);
    expect(await invalidByokRes.json()).toMatchObject({
      found: true,
      mode: "generic",
      source: "cache",
      refreshTriggered: false,
      upgradeSkippedReason: "byok_required",
      ingredient: expect.objectContaining({ id: "ing-degrade-auth" }),
    });

    // Case 2: AiAccessDeniedError SERVER_AI_UNAVAILABLE during lazy upgrade -> HTTP 200
    mockDiscoverGenericDrug.mockImplementationOnce(
      async (
        _q: string,
        _deps: unknown,
        options?: { onCachedRowMatched?: (row: ActiveIngredientRecord) => void },
      ) => {
        options?.onCachedRowMatched?.(cachedV1);
        throw new AiAccessDeniedError({
          ok: false,
          status: 503,
          code: "SERVER_AI_UNAVAILABLE",
          action: "OPEN_BYOK_MODAL",
          featureKey: "drug_info",
          error: "Kunci AI server sementara belum tersedia.",
          quota: null,
        });
      },
    );

    const serverUnavailableRes = await POST(
      makePostRequest({
        mode: "generic",
        q: "Paracetamol",
        upgradeIfOutdated: true,
      }),
    );
    expect(serverUnavailableRes.status).toBe(200);
    expect(await serverUnavailableRes.json()).toMatchObject({
      found: true,
      mode: "generic",
      source: "cache",
      refreshTriggered: false,
      upgradeSkippedReason: "byok_required",
      ingredient: expect.objectContaining({ id: "ing-degrade-auth" }),
    });

    // Case 3: Provider 403 auth error (isGeminiProviderAuthError) after quota consumed -> HTTP 200 + quota
    mockResolveAiAccess.mockResolvedValueOnce({
      ok: true,
      source: "byok",
      apiKey: "AIzaSy-revoked-user-byok-key-12345",
      userId: "user-free-1",
      role: "user",
      tier: "free",
      featureKey: "drug_info",
      quota: quotaSnapshot,
    });
    mockCreateDefaultDrugLazyCacheDeps.mockImplementation(
      (
        _admin: unknown,
        opts?: {
          resolveAiApiKey?: () => Promise<string>;
          preflightAiAccess?: () => Promise<void>;
        },
      ) => ({
        findLocalIngredient: vi.fn().mockResolvedValue(cachedV1),
        resolveAiApiKey: opts?.resolveAiApiKey,
        preflightAiAccess: opts?.preflightAiAccess,
      }),
    );
    mockDiscoverGenericDrug.mockImplementationOnce(
      async (
        _q: string,
        deps: { resolveAiApiKey?: () => Promise<string> },
        options?: { onCachedRowMatched?: (row: ActiveIngredientRecord) => void },
      ) => {
        options?.onCachedRowMatched?.(cachedV1);
        await deps.resolveAiApiKey?.();
        const providerAuthErr = Object.assign(
          new Error("API key not valid. Please pass a valid API key."),
          { statusCode: 403 },
        );
        throw providerAuthErr;
      },
    );

    const providerAuthRes = await POST(
      makePostRequest({
        mode: "generic",
        q: "Paracetamol",
        upgradeIfOutdated: true,
      }),
    );
    expect(providerAuthRes.status).toBe(200);
    expect(await providerAuthRes.json()).toMatchObject({
      found: true,
      mode: "generic",
      source: "cache",
      refreshTriggered: false,
      upgradeSkippedReason: "byok_required",
      ingredient: expect.objectContaining({ id: "ing-degrade-auth" }),
      quota: quotaSnapshot,
    });

    // Case 4: forceRefresh=true must NOT degrade INVALID_BYOK_KEY / SERVER_AI_UNAVAILABLE to HTTP 200
    mockDiscoverGenericDrug.mockRejectedValueOnce(
      new AiAccessDeniedError({
        ok: false,
        status: 503,
        code: "SERVER_AI_UNAVAILABLE",
        action: "OPEN_BYOK_MODAL",
        featureKey: "drug_info",
        error: "Server AI unavailable.",
        quota: null,
      }),
    );
    const forcedUnavailableRes = await POST(
      makePostRequest({
        mode: "generic",
        q: "Paracetamol",
        upgradeIfOutdated: true,
        forceRefresh: true,
      }),
    );
    expect(forcedUnavailableRes.status).toBe(503);

    mockDiscoverGenericDrug.mockRejectedValueOnce(
      Object.assign(new Error("API key not valid"), { statusCode: 403 }),
    );
    const forcedProviderAuthRes = await POST(
      makePostRequest({
        mode: "generic",
        q: "Paracetamol",
        upgradeIfOutdated: true,
        forceRefresh: true,
      }),
    );
    expect(forcedProviderAuthRes.status).toBe(403);
  });
});
