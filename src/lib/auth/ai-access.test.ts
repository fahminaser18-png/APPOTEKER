import { describe, expect, it, vi } from "vitest";
import {
  AiAccessDeniedError,
  BYOK_GEMINI_HEADER,
  createAiAccessErrorResponse,
  resolveAiAccess,
} from "@/lib/auth/ai-access";
import { verifyGeminiByokKey } from "@/lib/auth/byok-verify";
import {
  QUOTA_RESET_AT_LABEL,
  resolveFeatureKeyFromPathname,
} from "@/lib/auth/features";
import type { UserProfileRecord } from "@/lib/auth/profile";
import { mapSupabaseAuthError, sanitizeNextPath } from "@/lib/auth/redirect";
import {
  discoverGenericDrug,
  type ActiveIngredientRecord,
  type DrugLazyCacheDeps,
} from "@/lib/services/drug-lazy-cache";
import {
  hasSupabaseAuthCookie,
  isUnauthenticatedAllowedPath,
} from "@/lib/supabase/proxy";

function makeRequest(headers?: HeadersInit): Request {
  return new Request("https://appoteker.id/api/drugs/discover", {
    method: "POST",
    headers,
  });
}

function makeProfile(
  overrides: Partial<UserProfileRecord> = {},
): UserProfileRecord {
  return {
    id: "user-123",
    full_name: "apt. Rina Wijaya",
    role: "user",
    tier: "free",
    pro_expires_at: null,
    ...overrides,
  };
}

describe("resolveAiAccess() — Wajib Login, Wajib BYOK (Free), Kuota 3x/Fitur/Hari", () => {
  it("Tamu (belum login): mengembalikan HTTP 401 AUTH_REQUIRED bahkan jika mengirim header BYOK", async () => {
    const getUserProfile = vi.fn();
    const consumeDailyFeatureQuota = vi.fn();
    const getServerGeminiApiKey = vi.fn(() => "server-key");

    const resultNoHeader = await resolveAiAccess(
      { featureKey: "drug_info", request: makeRequest() },
      {
        getAuthenticatedUser: vi.fn(async () => null),
        getUserProfile,
        consumeDailyFeatureQuota,
        getServerGeminiApiKey,
      },
    );

    expect(resultNoHeader.ok).toBe(false);
    if (!resultNoHeader.ok) {
      expect(resultNoHeader.status).toBe(401);
      expect(resultNoHeader.code).toBe("AUTH_REQUIRED");
      expect(resultNoHeader.action).toBe("LOGIN");
    }

    const resultWithByokHeader = await resolveAiAccess(
      {
        featureKey: "scan_resep",
        request: makeRequest({
          [BYOK_GEMINI_HEADER]: "AIzaSyGuestKeyShouldStillRequireLogin",
        }),
      },
      {
        getAuthenticatedUser: vi.fn(async () => null),
        getUserProfile,
        consumeDailyFeatureQuota,
        getServerGeminiApiKey,
      },
    );

    expect(resultWithByokHeader.ok).toBe(false);
    if (!resultWithByokHeader.ok) {
      expect(resultWithByokHeader.status).toBe(401);
      expect(resultWithByokHeader.code).toBe("AUTH_REQUIRED");
    }

    expect(getUserProfile).not.toHaveBeenCalled();
    expect(consumeDailyFeatureQuota).not.toHaveBeenCalled();
    expect(getServerGeminiApiKey).not.toHaveBeenCalled();
  });

  it("Free tanpa BYOK: mengembalikan HTTP 403 BYOK_REQUIRED, DILARANG memakai GEMINI_API_KEY server dan tidak memotong kuota", async () => {
    const consumeDailyFeatureQuota = vi.fn();
    const getServerGeminiApiKey = vi.fn(() => "server-secret-must-not-be-used");

    const result = await resolveAiAccess(
      { featureKey: "drug_info", request: makeRequest() },
      {
        getAuthenticatedUser: vi.fn(async () => ({
          id: "free-user-1",
          email: "free@apotek.id",
        })),
        getUserProfile: vi.fn(async () =>
          makeProfile({ id: "free-user-1", role: "user", tier: "free" }),
        ),
        consumeDailyFeatureQuota,
        getServerGeminiApiKey,
      },
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(403);
      expect(result.code).toBe("BYOK_REQUIRED");
      expect(result.action).toBe("OPEN_BYOK_MODAL");
      expect(result.featureKey).toBe("drug_info");

      const res = createAiAccessErrorResponse(result);
      expect(res.status).toBe(403);
      expect(res.headers.get("Cache-Control")).toBe("no-store");
      const json = (await res.json()) as Record<string, unknown>;
      expect(json.code).toBe("BYOK_REQUIRED");
    }

    expect(getServerGeminiApiKey).not.toHaveBeenCalled();
    expect(consumeDailyFeatureQuota).not.toHaveBeenCalled();
  });

  it("Free dengan BYOK & kuota harian cukup: memakai kunci BYOK di memori tanpa log, memotong kuota atomik 3x/fitur/hari", async () => {
    const secretKey = "AIzaSyFreeUserByokSecret_DoNotLog_99";
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const getServerGeminiApiKey = vi.fn(() => "server-key-forbidden");
    const consumeDailyFeatureQuota = vi.fn(async () => ({
      allowed: true,
      used: 1,
      remaining: 2,
      limit: 3,
      resetDate: "2026-11-30",
    }));

    try {
      const result = await resolveAiAccess(
        {
          featureKey: "drp_pcne",
          request: makeRequest({ [BYOK_GEMINI_HEADER]: `  ${secretKey}  ` }),
        },
        {
          getAuthenticatedUser: vi.fn(async () => ({
            id: "free-user-2",
            email: "mahasiswa@farmasi.ac.id",
          })),
          getUserProfile: vi.fn(async () =>
            makeProfile({ id: "free-user-2", role: "user", tier: "free" }),
          ),
          consumeDailyFeatureQuota,
          getServerGeminiApiKey,
        },
      );

      expect(result).toEqual({
        ok: true,
        source: "byok",
        apiKey: secretKey,
        userId: "free-user-2",
        role: "user",
        tier: "free",
        featureKey: "drp_pcne",
        quota: {
          featureKey: "drp_pcne",
          used: 1,
          remaining: 2,
          limit: 3,
          resetAt: QUOTA_RESET_AT_LABEL,
          resetDate: "2026-11-30",
        },
      });

      expect(consumeDailyFeatureQuota).toHaveBeenCalledWith(
        "free-user-2",
        "drp_pcne",
        3,
      );
      expect(getServerGeminiApiKey).not.toHaveBeenCalled();

      const allLogs = [
        ...logSpy.mock.calls,
        ...warnSpy.mock.calls,
        ...errorSpy.mock.calls,
      ]
        .flat()
        .join(" ");
      expect(allLogs).not.toContain(secretKey);
    } finally {
      logSpy.mockRestore();
      warnSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  it("Free dengan BYOK & kuota harian habis (0/3): mengembalikan HTTP 429 DAILY_FEATURE_QUOTA_EXCEEDED dengan resetAt 00:00 WIB", async () => {
    const consumeDailyFeatureQuota = vi.fn(async () => ({
      allowed: false,
      used: 3,
      remaining: 0,
      limit: 3,
      resetDate: "2026-11-30",
    }));

    const result = await resolveAiAccess(
      {
        featureKey: "drug_info",
        request: makeRequest({
          [BYOK_GEMINI_HEADER]: "AIzaSyValidFreeByokKey_123456",
        }),
      },
      {
        getAuthenticatedUser: vi.fn(async () => ({
          id: "free-user-3",
          email: "apoteker@klinik.id",
        })),
        getUserProfile: vi.fn(async () =>
          makeProfile({ id: "free-user-3", role: "user", tier: "free" }),
        ),
        consumeDailyFeatureQuota,
        getServerGeminiApiKey: vi.fn(() => "server-key-forbidden"),
      },
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(429);
      expect(result.code).toBe("DAILY_FEATURE_QUOTA_EXCEEDED");
      expect(result.featureKey).toBe("drug_info");
      expect(result.limit).toBe(3);
      expect(result.resetAt).toBe("00:00 WIB");
      expect(result.quota).toEqual({
        featureKey: "drug_info",
        used: 3,
        remaining: 0,
        limit: 3,
        resetAt: "00:00 WIB",
        resetDate: "2026-11-30",
      });

      const response = createAiAccessErrorResponse(result);
      expect(response.status).toBe(429);
      const body = (await response.json()) as Record<string, unknown>;
      expect(body).toMatchObject({
        code: "DAILY_FEATURE_QUOTA_EXCEEDED",
        featureKey: "drug_info",
        limit: 3,
        resetAt: "00:00 WIB",
      });
    }
  });

  it("Free dengan format BYOK rusak: mengembalikan HTTP 400 INVALID_BYOK_KEY tanpa memotong kuota", async () => {
    const consumeDailyFeatureQuota = vi.fn();

    const result = await resolveAiAccess(
      {
        featureKey: "lit_review",
        request: makeRequest({ [BYOK_GEMINI_HEADER]: "key spasi" }),
      },
      {
        getAuthenticatedUser: vi.fn(async () => ({
          id: "free-user-4",
          email: "free4@apotek.id",
        })),
        getUserProfile: vi.fn(async () =>
          makeProfile({ id: "free-user-4", tier: "free" }),
        ),
        consumeDailyFeatureQuota,
      },
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(400);
      expect(result.code).toBe("INVALID_BYOK_KEY");
    }
    expect(consumeDailyFeatureQuota).not.toHaveBeenCalled();
  });

  it("Pro aktif: bebas batas 3x/hari dan fallback memakai GEMINI_API_KEY server bila tanpa BYOK", async () => {
    const consumeDailyFeatureQuota = vi.fn();
    const now = Date.parse("2026-11-29T12:00:00.000Z");

    const result = await resolveAiAccess(
      { featureKey: "scan_resep", request: makeRequest() },
      {
        getAuthenticatedUser: vi.fn(async () => ({
          id: "pro-1",
          email: "pro@apotek.id",
        })),
        getUserProfile: vi.fn(async () =>
          makeProfile({
            id: "pro-1",
            role: "user",
            tier: "pro",
            pro_expires_at: "2026-12-31T23:59:59.000Z",
          }),
        ),
        consumeDailyFeatureQuota,
        getServerGeminiApiKey: () => "server-gemini-key",
        now: () => now,
      },
    );

    expect(result).toEqual({
      ok: true,
      source: "pro_server",
      apiKey: "server-gemini-key",
      userId: "pro-1",
      role: "user",
      tier: "pro",
      featureKey: "scan_resep",
      quota: null,
    });
    expect(consumeDailyFeatureQuota).not.toHaveBeenCalled();
  });

  it("Admin: bebas batas 3x/hari, boleh memakai header BYOK jika dikirim atau fallback server key", async () => {
    const consumeDailyFeatureQuota = vi.fn();

    const serverResult = await resolveAiAccess(
      { featureKey: "drug_info", request: makeRequest() },
      {
        getAuthenticatedUser: vi.fn(async () => ({
          id: "admin-1",
          email: "admin@appoteker.id",
        })),
        getUserProfile: vi.fn(async () =>
          makeProfile({ id: "admin-1", role: "admin", tier: "free" }),
        ),
        consumeDailyFeatureQuota,
        getServerGeminiApiKey: () => "server-gemini-key",
      },
    );

    expect(serverResult).toEqual({
      ok: true,
      source: "admin_server",
      apiKey: "server-gemini-key",
      userId: "admin-1",
      role: "admin",
      tier: "admin",
      featureKey: "drug_info",
      quota: null,
    });

    const byokResult = await resolveAiAccess(
      {
        featureKey: "drug_info",
        request: makeRequest({
          [BYOK_GEMINI_HEADER]: "AIzaSyAdminPersonalByokKey_123",
        }),
      },
      {
        getAuthenticatedUser: vi.fn(async () => ({
          id: "admin-1",
          email: "admin@appoteker.id",
        })),
        getUserProfile: vi.fn(async () =>
          makeProfile({ id: "admin-1", role: "admin", tier: "free" }),
        ),
        consumeDailyFeatureQuota,
        getServerGeminiApiKey: vi.fn(() => "server-gemini-key"),
      },
    );

    expect(byokResult).toEqual({
      ok: true,
      source: "byok",
      apiKey: "AIzaSyAdminPersonalByokKey_123",
      userId: "admin-1",
      role: "admin",
      tier: "admin",
      featureKey: "drug_info",
      quota: null,
    });
    expect(consumeDailyFeatureQuota).not.toHaveBeenCalled();
  });

  it("Pro kedaluwarsa jatuh kembali menjadi Free (wajib BYOK -> 403 bila kosong)", async () => {
    const now = Date.parse("2026-11-29T12:00:00.000Z");
    const consumeDailyFeatureQuota = vi.fn();

    const result = await resolveAiAccess(
      { featureKey: "smart_calculator", request: makeRequest() },
      {
        getAuthenticatedUser: vi.fn(async () => ({
          id: "expired-pro",
          email: "expired@apotek.id",
        })),
        getUserProfile: vi.fn(async () =>
          makeProfile({
            id: "expired-pro",
            role: "user",
            tier: "pro",
            pro_expires_at: "2026-11-01T00:00:00.000Z",
          }),
        ),
        consumeDailyFeatureQuota,
        getServerGeminiApiKey: () => "server-key",
        now: () => now,
      },
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(403);
      expect(result.code).toBe("BYOK_REQUIRED");
    }
    expect(consumeDailyFeatureQuota).not.toHaveBeenCalled();
  });

  it("skipQuotaConsumption: true untuk akun Free dengan BYOK valid TIDAK memotong kuota ulang tetapi tetap menolak jika BYOK kosong", async () => {
    const consumeDailyFeatureQuota = vi.fn();

    // 1. Tanpa header BYOK -> tetap ditolak 403 BYOK_REQUIRED (dilarang fallback server key)
    const denied = await resolveAiAccess(
      {
        featureKey: "interaction_check",
        request: makeRequest(),
        skipQuotaConsumption: true,
      },
      {
        getAuthenticatedUser: vi.fn(async () => ({
          id: "free-batch-1",
          email: "freebatch@apotek.id",
        })),
        getUserProfile: vi.fn(async () =>
          makeProfile({ id: "free-batch-1", tier: "free" }),
        ),
        consumeDailyFeatureQuota,
        getServerGeminiApiKey: () => "server-key-forbidden",
      },
    );

    expect(denied.ok).toBe(false);
    if (!denied.ok) {
      expect(denied.status).toBe(403);
      expect(denied.code).toBe("BYOK_REQUIRED");
    }
    expect(consumeDailyFeatureQuota).not.toHaveBeenCalled();

    // 2. Dengan header BYOK valid -> diizinkan tanpa memotong kuota harian lagi
    const allowed = await resolveAiAccess(
      {
        featureKey: "interaction_check",
        request: makeRequest({
          [BYOK_GEMINI_HEADER]: "AIzaSyFreeBatchValidKey_123",
        }),
        skipQuotaConsumption: true,
      },
      {
        getAuthenticatedUser: vi.fn(async () => ({
          id: "free-batch-1",
          email: "freebatch@apotek.id",
        })),
        getUserProfile: vi.fn(async () =>
          makeProfile({ id: "free-batch-1", tier: "free" }),
        ),
        consumeDailyFeatureQuota,
        getServerGeminiApiKey: () => "server-key-forbidden",
      },
    );

    expect(allowed).toEqual({
      ok: true,
      source: "byok",
      apiKey: "AIzaSyFreeBatchValidKey_123",
      userId: "free-batch-1",
      role: "user",
      tier: "free",
      featureKey: "interaction_check",
      quota: null,
    });
    expect(consumeDailyFeatureQuota).not.toHaveBeenCalled();
  });
});

describe("drug-lazy-cache cache-hit vs cache-miss resolveAiApiKey gating", () => {
  function makeCachedIngredient(
    overrides: Partial<ActiveIngredientRecord> = {},
  ): ActiveIngredientRecord {
    return {
      id: "ing-1",
      slug: "paracetamol",
      inn_name: "Paracetamol",
      usan_name: "Acetaminophen",
      rxcui: "161",
      atc_code: "N02BE01",
      drug_class: "Analgesik",
      indications: "Nyeri dan demam",
      adult_dosing: "500 mg tiap 6 jam",
      pediatric_dosing: "10-15 mg/kg",
      renal_hepatic_adjustment: "Hati-hati gangguan hati",
      adverse_effects: null,
      pregnancy_profile: null,
      lactation_profile: null,
      raw_openfda_interactions: null,
      source_citations: [],
      needs_review: false,
      clinical_synced_at: "2026-11-20T00:00:00.000Z",
      ...overrides,
    };
  }

  it("melayani obat yang sudah ada di cache langsung dari DB tanpa memanggil resolveAiApiKey / BYOK", async () => {
    const resolveAiApiKey = vi.fn(async () => {
      throw new AiAccessDeniedError({
        ok: false,
        status: 403,
        code: "BYOK_REQUIRED",
        action: "OPEN_BYOK_MODAL",
        featureKey: "drug_info",
        error: "BYOK required",
        quota: null,
      });
    });

    const cached = makeCachedIngredient();
    const deps: DrugLazyCacheDeps = {
      findLocalIngredient: vi.fn(async () => cached),
      findLocalIngredientById: vi.fn(async () => cached),
      findLocalBrand: vi.fn(async () => null),
      upsertIngredient: vi.fn(),
      upsertSynonyms: vi.fn(),
      upsertBrandProduct: vi.fn(),
      upsertProductIngredients: vi.fn(),
      acquireLock: vi.fn(async () => true),
      releaseLock: vi.fn(async () => undefined),
      validateWithRxNav: vi.fn(async () => null),
      fetchOpenFdaByGeneric: vi.fn(async () => null),
      fetchOpenFdaByBrand: vi.fn(async () => null),
      fetchLactMed: vi.fn(async () => null),
      summarizeWithGemini: vi.fn(),
      resolveAiApiKey,
      sleep: vi.fn(async () => undefined),
      now: () => Date.parse("2026-11-29T00:00:00.000Z"),
    };

    const result = await discoverGenericDrug("Paracetamol", deps);
    expect(result.found).toBe(true);
    if (result.found) {
      expect(result.source).toBe("cache");
    }
    expect(resolveAiApiKey).not.toHaveBeenCalled();
    expect(deps.summarizeWithGemini).not.toHaveBeenCalled();
  });

  it("memanggil resolveAiApiKey pada cache miss dan meneruskan dynamic apiKey ke summarizeWithGemini", async () => {
    const byokKey = "AIzaSyDynamicDiscoveryKey_999";
    const resolveAiApiKey = vi.fn(async () => byokKey);
    const summarizeWithGemini = vi.fn(async () => ({
      drug_class: "Antihipertensi",
      indications: "Hipertensi.",
      adult_dosing: "5 mg sekali sehari.",
      pediatric_dosing: "Informasi tidak tersedia pada referensi",
      renal_hepatic_adjustment: "Mulai 2,5 mg pada gangguan hati.",
      adverse_effects: { common: ["Edema"], serious: [], summary: "Ringan." },
      lactation_profile: {
        safety_level: "Aman" as const,
        summary: "Kadar ASI rendah.",
        infant_monitoring: null,
      },
      pregnancy_summary_openfda: null,
    }));

    const unsynced = makeCachedIngredient({
      id: "ing-2",
      slug: "amlodipine",
      inn_name: "Amlodipine",
      usan_name: "Amlodipine",
      clinical_synced_at: null,
    });

    const deps: DrugLazyCacheDeps = {
      findLocalIngredient: vi.fn(async () => unsynced),
      findLocalIngredientById: vi.fn(async () => unsynced),
      findLocalBrand: vi.fn(async () => null),
      upsertIngredient: vi.fn(async (payload) => ({
        ...unsynced,
        ...payload,
        id: unsynced.id,
        clinical_synced_at: payload.clinical_synced_at ?? "2026-11-29T00:00:00.000Z",
      })),
      upsertSynonyms: vi.fn(async () => undefined),
      upsertBrandProduct: vi.fn(),
      upsertProductIngredients: vi.fn(),
      acquireLock: vi.fn(async () => true),
      releaseLock: vi.fn(async () => undefined),
      validateWithRxNav: vi.fn(async () => ({
        rxcui: "17767",
        canonicalName: "Amlodipine",
        synonyms: [],
      })),
      fetchOpenFdaByGeneric: vi.fn(async () => ({
        setId: "set-1",
        citationUrl: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=set-1",
        productType: "HUMAN PRESCRIPTION DRUG",
        brandNames: [],
        genericNames: ["AMLODIPINE"],
        substanceNames: ["AMLODIPINE"],
        manufacturer: null,
        dosageForm: "ORAL",
        pharmClass: "Calcium Channel Blocker",
        rxcui: "17767",
        indicationsAndUsage: "Hypertension.",
        dosageAndAdministration: "Initial dose 5 mg once daily. Start 2.5 mg in hepatic impairment.",
        pediatricUse: "",
        specificPopulations: "",
        adverseReactions: "Edema.",
        pregnancy: "",
        teratogenicEffects: "",
        pregnancyOrBreastFeeding: "",
        lactation: "",
        nursingMothers: "",
        drugInteractions: "",
      })),
      fetchOpenFdaByBrand: vi.fn(async () => null),
      fetchLactMed: vi.fn(async () => null),
      summarizeWithGemini,
      resolveAiApiKey,
      sleep: vi.fn(async () => undefined),
      now: () => Date.parse("2026-11-29T00:00:00.000Z"),
    };

    const result = await discoverGenericDrug("Amlodipine", deps);
    expect(result.found).toBe(true);
    expect(resolveAiApiKey).toHaveBeenCalledTimes(1);
    expect(summarizeWithGemini).toHaveBeenCalledWith(
      expect.objectContaining({
        drugName: "Amlodipine",
        apiKey: byokKey,
      }),
    );
  });
});

describe("verifyGeminiByokKey()", () => {
  it("memverifikasi kunci lewat header x-goog-api-key tanpa menaruh kunci di URL", async () => {
    const secretKey = "AIzaSyLiveValidKey_000111222";
    let calledUrl = "";
    let calledHeaders: HeadersInit | undefined;

    const fakeFetch: typeof fetch = vi.fn(async (input, init) => {
      calledUrl = String(input);
      calledHeaders = init?.headers;
      return new Response(
        JSON.stringify({ models: [{ name: "models/gemini-3.8-flash" }] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const result = await verifyGeminiByokKey(secretKey, fakeFetch);
    expect(result.valid).toBe(true);
    expect(calledUrl).not.toContain(secretKey);
    expect((calledHeaders as Record<string, string>)["x-goog-api-key"]).toBe(
      secretKey,
    );
  });

  it("menolak format kunci tidak valid sebelum memanggil fetch", async () => {
    const fakeFetch = vi.fn();
    const result = await verifyGeminiByokKey(
      "short",
      fakeFetch as unknown as typeof fetch,
    );
    expect(fakeFetch).not.toHaveBeenCalled();
    expect(result.valid).toBe(false);
  });
});

describe("proxy mandatory-login allowlist, redirect sanitizer & feature resolver", () => {
  it("hanya mengizinkan /login, /register, /auth/callback, /robots.txt, aset statis, dan helper sesi tanpa login", () => {
    expect(isUnauthenticatedAllowedPath("/login")).toBe(true);
    expect(isUnauthenticatedAllowedPath("/register")).toBe(true);
    expect(isUnauthenticatedAllowedPath("/auth/callback")).toBe(true);
    expect(isUnauthenticatedAllowedPath("/robots.txt")).toBe(true);
    expect(isUnauthenticatedAllowedPath("/_next/static/chunk.js")).toBe(true);

    // Seluruh halaman aplikasi & API fitur wajib login
    expect(isUnauthenticatedAllowedPath("/")).toBe(false);
    expect(isUnauthenticatedAllowedPath("/obat/merek/sanmol")).toBe(false);
    expect(isUnauthenticatedAllowedPath("/obat/generik/paracetamol")).toBe(false);
    expect(isUnauthenticatedAllowedPath("/admin/drugs")).toBe(false);
    expect(isUnauthenticatedAllowedPath("/api/drugs/search")).toBe(false);
    expect(isUnauthenticatedAllowedPath("/api/drugs/discover")).toBe(false);
    expect(isUnauthenticatedAllowedPath("/api/drugs/brand-requests")).toBe(false);
    expect(isUnauthenticatedAllowedPath("/api/ai/byok/verify")).toBe(false);
    expect(isUnauthenticatedAllowedPath("/sitemap.xml")).toBe(false);

    expect(hasSupabaseAuthCookie([{ name: "sb-proj-auth-token.0" }])).toBe(true);
    expect(hasSupabaseAuthCookie([{ name: "theme" }])).toBe(false);
  });

  it("memetakan pathname ke featureKey aktif dan mensanitasi ?next redirect", () => {
    expect(resolveFeatureKeyFromPathname("/")).toBe("drug_info");
    expect(resolveFeatureKeyFromPathname("/obat/merek/sanmol")).toBe("drug_info");
    expect(resolveFeatureKeyFromPathname("/interaksi")).toBe("interaction_check");
    expect(resolveFeatureKeyFromPathname("/scan-resep")).toBe("scan_resep");
    expect(resolveFeatureKeyFromPathname("/drp")).toBe("drp_pcne");
    expect(resolveFeatureKeyFromPathname("/lit-review")).toBe("lit_review");
    expect(resolveFeatureKeyFromPathname("/kalkulator")).toBe("smart_calculator");

    expect(sanitizeNextPath("/admin/drugs")).toBe("/admin/drugs");
    expect(sanitizeNextPath("https://evil.example/phish")).toBe("/");
    expect(sanitizeNextPath("//evil.example")).toBe("/");
    expect(sanitizeNextPath("/login")).toBe("/");
    expect(mapSupabaseAuthError("Invalid login credentials", "login")).toContain(
      "Email atau kata sandi tidak cocok",
    );
  });
});
