import { NextResponse } from "next/server";
import { z } from "zod";
import {
  createAiAccessErrorResponse,
  resolveAiAccess,
} from "@/lib/auth/ai-access";
import {
  CONTEXTUAL_BATCH_SIZE,
  CONTEXTUAL_INTERACTION_TYPES,
  pendingContextualDrugSchema,
  type ContextualDrugOutcome,
  type ContextualInteractionResponse,
  type PendingContextualDrug,
} from "@/lib/clinical/contextual-interactions";
import { normalizeDrugIngredient } from "@/lib/clinical/drug-name-aliases";
import {
  createContextualSessionToken,
  verifyContextualSessionToken,
} from "@/lib/clinical/interaction-batch-token";
import {
  INTERACTION_CLINICAL_DISCLAIMER,
  MAX_INTERACTION_ITEMS_SERVER_SAFETY_CAP,
} from "@/lib/clinical/interaction-engine";
import {
  createDefaultContextualLazyCacheDeps,
  fetchCachedContextualBatch,
  isContextualCacheStale,
  mapCachedContextualRowToOutcome,
  resolveContextualDrugsWithConcurrency,
} from "@/lib/services/contextual-interaction-lazy-cache";
import { isGeminiProviderAuthError } from "@/lib/services/interaction-lazy-cache";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getAuthenticatedUser } from "@/lib/supabase/server";

export const maxDuration = 60;

const contextualRequestSchema = z.object({
  type: z.enum(CONTEXTUAL_INTERACTION_TYPES),
  sessionToken: z.string().min(10, "Token sesi pemeriksaan tidak valid."),
  drugs: z
    .array(pendingContextualDrugSchema)
    .min(1, "Minimal 1 zat aktif diperlukan.")
    .max(
      MAX_INTERACTION_ITEMS_SERVER_SAFETY_CAP,
      `Maksimal ${MAX_INTERACTION_ITEMS_SERVER_SAFETY_CAP} zat aktif per permintaan.`,
    ),
  batchMode: z.enum(["full", "progressive"]).optional().default("progressive"),
});

function sanitizeErrorForLog(error: unknown): string {
  const raw =
    error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return raw
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, "[REDACTED_KEY]")
    .replace(/\b((?:api_key|key)=)[^&\s]+/gi, "$1[REDACTED]")
    .replace(
      /(x-(?:goog-api|byok-gemini(?:-api)?|gemini-api)-key["']?\s*[:=]\s*["']?)[^\s,;'"}\]]+/gi,
      "$1[REDACTED]",
    );
}

/**
 * Deduplicates requested drugs by lowercase `drugNorm`, rejects non-canonical or
 * invalid `drugNorm` values, and reconstructs canonical `displayName`, `usanName`,
 * and `searchTerms` server-side to prevent client tampering.
 */
function canonicalizeContextualDrugs(
  drugs: readonly PendingContextualDrug[],
): PendingContextualDrug[] | null {
  const seen = new Set<string>();
  const out: PendingContextualDrug[] = [];

  for (const drug of drugs) {
    const key = drug.drugNorm.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);

    const normalized = normalizeDrugIngredient(key);
    if (!normalized || normalized.norm !== key) {
      return null;
    }

    out.push({
      drugNorm: normalized.norm,
      displayName: normalized.displayName,
      usanName: normalized.usanName,
      searchTerms: normalized.searchTerms,
      sourceBrands: drug.sourceBrands,
    });
  }

  return out.length > 0 ? out : null;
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
          "Masuk ke akun Appoteker terlebih dahulu untuk memeriksa interaksi obat.",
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

  const parsed = contextualRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        code: "VALIDATION_ERROR",
        error: "Permintaan pemeriksaan interaksi kontekstual tidak valid.",
      },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const canonicalDrugs = canonicalizeContextualDrugs(parsed.data.drugs);
  if (!canonicalDrugs) {
    return NextResponse.json(
      {
        code: "VALIDATION_ERROR",
        error: "Daftar zat aktif tidak valid.",
      },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  try {
    const verified = verifyContextualSessionToken({
      token: parsed.data.sessionToken,
      expectedUserId: authUser.id,
      requestedDrugNorms: canonicalDrugs.map((d) => d.drugNorm),
    });

    if (!verified.ok) {
      return NextResponse.json(
        {
          code: "INVALID_BATCH_TOKEN",
          error:
            "Sesi pemeriksaan sudah berakhir atau tidak valid. Jalankan Periksa Interaksi kembali untuk memulai sesi baru.",
        },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      );
    }

    const supabaseAdmin = createSupabaseAdminClient();
    const cachedRows = await fetchCachedContextualBatch(
      supabaseAdmin,
      parsed.data.type,
      canonicalDrugs.map((d) => d.drugNorm),
    );
    const cachedMap = new Map(cachedRows.map((row) => [row.drug_norm, row]));

    const drugResults: ContextualDrugOutcome[] = [];
    const missingDrugs: PendingContextualDrug[] = [];
    const nowMs = Date.now();

    for (const drug of canonicalDrugs) {
      const cached = cachedMap.get(drug.drugNorm);
      if (cached && !isContextualCacheStale(cached.verified_at, nowMs)) {
        drugResults.push(mapCachedContextualRowToOutcome(cached, drug));
      } else {
        missingDrugs.push(drug);
      }
    }

    if (missingDrugs.length === 0) {
      const payload: ContextualInteractionResponse = {
        type: parsed.data.type,
        drugResults,
        pendingDrugs: [],
        batchSize: CONTEXTUAL_BATCH_SIZE,
        aiAccessUsed: false,
        quota: null,
        disclaimer: INTERACTION_CLINICAL_DISCLAIMER,
      };
      return NextResponse.json(payload, {
        status: 200,
        headers: { "Cache-Control": "no-store" },
      });
    }

    const access = await resolveAiAccess({
      featureKey: "interaction_check",
      request,
      skipQuotaConsumption: verified.quotaConsumed,
    });
    if (!access.ok) {
      return createAiAccessErrorResponse(access);
    }

    const refreshedSessionToken = !verified.quotaConsumed
      ? createContextualSessionToken({
          userId: authUser.id,
          drugNorms: Array.from(verified.allowedDrugNorms),
          quotaConsumed: true,
        })
      : null;

    // Progressive mode when > CONTEXTUAL_BATCH_SIZE uncached drugs: return cache hits + pendingDrugs
    if (
      parsed.data.batchMode === "progressive" &&
      missingDrugs.length > CONTEXTUAL_BATCH_SIZE
    ) {
      const payload: ContextualInteractionResponse = {
        type: parsed.data.type,
        drugResults,
        pendingDrugs: missingDrugs,
        batchSize: CONTEXTUAL_BATCH_SIZE,
        aiAccessUsed: true,
        quota: access.quota,
        ...(refreshedSessionToken ? { refreshedSessionToken } : {}),
        disclaimer: INTERACTION_CLINICAL_DISCLAIMER,
      };
      return NextResponse.json(payload, {
        status: 200,
        headers: { "Cache-Control": "no-store" },
      });
    }

    const deps = createDefaultContextualLazyCacheDeps(supabaseAdmin);
    const resolvedMissing = await resolveContextualDrugsWithConcurrency({
      drugs: missingDrugs,
      type: parsed.data.type,
      apiKey: access.apiKey,
      deps,
    });

    const payload: ContextualInteractionResponse = {
      type: parsed.data.type,
      drugResults: [...drugResults, ...resolvedMissing],
      pendingDrugs: [],
      batchSize: CONTEXTUAL_BATCH_SIZE,
      aiAccessUsed: true,
      quota: access.quota,
      ...(refreshedSessionToken ? { refreshedSessionToken } : {}),
      disclaimer: INTERACTION_CLINICAL_DISCLAIMER,
    };

    return NextResponse.json(payload, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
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

    console.error(
      "[POST /api/interactions/contextual] Error:",
      sanitizeErrorForLog(error),
    );
    return NextResponse.json(
      {
        code: "INTERNAL_ERROR",
        error: "Gagal memeriksa interaksi obat kontekstual.",
      },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
