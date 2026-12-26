import { beforeEach, describe, expect, it, vi } from "vitest";
import { AiAccessDeniedError } from "@/lib/auth/ai-access";
import {
  verifyContextualSessionToken,
  verifyInteractionBatchToken,
} from "@/lib/clinical/interaction-batch-token";
import {
  MAX_INTERACTION_ITEMS_SERVER_SAFETY_CAP,
  type InteractionCheckResponse,
} from "@/lib/clinical/interaction-engine";

const mockGetAuthenticatedUser = vi.fn();
const mockResolveAiAccess = vi.fn();
const mockCreateSupabaseAdminClient = vi.fn();
const mockRunInteractionCheck = vi.fn();
const mockCreateDefaultInteractionEngineDeps = vi.fn();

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

vi.mock("@/lib/clinical/interaction-engine", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/clinical/interaction-engine")
  >("@/lib/clinical/interaction-engine");
  return {
    ...actual,
    createDefaultInteractionEngineDeps: (...args: unknown[]) =>
      mockCreateDefaultInteractionEngineDeps(...args),
    runInteractionCheck: (...args: unknown[]) => mockRunInteractionCheck(...args),
  };
});

import { maxDuration, POST } from "@/app/api/interactions/check/route";

function makePostRequest(body: unknown, headers?: HeadersInit): Request {
  return new Request("https://appoteker.id/api/interactions/check", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

describe("POST /api/interactions/check", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCreateSupabaseAdminClient.mockReturnValue({});
    mockCreateDefaultInteractionEngineDeps.mockReturnValue({});
  });

  it("mengekspor maxDuration = 60 untuk menghindari timeout grounding", () => {
    expect(maxDuration).toBe(60);
  });

  it("mengembalikan HTTP 401 AUTH_REQUIRED bila sesi login Supabase tidak aktif", async () => {
    mockGetAuthenticatedUser.mockResolvedValue(null);

    const res = await POST(
      makePostRequest({ items: [{ name: "Paracetamol" }, { name: "Warfarin" }] }),
    );

    expect(res.status).toBe(401);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.code).toBe("AUTH_REQUIRED");
    expect(mockRunInteractionCheck).not.toHaveBeenCalled();
    expect(mockResolveAiAccess).not.toHaveBeenCalled();
  });

  it(`mengembalikan HTTP 400 bila jumlah obat < 2 atau > ${MAX_INTERACTION_ITEMS_SERVER_SAFETY_CAP}, dan meloloskan validasi untuk 13 obat`, async () => {
    mockGetAuthenticatedUser.mockResolvedValue({ id: "user-1" });

    const resTooFew = await POST(
      makePostRequest({ items: [{ name: "Warfarin" }] }),
    );
    expect(resTooFew.status).toBe(400);

    const resTooMany = await POST(
      makePostRequest({
        items: Array.from(
          { length: MAX_INTERACTION_ITEMS_SERVER_SAFETY_CAP + 1 },
          (_, index) => ({ name: `Obat ${index + 1}` }),
        ),
      }),
    );
    expect(resTooMany.status).toBe(400);
    expect(mockRunInteractionCheck).not.toHaveBeenCalled();

    mockRunInteractionCheck.mockResolvedValue({
      resolvedIngredients: [],
      unresolvedItems: [],
      duplications: [],
      interactions: [],
      stats: {
        totalInputItems: 13,
        totalActiveIngredients: 13,
        totalPairsChecked: 78,
        duplicationCount: 0,
        majorCount: 0,
        moderateCount: 0,
        minorCount: 0,
        noneCount: 0,
        unknownCount: 0,
        unverifiedCount: 0,
        cacheHits: 78,
        cacheMisses: 0,
        drugsComGroundedCount: 0,
        secondaryGroundedCount: 0,
      },
      aiAccessUsed: false,
      quota: null,
      disclaimer: "Disclaimer klinis",
    } satisfies InteractionCheckResponse);

    const resThirteen = await POST(
      makePostRequest({
        items: Array.from({ length: 13 }, (_, index) => ({
          name: `Obat ${index + 1}`,
        })),
      }),
    );
    expect(resThirteen.status).toBe(200);
    expect(mockRunInteractionCheck).toHaveBeenCalledTimes(1);
  });

  it("mengembalikan HTTP 200 dengan payload lengkap dan meneruskan featureKey 'interaction_check' pada cache miss", async () => {
    mockGetAuthenticatedUser.mockResolvedValue({ id: "user-1" });
    mockResolveAiAccess.mockResolvedValue({
      ok: true,
      source: "byok",
      apiKey: "AIzaSyRouteTestKey_999",
      userId: "user-1",
      role: "user",
      tier: "free",
      featureKey: "interaction_check",
      quota: {
        featureKey: "interaction_check",
        used: 1,
        remaining: 2,
        limit: 3,
        resetAt: "00:00 WIB",
        resetDate: "2026-12-15",
      },
    });

    const mockResponse: InteractionCheckResponse = {
      resolvedIngredients: [],
      unresolvedItems: [],
      duplications: [],
      interactions: [],
      stats: {
        totalInputItems: 2,
        totalActiveIngredients: 2,
        totalPairsChecked: 1,
        duplicationCount: 0,
        majorCount: 0,
        moderateCount: 1,
        minorCount: 0,
        noneCount: 0,
        unknownCount: 0,
        unverifiedCount: 0,
        cacheHits: 0,
        cacheMisses: 1,
        drugsComGroundedCount: 1,
        secondaryGroundedCount: 0,
      },
      aiAccessUsed: true,
      quota: {
        featureKey: "interaction_check",
        used: 1,
        remaining: 2,
        limit: 3,
        resetAt: "00:00 WIB",
        resetDate: "2026-12-15",
      },
      disclaimer: "Disclaimer klinis",
    };

    mockCreateDefaultInteractionEngineDeps.mockImplementation(
      (_admin: unknown, opts: { resolveAiAccess: () => Promise<unknown> }) => ({
        resolveAiAccess: opts.resolveAiAccess,
      }),
    );

    mockRunInteractionCheck.mockImplementation(
      async (_input: unknown, deps: { resolveAiAccess: () => Promise<unknown> }) => {
        await deps.resolveAiAccess();
        return mockResponse;
      },
    );

    const request = makePostRequest({
      items: [{ name: "Paracetamol" }, { name: "Warfarin" }],
    });
    const res = await POST(request);

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(mockResolveAiAccess).toHaveBeenCalledTimes(1);
    expect(mockResolveAiAccess).toHaveBeenCalledWith({
      featureKey: "interaction_check",
      request,
    });
    const json = (await res.json()) as InteractionCheckResponse;
    expect(json.stats.cacheMisses).toBe(1);
  });

  it("meneruskan HTTP 403 BYOK_REQUIRED saat resolveAiAccess menolak pengguna Free tanpa kunci BYOK", async () => {
    mockGetAuthenticatedUser.mockResolvedValue({ id: "user-free" });
    mockRunInteractionCheck.mockRejectedValue(
      new AiAccessDeniedError({
        ok: false,
        status: 403,
        code: "BYOK_REQUIRED",
        action: "OPEN_BYOK_MODAL",
        featureKey: "interaction_check",
        error: "BYOK dibutuhkan.",
        quota: null,
      }),
    );

    const res = await POST(
      makePostRequest({ items: [{ name: "Paracetamol" }, { name: "Warfarin" }] }),
    );

    expect(res.status).toBe(403);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.code).toBe("BYOK_REQUIRED");
    expect(json.featureKey).toBe("interaction_check");
  });

  it("menerbitkan continuationToken HMAC valid saat batchMode='progressive' mengembalikan pendingPairs", async () => {
    process.env.INTERACTION_BATCH_SECRET = "route-test-secret-key-32-chars";
    mockGetAuthenticatedUser.mockResolvedValue({ id: "user-progressive-1" });

    const pendingPair = {
      drugANorm: "acetaminophen",
      drugBNorm: "warfarin",
      drugADisplay: "Paracetamol",
      drugBDisplay: "Warfarin",
      drugAUsan: "Acetaminophen",
      drugBUsan: "Warfarin",
      drugASearchTerms: ["Acetaminophen", "Paracetamol"],
      drugBSearchTerms: ["Warfarin"],
      pairKey: "acetaminophen::warfarin",
      drugASourceBrands: [],
      drugBSourceBrands: [],
    };

    mockRunInteractionCheck.mockResolvedValue({
      resolvedIngredients: [],
      unresolvedItems: [],
      duplications: [],
      interactions: [],
      pendingPairs: [pendingPair],
      continuationToken: null,
      batchSize: 4,
      stats: {
        totalInputItems: 2,
        totalActiveIngredients: 2,
        totalPairsChecked: 1,
        duplicationCount: 0,
        majorCount: 0,
        moderateCount: 0,
        minorCount: 0,
        noneCount: 0,
        unknownCount: 0,
        unverifiedCount: 0,
        cacheHits: 0,
        cacheMisses: 1,
        drugsComGroundedCount: 0,
        secondaryGroundedCount: 0,
      },
      aiAccessUsed: true,
      quota: null,
      disclaimer: "Disclaimer",
    });

    const res = await POST(
      makePostRequest({
        items: [{ name: "Paracetamol" }, { name: "Warfarin" }],
        batchMode: "progressive",
      }),
    );

    expect(res.status).toBe(200);
    const json = (await res.json()) as InteractionCheckResponse;
    expect(typeof json.continuationToken).toBe("string");
    expect(json.pendingPairs).toHaveLength(1);
    expect(json.batchSize).toBe(4);

    const verified = verifyInteractionBatchToken({
      token: json.continuationToken!,
      expectedUserId: "user-progressive-1",
      requestedPairKeys: ["acetaminophen::warfarin"],
      secret: "route-test-secret-key-32-chars",
    });
    expect(verified.ok).toBe(true);
  });

  it("menerbitkan contextualSessionToken HMAC non-kosong saat resolvedIngredients.length > 0", async () => {
    process.env.INTERACTION_BATCH_SECRET = "route-test-secret-key-32-chars";
    mockGetAuthenticatedUser.mockResolvedValue({ id: "user-contextual-1" });

    mockRunInteractionCheck.mockResolvedValue({
      resolvedIngredients: [
        {
          norm: "warfarin",
          displayName: "Warfarin",
          usanName: "Warfarin",
          searchTerms: ["Warfarin"],
          sourceBrands: [],
          sourceItems: [
            { inputIndex: 0, label: "Warfarin", sourceType: "text" },
          ],
        },
        {
          norm: "ibuprofen",
          displayName: "Ibuprofen",
          usanName: "Ibuprofen",
          searchTerms: ["Ibuprofen"],
          sourceBrands: [],
          sourceItems: [
            { inputIndex: 1, label: "Ibuprofen", sourceType: "text" },
          ],
        },
      ],
      unresolvedItems: [],
      duplications: [],
      interactions: [],
      stats: {
        totalInputItems: 2,
        totalActiveIngredients: 2,
        totalPairsChecked: 1,
        duplicationCount: 0,
        majorCount: 0,
        moderateCount: 0,
        minorCount: 0,
        noneCount: 1,
        unknownCount: 0,
        unverifiedCount: 0,
        cacheHits: 1,
        cacheMisses: 0,
        drugsComGroundedCount: 1,
        secondaryGroundedCount: 0,
      },
      aiAccessUsed: false,
      quota: null,
      disclaimer: "Disclaimer",
    });

    const res = await POST(
      makePostRequest({
        items: [{ name: "Warfarin" }, { name: "Ibuprofen" }],
      }),
    );

    expect(res.status).toBe(200);
    const json = (await res.json()) as InteractionCheckResponse;
    expect(typeof json.contextualSessionToken).toBe("string");
    expect(json.contextualSessionToken!.length).toBeGreaterThan(0);

    const verified = verifyContextualSessionToken({
      token: json.contextualSessionToken!,
      expectedUserId: "user-contextual-1",
      requestedDrugNorms: ["warfarin", "ibuprofen"],
      secret: "route-test-secret-key-32-chars",
    });
    expect(verified.ok).toBe(true);
    if (verified.ok) {
      expect(verified.quotaConsumed).toBe(false);
    }
  });
});
