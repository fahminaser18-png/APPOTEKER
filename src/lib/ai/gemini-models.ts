import { createGoogleGenerativeAI } from "@ai-sdk/google";

export type GeminiModelProfile = "reasoning" | "monograph";

export type GeminiThinkingConfig = {
  thinkingLevel: "minimal" | "low";
};

/**
 * Urutan prioritas model Gemini API Free Tier terpusat.
 * Seluruh fitur AI (reasoning & monograph) memprioritaskan `gemini-3.8-flash`
 * dengan fallback deterministik bila model sedang sibuk/tidak tersedia.
 */
export const GEMINI_FREE_TIER_MODEL_CHAINS: Readonly<
  Record<GeminiModelProfile, readonly string[]>
> = {
  reasoning: [
    "gemini-3.8-flash",
    "gemini-3.6-flash",
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
  ],
  monograph: [
    "gemini-3.8-flash",
    "gemini-3.6-flash",
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
  ],
} as const;

export const DEFAULT_GEMINI_FLASH_MODELS =
  GEMINI_FREE_TIER_MODEL_CHAINS.monograph;

/**
 * Mengembalikan konfigurasi `thinkingLevel` yang tepat untuk seri Gemini 3.8 / 3.6 / 3.5.
 * Model generasi 3.1 (tanpa dukungan thinkingLevel) menerima `undefined`.
 */
export function resolveThinkingConfigForGeminiModel(
  modelId: string,
): GeminiThinkingConfig | undefined {
  if (/^gemini-3\.[78]-flash$/.test(modelId)) {
    return { thinkingLevel: "low" };
  }

  if (
    /^gemini-3\.[56]-flash(?:-lite)?$/.test(modelId) ||
    modelId === "gemini-flash-lite-latest"
  ) {
    return { thinkingLevel: "minimal" };
  }

  return undefined;
}

export function resolveServerGeminiApiKey(
  env: Record<string, string | undefined> = process.env,
): string | null {
  const explicitKey = env.GEMINI_API_KEY?.trim();
  if (explicitKey) return explicitKey;

  const fallbackKey = env.GOOGLE_GENERATIVE_AI_API_KEY?.trim();
  if (fallbackKey) return fallbackKey;

  return null;
}

export function resolveGeminiModelCandidates(
  profile: GeminiModelProfile = "reasoning",
  env: Record<string, string | undefined> = process.env,
): string[] {
  const profileEnvKey =
    profile === "reasoning" ? "GEMINI_REASONING_MODEL" : "GEMINI_MONOGRAPH_MODEL";
  const profileOverride = env[profileEnvKey]?.trim();
  const flashOverride = env.GEMINI_FLASH_MODEL?.trim();
  const defaults = GEMINI_FREE_TIER_MODEL_CHAINS[profile];

  const ordered = [
    ...(profileOverride ? [profileOverride] : []),
    ...(flashOverride ? [flashOverride] : []),
    ...defaults,
  ];

  return Array.from(new Set(ordered.filter(Boolean)));
}

function extractHttpStatusCode(error: unknown): number | null {
  if (!error || typeof error !== "object") return null;
  const record = error as Record<string, unknown>;
  if (typeof record.statusCode === "number") return record.statusCode;
  if (typeof record.status === "number") return record.status;
  if (record.lastError) {
    const nested = extractHttpStatusCode(record.lastError);
    if (nested !== null) return nested;
  }
  if (record.cause) {
    return extractHttpStatusCode(record.cause);
  }
  return null;
}

/**
 * Menentukan apakah error model Gemini bersifat sementara/model-unavailable
 * dan layak dialihkan ke model cadangan berikutnya.
 * Error autentikasi kunci (401/403) TIDAK pernah ditelan diam-diam.
 */
export function isRecoverableGeminiModelError(error: unknown): boolean {
  const statusCode = extractHttpStatusCode(error);
  if (statusCode !== null) {
    if ([401, 403].includes(statusCode)) return false;
    if ([404, 429, 500, 502, 503, 504].includes(statusCode)) return true;
  }

  if (error instanceof Error) {
    if (error.name === "AbortError" || error.name === "TimeoutError") {
      return true;
    }
    const msg = error.message.toLowerCase();
    if (
      msg.includes("no longer available") ||
      msg.includes("not found") ||
      msg.includes("high demand") ||
      msg.includes("unavailable") ||
      msg.includes("overloaded") ||
      msg.includes("aborted due to timeout")
    ) {
      return true;
    }
  }

  return false;
}

export async function runWithGeminiModelFallback<T>(
  modelIds: readonly string[],
  runner: (
    modelId: string,
    thinkingConfig: GeminiThinkingConfig | undefined,
  ) => Promise<T>,
  options?: {
    logTag?: string;
    deprioritizeModelIds?: readonly string[];
    onModelError?: (modelId: string, error: unknown) => void;
  },
): Promise<T> {
  if (modelIds.length === 0) {
    throw new Error("Daftar model Gemini tidak boleh kosong.");
  }

  let orderedModelIds = modelIds;
  if (options?.deprioritizeModelIds && options.deprioritizeModelIds.length > 0) {
    const deprioritized = new Set(options.deprioritizeModelIds);
    const primary = modelIds.filter((id) => !deprioritized.has(id));
    const secondary = modelIds.filter((id) => deprioritized.has(id));
    orderedModelIds = [...primary, ...secondary];
  }

  const logTag = options?.logTag ?? "gemini-models";
  let lastError: unknown = null;

  for (let i = 0; i < orderedModelIds.length; i++) {
    const modelId = orderedModelIds[i];
    const thinkingConfig = resolveThinkingConfigForGeminiModel(modelId);
    try {
      return await runner(modelId, thinkingConfig);
    } catch (error: unknown) {
      lastError = error;
      const recoverable = isRecoverableGeminiModelError(error);
      if (recoverable) {
        options?.onModelError?.(modelId, error);
      }
      const hasNext = i < orderedModelIds.length - 1;
      if (!hasNext || !recoverable) {
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      console.warn(
        `[${logTag}] Model Gemini "${modelId}" tidak tersedia/sibuk (${message}). Beralih ke model cadangan "${orderedModelIds[i + 1]}".`,
      );
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error("Seluruh model Gemini cadangan gagal merespons.");
}

export async function runGeminiProfileWithFallback<T>(
  profile: GeminiModelProfile,
  runner: (context: {
    modelId: string;
    thinkingConfig: GeminiThinkingConfig | undefined;
  }) => Promise<T>,
  options?: {
    env?: Record<string, string | undefined>;
    logTag?: string;
    deprioritizeModelIds?: readonly string[];
    onModelError?: (modelId: string, error: unknown) => void;
  },
): Promise<T> {
  const candidates = resolveGeminiModelCandidates(profile, options?.env);
  return runWithGeminiModelFallback(
    candidates,
    (modelId, thinkingConfig) => runner({ modelId, thinkingConfig }),
    {
      logTag: options?.logTag ?? `gemini-${profile}`,
      deprioritizeModelIds: options?.deprioritizeModelIds,
      onModelError: options?.onModelError,
    },
  );
}

/**
 * Membuat instance provider Google Gemini dari kunci API (BYOK atau server) di memori.
 * DILARANG mencatat kunci API ke log maupun menyimpannya ke database.
 */
export function createGeminiGoogleProvider(apiKey: string) {
  return createGoogleGenerativeAI({ apiKey });
}
