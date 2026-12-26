import { describe, expect, it } from "vitest";
import {
  CONTEXTUAL_SESSION_TOKEN_TTL_MS,
  INTERACTION_BATCH_TOKEN_TTL_MS,
  createContextualSessionToken,
  createInteractionBatchToken,
  resolveInteractionBatchSecret,
  verifyContextualSessionToken,
  verifyInteractionBatchToken,
} from "@/lib/clinical/interaction-batch-token";

const TEST_SECRET = "test-hmac-secret-key-for-interaction-batch-32bytes";

describe("interaction-batch-token (HMAC-SHA256 stateless continuation)", () => {
  it("membuat dan memverifikasi token valid untuk userId dan subset pairKeys yang diizinkan", () => {
    const nowMs = Date.parse("2026-12-15T10:00:00.000Z");
    const token = createInteractionBatchToken({
      userId: "user-123",
      pairKeys: [
        "acetaminophen::warfarin",
        "captopril::spironolactone",
        "ciprofloxacin::magnesium hydroxide",
      ],
      nowMs,
      secret: TEST_SECRET,
    });

    const verified = verifyInteractionBatchToken({
      token,
      expectedUserId: "user-123",
      requestedPairKeys: ["captopril::spironolactone"],
      nowMs: nowMs + 60_000,
      secret: TEST_SECRET,
    });

    expect(verified.ok).toBe(true);
    if (verified.ok) {
      expect(verified.userId).toBe("user-123");
      expect(verified.expiresAt).toBe(nowMs + INTERACTION_BATCH_TOKEN_TTL_MS);
      expect(verified.allowedPairKeys.has("acetaminophen::warfarin")).toBe(true);
    }
  });

  it("menolak token yang kedaluwarsa, salah pengguna, signature dimanipulasi, atau pairKey di luar izin", () => {
    const nowMs = Date.parse("2026-12-15T10:00:00.000Z");
    const token = createInteractionBatchToken({
      userId: "user-123",
      pairKeys: ["acetaminophen::warfarin"],
      nowMs,
      secret: TEST_SECRET,
    });

    // Kedaluwarsa (> 10 menit)
    expect(
      verifyInteractionBatchToken({
        token,
        expectedUserId: "user-123",
        requestedPairKeys: ["acetaminophen::warfarin"],
        nowMs: nowMs + INTERACTION_BATCH_TOKEN_TTL_MS + 1,
        secret: TEST_SECRET,
      }),
    ).toEqual({ ok: false, reason: "expired" });

    // Salah user
    expect(
      verifyInteractionBatchToken({
        token,
        expectedUserId: "user-lain",
        requestedPairKeys: ["acetaminophen::warfarin"],
        nowMs: nowMs + 1_000,
        secret: TEST_SECRET,
      }),
    ).toEqual({ ok: false, reason: "user_mismatch" });

    // Pair tidak terdaftar di token
    expect(
      verifyInteractionBatchToken({
        token,
        expectedUserId: "user-123",
        requestedPairKeys: ["simvastatin::clarithromycin"],
        nowMs: nowMs + 1_000,
        secret: TEST_SECRET,
      }),
    ).toEqual({ ok: false, reason: "pair_not_allowed" });

    // Signature diubah
    const [payloadPart, sigPart] = token.split(".");
    const tamperedSig =
      (sigPart[0] === "A" ? "B" : "A") + sigPart.slice(1);
    expect(
      verifyInteractionBatchToken({
        token: `${payloadPart}.${tamperedSig}`,
        expectedUserId: "user-123",
        requestedPairKeys: ["acetaminophen::warfarin"],
        nowMs: nowMs + 1_000,
        secret: TEST_SECRET,
      }),
    ).toEqual({ ok: false, reason: "invalid_signature" });

    // Format rusak
    expect(
      verifyInteractionBatchToken({
        token: "bukan-token-valid",
        expectedUserId: "user-123",
        requestedPairKeys: ["acetaminophen::warfarin"],
        nowMs: nowMs + 1_000,
        secret: TEST_SECRET,
      }),
    ).toEqual({ ok: false, reason: "malformed" });
  });

  it("resolveInteractionBatchSecret memprioritaskan INTERACTION_BATCH_SECRET lalu SUPABASE_SERVICE_ROLE_KEY dan melempar error bila keduanya kosong", () => {
    expect(
      resolveInteractionBatchSecret({
        INTERACTION_BATCH_SECRET: "dedicated-secret",
        SUPABASE_SERVICE_ROLE_KEY: "service-role",
      }),
    ).toBe("dedicated-secret");

    expect(
      resolveInteractionBatchSecret({
        SUPABASE_SERVICE_ROLE_KEY: "service-role-fallback",
      }),
    ).toBe("service-role-fallback");

    expect(() => resolveInteractionBatchSecret({})).toThrow(
      /INTERACTION_BATCH_SECRET|SUPABASE_SERVICE_ROLE_KEY/,
    );
  });
});

describe("contextualSessionToken (HMAC-SHA256 for Food & Disease tabs)", () => {
  const secret = "test-secret-contextual-32-chars!!";

  it("verifies valid contextual session token and preserves quotaConsumed flag", () => {
    const nowMs = 1_700_000_000_000;
    const token = createContextualSessionToken({
      userId: "user-1",
      drugNorms: ["Warfarin", "Ibuprofen"],
      quotaConsumed: true,
      nowMs,
      secret,
    });

    const verified = verifyContextualSessionToken({
      token,
      expectedUserId: "user-1",
      requestedDrugNorms: ["warfarin", "ibuprofen"],
      nowMs: nowMs + 60_000,
      secret,
    });

    expect(verified).toEqual({
      ok: true,
      userId: "user-1",
      expiresAt: nowMs + CONTEXTUAL_SESSION_TOKEN_TTL_MS,
      allowedDrugNorms: new Set(["warfarin", "ibuprofen"]),
      quotaConsumed: true,
    });
  });

  it("rejects expired, user-mismatched, tampered, and out-of-scope drugNorm requests", () => {
    const nowMs = 1_700_000_000_000;
    const token = createContextualSessionToken({
      userId: "user-1",
      drugNorms: ["warfarin", "ibuprofen"],
      quotaConsumed: false,
      nowMs,
      secret,
    });

    expect(
      verifyContextualSessionToken({
        token,
        expectedUserId: "user-1",
        requestedDrugNorms: ["warfarin"],
        nowMs: nowMs + CONTEXTUAL_SESSION_TOKEN_TTL_MS + 1,
        secret,
      }),
    ).toEqual({ ok: false, reason: "expired" });

    expect(
      verifyContextualSessionToken({
        token,
        expectedUserId: "user-2",
        requestedDrugNorms: ["warfarin"],
        nowMs,
        secret,
      }),
    ).toEqual({ ok: false, reason: "user_mismatch" });

    expect(
      verifyContextualSessionToken({
        token,
        expectedUserId: "user-1",
        requestedDrugNorms: ["warfarin", "simvastatin"],
        nowMs,
        secret,
      }),
    ).toEqual({ ok: false, reason: "drug_not_allowed" });

    expect(
      verifyContextualSessionToken({
        token: `${token}tampered`,
        expectedUserId: "user-1",
        requestedDrugNorms: ["warfarin"],
        nowMs,
        secret,
      }),
    ).toEqual({ ok: false, reason: "invalid_signature" });
  });
});
