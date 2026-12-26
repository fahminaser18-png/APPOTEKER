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
  });
});
