import { beforeEach, describe, expect, it, vi } from "vitest";
import { createContextualSessionToken } from "@/lib/clinical/interaction-batch-token";

const mockGetAuthenticatedUser = vi.fn();
const mockResolveAiAccess = vi.fn();
const mockFetchCachedContextualBatch = vi.fn();
const mockResolveContextualDrugsWithConcurrency = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  getAuthenticatedUser: (...args: unknown[]) => mockGetAuthenticatedUser(...args),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: () => ({}),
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

vi.mock("@/lib/services/contextual-interaction-lazy-cache", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/services/contextual-interaction-lazy-cache")
  >("@/lib/services/contextual-interaction-lazy-cache");
  return {
    ...actual,
    fetchCachedContextualBatch: (...args: unknown[]) =>
      mockFetchCachedContextualBatch(...args),
    resolveContextualDrugsWithConcurrency: (...args: unknown[]) =>
      mockResolveContextualDrugsWithConcurrency(...args),
    createDefaultContextualLazyCacheDeps: () => ({}),
  };
});

import { POST } from "@/app/api/interactions/contextual/route";

const TEST_SECRET = "test-contextual-secret-key-32chars!";

describe("POST /api/interactions/contextual", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.INTERACTION_BATCH_SECRET = TEST_SECRET;
    mockGetAuthenticatedUser.mockResolvedValue({ id: "user-1" });
  });

  it("returns 401 when unauthenticated and 403 when sessionToken is invalid or drugNorm not allowed", async () => {
    mockGetAuthenticatedUser.mockResolvedValueOnce(null);
    const unauthRes = await POST(
      new Request("http://localhost/api/interactions/contextual", {
        method: "POST",
        body: JSON.stringify({}),
      }),
    );
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.headers.get("Cache-Control")).toBe("no-store");

    const token = createContextualSessionToken({
      userId: "user-1",
      drugNorms: ["warfarin"],
      quotaConsumed: true,
      secret: TEST_SECRET,
    });

    const forbiddenRes = await POST(
      new Request("http://localhost/api/interactions/contextual", {
        method: "POST",
        body: JSON.stringify({
          type: "food",
          sessionToken: token,
          drugs: [
            {
              drugNorm: "ibuprofen",
              displayName: "Ibuprofen",
              usanName: "Ibuprofen",
              searchTerms: ["ibuprofen"],
              sourceBrands: [],
            },
          ],
        }),
      }),
    );
    expect(forbiddenRes.status).toBe(403);
    expect(forbiddenRes.headers.get("Cache-Control")).toBe("no-store");
    const forbiddenJson = await forbiddenRes.json();
    expect(forbiddenJson.code).toBe("INVALID_BATCH_TOKEN");
  });

  it("serves 100% cache hits without calling resolveAiAccess or consuming quota", async () => {
    const token = createContextualSessionToken({
      userId: "user-1",
      drugNorms: ["warfarin"],
      quotaConsumed: false,
      secret: TEST_SECRET,
    });

    mockFetchCachedContextualBatch.mockResolvedValueOnce([
      {
        id: 1,
        drug_norm: "warfarin",
        drug_display: "Warfarin",
        interaction_type: "food",
        overall_status: "has_interactions",
        entries: [
          {
            entryKey: "warfarin::food::alkohol",
            targetLabelId: "Alkohol",
            category: "alcohol",
            severity: "major",
            summaryId: "Meningkatkan risiko perdarahan.",
            mechanismId: "CYP2C9",
            clinicalEffectId: "Perdarahan",
            managementId: "Hindari alkohol.",
            monitoringParameters: ["INR"],
          },
        ],
        reference_links: [],
        primary_source: "Drugs.com",
        source_tier: "drugs_com",
        verified_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    ]);

    const res = await POST(
      new Request("http://localhost/api/interactions/contextual", {
        method: "POST",
        body: JSON.stringify({
          type: "food",
          sessionToken: token,
          drugs: [
            {
              drugNorm: "warfarin",
              displayName: "Warfarin",
              usanName: "Warfarin",
              searchTerms: ["warfarin"],
              sourceBrands: ["Simarc-2"],
            },
          ],
        }),
      }),
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(mockResolveAiAccess).not.toHaveBeenCalled();
    const json = await res.json();
    expect(json.drugResults).toHaveLength(1);
    expect(json.drugResults[0].fromCache).toBe(true);
    expect(json.aiAccessUsed).toBe(false);
  });

  it("consumes quota once and returns refreshedSessionToken when quotaConsumed=false and cache misses occur, and splits >3 missing drugs in progressive mode", async () => {
    const drugNorms = ["warfarin", "ibuprofen", "captopril", "metformin"];
    const token = createContextualSessionToken({
      userId: "user-1",
      drugNorms,
      quotaConsumed: false,
      secret: TEST_SECRET,
    });

    mockFetchCachedContextualBatch.mockResolvedValueOnce([]);
    mockResolveAiAccess.mockResolvedValueOnce({
      ok: true,
      apiKey: "server-key",
      quota: {
        featureKey: "interaction_check",
        used: 1,
        remaining: 2,
        limit: 3,
        resetAt: "00:00 WIB",
        resetDate: "2026-12-26",
      },
    });

    const res = await POST(
      new Request("http://localhost/api/interactions/contextual", {
        method: "POST",
        body: JSON.stringify({
          type: "disease",
          sessionToken: token,
          batchMode: "progressive",
          drugs: drugNorms.map((norm) => ({
            drugNorm: norm,
            displayName: norm,
            usanName: norm,
            searchTerms: [norm],
            sourceBrands: [],
          })),
        }),
      }),
    );

    expect(res.status).toBe(200);
    expect(mockResolveAiAccess).toHaveBeenCalledWith(
      expect.objectContaining({
        featureKey: "interaction_check",
        skipQuotaConsumption: false,
      }),
    );
    const json = await res.json();
    expect(json.pendingDrugs).toHaveLength(4);
    expect(json.batchSize).toBe(3);
    expect(typeof json.refreshedSessionToken).toBe("string");
    expect(json.aiAccessUsed).toBe(true);
    expect(mockResolveContextualDrugsWithConcurrency).not.toHaveBeenCalled();
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("resolves <=3 uncached drugs (and batchMode='full') via concurrency, merges cached+resolved, and overrides spoofed client metadata", async () => {
    const token = createContextualSessionToken({
      userId: "user-1",
      drugNorms: ["warfarin", "acetaminophen"],
      quotaConsumed: false,
      secret: TEST_SECRET,
    });

    mockFetchCachedContextualBatch.mockResolvedValueOnce([
      {
        id: 1,
        drug_norm: "warfarin",
        drug_display: "Warfarin",
        interaction_type: "food",
        overall_status: "has_interactions",
        entries: [],
        reference_links: [],
        primary_source: "Drugs.com",
        source_tier: "drugs_com",
        verified_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    ]);

    mockResolveAiAccess.mockResolvedValueOnce({
      ok: true,
      apiKey: "server-key",
      quota: null,
    });

    mockResolveContextualDrugsWithConcurrency.mockResolvedValueOnce([
      {
        drugNorm: "acetaminophen",
        drugDisplay: "Paracetamol",
        drugUsan: "Acetaminophen",
        interactionType: "food",
        overallStatus: "has_interactions",
        verificationStatus: "verified",
        entries: [],
        sourceBrands: ["Sanmol"],
        referenceLinks: [],
        primarySource: "Drugs.com",
        sourceTier: "drugs_com",
        fromCache: false,
        verifiedAt: new Date().toISOString(),
      },
    ]);

    const res = await POST(
      new Request("http://localhost/api/interactions/contextual", {
        method: "POST",
        body: JSON.stringify({
          type: "food",
          sessionToken: token,
          batchMode: "progressive",
          drugs: [
            {
              drugNorm: "warfarin",
              displayName: "Warfarin",
              usanName: "Warfarin",
              searchTerms: ["warfarin"],
              sourceBrands: ["Simarc-2"],
            },
            {
              drugNorm: "acetaminophen",
              displayName: "SpoofedDisplay",
              usanName: "EvilSpoof",
              searchTerms: ["evil-term"],
              sourceBrands: ["Sanmol"],
            },
          ],
        }),
      }),
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(mockResolveContextualDrugsWithConcurrency).toHaveBeenCalledTimes(1);
    const callArg = mockResolveContextualDrugsWithConcurrency.mock.calls[0]?.[0];
    expect(callArg.drugs).toHaveLength(1);
    expect(callArg.drugs[0]).toEqual({
      drugNorm: "acetaminophen",
      displayName: "Paracetamol",
      usanName: "Acetaminophen",
      searchTerms: ["Acetaminophen", "Paracetamol"],
      sourceBrands: ["Sanmol"],
    });

    const json = await res.json();
    expect(json.pendingDrugs).toEqual([]);
    expect(json.drugResults).toHaveLength(2);
    expect(json.drugResults.map((d: { drugNorm: string }) => d.drugNorm)).toEqual([
      "warfarin",
      "acetaminophen",
    ]);
    expect(typeof json.refreshedSessionToken).toBe("string");

    // Also verify batchMode='full' resolves >3 missing drugs without splitting
    const fullNorms = ["warfarin", "ibuprofen", "captopril", "metformin"];
    const fullToken = createContextualSessionToken({
      userId: "user-1",
      drugNorms: fullNorms,
      quotaConsumed: true,
      secret: TEST_SECRET,
    });
    mockFetchCachedContextualBatch.mockResolvedValueOnce([]);
    mockResolveAiAccess.mockResolvedValueOnce({
      ok: true,
      apiKey: "server-key",
      quota: null,
    });
    mockResolveContextualDrugsWithConcurrency.mockResolvedValueOnce(
      fullNorms.map((norm) => ({
        drugNorm: norm,
        drugDisplay: norm,
        drugUsan: norm,
        interactionType: "food",
        overallStatus: "none",
        verificationStatus: "verified",
        entries: [],
        sourceBrands: [],
        referenceLinks: [],
        primarySource: "Drugs.com",
        sourceTier: "drugs_com",
        fromCache: false,
        verifiedAt: new Date().toISOString(),
      })),
    );
    const fullRes = await POST(
      new Request("http://localhost/api/interactions/contextual", {
        method: "POST",
        body: JSON.stringify({
          type: "food",
          sessionToken: fullToken,
          batchMode: "full",
          drugs: fullNorms.map((norm) => ({
            drugNorm: norm,
            displayName: norm,
            usanName: norm,
            searchTerms: [norm],
            sourceBrands: [],
          })),
        }),
      }),
    );
    expect(fullRes.status).toBe(200);
    expect(mockResolveContextualDrugsWithConcurrency).toHaveBeenCalledTimes(2);
    const fullJson = await fullRes.json();
    expect(fullJson.pendingDrugs).toEqual([]);
    expect(fullJson.drugResults).toHaveLength(4);
  });

  it("skips quota consumption and omits refreshedSessionToken on continuation calls with quotaConsumed=true, and re-grounds stale cache rows", async () => {
    const token = createContextualSessionToken({
      userId: "user-1",
      drugNorms: ["ibuprofen"],
      quotaConsumed: true,
      secret: TEST_SECRET,
    });

    const staleDate = new Date(Date.now() - 181 * 24 * 60 * 60 * 1000).toISOString();
    mockFetchCachedContextualBatch.mockResolvedValueOnce([
      {
        id: 2,
        drug_norm: "ibuprofen",
        drug_display: "Ibuprofen",
        interaction_type: "disease",
        overall_status: "none",
        entries: [],
        reference_links: [],
        primary_source: "Drugs.com",
        source_tier: "drugs_com",
        verified_at: staleDate,
        updated_at: staleDate,
      },
    ]);

    mockResolveAiAccess.mockResolvedValueOnce({
      ok: true,
      apiKey: "server-key",
      quota: null,
    });

    mockResolveContextualDrugsWithConcurrency.mockResolvedValueOnce([
      {
        drugNorm: "ibuprofen",
        drugDisplay: "Ibuprofen",
        drugUsan: "Ibuprofen",
        interactionType: "disease",
        overallStatus: "has_interactions",
        verificationStatus: "verified",
        entries: [],
        sourceBrands: [],
        referenceLinks: [],
        primarySource: "Drugs.com",
        sourceTier: "drugs_com",
        fromCache: false,
        verifiedAt: new Date().toISOString(),
      },
    ]);

    const res = await POST(
      new Request("http://localhost/api/interactions/contextual", {
        method: "POST",
        body: JSON.stringify({
          type: "disease",
          sessionToken: token,
          drugs: [
            {
              drugNorm: "ibuprofen",
              displayName: "Ibuprofen",
              usanName: "Ibuprofen",
              searchTerms: ["ibuprofen"],
              sourceBrands: [],
            },
          ],
        }),
      }),
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(mockResolveAiAccess).toHaveBeenCalledWith(
      expect.objectContaining({
        featureKey: "interaction_check",
        skipQuotaConsumption: true,
      }),
    );
    expect(mockResolveContextualDrugsWithConcurrency).toHaveBeenCalledTimes(1);
    const json = await res.json();
    expect(json.refreshedSessionToken).toBeUndefined();
    expect(json.drugResults[0].fromCache).toBe(false);
  });

  it("returns 403 INVALID_BYOK_KEY with Cache-Control: no-store when Gemini rejects provider key", async () => {
    const token = createContextualSessionToken({
      userId: "user-1",
      drugNorms: ["warfarin"],
      quotaConsumed: true,
      secret: TEST_SECRET,
    });

    mockFetchCachedContextualBatch.mockResolvedValueOnce([]);
    mockResolveAiAccess.mockResolvedValueOnce({
      ok: true,
      apiKey: "bad-byok-key",
      quota: null,
    });
    mockResolveContextualDrugsWithConcurrency.mockRejectedValueOnce(
      new Error("API_KEY_INVALID: API key not valid"),
    );

    const res = await POST(
      new Request("http://localhost/api/interactions/contextual", {
        method: "POST",
        body: JSON.stringify({
          type: "food",
          sessionToken: token,
          drugs: [
            {
              drugNorm: "warfarin",
              displayName: "Warfarin",
              usanName: "Warfarin",
              searchTerms: ["warfarin"],
              sourceBrands: [],
            },
          ],
        }),
      }),
    );

    expect(res.status).toBe(403);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const json = await res.json();
    expect(json.code).toBe("INVALID_BYOK_KEY");
    expect(json.action).toBe("OPEN_BYOK_MODAL");
  });

  it("returns 400 INVALID_JSON and 400 VALIDATION_ERROR for malformed JSON, schema violations, and non-canonicalizable drugNorm", async () => {
    const invalidJsonRes = await POST(
      new Request("http://localhost/api/interactions/contextual", {
        method: "POST",
        body: "{bad-json",
      }),
    );
    expect(invalidJsonRes.status).toBe(400);
    expect(invalidJsonRes.headers.get("Cache-Control")).toBe("no-store");
    expect((await invalidJsonRes.json()).code).toBe("INVALID_JSON");

    const invalidSchemaRes = await POST(
      new Request("http://localhost/api/interactions/contextual", {
        method: "POST",
        body: JSON.stringify({ type: "unknown_type" }),
      }),
    );
    expect(invalidSchemaRes.status).toBe(400);
    expect(invalidSchemaRes.headers.get("Cache-Control")).toBe("no-store");
    expect((await invalidSchemaRes.json()).code).toBe("VALIDATION_ERROR");

    const token = createContextualSessionToken({
      userId: "user-1",
      drugNorms: ["--", "paracetamol"],
      quotaConsumed: false,
      secret: TEST_SECRET,
    });

    const nonCanonicalRes = await POST(
      new Request("http://localhost/api/interactions/contextual", {
        method: "POST",
        body: JSON.stringify({
          type: "food",
          sessionToken: token,
          drugs: [
            {
              drugNorm: "--",
              displayName: "Invalid",
              usanName: "Invalid",
              searchTerms: ["invalid"],
              sourceBrands: [],
            },
          ],
        }),
      }),
    );
    expect(nonCanonicalRes.status).toBe(400);
    expect(nonCanonicalRes.headers.get("Cache-Control")).toBe("no-store");
    expect((await nonCanonicalRes.json()).code).toBe("VALIDATION_ERROR");

    const nonCanonicalAliasRes = await POST(
      new Request("http://localhost/api/interactions/contextual", {
        method: "POST",
        body: JSON.stringify({
          type: "food",
          sessionToken: token,
          drugs: [
            {
              drugNorm: "paracetamol",
              displayName: "Paracetamol",
              usanName: "Acetaminophen",
              searchTerms: ["Acetaminophen"],
              sourceBrands: [],
            },
          ],
        }),
      }),
    );
    expect(nonCanonicalAliasRes.status).toBe(400);
    expect(nonCanonicalAliasRes.headers.get("Cache-Control")).toBe("no-store");
    expect((await nonCanonicalAliasRes.json()).code).toBe("VALIDATION_ERROR");
  });

  it("redacts header-based BYOK keys, api_key params, and AIza keys in 500 error logs", async () => {
    const warnErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    try {
      const token = createContextualSessionToken({
        userId: "user-1",
        drugNorms: ["warfarin"],
        quotaConsumed: true,
        secret: TEST_SECRET,
      });

      mockFetchCachedContextualBatch.mockResolvedValueOnce([]);
      mockResolveAiAccess.mockResolvedValueOnce({
        ok: true,
        apiKey: "server-key",
        quota: null,
      });
      mockResolveContextualDrugsWithConcurrency.mockRejectedValueOnce(
        new Error(
          "Upstream failed with x-goog-api-key: secret-goog x-byok-gemini-key=secret-byok x-gemini-api-key: secret-gemini api_key=secret-query AIzaSySecretKeyValue123456",
        ),
      );

      const res = await POST(
        new Request("http://localhost/api/interactions/contextual", {
          method: "POST",
          body: JSON.stringify({
            type: "food",
            sessionToken: token,
            drugs: [
              {
                drugNorm: "warfarin",
                displayName: "Warfarin",
                usanName: "Warfarin",
                searchTerms: ["warfarin"],
                sourceBrands: [],
              },
            ],
          }),
        }),
      );

      expect(res.status).toBe(500);
      expect(warnErrorSpy).toHaveBeenCalledTimes(1);
      const logged = String(warnErrorSpy.mock.calls[0]?.[1] ?? "");
      expect(logged).not.toContain("secret-goog");
      expect(logged).not.toContain("secret-byok");
      expect(logged).not.toContain("secret-gemini");
      expect(logged).not.toContain("secret-query");
      expect(logged).not.toContain("AIzaSySecretKeyValue123456");
      expect(logged).toContain("[REDACTED]");
      expect(logged).toContain("[REDACTED_KEY]");
    } finally {
      warnErrorSpy.mockRestore();
    }
  });
});
