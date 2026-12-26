import { NextResponse } from "next/server";
import {
  AiAccessDeniedError,
  createAiAccessErrorResponse,
  resolveAiAccess,
} from "@/lib/auth/ai-access";
import {
  createDefaultInteractionEngineDeps,
  INTERACTION_PROGRESSIVE_BATCH_SIZE,
  interactionCheckRequestSchema,
  runInteractionCheck,
  type ResolvedAiAccessForInteraction,
} from "@/lib/clinical/interaction-engine";
import {
  createContextualSessionToken,
  createInteractionBatchToken,
} from "@/lib/clinical/interaction-batch-token";
import { isGeminiProviderAuthError } from "@/lib/services/interaction-lazy-cache";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getAuthenticatedUser } from "@/lib/supabase/server";

export const maxDuration = 60;

export async function POST(request: Request) {
  // 1. Wajib sesi login Supabase aktif
  const authUser = await getAuthenticatedUser(request);
  if (!authUser) {
    return NextResponse.json(
      {
        code: "AUTH_REQUIRED",
        action: "LOGIN",
        featureKey: "interaction_check",
        error:
          "Masuk ke akun Appoteker terlebih dahulu untuk memeriksa interaksi obat.",
      },
      {
        status: 401,
        headers: { "Cache-Control": "no-store" },
      },
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      {
        code: "INVALID_JSON",
        error: "Format body JSON tidak valid.",
      },
      {
        status: 400,
        headers: { "Cache-Control": "no-store" },
      },
    );
  }

  const parsed = interactionCheckRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        code: "VALIDATION_ERROR",
        error: "Daftar obat untuk pemeriksaan interaksi tidak valid.",
        details: parsed.error.issues.map((issue) => ({
          field: issue.path.join("."),
          message: issue.message,
        })),
      },
      {
        status: 400,
        headers: { "Cache-Control": "no-store" },
      },
    );
  }

  try {
    const supabaseAdmin = createSupabaseAdminClient();

    // Memoized per-request: memastikan resolveAiAccess({ featureKey: "interaction_check" })
    // dipanggil HANYA 1 KALI jika terdapat minimal 1 pasangan cache miss (0 kali bila semua cache hit).
    let aiAccessPromise: Promise<ResolvedAiAccessForInteraction> | null = null;
    const resolveAiAccessOnce = (): Promise<ResolvedAiAccessForInteraction> => {
      if (!aiAccessPromise) {
        aiAccessPromise = (async () => {
          const access = await resolveAiAccess({
            featureKey: "interaction_check",
            request,
          });
          if (!access.ok) {
            throw new AiAccessDeniedError(access);
          }
          return {
            apiKey: access.apiKey,
            quota: access.quota,
          };
        })();
      }
      return aiAccessPromise;
    };

    const deps = createDefaultInteractionEngineDeps(supabaseAdmin, {
      resolveAiAccess: resolveAiAccessOnce,
    });

    const result = await runInteractionCheck(parsed.data, deps);

    if (result.pendingPairs && result.pendingPairs.length > 0) {
      result.continuationToken = createInteractionBatchToken({
        userId: authUser.id,
        pairKeys: result.pendingPairs.map((pair) => pair.pairKey),
      });
      result.batchSize = INTERACTION_PROGRESSIVE_BATCH_SIZE;
    }

    if (result.resolvedIngredients.length > 0) {
      result.contextualSessionToken = createContextualSessionToken({
        userId: authUser.id,
        drugNorms: result.resolvedIngredients.map((entry) => entry.norm),
        quotaConsumed: result.aiAccessUsed,
      });
    }

    return NextResponse.json(result, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error: unknown) {
    if (error instanceof AiAccessDeniedError) {
      return createAiAccessErrorResponse(error.denied);
    }

    if (isGeminiProviderAuthError(error)) {
      return NextResponse.json(
        {
          code: "INVALID_BYOK_KEY",
          action: "OPEN_BYOK_MODAL",
          featureKey: "interaction_check",
          error:
            "Kunci API Gemini (BYOK) Anda tidak valid atau ditolak oleh Google. Perbarui kunci melalui Pengaturan API Key (BYOK).",
        },
        {
          status: 403,
          headers: { "Cache-Control": "no-store" },
        },
      );
    }

    const message =
      error instanceof Error ? error.message : "Terjadi kesalahan internal.";
    console.error("[POST /api/interactions/check] Error:", message);

    return NextResponse.json(
      {
        code: "INTERNAL_ERROR",
        error: "Gagal menjalankan pemeriksaan interaksi obat.",
      },
      {
        status: 500,
        headers: { "Cache-Control": "no-store" },
      },
    );
  }
}
