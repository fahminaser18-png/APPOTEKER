import { isSyntacticallyValidGeminiKey } from "./ai-access";

const GEMINI_MODELS_VERIFY_URL =
  "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1";
const VERIFY_TIMEOUT_MS = 8_000;

export type ByokVerifyErrorCode =
  | "INVALID_FORMAT"
  | "INVALID_API_KEY"
  | "API_KEY_FORBIDDEN"
  | "API_KEY_QUOTA_EXCEEDED"
  | "VERIFICATION_UNAVAILABLE";

export type ByokVerifyResult =
  | {
      valid: true;
      status: 200;
      message: string;
    }
  | {
      valid: false;
      status: 400 | 403 | 429 | 503;
      code: ByokVerifyErrorCode;
      error: string;
    };

/**
 * Memverifikasi keabsahan Gemini API Key milik pengguna secara live ke Google Generative Language API.
 * Kunci dikirim melalui header `x-goog-api-key` (bukan query string URL) dan TIDAK PERNAH dicatat ke log.
 */
export async function verifyGeminiByokKey(
  rawApiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ByokVerifyResult> {
  const apiKey = rawApiKey.trim();

  if (!isSyntacticallyValidGeminiKey(apiKey)) {
    return {
      valid: false,
      status: 400,
      code: "INVALID_FORMAT",
      error:
        "Format kunci API Gemini tidak valid. Pastikan Anda menyalin seluruh kunci tanpa spasi tambahan.",
    };
  }

  let response: Response;
  try {
    response = await fetchImpl(GEMINI_MODELS_VERIFY_URL, {
      method: "GET",
      headers: {
        "x-goog-api-key": apiKey,
        Accept: "application/json",
      },
      cache: "no-store",
      signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
    });
  } catch {
    return {
      valid: false,
      status: 503,
      code: "VERIFICATION_UNAVAILABLE",
      error:
        "Tidak dapat terhubung ke server verifikasi Gemini saat ini. Periksa koneksi internet lalu coba kembali.",
    };
  }

  if (response.ok) {
    const payload = (await response.json().catch(() => null)) as
      | { models?: unknown }
      | null;

    if (payload && Array.isArray(payload.models)) {
      return {
        valid: true,
        status: 200,
        message: "Kunci API Gemini berhasil diverifikasi dan siap digunakan.",
      };
    }

    return {
      valid: true,
      status: 200,
      message: "Kunci API Gemini berhasil diverifikasi.",
    };
  }

  const errorPayload = (await response.json().catch(() => null)) as {
    error?: { status?: string; message?: string };
  } | null;
  const providerStatus = errorPayload?.error?.status ?? "";
  const providerMessage = errorPayload?.error?.message ?? "";

  if (
    response.status === 400 ||
    response.status === 401 ||
    /API_KEY_INVALID|invalid.*api.*key|unauthenticated/i.test(
      `${providerStatus} ${providerMessage}`,
    )
  ) {
    return {
      valid: false,
      status: 400,
      code: "INVALID_API_KEY",
      error:
        "Kunci API Gemini tidak valid atau sudah dicabut. Buat kunci baru di Google AI Studio lalu coba kembali.",
    };
  }

  if (response.status === 403) {
    return {
      valid: false,
      status: 403,
      code: "API_KEY_FORBIDDEN",
      error:
        "Kunci API ini tidak memiliki izin akses untuk layanan Gemini. Periksa pembatasan kunci di Google AI Studio.",
    };
  }

  if (response.status === 429) {
    return {
      valid: false,
      status: 429,
      code: "API_KEY_QUOTA_EXCEEDED",
      error:
        "Batas kuota sementara pada kunci API Gemini Anda sedang tercapai. Tunggu beberapa saat lalu coba kembali.",
    };
  }

  return {
    valid: false,
    status: 503,
    code: "VERIFICATION_UNAVAILABLE",
    error:
      "Layanan verifikasi Google Gemini sedang sibuk. Silakan ulangi beberapa saat lagi.",
  };
}
