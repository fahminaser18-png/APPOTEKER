import { beforeEach, describe, expect, it, vi } from "vitest";
import { AiAccessDeniedError } from "@/lib/auth/ai-access";
import type { ActiveIngredientRecord } from "@/lib/services/drug-lazy-cache";

const mockGetAuthenticatedUser = vi.fn();
const mockResolveAiAccess = vi.fn();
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
});
