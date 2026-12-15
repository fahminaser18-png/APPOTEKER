import { createHmac, timingSafeEqual } from "node:crypto";

export const INTERACTION_BATCH_TOKEN_TTL_MS = 10 * 60 * 1000;

interface InteractionBatchTokenPayload {
  v: 1;
  uid: string;
  exp: number;
  pairKeys: string[];
}

export interface CreateInteractionBatchTokenInput {
  userId: string;
  pairKeys: readonly string[];
  nowMs?: number;
  secret?: string;
}

export type InteractionBatchTokenVerifyResult =
  | {
      ok: true;
      userId: string;
      expiresAt: number;
      allowedPairKeys: ReadonlySet<string>;
    }
  | {
      ok: false;
      reason:
        | "malformed"
        | "invalid_signature"
        | "expired"
        | "user_mismatch"
        | "pair_not_allowed";
    };

/** Resolves the HMAC secret from `INTERACTION_BATCH_SECRET` with `SUPABASE_SERVICE_ROLE_KEY` fallback. */
export function resolveInteractionBatchSecret(
  env: Record<string, string | undefined> = process.env,
): string {
  const dedicated = env.INTERACTION_BATCH_SECRET?.trim();
  if (dedicated) return dedicated;

  const fallback = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (fallback) return fallback;

  throw new Error(
    "Konfigurasi server tidak lengkap: INTERACTION_BATCH_SECRET atau SUPABASE_SERVICE_ROLE_KEY wajib tersedia.",
  );
}

function signPayloadEncoded(payloadEncoded: string, secret: string): Buffer {
  return createHmac("sha256", secret)
    .update(`appoteker-interaction-batch-v1:${payloadEncoded}`)
    .digest();
}

/** Issues a stateless 10-minute HMAC-SHA256 continuation token bound to a user and normalized pair keys. */
export function createInteractionBatchToken(
  input: CreateInteractionBatchTokenInput,
): string {
  const secret = input.secret ?? resolveInteractionBatchSecret();
  const nowMs = input.nowMs ?? Date.now();
  const uniquePairKeys = Array.from(
    new Set(
      input.pairKeys
        .map((key) => key.trim().toLowerCase())
        .filter((key) => key.length > 0),
    ),
  );

  const payload: InteractionBatchTokenPayload = {
    v: 1,
    uid: input.userId,
    exp: nowMs + INTERACTION_BATCH_TOKEN_TTL_MS,
    pairKeys: uniquePairKeys,
  };

  const payloadEncoded = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  const sigEncoded = signPayloadEncoded(payloadEncoded, secret).toString(
    "base64url",
  );

  return `${payloadEncoded}.${sigEncoded}`;
}

/** Verifies an interaction batch continuation token using constant-time HMAC comparison. */
export function verifyInteractionBatchToken(params: {
  token: string;
  expectedUserId: string;
  requestedPairKeys: readonly string[];
  nowMs?: number;
  secret?: string;
}): InteractionBatchTokenVerifyResult {
  const rawToken = params.token.trim();
  const dotIndex = rawToken.indexOf(".");
  if (
    dotIndex <= 0 ||
    dotIndex !== rawToken.lastIndexOf(".") ||
    dotIndex >= rawToken.length - 1
  ) {
    return { ok: false, reason: "malformed" };
  }

  const payloadEncoded = rawToken.slice(0, dotIndex);
  const sigEncoded = rawToken.slice(dotIndex + 1);

  const secret = params.secret ?? resolveInteractionBatchSecret();
  const expectedSig = signPayloadEncoded(payloadEncoded, secret);
  let actualSig: Buffer;
  try {
    actualSig = Buffer.from(sigEncoded, "base64url");
  } catch {
    return { ok: false, reason: "malformed" };
  }

  if (
    actualSig.length !== expectedSig.length ||
    !timingSafeEqual(actualSig, expectedSig)
  ) {
    return { ok: false, reason: "invalid_signature" };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(
      Buffer.from(payloadEncoded, "base64url").toString("utf8"),
    );
  } catch {
    return { ok: false, reason: "malformed" };
  }

  if (!parsed || typeof parsed !== "object") {
    return { ok: false, reason: "malformed" };
  }

  const record = parsed as Record<string, unknown>;
  if (
    record.v !== 1 ||
    typeof record.uid !== "string" ||
    typeof record.exp !== "number" ||
    !Number.isFinite(record.exp) ||
    !Array.isArray(record.pairKeys) ||
    !record.pairKeys.every((entry) => typeof entry === "string")
  ) {
    return { ok: false, reason: "malformed" };
  }

  const nowMs = params.nowMs ?? Date.now();
  if (nowMs > record.exp) {
    return { ok: false, reason: "expired" };
  }

  if (record.uid !== params.expectedUserId) {
    return { ok: false, reason: "user_mismatch" };
  }

  const allowedPairKeys = new Set(
    (record.pairKeys as string[]).map((key) => key.trim().toLowerCase()),
  );

  if (params.requestedPairKeys.length === 0) {
    return { ok: false, reason: "pair_not_allowed" };
  }

  for (const requested of params.requestedPairKeys) {
    if (!allowedPairKeys.has(requested.trim().toLowerCase())) {
      return { ok: false, reason: "pair_not_allowed" };
    }
  }

  return {
    ok: true,
    userId: record.uid,
    expiresAt: record.exp,
    allowedPairKeys,
  };
}
