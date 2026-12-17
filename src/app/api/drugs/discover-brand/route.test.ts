import { beforeEach, describe, expect, it, vi } from "vitest";
import { AiAccessDeniedError } from "@/lib/auth/ai-access";
import type { BrandLazyDiscoveryResult } from "@/lib/services/brand-lazy-discovery";

const mockGetAuthenticatedUser = vi.fn();
const mockResolveAiAccess = vi.fn();
const mockCreateSupabaseAdminClient = vi.fn();
const mockCreateDefaultBrandLazyDiscoveryDeps = vi.fn();
const mockDiscoverBrandWithLazyCache = vi.fn();
const mockAfter = vi.fn();

vi.mock("next/server", async () => {
  const actual = await vi.importActual<typeof import("next/server")>("next/server");
  return {
    ...actual,
    after: (...args: unknown[]) => mockAfter(...args),
  };
});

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

vi.mock("@/lib/services/brand-lazy-discovery", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/services/brand-lazy-discovery")
  >("@/lib/services/brand-lazy-discovery");
  return {
    ...actual,
    createDefaultBrandLazyDiscoveryDeps: (...args: unknown[]) =>
      mockCreateDefaultBrandLazyDiscoveryDeps(...args),
    discoverBrandWithLazyCache: (...args: unknown[]) =>
      mockDiscoverBrandWithLazyCache(...args),
  };
});

import {
  dynamic,
  maxDuration,
  POST,
} from "@/app/api/drugs/discover-brand/route";

function makePostRequest(body: unknown, headers?: HeadersInit): Request {
  return new Request("https://appoteker.id/api/drugs/discover-brand", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

describe("POST /api/drugs/discover-brand", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCreateSupabaseAdminClient.mockReturnValue({});
    mockCreateDefaultBrandLazyDiscoveryDeps.mockImplementation(
      (_admin: unknown, opts: { resolveAiAccess: () => Promise<unknown> }) => ({
        resolveAiAccess: opts.resolveAiAccess,
      }),
    );
  });

  it("mengekspor maxDuration = 60 dan dynamic = 'force-dynamic'", () => {
    expect(maxDuration).toBe(60);
    expect(dynamic).toBe("force-dynamic");
  });

  it("mengembalikan HTTP 401 AUTH_REQUIRED bila pengguna belum login", async () => {
    mockGetAuthenticatedUser.mockResolvedValue(null);

    const res = await POST(makePostRequest({ query: "Nizoral" }));

    expect(res.status).toBe(401);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.code).toBe("AUTH_REQUIRED");
    expect(mockDiscoverBrandWithLazyCache).not.toHaveBeenCalled();
    expect(mockResolveAiAccess).not.toHaveBeenCalled();
  });

  it("mengembalikan HTTP 400 bila query kurang dari 2 karakter atau lebih dari 100 karakter", async () => {
    mockGetAuthenticatedUser.mockResolvedValue({ id: "user-1" });

    const resShort = await POST(makePostRequest({ query: "a" }));
    expect(resShort.status).toBe(400);

    const resLong = await POST(makePostRequest({ query: "x".repeat(101) }));
    expect(resLong.status).toBe(400);

    expect(mockDiscoverBrandWithLazyCache).not.toHaveBeenCalled();
    expect(mockResolveAiAccess).not.toHaveBeenCalled();
  });

  it("melayani cache hit langsung dari drug_products dengan aiAccessUsed=false dan 0 panggilan resolveAiAccess", async () => {
    mockGetAuthenticatedUser.mockResolvedValue({ id: "user-free-1" });
    mockDiscoverBrandWithLazyCache.mockResolvedValue({
      status: "found",
      fromCache: true,
      aiAccessUsed: false,
      query: "Panadol Extra",
      sourceOrigin: "seed_indeks_obat",
      sourceUrl: null,
      products: [
        {
          product: {
            id: "prod-panadol",
            slug: "panadol-extra",
            source_key: "indeks_obat_2021:panadol-extra:abc",
            source_type: "indeks_obat_2021",
            source_origin: "seed_indeks_obat",
            source_url: null,
            kfa_code: null,
            verified_at: null,
            brand_name: "Panadol Extra",
            manufacturer: "Sterling",
            dosage_form: "Kaplet",
            packaging: null,
            nie_bpom: null,
            is_generic_branded: false,
            registration_status: "Aktif",
          },
          routeGroup: "oral",
          routeLabelId: "Oral",
          ingredients: [],
        },
      ],
    } satisfies BrandLazyDiscoveryResult);

    const res = await POST(makePostRequest({ query: "Panadol Extra" }));

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const json = (await res.json()) as BrandLazyDiscoveryResult;
    expect(json.status).toBe("found");
    expect(json.fromCache).toBe(true);
    expect(json.aiAccessUsed).toBe(false);
    expect(mockResolveAiAccess).not.toHaveBeenCalled();
  });

  it("memanggil resolveAiAccess({ featureKey: 'drug_info' }) TEPAT 1 KALI pada cache miss dan mengembalikan produk tersimpan beserta provenance", async () => {
    mockGetAuthenticatedUser.mockResolvedValue({ id: "user-free-2" });
    mockResolveAiAccess.mockResolvedValue({
      ok: true,
      source: "byok",
      apiKey: "AIzaSyByokRouteTestKey_123",
      userId: "user-free-2",
      role: "user",
      tier: "free",
      featureKey: "drug_info",
      quota: {
        featureKey: "drug_info",
        used: 1,
        remaining: 2,
        limit: 3,
        resetAt: "00:00 WIB",
        resetDate: "2026-12-18",
      },
    });

    mockDiscoverBrandWithLazyCache.mockImplementation(
      async (
        _query: string,
        deps: { resolveAiAccess: () => Promise<unknown> },
      ) => {
        // Simulasikan pemanggilan internal resolveAiAccess (meskipun dipanggil 2x, harus tetap ter-memoize 1x)
        await deps.resolveAiAccess();
        await deps.resolveAiAccess();
        return {
          status: "found",
          fromCache: false,
          aiAccessUsed: true,
          query: "Nizoral",
          sourceOrigin: "kfa_lazy_cache",
          sourceUrl: "https://satusehat.kemkes.go.id/kfa-browser/farmasi/93001234",
          products: [],
          quota: {
            featureKey: "drug_info",
            used: 1,
            remaining: 2,
            limit: 3,
            resetAt: "00:00 WIB",
            resetDate: "2026-12-18",
          },
        } satisfies BrandLazyDiscoveryResult;
      },
    );

    const request = makePostRequest(
      { query: "Nizoral" },
      { "x-byok-gemini-key": "AIzaSyByokRouteTestKey_123" },
    );
    const res = await POST(request);

    expect(res.status).toBe(200);
    expect(mockResolveAiAccess).toHaveBeenCalledTimes(1);
    expect(mockResolveAiAccess).toHaveBeenCalledWith({
      featureKey: "drug_info",
      request,
    });

    const json = (await res.json()) as BrandLazyDiscoveryResult;
    expect(json.status).toBe("found");
    expect(json.sourceOrigin).toBe("kfa_lazy_cache");
    expect(json.sourceUrl).toBe(
      "https://satusehat.kemkes.go.id/kfa-browser/farmasi/93001234",
    );
  });

  it("mengembalikan HTTP 403 BYOK_REQUIRED saat pengguna Free tanpa BYOK mencari merek di luar katalog", async () => {
    mockGetAuthenticatedUser.mockResolvedValue({ id: "user-free-no-key" });
    mockDiscoverBrandWithLazyCache.mockRejectedValue(
      new AiAccessDeniedError({
        ok: false,
        status: 403,
        code: "BYOK_REQUIRED",
        action: "OPEN_BYOK_MODAL",
        featureKey: "drug_info",
        error:
          "Akun Free memerlukan Gemini API Key pribadi (BYOK) untuk mencari merek baru di luar katalog.",
        quota: null,
      }),
    );

    const res = await POST(makePostRequest({ query: "MerekBaruLokal" }));

    expect(res.status).toBe(403);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.code).toBe("BYOK_REQUIRED");
    expect(json.action).toBe("OPEN_BYOK_MODAL");
    expect(json.featureKey).toBe("drug_info");
  });

  it("mengembalikan HTTP 429 DAILY_FEATURE_QUOTA_EXCEEDED saat kuota harian drug_info habis", async () => {
    mockGetAuthenticatedUser.mockResolvedValue({ id: "user-free-limit" });
    mockDiscoverBrandWithLazyCache.mockRejectedValue(
      new AiAccessDeniedError({
        ok: false,
        status: 429,
        code: "DAILY_FEATURE_QUOTA_EXCEEDED",
        action: "QUOTA_EXCEEDED",
        featureKey: "drug_info",
        limit: 3,
        resetAt: "00:00 WIB",
        resetDate: "2026-12-18",
        error: "Kuota harian 3/3 fitur Info Obat habis.",
        quota: {
          featureKey: "drug_info",
          used: 3,
          remaining: 0,
          limit: 3,
          resetAt: "00:00 WIB",
          resetDate: "2026-12-18",
        },
      }),
    );

    const res = await POST(makePostRequest({ query: "MerekBaruLokal" }));

    expect(res.status).toBe(429);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.code).toBe("DAILY_FEATURE_QUOTA_EXCEEDED");
    expect(json.resetAt).toBe("00:00 WIB");
  });

  it("mengembalikan HTTP 403 INVALID_BYOK_KEY saat kunci BYOK ditolak oleh Google Gemini", async () => {
    mockGetAuthenticatedUser.mockResolvedValue({ id: "user-free-bad-key" });
    mockDiscoverBrandWithLazyCache.mockRejectedValue(
      Object.assign(new Error("API key not valid. Please pass a valid API key."), {
        statusCode: 403,
      }),
    );

    const res = await POST(
      makePostRequest(
        { query: "Nizoral" },
        { "x-byok-gemini-key": "AIzaSyInvalidKey_1234" },
      ),
    );

    expect(res.status).toBe(403);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.code).toBe("INVALID_BYOK_KEY");
    expect(json.action).toBe("OPEN_BYOK_MODAL");
  });

  it("mencatat peringatan diagnostik non-PII saat discovery not_found tanpa pernah membocorkan kunci BYOK", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockGetAuthenticatedUser.mockResolvedValue({ id: "user-admin-1" });
    mockDiscoverBrandWithLazyCache.mockResolvedValue({
      status: "not_found",
      fromCache: false,
      aiAccessUsed: true,
      query: "JAKAVI",
      sourceOrigin: null,
      sourceUrl: null,
      products: [],
      reason: "TAVILY_UNAVAILABLE",
      quota: null,
    } satisfies BrandLazyDiscoveryResult);

    const secretByok = "AIzaSySecretKeyShouldNeverLog_9999";
    try {
      const res = await POST(
        makePostRequest({ query: "JAKAVI" }, { "x-byok-gemini-key": secretByok }),
      );
      expect(res.status).toBe(200);
      const json = (await res.json()) as BrandLazyDiscoveryResult;
      expect(json.status).toBe("not_found");
      if (json.status === "not_found") {
        expect(json.reason).toBe("TAVILY_UNAVAILABLE");
      }
      expect(warnSpy).toHaveBeenCalledTimes(1);
      const loggedText = JSON.stringify(warnSpy.mock.calls);
      expect(loggedText).toContain("TAVILY_UNAVAILABLE");
      expect(loggedText).not.toContain(secretByok);
    } finally {
      warnSpy.mockRestore();
    }
  });
});
