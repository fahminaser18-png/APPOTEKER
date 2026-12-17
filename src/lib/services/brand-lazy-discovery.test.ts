import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ActiveIngredientRecord,
  DrugProductRecord,
} from "@/lib/services/drug-lazy-cache";

const { mockGenerateText } = vi.hoisted(() => ({
  mockGenerateText: vi.fn(),
}));

vi.mock("ai", async () => {
  const actual = await vi.importActual<typeof import("ai")>("ai");
  return {
    ...actual,
    generateText: (...args: unknown[]) => mockGenerateText(...args),
  };
});

import {
  BPOM_FALLBACK_DOMAINS,
  BRAND_DISCOVERY_TAVILY_ENDPOINT,
  KFA_KEMENKES_DOMAIN,
  brandDiscoveryInputSchema,
  buildTavilyBpomFallbackQuery,
  discoverBrandWithLazyCache,
  extractBrandCompositionWithGemini,
  filterTavilyBrandEvidence,
  parseBrandExtractionJson,
  parseStrengthString,
  searchTavilyBpomFallback,
  searchTavilyKfaKemenkes,
  type BrandLazyDiscoveryDeps,
  type DiscoveredBrandProductVariant,
  type TavilyBrandSearchOutcome,
} from "@/lib/services/brand-lazy-discovery";

function makeIngredient(
  overrides: Partial<ActiveIngredientRecord> = {},
): ActiveIngredientRecord {
  return {
    id: overrides.id ?? "ing-ketoconazole-oral",
    slug: overrides.slug ?? "ketoconazole-oral",
    base_name_norm: overrides.base_name_norm ?? "ketoconazole",
    route_group: overrides.route_group ?? "oral",
    route_label_id: overrides.route_label_id ?? "Oral",
    inn_name: overrides.inn_name ?? "Ketoconazole",
    usan_name: overrides.usan_name ?? "Ketoconazole",
    rxcui: overrides.rxcui ?? "6135",
    atc_code: overrides.atc_code ?? "J02AB02",
    drug_class: overrides.drug_class ?? "Antijamur Azol",
    indications: overrides.indications ?? "Infeksi jamur sistemik.",
    adult_dosing: overrides.adult_dosing ?? "200 mg sekali sehari.",
    pediatric_dosing: overrides.pediatric_dosing ?? "Informasi tidak tersedia pada referensi",
    renal_hepatic_adjustment:
      overrides.renal_hepatic_adjustment ?? "Pantau fungsi hati.",
    adverse_effects: overrides.adverse_effects ?? { common: ["Mual"], serious: [] },
    pregnancy_profile: overrides.pregnancy_profile ?? {
      source: "TGA Australia",
      category: "B3",
    },
    lactation_profile: overrides.lactation_profile ?? {
      source: "lactmed",
      status: "caution",
      safety_level: "Waspada",
    },
    raw_openfda_interactions: overrides.raw_openfda_interactions ?? null,
    source_citations: overrides.source_citations ?? [
      { source: "openFDA", url: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=keto" },
    ],
    needs_review: overrides.needs_review ?? false,
    clinical_synced_at: overrides.clinical_synced_at ?? "2026-12-01T00:00:00.000Z",
  };
}

function makeProduct(
  overrides: Partial<DrugProductRecord> = {},
): DrugProductRecord {
  return {
    id: overrides.id ?? "prod-1",
    slug: overrides.slug ?? "nizoral-tablet",
    source_key: overrides.source_key ?? "kfa_lazy_cache:nizoral-tablet:abc123",
    source_type: overrides.source_type ?? "indeks_obat_2021",
    source_origin: overrides.source_origin ?? "kfa_lazy_cache",
    source_url:
      overrides.source_url !== undefined
        ? overrides.source_url
        : "https://satusehat.kemkes.go.id/kfa-browser/farmasi/93001234",
    kfa_code: overrides.kfa_code !== undefined ? overrides.kfa_code : "93001234",
    verified_at:
      overrides.verified_at !== undefined
        ? overrides.verified_at
        : "2026-12-17T00:00:00.000Z",
    brand_name: overrides.brand_name ?? "Nizoral Tablet",
    manufacturer: overrides.manufacturer ?? "Taisho Pharmaceutical",
    dosage_form: overrides.dosage_form ?? "Tablet",
    packaging: overrides.packaging ?? null,
    nie_bpom: overrides.nie_bpom !== undefined ? overrides.nie_bpom : "DKL1124401210A1",
    is_generic_branded: overrides.is_generic_branded ?? false,
    registration_status: overrides.registration_status ?? "Aktif",
  };
}

function createMockDeps(
  overrides: Partial<BrandLazyDiscoveryDeps> = {},
): BrandLazyDiscoveryDeps {
  let prodCounter = 0;

  return {
    findLocalBrands: vi.fn().mockResolvedValue([]),
    resolveAiAccess: vi.fn().mockResolvedValue({
      apiKey: "AIzaSyTestKey_1234567890",
      quota: {
        featureKey: "drug_info",
        used: 1,
        remaining: 2,
        limit: 3,
        resetAt: "00:00 WIB",
        resetDate: "2026-12-18",
      },
    }),
    searchTavilyKfa: vi.fn().mockResolvedValue({
      status: "empty",
      results: [],
    } satisfies TavilyBrandSearchOutcome),
    searchTavilyBpomFallback: vi.fn().mockResolvedValue({
      status: "empty",
      results: [],
    } satisfies TavilyBrandSearchOutcome),
    extractCompositionJson: vi.fn().mockResolvedValue(
      JSON.stringify({ found: false, variants: [] }),
    ),
    findLocalIngredientByRoute: vi.fn().mockResolvedValue(null),
    enrichIngredientForRoute: vi.fn().mockImplementation(async ({ lookupName, routeGroup }) => {
      const safeRoute = routeGroup ?? "oral";
      return makeIngredient({
        id: `ing-${lookupName.toLowerCase()}-${safeRoute}`,
        slug: `${lookupName.toLowerCase().replace(/\s+/g, "-")}-${safeRoute}`,
        base_name_norm: lookupName.toLowerCase(),
        route_group: safeRoute,
        route_label_id: safeRoute === "topical" ? "Topikal" : "Oral",
        inn_name: lookupName,
      });
    }),
    upsertBrandProduct: vi.fn().mockImplementation(async (payload) => {
      prodCounter += 1;
      return makeProduct({
        id: `prod-saved-${prodCounter}`,
        slug: payload.slug,
        source_key: payload.source_key,
        source_type: payload.source_type,
        source_origin: payload.source_origin,
        source_url: payload.source_url,
        kfa_code: payload.kfa_code,
        verified_at: payload.verified_at,
        brand_name: payload.brand_name,
        manufacturer: payload.manufacturer,
        dosage_form: payload.dosage_form,
        nie_bpom: payload.nie_bpom,
      });
    }),
    upsertProductIngredients: vi.fn().mockResolvedValue(undefined),
    now: () => Date.parse("2026-12-17T01:00:00.000Z"),
    ...overrides,
  };
}

describe("brand-lazy-discovery service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("input validation & helpers", () => {
    it("sanitizes and validates brand query length between 2 and 100 chars", () => {
      expect(brandDiscoveryInputSchema.safeParse({ query: " a " }).success).toBe(false);
      expect(
        brandDiscoveryInputSchema.safeParse({ query: "a".repeat(101) }).success,
      ).toBe(false);

      const parsed = brandDiscoveryInputSchema.safeParse({
        query: "  Nizoral   Krim  ",
      });
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.query).toBe("Nizoral Krim");
      }
    });

    it("parses Indonesian & clinical strength strings deterministically", () => {
      expect(parseStrengthString("200 mg")).toEqual({
        strengthValue: 200,
        strengthUnit: "mg",
      });
      expect(parseStrengthString("2%")).toEqual({
        strengthValue: 2,
        strengthUnit: "%",
      });
      expect(parseStrengthString("125 mg/5 mL")).toEqual({
        strengthValue: 125,
        strengthUnit: "mg/5 mL",
      });
      expect(parseStrengthString("0,5 mg")).toEqual({
        strengthValue: 0.5,
        strengthUnit: "mg",
      });
      expect(parseStrengthString(null)).toEqual({
        strengthValue: null,
        strengthUnit: null,
      });
    });

    it("strips hallucinated URL fields from LLM JSON output", () => {
      const raw = `\`\`\`json
      {
        "found": true,
        "sourceUrl": "https://evil-hallucinated.example/fake",
        "variants": [
          {
            "productName": "Nizoral Krim",
            "manufacturer": "Taisho",
            "dosageForm": "Krim",
            "kfaCode": "93001234",
            "nieBpom": null,
            "url": "https://fake-llm-url.example",
            "evidenceIndex": 1,
            "ingredients": [
              { "nameInn": "Ketoconazole", "nameUsan": "Ketoconazole", "strength": "2%" }
            ]
          }
        ]
      }
      \`\`\``;

      const parsed = parseBrandExtractionJson(raw);
      expect(parsed).not.toBeNull();
      expect(parsed?.found).toBe(true);
      expect(parsed?.variants).toHaveLength(1);
      expect("sourceUrl" in (parsed as Record<string, unknown>)).toBe(false);
      expect("url" in (parsed!.variants[0] as unknown as Record<string, unknown>)).toBe(false);
    });
  });

  describe("1. Local cache hit in drug_products", () => {
    it("returns cached brand immediately with 0 Tavily calls, 0 resolveAiAccess calls, and aiAccessUsed=false", async () => {
      const cachedVariant: DiscoveredBrandProductVariant = {
        product: makeProduct({
          brand_name: "Panadol Extra",
          slug: "panadol-extra",
          source_origin: "seed_indeks_obat",
          source_url: null,
        }),
        routeGroup: "oral",
        routeLabelId: "Oral",
        ingredients: [
          {
            strength_value: 500,
            strength_unit: "mg",
            ingredient: makeIngredient({
              id: "ing-paracetamol-oral",
              slug: "paracetamol-oral",
              inn_name: "Paracetamol",
              base_name_norm: "paracetamol",
              route_group: "oral",
              route_label_id: "Oral",
            }),
          },
        ],
      };

      const deps = createMockDeps({
        findLocalBrands: vi.fn().mockResolvedValue([cachedVariant]),
      });

      const result = await discoverBrandWithLazyCache("Panadol Extra", deps);

      expect(result.status).toBe("found");
      expect(result.fromCache).toBe(true);
      expect(result.aiAccessUsed).toBe(false);
      expect(result.products).toHaveLength(1);
      expect(result.products[0].product.brand_name).toBe("Panadol Extra");
      expect(deps.resolveAiAccess).not.toHaveBeenCalled();
      expect(deps.searchTavilyKfa).not.toHaveBeenCalled();
      expect(deps.searchTavilyBpomFallback).not.toHaveBeenCalled();
      expect(deps.extractCompositionJson).not.toHaveBeenCalled();
      expect(deps.upsertBrandProduct).not.toHaveBeenCalled();
    });
  });

  describe("2. Pass 1 Tavily KFA Kemenkes priority", () => {
    it("sends search_depth='basic' and include_domains=['satusehat.kemkes.go.id'] with include_answer=false", async () => {
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            results: [
              {
                title: "KFA Browser - Nizoral 200 mg Tablet",
                url: "https://satusehat.kemkes.go.id/kfa-browser/farmasi/93001234",
                content:
                  "Nizoral Tablet 200 mg mengandung zat aktif Ketokonazol 200 mg. Kode KFA: 93001234. NIE: DKL1124401210A1.",
                score: 0.95,
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );

      const outcome = await searchTavilyKfaKemenkes("Nizoral", {
        env: { TAVILY_API_KEY: "tvly-test-key" },
        fetchImpl: fetchMock as unknown as typeof fetch,
      });

      expect(outcome.status).toBe("ok");
      expect(outcome.results).toHaveLength(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const [endpoint, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(endpoint).toBe(BRAND_DISCOVERY_TAVILY_ENDPOINT);
      expect(init.method).toBe("POST");
      const sentBody = JSON.parse(String(init.body)) as Record<string, unknown>;
      expect(sentBody.search_depth).toBe("basic");
      expect(sentBody.include_domains).toEqual([KFA_KEMENKES_DOMAIN]);
      expect(sentBody.include_answer).toBe(false);
      expect(sentBody.max_results).toBe(5);
    });

    it("stops at Pass 1 when KFA composition evidence is sufficient (does NOT call Pass 2) and saves source_origin='kfa_lazy_cache'", async () => {
      const kfaUrl =
        "https://satusehat.kemkes.go.id/kfa-browser/farmasi/93001234";

      const deps = createMockDeps({
        searchTavilyKfa: vi.fn().mockResolvedValue({
          status: "ok",
          results: [
            {
              title: "KFA Farmasi - Nizoral Tablet & Krim",
              url: kfaUrl,
              content:
                "Nizoral Tablet 200 mg (Taisho Pharmaceutical, KFA 93001234, DKL1124401210A1) mengandung Ketokonazol 200 mg. Nizoral Krim 2% mengandung Ketokonazol 2%.",
              score: 0.92,
            },
          ],
        }),
        extractCompositionJson: vi.fn().mockResolvedValue(
          JSON.stringify({
            found: true,
            variants: [
              {
                productName: "Nizoral Tablet",
                manufacturer: "Taisho Pharmaceutical",
                dosageForm: "Tablet",
                kfaCode: "93001234",
                nieBpom: "DKL1124401210A1",
                evidenceIndex: 1,
                ingredients: [
                  {
                    nameInn: "Ketoconazole",
                    nameUsan: "Ketoconazole",
                    strength: "200 mg",
                  },
                ],
              },
              {
                productName: "Nizoral Krim",
                manufacturer: "Taisho Pharmaceutical",
                dosageForm: "Krim",
                kfaCode: null,
                nieBpom: null,
                evidenceIndex: 1,
                ingredients: [
                  {
                    nameInn: "Ketoconazole",
                    nameUsan: "Ketoconazole",
                    strength: "2%",
                  },
                ],
              },
            ],
          }),
        ),
      });

      const result = await discoverBrandWithLazyCache("Nizoral", deps);

      expect(result.status).toBe("found");
      expect(result.fromCache).toBe(false);
      expect(result.aiAccessUsed).toBe(true);
      expect(result.sourceOrigin).toBe("kfa_lazy_cache");
      expect(result.sourceUrl).toBe(kfaUrl);
      expect(result.products).toHaveLength(2);

      // Must stop at Pass 1 — Pass 2 NEVER called
      expect(deps.searchTavilyKfa).toHaveBeenCalledTimes(1);
      expect(deps.searchTavilyBpomFallback).not.toHaveBeenCalled();

      // Saved with kfa_lazy_cache provenance and exact verified KFA URL
      expect(deps.upsertBrandProduct).toHaveBeenCalledTimes(2);
      expect(deps.upsertBrandProduct).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          brand_name: "Nizoral Tablet",
          source_origin: "kfa_lazy_cache",
          source_url: kfaUrl,
          kfa_code: "93001234",
          nie_bpom: "DKL1124401210A1",
        }),
      );
      expect(deps.upsertBrandProduct).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          brand_name: "Nizoral Krim",
          source_origin: "kfa_lazy_cache",
          source_url: kfaUrl,
        }),
      );
    });
  });

  describe("3. Conditional Pass 2 fallback for empty SPA Pass 1", () => {
    it("triggers Pass 2 only when Pass 1 yields 0 results/composition and marks source_origin='bpom_fallback_cache'", async () => {
      const bpomUrl = "https://cekbpom.pom.go.id/produk/DKL2104431210A1";

      const deps = createMockDeps({
        searchTavilyKfa: vi.fn().mockResolvedValue({
          status: "empty",
          results: [],
        }),
        searchTavilyBpomFallback: vi.fn().mockResolvedValue({
          status: "ok",
          results: [
            {
              title: "Cek BPOM - Sanmol Forte",
              url: bpomUrl,
              content:
                "Sanmol Forte Tablet (PT Sanbe Farma) NIE DBL1122233310A1. Komposisi: Parasetamol 650 mg.",
              score: 0.9,
            },
          ],
        }),
        extractCompositionJson: vi.fn().mockResolvedValue(
          JSON.stringify({
            found: true,
            variants: [
              {
                productName: "Sanmol Forte",
                manufacturer: "PT Sanbe Farma",
                dosageForm: "Tablet",
                kfaCode: null,
                nieBpom: "DBL1122233310A1",
                evidenceIndex: 1,
                ingredients: [
                  {
                    nameInn: "Paracetamol",
                    nameUsan: "Acetaminophen",
                    strength: "650 mg",
                  },
                ],
              },
            ],
          }),
        ),
      });

      const result = await discoverBrandWithLazyCache("Sanmol Forte", deps);

      expect(result.status).toBe("found");
      expect(result.sourceOrigin).toBe("bpom_fallback_cache");
      expect(result.sourceUrl).toBe(bpomUrl);
      expect(deps.searchTavilyKfa).toHaveBeenCalledTimes(1);
      expect(deps.searchTavilyBpomFallback).toHaveBeenCalledTimes(1);
      expect(deps.upsertBrandProduct).toHaveBeenCalledWith(
        expect.objectContaining({
          brand_name: "Sanmol Forte",
          source_origin: "bpom_fallback_cache",
          source_url: bpomUrl,
          nie_bpom: "DBL1122233310A1",
        }),
      );
    });

    it("Pass 2 Tavily helper sends search_depth='basic' with allowed Indonesian pharmacy domains", async () => {
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ results: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );

      await searchTavilyBpomFallback("Sanmol Forte", {
        env: { TAVILY_API_KEY: "tvly-test-key" },
        fetchImpl: fetchMock as unknown as typeof fetch,
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const sentBody = JSON.parse(
        String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body),
      ) as Record<string, unknown>;
      expect(sentBody.search_depth).toBe("basic");
      expect(sentBody.include_domains).toEqual([...BPOM_FALLBACK_DOMAINS]);
      expect(sentBody.include_answer).toBe(false);
    });

    it("handles missing TAVILY_API_KEY or quota errors (401/402/429/432) silently without crashing", async () => {
      const missingKeyOutcome = await searchTavilyKfaKemenkes("Nizoral", {
        env: {},
      });
      expect(missingKeyOutcome.status).toBe("skipped");

      for (const statusCode of [401, 402, 429, 432]) {
        const fetchMock = vi
          .fn()
          .mockResolvedValue(new Response("quota error", { status: statusCode }));
        const outcome = await searchTavilyKfaKemenkes("Nizoral", {
          env: { TAVILY_API_KEY: "tvly-exhausted" },
          fetchImpl: fetchMock as unknown as typeof fetch,
        });
        expect(outcome.status).toBe("quota_exhausted");
      }

      // Orchestrator returns honest not_found without crashing or calling Pass 2 when quota exhausted
      const deps = createMockDeps({
        searchTavilyKfa: vi.fn().mockResolvedValue({
          status: "quota_exhausted",
          results: [],
          httpStatus: 432,
        }),
      });
      const result = await discoverBrandWithLazyCache("MerekBaru2026", deps);
      expect(result.status).toBe("not_found");
      if (result.status === "not_found") {
        expect(result.reason).toBe("TAVILY_UNAVAILABLE");
      }
      expect(deps.searchTavilyBpomFallback).not.toHaveBeenCalled();
      expect(deps.upsertBrandProduct).not.toHaveBeenCalled();
    });
  });

  describe("4. No googleSearch tool in Gemini & source_url strictly from Tavily HTTP", () => {
    it("invokes Gemini generateText WITHOUT tools/googleSearch using temperature 0", async () => {
      mockGenerateText.mockResolvedValue({
        text: JSON.stringify({ found: false, variants: [] }),
      });

      await extractBrandCompositionWithGemini({
        pass: 1,
        brandQuery: "Nizoral",
        apiKey: "AIzaSyFreeTierByokKey_1234",
        system: "system prompt",
        prompt: "user prompt",
      });

      expect(mockGenerateText).toHaveBeenCalledTimes(1);
      const callArg = mockGenerateText.mock.calls[0][0] as Record<string, unknown>;
      expect(callArg.temperature).toBe(0);
      expect(callArg.tools).toBeUndefined();
      expect(JSON.stringify(callArg)).not.toContain("googleSearch");
      expect(JSON.stringify(callArg)).not.toContain("google_search");
    });

    it("rejects any LLM-invented URL and persists 100% verified Tavily HTTP URL", async () => {
      const verifiedTavilyUrl =
        "https://satusehat.kemkes.go.id/kfa-browser/farmasi/93009999";

      const deps = createMockDeps({
        searchTavilyKfa: vi.fn().mockResolvedValue({
          status: "ok",
          results: [
            {
              title: "KFA Browser - Fungoral Krim",
              url: verifiedTavilyUrl,
              content:
                "Fungoral Krim 2% mengandung Ketoconazole 20 mg/g (2%).",
              score: 0.91,
            },
          ],
        }),
        extractCompositionJson: vi.fn().mockResolvedValue(
          JSON.stringify({
            found: true,
            sourceUrl: "https://hallucinated-url.example.com/fake-kfa",
            variants: [
              {
                productName: "Fungoral Krim",
                manufacturer: null,
                dosageForm: "Krim",
                kfaCode: "99999999-HALLUCINATED",
                nieBpom: "DKL9999999999Z9",
                source_url: "https://another-fake.example.com",
                evidenceIndex: 99,
                ingredients: [
                  {
                    nameInn: "Ketoconazole",
                    nameUsan: "Ketoconazole",
                    strength: "2%",
                  },
                ],
              },
            ],
          }),
        ),
      });

      const result = await discoverBrandWithLazyCache("Fungoral", deps);

      expect(result.status).toBe("found");
      // source_url MUST be strictly the verified Tavily HTTP URL, NEVER the LLM-invented one
      expect(result.sourceUrl).toBe(verifiedTavilyUrl);
      expect(result.products[0].product.source_url).toBe(verifiedTavilyUrl);
      // Hallucinated kfaCode & nieBpom not present in Tavily text are stripped to null
      expect(result.products[0].product.kfa_code).toBeNull();
      expect(result.products[0].product.nie_bpom).toBeNull();
    });
  });

  describe("5. Route-isolated clinical enrichment (Tahap A synergy)", () => {
    it("enriches cream variant with routeGroup='topical' and tablet variant with routeGroup='oral'", async () => {
      const kfaUrl =
        "https://satusehat.kemkes.go.id/kfa-browser/farmasi/93005555";

      const enrichSpy = vi.fn().mockImplementation(async ({ routeGroup }) => {
        if (routeGroup === "topical") {
          return makeIngredient({
            id: "ing-keto-topical",
            slug: "ketoconazole-topical",
            base_name_norm: "ketoconazole",
            route_group: "topical",
            route_label_id: "Topikal",
            inn_name: "Ketoconazole",
            indications: "Terapi topikal tinea dan dermatitis seboroik.",
          });
        }
        return makeIngredient({
          id: "ing-keto-oral",
          slug: "ketoconazole-oral",
          base_name_norm: "ketoconazole",
          route_group: "oral",
          route_label_id: "Oral",
          inn_name: "Ketoconazole",
          indications: "Infeksi jamur sistemik berat.",
        });
      });

      const deps = createMockDeps({
        searchTavilyKfa: vi.fn().mockResolvedValue({
          status: "ok",
          results: [
            {
              title: "KFA - Mycoral Tablet & Krim",
              url: kfaUrl,
              content:
                "Mycoral Tablet 200 mg (Kalbe Farma) komposisi Ketokonazol 200 mg. Mycoral Krim 2% (Kalbe Farma) komposisi Ketokonazol 2%. Mycoral Sampo 2% komposisi Ketokonazol 2%.",
            },
          ],
        }),
        extractCompositionJson: vi.fn().mockResolvedValue(
          JSON.stringify({
            found: true,
            variants: [
              {
                productName: "Mycoral Tablet",
                manufacturer: "Kalbe Farma",
                dosageForm: "Tablet",
                kfaCode: null,
                nieBpom: null,
                evidenceIndex: 1,
                ingredients: [
                  { nameInn: "Ketokonazol", nameUsan: "Ketoconazole", strength: "200 mg" },
                ],
              },
              {
                productName: "Mycoral Krim",
                manufacturer: "Kalbe Farma",
                dosageForm: "Krim",
                kfaCode: null,
                nieBpom: null,
                evidenceIndex: 1,
                ingredients: [
                  { nameInn: "Ketokonazol", nameUsan: "Ketoconazole", strength: "2%" },
                ],
              },
              {
                productName: "Mycoral Sampo",
                manufacturer: "Kalbe Farma",
                dosageForm: "Sampo",
                kfaCode: null,
                nieBpom: null,
                evidenceIndex: 1,
                ingredients: [
                  { nameInn: "Ketokonazol", nameUsan: "Ketoconazole", strength: "2%" },
                ],
              },
            ],
          }),
        ),
        enrichIngredientForRoute: enrichSpy,
      });

      const result = await discoverBrandWithLazyCache("Mycoral", deps);

      expect(result.status).toBe("found");
      expect(result.products).toHaveLength(3);

      // Deduplicated: only 2 unique (ketoconazole, oral) and (ketoconazole, topical) enrichments!
      expect(enrichSpy).toHaveBeenCalledTimes(2);
      const calledRoutes = enrichSpy.mock.calls.map(
        (call) => (call[0] as { routeGroup: string }).routeGroup,
      );
      expect(calledRoutes).toContain("oral");
      expect(calledRoutes).toContain("topical");

      const tabletVariant = result.products.find(
        (p) => p.product.brand_name === "Mycoral Tablet",
      );
      const creamVariant = result.products.find(
        (p) => p.product.brand_name === "Mycoral Krim",
      );
      const shampooVariant = result.products.find(
        (p) => p.product.brand_name === "Mycoral Sampo",
      );

      expect(tabletVariant?.routeGroup).toBe("oral");
      expect(tabletVariant?.ingredients[0].ingredient.slug).toBe("ketoconazole-oral");

      expect(creamVariant?.routeGroup).toBe("topical");
      expect(creamVariant?.ingredients[0].ingredient.slug).toBe("ketoconazole-topical");

      expect(shampooVariant?.routeGroup).toBe("topical");
      expect(shampooVariant?.ingredients[0].ingredient.slug).toBe("ketoconazole-topical");
    });
  });

  describe("6. Anti-cache kotor when found=false", () => {
    it("persists 0 rows to drug_products and product_ingredients when found is false", async () => {
      const deps = createMockDeps({
        searchTavilyKfa: vi.fn().mockResolvedValue({
          status: "ok",
          results: [
            {
              title: "KFA Browser",
              url: "https://satusehat.kemkes.go.id/kfa-browser/farmasi",
              content: "Halaman pencarian KFA Browser tanpa informasi zat aktif.",
            },
          ],
        }),
        searchTavilyBpomFallback: vi.fn().mockResolvedValue({
          status: "ok",
          results: [
            {
              title: "Halodoc - Artikel Umum",
              url: "https://www.halodoc.com/artikel/kesehatan",
              content: "Artikel kesehatan umum tanpa informasi komposisi merek.",
            },
          ],
        }),
        extractCompositionJson: vi.fn().mockResolvedValue(
          JSON.stringify({ found: false, variants: [] }),
        ),
      });

      const result = await discoverBrandWithLazyCache("ObatFiktifXYZ123", deps);

      expect(result.status).toBe("not_found");
      expect(result.products).toEqual([]);
      expect(deps.upsertBrandProduct).not.toHaveBeenCalled();
      expect(deps.upsertProductIngredients).not.toHaveBeenCalled();
      expect(deps.enrichIngredientForRoute).not.toHaveBeenCalled();
    });

    it("falls through to Pass 2 when Pass 1 returns only SPA JavaScript shell without wasting Gemini call", async () => {
      const pionasUrl = "https://pionas.pom.go.id/obat/ketoconazole-krim";
      const extractSpy = vi.fn().mockResolvedValue(
        JSON.stringify({
          found: true,
          variants: [
            {
              productName: "Formyco Krim",
              manufacturer: "Sanbe Farma",
              dosageForm: "Krim",
              kfaCode: null,
              nieBpom: null,
              evidenceIndex: 1,
              ingredients: [
                { nameInn: "Ketoconazole", nameUsan: "Ketoconazole", strength: "2%" },
              ],
            },
          ],
        }),
      );

      const deps = createMockDeps({
        searchTavilyKfa: vi.fn().mockResolvedValue({
          status: "ok",
          results: [
            {
              title: "KFA Browser",
              url: "https://satusehat.kemkes.go.id/kfa-browser/farmasi",
              content: "You need to enable JavaScript to run this app.",
            },
          ],
        }),
        searchTavilyBpomFallback: vi.fn().mockResolvedValue({
          status: "ok",
          results: [
            {
              title: "PIONAS BPOM - Formyco Krim",
              url: pionasUrl,
              content: "Formyco Krim 2% (Sanbe Farma) mengandung Ketoconazole 2%.",
            },
          ],
        }),
        extractCompositionJson: extractSpy,
      });

      const result = await discoverBrandWithLazyCache("Formyco", deps);

      expect(result.status).toBe("found");
      expect(result.sourceOrigin).toBe("bpom_fallback_cache");
      expect(result.sourceUrl).toBe(pionasUrl);
      // Gemini called only once (for Pass 2), NOT wasted on Pass 1 SPA shell
      expect(extractSpy).toHaveBeenCalledTimes(1);
      expect(extractSpy).toHaveBeenCalledWith(expect.objectContaining({ pass: 2 }));
    });

    it("reuses already-complete (base_name_norm, route_group) row without redundant enrichment and rejects hallucinated ingredients absent from Tavily text", async () => {
      const kfaUrl = "https://satusehat.kemkes.go.id/kfa-browser/farmasi/93007777";
      const existingTopical = makeIngredient({
        id: "ing-existing-keto-topical",
        slug: "ketoconazole-topical",
        base_name_norm: "ketoconazole",
        route_group: "topical",
        route_label_id: "Topikal",
        clinical_synced_at: "2026-12-10T00:00:00.000Z",
        indications: "Infeksi jamur kulit superfisial.",
      });

      const deps = createMockDeps({
        searchTavilyKfa: vi.fn().mockResolvedValue({
          status: "ok",
          results: [
            {
              title: "KFA - Solinfec Krim",
              url: kfaUrl,
              content: "Solinfec Krim 2% mengandung Ketokonazol 20 mg/g.",
            },
          ],
        }),
        extractCompositionJson: vi.fn().mockResolvedValue(
          JSON.stringify({
            found: true,
            variants: [
              {
                productName: "Solinfec Krim",
                manufacturer: null,
                dosageForm: "Krim",
                kfaCode: null,
                nieBpom: null,
                evidenceIndex: 1,
                ingredients: [
                  { nameInn: "Ketoconazole", nameUsan: "Ketoconazole", strength: "2%" },
                  // Hallucinated second ingredient not mentioned in Tavily text at all
                  { nameInn: "Warfarin", nameUsan: "Warfarin", strength: "5 mg" },
                ],
              },
            ],
          }),
        ),
        findLocalIngredientByRoute: vi.fn().mockResolvedValue(existingTopical),
      });

      const result = await discoverBrandWithLazyCache("Solinfec", deps);

      expect(result.status).toBe("found");
      expect(deps.enrichIngredientForRoute).not.toHaveBeenCalled();
      expect(result.products).toHaveLength(1);
      expect(result.products[0].ingredients).toHaveLength(1);
      expect(result.products[0].ingredients[0].ingredient.id).toBe(
        "ing-existing-keto-topical",
      );
    });
  });

  describe("7. JAKAVI regression guards (Pass 2 BPOM/Kemkes domains, concise query, brand-mention filter, model deprioritization)", () => {
    it("includes pom.go.id and kemkes.go.id in Pass 2 domains and builds concise high-recall Pass 2 query", () => {
      expect(BPOM_FALLBACK_DOMAINS).toContain("pom.go.id");
      expect(BPOM_FALLBACK_DOMAINS).toContain("kemkes.go.id");
      expect(BPOM_FALLBACK_DOMAINS).toContain("cekbpom.pom.go.id");
      expect(BPOM_FALLBACK_DOMAINS).toContain("pionas.pom.go.id");
      expect(BPOM_FALLBACK_DOMAINS).toContain("mims.com");

      const query = buildTavilyBpomFallbackQuery("JAKAVI");
      expect(query).toContain("JAKAVI");
      // Hindari kueri kaku 7-8 kata Bahasa Indonesia yang menjatuhkan skor halaman MIMS/BPOM
      expect(query.split(/\s+/).length).toBeLessThanOrEqual(4);
    });

    it("filters out generic KFA Browser homepage shells that do not mention the searched brand without calling Gemini Pass 1", async () => {
      const bpomPdfUrl = "https://registrasiobat.pom.go.id/files/assesment-reports/jakavi-5mg-15mg-20mg.pdf";
      const extractSpy = vi.fn().mockResolvedValue(
        JSON.stringify({
          found: true,
          variants: [
            {
              productName: "Jakavi 5 mg Tablet",
              manufacturer: "PT Novartis Indonesia",
              dosageForm: "Tablet",
              kfaCode: null,
              nieBpom: "DKI1567509010A1",
              evidenceIndex: 1,
              ingredients: [
                {
                  nameInn: "Ruxolitinib",
                  nameUsan: "Ruxolitinib",
                  strength: "5 mg",
                },
              ],
            },
          ],
        }),
      );

      const deps = createMockDeps({
        searchTavilyKfa: vi.fn().mockResolvedValue({
          status: "ok",
          results: [
            {
              title: "KFA Browser - SATUSEHAT Kemenkes RI",
              url: "https://satusehat.kemkes.go.id/kfa-browser/farmasi",
              content:
                "Kamus Farmasi dan Alat Kesehatan (KFA) Browser Kementerian Kesehatan Republik Indonesia untuk mencari kode KFA produk farmasi dan zat aktif.",
              score: 0.5,
            },
          ],
        }),
        searchTavilyBpomFallback: vi.fn().mockResolvedValue({
          status: "ok",
          results: [
            {
              title: "BPOM Registrasi Obat - Jakavi 5 mg Tablet",
              url: bpomPdfUrl,
              content:
                "Jakavi 5 mg Tablet (PT Novartis Indonesia) NIE DKI1567509010A1 mengandung zat aktif Ruxolitinib phosphate setara 5 mg ruxolitinib.",
              score: 0.94,
            },
          ],
        }),
        extractCompositionJson: extractSpy,
      });

      // Pastikan filter langsung membuang halaman KFA generik yang tidak menyebut "JAKAVI"
      const filteredPass1 = filterTavilyBrandEvidence(
        [
          {
            title: "KFA Browser - SATUSEHAT Kemenkes RI",
            url: "https://satusehat.kemkes.go.id/kfa-browser/farmasi",
            content:
              "Kamus Farmasi dan Alat Kesehatan (KFA) Browser Kementerian Kesehatan Republik Indonesia untuk mencari kode KFA produk farmasi.",
          },
        ],
        [KFA_KEMENKES_DOMAIN],
        "JAKAVI",
      );
      expect(filteredPass1).toEqual([]);

      const result = await discoverBrandWithLazyCache("JAKAVI", deps);

      expect(result.status).toBe("found");
      expect(result.sourceOrigin).toBe("bpom_fallback_cache");
      expect(result.sourceUrl).toBe(bpomPdfUrl);
      expect(result.products).toHaveLength(1);
      expect(result.products[0].routeGroup).toBe("oral");
      expect(result.products[0].ingredients[0].ingredient.base_name_norm).toBe(
        "ruxolitinib",
      );
      // Gemini hanya dipanggil 1x untuk Pass 2, tidak terbuang di Pass 1
      expect(extractSpy).toHaveBeenCalledTimes(1);
      expect(extractSpy).toHaveBeenCalledWith(expect.objectContaining({ pass: 2 }));
    });

    it("reports TAVILY_UNAVAILABLE when both Pass 1 and Pass 2 fail due to network/5xx errors", async () => {
      const deps = createMockDeps({
        searchTavilyKfa: vi.fn().mockResolvedValue({
          status: "failed",
          results: [],
          httpStatus: 503,
        }),
        searchTavilyBpomFallback: vi.fn().mockResolvedValue({
          status: "failed",
          results: [],
          httpStatus: 503,
        }),
      });

      const result = await discoverBrandWithLazyCache("JAKAVI", deps);
      expect(result.status).toBe("not_found");
      if (result.status === "not_found") {
        expect(result.reason).toBe("TAVILY_UNAVAILABLE");
      }
    });

    it("propagates deprioritizeModelIds recorded during extraction into enrichIngredientForRoute", async () => {
      const bpomUrl = "https://registrasiobat.pom.go.id/jakavi";
      const enrichSpy = vi.fn().mockResolvedValue(
        makeIngredient({
          id: "ing-rux-oral",
          slug: "ruxolitinib-oral",
          base_name_norm: "ruxolitinib",
          route_group: "oral",
          route_label_id: "Oral",
          inn_name: "Ruxolitinib",
        }),
      );

      const deps = createMockDeps({
        searchTavilyKfa: vi.fn().mockResolvedValue({ status: "empty", results: [] }),
        searchTavilyBpomFallback: vi.fn().mockResolvedValue({
          status: "ok",
          results: [
            {
              title: "BPOM - Jakavi 5 mg Tablet",
              url: bpomUrl,
              content: "Jakavi 5 mg Tablet mengandung Ruxolitinib 5 mg.",
            },
          ],
        }),
        extractCompositionJson: vi.fn().mockImplementation(async (input) => {
          input.onModelError?.("gemini-3.8-flash", new Error("Timeout"));
          input.onModelError?.("gemini-3.6-flash", new Error("429"));
          return JSON.stringify({
            found: true,
            variants: [
              {
                productName: "Jakavi 5 mg Tablet",
                manufacturer: "Novartis",
                dosageForm: "Tablet",
                kfaCode: null,
                nieBpom: null,
                evidenceIndex: 1,
                ingredients: [
                  { nameInn: "Ruxolitinib", nameUsan: "Ruxolitinib", strength: "5 mg" },
                ],
              },
            ],
          });
        }),
        enrichIngredientForRoute: enrichSpy,
      });

      const result = await discoverBrandWithLazyCache("JAKAVI", deps);
      expect(result.status).toBe("found");
      expect(enrichSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          routeGroup: "oral",
          deprioritizeModelIds: ["gemini-3.8-flash", "gemini-3.6-flash"],
        }),
      );
    });

    it("consolidates multi-strength variants of the same brand, dosageForm, route, and composition (Jakavi 5/15/20 mg Tablet -> 1 clean Jakavi Tablet card)", async () => {
      const bpomUrl =
        "https://registrasiobat.pom.go.id/files/assesment-reports/01721809516.pdf";

      const deps = createMockDeps({
        searchTavilyKfa: vi.fn().mockResolvedValue({ status: "empty", results: [] }),
        searchTavilyBpomFallback: vi.fn().mockResolvedValue({
          status: "ok",
          results: [
            {
              title: "BPOM - Jakavi 5 mg, 15 mg, 20 mg Tablet",
              url: bpomUrl,
              content:
                "Jakavi 5 mg Tablet, Jakavi 15 mg Tablet, Jakavi 20 mg Tablet (PT Novartis Indonesia) mengandung Ruxolitinib phosphate.",
              score: 0.95,
            },
          ],
        }),
        extractCompositionJson: vi.fn().mockResolvedValue(
          JSON.stringify({
            found: true,
            variants: [
              {
                productName: "Jakavi 15 mg Tablet",
                manufacturer: "PT Novartis Indonesia",
                dosageForm: "Tablet",
                kfaCode: null,
                nieBpom: null,
                evidenceIndex: 1,
                ingredients: [
                  { nameInn: "Ruxolitinib", nameUsan: "Ruxolitinib", strength: "15 mg" },
                ],
              },
              {
                productName: "Jakavi 20 mg Tablet",
                manufacturer: "PT Novartis Indonesia",
                dosageForm: "Tablet",
                kfaCode: null,
                nieBpom: null,
                evidenceIndex: 1,
                ingredients: [
                  { nameInn: "Ruxolitinib", nameUsan: "Ruxolitinib", strength: "20 mg" },
                ],
              },
              {
                productName: "Jakavi 5 mg Tablet",
                manufacturer: "PT Novartis Indonesia",
                dosageForm: "Tablet",
                kfaCode: null,
                nieBpom: null,
                evidenceIndex: 1,
                ingredients: [
                  { nameInn: "Ruxolitinib", nameUsan: "Ruxolitinib", strength: "5 mg" },
                ],
              },
            ],
          }),
        ),
      });

      const result = await discoverBrandWithLazyCache("JAKAVI", deps);

      expect(result.status).toBe("found");
      // 3 kekuatan pada sediaan/rute yang sama digabung menjadi 1 kartu produk bersih
      expect(result.products).toHaveLength(1);
      expect(deps.upsertBrandProduct).toHaveBeenCalledTimes(1);
      expect(deps.upsertBrandProduct).toHaveBeenCalledWith(
        expect.objectContaining({
          brand_name: "Jakavi Tablet",
          dosage_form: "Tablet",
          packaging: "Kekuatan tersedia: 5 mg, 15 mg, 20 mg",
          source_origin: "bpom_fallback_cache",
          source_url: bpomUrl,
        }),
      );
    });
  });
});
