import { describe, expect, it, vi } from "vitest";
import {
  GEMINI_FREE_TIER_MODEL_CHAINS,
  isRecoverableGeminiModelError,
  resolveGeminiModelCandidates,
  resolveServerGeminiApiKey,
  resolveThinkingConfigForGeminiModel,
  runGeminiProfileWithFallback,
} from "@/lib/ai/gemini-models";

describe("gemini-models centralized router", () => {
  it("prioritizes gemini-3.8-flash -> gemini-3.6-flash -> gemini-3.5-flash-lite -> gemini-3.1-flash-lite for both reasoning and monograph profiles", () => {
    const expectedOrder = [
      "gemini-3.8-flash",
      "gemini-3.6-flash",
      "gemini-3.5-flash-lite",
      "gemini-3.1-flash-lite",
    ];

    expect(GEMINI_FREE_TIER_MODEL_CHAINS.reasoning).toEqual(expectedOrder);
    expect(GEMINI_FREE_TIER_MODEL_CHAINS.monograph).toEqual(expectedOrder);
    expect(resolveGeminiModelCandidates("reasoning", {})).toEqual(expectedOrder);
    expect(resolveGeminiModelCandidates("monograph", {})).toEqual(expectedOrder);
  });

  it("prepends optional env overrides without duplicating fallback models", () => {
    expect(
      resolveGeminiModelCandidates("reasoning", {
        GEMINI_REASONING_MODEL: "gemini-3.6-flash",
      }),
    ).toEqual([
      "gemini-3.6-flash",
      "gemini-3.8-flash",
      "gemini-3.5-flash-lite",
      "gemini-3.1-flash-lite",
    ]);

    expect(
      resolveGeminiModelCandidates("monograph", {
        GEMINI_FLASH_MODEL: "gemini-3.8-flash",
      }),
    ).toEqual([
      "gemini-3.8-flash",
      "gemini-3.6-flash",
      "gemini-3.5-flash-lite",
      "gemini-3.1-flash-lite",
    ]);
  });

  it("assigns proper thinkingLevel per model generation (3.8 low, 3.6/3.5 minimal, 3.1 undefined)", () => {
    expect(resolveThinkingConfigForGeminiModel("gemini-3.8-flash")).toEqual({
      thinkingLevel: "low",
    });
    expect(resolveThinkingConfigForGeminiModel("gemini-3.6-flash")).toEqual({
      thinkingLevel: "minimal",
    });
    expect(resolveThinkingConfigForGeminiModel("gemini-3.5-flash-lite")).toEqual(
      {
        thinkingLevel: "minimal",
      },
    );
    expect(
      resolveThinkingConfigForGeminiModel("gemini-3.1-flash-lite"),
    ).toBeUndefined();
  });

  it("resolves server API key from GEMINI_API_KEY before GOOGLE_GENERATIVE_AI_API_KEY", () => {
    expect(
      resolveServerGeminiApiKey({
        GEMINI_API_KEY: "  primary-key  ",
        GOOGLE_GENERATIVE_AI_API_KEY: "fallback-key",
      }),
    ).toBe("primary-key");
    expect(
      resolveServerGeminiApiKey({
        GOOGLE_GENERATIVE_AI_API_KEY: "  fallback-key  ",
      }),
    ).toBe("fallback-key");
    expect(resolveServerGeminiApiKey({})).toBeNull();
  });

  it("falls back deterministically through the full free-tier chain with proper thinkingConfig on recoverable errors", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const attempts: Array<{ modelId: string; thinkingLevel?: string }> = [];

    try {
      const result = await runGeminiProfileWithFallback(
        "reasoning",
        async ({ modelId, thinkingConfig }) => {
          attempts.push({
            modelId,
            thinkingLevel: thinkingConfig?.thinkingLevel,
          });

          if (modelId === "gemini-3.8-flash") {
            const err = new Error("High demand");
            (err as Error & { statusCode?: number }).statusCode = 503;
            throw err;
          }
          if (modelId === "gemini-3.6-flash") {
            const err = new Error("Rate limited");
            (err as Error & { statusCode?: number }).statusCode = 429;
            throw err;
          }
          if (modelId === "gemini-3.5-flash-lite") {
            const err = new Error("Not found");
            (err as Error & { statusCode?: number }).statusCode = 404;
            throw err;
          }

          return { ok: true, modelId };
        },
        { env: {} },
      );

      expect(result).toEqual({ ok: true, modelId: "gemini-3.1-flash-lite" });
      expect(attempts).toEqual([
        { modelId: "gemini-3.8-flash", thinkingLevel: "low" },
        { modelId: "gemini-3.6-flash", thinkingLevel: "minimal" },
        { modelId: "gemini-3.5-flash-lite", thinkingLevel: "minimal" },
        { modelId: "gemini-3.1-flash-lite", thinkingLevel: undefined },
      ]);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("stops immediately on non-recoverable 401/403 API key errors without falling back", async () => {
    const attempts: string[] = [];

    await expect(
      runGeminiProfileWithFallback(
        "monograph",
        async ({ modelId }) => {
          attempts.push(modelId);
          const err = new Error("API key not valid");
          (err as Error & { statusCode?: number }).statusCode = 403;
          throw err;
        },
        { env: {} },
      ),
    ).rejects.toThrow(/API key not valid/);

    expect(attempts).toEqual(["gemini-3.8-flash"]);
    expect(isRecoverableGeminiModelError({ statusCode: 401 })).toBe(false);
    expect(isRecoverableGeminiModelError({ statusCode: 403 })).toBe(false);
    expect(isRecoverableGeminiModelError({ statusCode: 429 })).toBe(true);
    expect(isRecoverableGeminiModelError({ statusCode: 503 })).toBe(true);
  });

  it("moves deprioritizeModelIds to the end of the chain and notifies onModelError for recoverable failures", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const attempts: string[] = [];
    const failedModels: string[] = [];

    try {
      const result = await runGeminiProfileWithFallback(
        "monograph",
        async ({ modelId }) => {
          attempts.push(modelId);
          if (modelId === "gemini-3.5-flash-lite") {
            const err = new Error("Busy");
            (err as Error & { statusCode?: number }).statusCode = 503;
            throw err;
          }
          return { ok: true, modelId };
        },
        {
          env: {},
          deprioritizeModelIds: ["gemini-3.8-flash", "gemini-3.6-flash"],
          onModelError: (modelId) => {
            failedModels.push(modelId);
          },
        },
      );

      expect(result).toEqual({ ok: true, modelId: "gemini-3.1-flash-lite" });
      expect(attempts).toEqual([
        "gemini-3.5-flash-lite",
        "gemini-3.1-flash-lite",
      ]);
      expect(failedModels).toEqual(["gemini-3.5-flash-lite"]);
    } finally {
      warnSpy.mockRestore();
    }
  });
});
