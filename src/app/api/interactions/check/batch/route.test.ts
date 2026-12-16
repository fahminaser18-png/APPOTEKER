import { beforeEach, describe, expect, it, vi } from "vitest";
import { createInteractionBatchToken } from "@/lib/clinical/interaction-batch-token";
import type {
  InteractionPairOutcome,
  PendingInteractionPair,
} from "@/lib/clinical/interaction-engine";

const mockGetAuthenticatedUser = vi.fn();
const mockResolveAiAccess = vi.fn();
const mockCreateSupabaseAdminClient = vi.fn();
const mockResolvePendingInteractionBatch = vi.fn();
const mockCreateDefaultInteractionLazyCacheDeps = vi.fn();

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
    resolvePendingInteractionBatch: (...args: unknown[]) =>
      mockResolvePendingInteractionBatch(...args),
  };
});

vi.mock("@/lib/services/interaction-lazy-cache", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/services/interaction-lazy-cache")
  >("@/lib/services/interaction-lazy-cache");
  return {
    ...actual,
    createDefaultInteractionLazyCacheDeps: (...args: unknown[]) =>
      mockCreateDefaultInteractionLazyCacheDeps(...args),
  };
});

import { maxDuration, POST } from "@/app/api/interactions/check/batch/route";

const SECRET = "batch-route-test-secret-32-chars!!";

const samplePendingPair: PendingInteractionPair = {
  drugANorm: "acetaminophen",
  drugBNorm: "warfarin",
  drugADisplay: "Paracetamol",
  drugBDisplay: "Warfarin",
  drugAUsan: "Acetaminophen",
  drugBUsan: "Warfarin",
  drugASearchTerms: ["Acetaminophen", "Paracetamol"],
  drugBSearchTerms: ["Warfarin"],
  pairKey: "acetaminophen::warfarin",
  drugASourceBrands: ["Sanmol"],
  drugBSourceBrands: ["Simarc-2"],
};

function makeBatchRequest(body: unknown): Request {
  return new Request("https://appoteker.id/api/interactions/check/batch", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/interactions/check/batch", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.INTERACTION_BATCH_SECRET = SECRET;
    mockCreateSupabaseAdminClient.mockReturnValue({});
    mockCreateDefaultInteractionLazyCacheDeps.mockReturnValue({});
  });

  it("mengekspor maxDuration = 60", () => {
    expect(maxDuration).toBe(60);
  });

  it("mengembalikan 401 bila belum login dan 403 INVALID_BATCH_TOKEN bila token dipalsukan/salah pasangan", async () => {
    mockGetAuthenticatedUser.mockResolvedValueOnce(null);
    const unauth = await POST(
      makeBatchRequest({
        continuationToken: "invalid.token",
        pairs: [samplePendingPair],
      }),
    );
    expect(unauth.status).toBe(401);

    mockGetAuthenticatedUser.mockResolvedValueOnce({ id: "user-1" });
    const badToken = await POST(
      makeBatchRequest({
        continuationToken: "tampered.signature",
        pairs: [samplePendingPair],
      }),
    );
    expect(badToken.status).toBe(403);
    const body = (await badToken.json()) as Record<string, unknown>;
    expect(body.code).toBe("INVALID_BATCH_TOKEN");
    expect(mockResolveAiAccess).not.toHaveBeenCalled();
  });

  it("mengembalikan 400 VALIDATION_ERROR bila jumlah pasangan 0 atau melebihi batas batch (5)", async () => {
    mockGetAuthenticatedUser.mockResolvedValue({ id: "user-1" });
    const validToken = createInteractionBatchToken({
      userId: "user-1",
      pairKeys: [samplePendingPair.pairKey],
      secret: SECRET,
    });

    const emptyPairs = await POST(
      makeBatchRequest({
        continuationToken: validToken,
        pairs: [],
      }),
    );
    expect(emptyPairs.status).toBe(400);
    expect(((await emptyPairs.json()) as Record<string, unknown>).code).toBe(
      "VALIDATION_ERROR",
    );

    const tooManyPairs = await POST(
      makeBatchRequest({
        continuationToken: validToken,
        pairs: Array.from({ length: 5 }, (_, index) => ({
          ...samplePendingPair,
          pairKey: `acetaminophen::drug-${index}`,
        })),
      }),
    );
    expect(tooManyPairs.status).toBe(400);
    expect(((await tooManyPairs.json()) as Record<string, unknown>).code).toBe(
      "VALIDATION_ERROR",
    );
    expect(mockResolveAiAccess).not.toHaveBeenCalled();
  });

  it("menjalankan chunk pasangan valid dengan skipQuotaConsumption: true dan mengembalikan outcomes", async () => {
    mockGetAuthenticatedUser.mockResolvedValue({ id: "user-1" });
    const validToken = createInteractionBatchToken({
      userId: "user-1",
      pairKeys: [samplePendingPair.pairKey],
      secret: SECRET,
    });

    mockResolveAiAccess.mockResolvedValue({
      ok: true,
      source: "byok",
      apiKey: "AIzaSyFreeBatchKey_123",
      userId: "user-1",
      role: "user",
      tier: "free",
      featureKey: "interaction_check",
      quota: null,
    });

    const outcome: InteractionPairOutcome = {
      pairKey: samplePendingPair.pairKey,
      drugANorm: "acetaminophen",
      drugBNorm: "warfarin",
      drugADisplay: "Paracetamol",
      drugBDisplay: "Warfarin",
      drugASourceBrands: ["Sanmol"],
      drugBSourceBrands: ["Simarc-2"],
      severity: "moderate",
      verificationStatus: "verified",
      fromCache: false,
      summaryId: "Ringkasan uji.",
      mechanismId: "Mekanisme uji.",
      clinicalEffectId: "Dampak uji.",
      managementId: "Manajemen uji.",
      monitoringParameters: ["INR"],
      referenceLinks: [],
      primarySource: "Drugs.com",
      sourceTier: "drugs_com",
      verifiedAt: "2026-12-15T10:00:00.000Z",
    };

    mockResolvePendingInteractionBatch.mockResolvedValue([outcome]);

    const res = await POST(
      makeBatchRequest({
        continuationToken: validToken,
        pairs: [samplePendingPair],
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
    const json = (await res.json()) as { interactions: InteractionPairOutcome[] };
    expect(json.interactions).toHaveLength(1);
    expect(json.interactions[0].pairKey).toBe("acetaminophen::warfarin");
  });

  it("mengembalikan 400 VALIDATION_ERROR bila pairKey tidak cocok dengan drugANorm/drugBNorm sebelum verifikasi token/AI", async () => {
    mockGetAuthenticatedUser.mockResolvedValue({ id: "user-1" });
    const validToken = createInteractionBatchToken({
      userId: "user-1",
      pairKeys: ["acetaminophen::warfarin", "aspirin::warfarin"],
      secret: SECRET,
    });

    const mismatchedPairKeyRes = await POST(
      makeBatchRequest({
        continuationToken: validToken,
        pairs: [
          {
            ...samplePendingPair,
            pairKey: "aspirin::warfarin",
          },
        ],
      }),
    );
    expect(mismatchedPairKeyRes.status).toBe(400);
    expect(
      ((await mismatchedPairKeyRes.json()) as Record<string, unknown>).code,
    ).toBe("VALIDATION_ERROR");

    const reversedOrderRes = await POST(
      makeBatchRequest({
        continuationToken: validToken,
        pairs: [
          {
            ...samplePendingPair,
            drugANorm: "warfarin",
            drugBNorm: "acetaminophen",
            pairKey: "warfarin::acetaminophen",
          },
        ],
      }),
    );
    expect(reversedOrderRes.status).toBe(400);
    expect(
      ((await reversedOrderRes.json()) as Record<string, unknown>).code,
    ).toBe("VALIDATION_ERROR");
    expect(mockResolveAiAccess).not.toHaveBeenCalled();
  });

  it("mengembalikan 400 VALIDATION_ERROR bila terdapat pairKey duplikat dalam satu batch", async () => {
    mockGetAuthenticatedUser.mockResolvedValue({ id: "user-1" });
    const validToken = createInteractionBatchToken({
      userId: "user-1",
      pairKeys: [samplePendingPair.pairKey],
      secret: SECRET,
    });

    const res = await POST(
      makeBatchRequest({
        continuationToken: validToken,
        pairs: [samplePendingPair, samplePendingPair],
      }),
    );

    expect(res.status).toBe(400);
    expect(((await res.json()) as Record<string, unknown>).code).toBe(
      "VALIDATION_ERROR",
    );
    expect(mockResolveAiAccess).not.toHaveBeenCalled();
  });

  it("meneruskan field kanonik hasil rekonstruksi server ke resolvePendingInteractionBatch meski klien memanipulasi USAN/searchTerms", async () => {
    mockGetAuthenticatedUser.mockResolvedValue({ id: "user-1" });
    const validToken = createInteractionBatchToken({
      userId: "user-1",
      pairKeys: [samplePendingPair.pairKey],
      secret: SECRET,
    });

    mockResolveAiAccess.mockResolvedValue({
      ok: true,
      source: "byok",
      apiKey: "AIzaSyFreeBatchKey_123",
      userId: "user-1",
      role: "user",
      tier: "free",
      featureKey: "interaction_check",
      quota: null,
    });
    mockResolvePendingInteractionBatch.mockResolvedValue([]);

    const tamperedPair: PendingInteractionPair = {
      ...samplePendingPair,
      drugADisplay: "Tampered Display",
      drugBDisplay: "Tampered B",
      drugAUsan: "Cyanide",
      drugBUsan: "Arsenic",
      drugASearchTerms: ["MaliciousTerm"],
      drugBSearchTerms: ["EvilSearch"],
    };

    const res = await POST(
      makeBatchRequest({
        continuationToken: validToken,
        pairs: [tamperedPair],
      }),
    );

    expect(res.status).toBe(200);
    expect(mockResolvePendingInteractionBatch).toHaveBeenCalledTimes(1);
    const passedPairs = mockResolvePendingInteractionBatch.mock
      .calls[0]?.[0] as PendingInteractionPair[];
    expect(passedPairs).toEqual([
      {
        drugANorm: "acetaminophen",
        drugBNorm: "warfarin",
        drugADisplay: "Paracetamol",
        drugBDisplay: "Warfarin",
        drugAUsan: "Acetaminophen",
        drugBUsan: "Warfarin",
        drugASearchTerms: ["Acetaminophen", "Paracetamol"],
        drugBSearchTerms: ["Warfarin"],
        pairKey: "acetaminophen::warfarin",
        drugASourceBrands: ["Sanmol"],
        drugBSourceBrands: ["Simarc-2"],
      },
    ]);
  });

  it("mengembalikan 500 INTERNAL_ERROR dengan Cache-Control: no-store bila resolveAiAccess melempar error atau secret batch hilang", async () => {
    mockGetAuthenticatedUser.mockResolvedValue({ id: "user-1" });
    const validToken = createInteractionBatchToken({
      userId: "user-1",
      pairKeys: [samplePendingPair.pairKey],
      secret: SECRET,
    });

    mockResolveAiAccess.mockRejectedValueOnce(new Error("RPC quota down"));
    const accessErrRes = await POST(
      makeBatchRequest({
        continuationToken: validToken,
        pairs: [samplePendingPair],
      }),
    );
    expect(accessErrRes.status).toBe(500);
    expect(accessErrRes.headers.get("Cache-Control")).toBe("no-store");
    expect(((await accessErrRes.json()) as Record<string, unknown>).code).toBe(
      "INTERNAL_ERROR",
    );

    const prevBatchSecret = process.env.INTERACTION_BATCH_SECRET;
    const prevServiceRole = process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.INTERACTION_BATCH_SECRET;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;

    try {
      const missingSecretRes = await POST(
        makeBatchRequest({
          continuationToken: validToken,
          pairs: [samplePendingPair],
        }),
      );
      expect(missingSecretRes.status).toBe(500);
      expect(missingSecretRes.headers.get("Cache-Control")).toBe("no-store");
      expect(
        ((await missingSecretRes.json()) as Record<string, unknown>).code,
      ).toBe("INTERNAL_ERROR");
    } finally {
      if (prevBatchSecret !== undefined) {
        process.env.INTERACTION_BATCH_SECRET = prevBatchSecret;
      }
      if (prevServiceRole !== undefined) {
        process.env.SUPABASE_SERVICE_ROLE_KEY = prevServiceRole;
      }
    }
  });
});
