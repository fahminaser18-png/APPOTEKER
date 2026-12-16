import { NextResponse } from "next/server";
import { z } from "zod";
import {
  createAiAccessErrorResponse,
  resolveAiAccess,
} from "@/lib/auth/ai-access";
import { buildCanonicalInteractionPair } from "@/lib/clinical/drug-name-aliases";
import { verifyInteractionBatchToken } from "@/lib/clinical/interaction-batch-token";
import {
  INTERACTION_PROGRESSIVE_BATCH_SIZE,
  pendingInteractionPairSchema,
  resolvePendingInteractionBatch,
  type PendingInteractionPair,
} from "@/lib/clinical/interaction-engine";
import {
  createDefaultInteractionLazyCacheDeps,
  isGeminiProviderAuthError,
} from "@/lib/services/interaction-lazy-cache";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getAuthenticatedUser } from "@/lib/supabase/server";

export const maxDuration = 60;

const batchCheckRequestSchema = z.object({
  continuationToken: z.string().min(10, "Token sesi batch tidak valid."),
  pairs: z
    .array(pendingInteractionPairSchema)
    .min(1, "Minimal 1 pasangan obat diperlukan.")
    .max(
      INTERACTION_PROGRESSIVE_BATCH_SIZE,
      `Maksimal ${INTERACTION_PROGRESSIVE_BATCH_SIZE} pasangan obat per batch.`,
    ),
});

/**
 * Memastikan seluruh pasangan unik (`pairKey`), terurut alfabetis ketat, cocok dengan
 * `drugANorm::drugBNorm`, dan merekonstruksi ulang seluruh field kanonik dari server
 * agar klien tidak dapat memanipulasi nama/USAN/searchTerms di balik token valid.
 */
function canonicalizeBatchPairs(
  pairs: readonly PendingInteractionPair[],
): PendingInteractionPair[] | null {
  const seenPairKeys = new Set<string>();
  const canonicalPairs: PendingInteractionPair[] = [];

  for (const pair of pairs) {
    if (pair.drugANorm >= pair.drugBNorm) {
      return null;
    }
    if (pair.pairKey !== `${pair.drugANorm}::${pair.drugBNorm}`) {
      return null;
    }
    if (seenPairKeys.has(pair.pairKey)) {
      return null;
    }
    seenPairKeys.add(pair.pairKey);

    const canonical = buildCanonicalInteractionPair(
      pair.drugANorm,
      pair.drugBNorm,
    );
    if (!canonical || canonical.pairKey !== pair.pairKey) {
      return null;
    }

    canonicalPairs.push({
      drugANorm: canonical.drugANorm,
      drugBNorm: canonical.drugBNorm,
      drugADisplay: canonical.drugADisplay,
      drugBDisplay: canonical.drugBDisplay,
      drugAUsan: canonical.drugAUsan,
      drugBUsan: canonical.drugBUsan,
      drugASearchTerms: canonical.drugASearchTerms,
      drugBSearchTerms: canonical.drugBSearchTerms,
      pairKey: canonical.pairKey,
      drugASourceBrands: pair.drugASourceBrands,
      drugBSourceBrands: pair.drugBSourceBrands,
    });
  }

  return canonicalPairs;
}

export async function POST(request: Request) {
  const authUser = await getAuthenticatedUser(request);
  if (!authUser) {
    return NextResponse.json(
      {
        code: "AUTH_REQUIRED",
        action: "LOGIN",
        featureKey: "interaction_check",
        error:
          "Masuk ke akun Appoteker terlebih dahulu untuk melanjutkan pemeriksaan interaksi.",
      },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { code: "INVALID_JSON", error: "Format body JSON tidak valid." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const parsed = batchCheckRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        code: "VALIDATION_ERROR",
        error: "Permintaan batch pemeriksaan interaksi tidak valid.",
      },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const canonicalPairs = canonicalizeBatchPairs(parsed.data.pairs);
  if (!canonicalPairs) {
    return NextResponse.json(
      {
        code: "VALIDATION_ERROR",
        error: "Pasangan obat dalam batch tidak valid atau mengandung duplikat.",
      },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  try {
    const verified = verifyInteractionBatchToken({
      token: parsed.data.continuationToken,
      expectedUserId: authUser.id,
      requestedPairKeys: canonicalPairs.map((pair) => pair.pairKey),
    });

    if (!verified.ok) {
      return NextResponse.json(
        {
          code: "INVALID_BATCH_TOKEN",
          error:
            "Sesi pemeriksaan bertahap sudah kedaluwarsa atau tidak valid. Tekan Periksa Interaksi kembali untuk memulai sesi baru.",
        },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      );
    }

    const access = await resolveAiAccess({
      featureKey: "interaction_check",
      request,
      skipQuotaConsumption: true,
    });

    if (!access.ok) {
      return createAiAccessErrorResponse(access);
    }

    const supabaseAdmin = createSupabaseAdminClient();
    const groundingDeps = createDefaultInteractionLazyCacheDeps(supabaseAdmin);

    const interactions = await resolvePendingInteractionBatch(
      canonicalPairs,
      access.apiKey,
      groundingDeps,
    );

    return NextResponse.json(
      { interactions },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error: unknown) {
    if (isGeminiProviderAuthError(error)) {
      return NextResponse.json(
        {
          code: "INVALID_BYOK_KEY",
          action: "OPEN_BYOK_MODAL",
          featureKey: "interaction_check",
          error:
            "Kunci API Gemini (BYOK) Anda tidak valid atau ditolak oleh Google. Perbarui kunci melalui Pengaturan API Key (BYOK).",
        },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      );
    }

    const message =
      error instanceof Error ? error.message : "Terjadi kesalahan internal.";
    console.error("[POST /api/interactions/check/batch] Error:", message);

    return NextResponse.json(
      {
        code: "INTERNAL_ERROR",
        error: "Gagal memverifikasi batch pasangan interaksi obat.",
      },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
