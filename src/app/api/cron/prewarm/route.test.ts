import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { dynamic, maxDuration, POST } from "@/app/api/cron/prewarm/route";
import {
  CRON_PREWARM_DEFAULT_LIMIT,
  CRON_PREWARM_MAX_LIMIT,
  CRON_PREWARM_MIN_LIMIT,
  handleCronPrewarmPost,
  parseCronPrewarmBody,
  timingSafeSecretEqual,
  verifyCronSecretAuthorization,
} from "@/lib/services/cron-prewarm";
import {
  buildPopularPrewarmRpcEntries,
  buildPrioritizedPrewarmCandidates,
  loadPrewarmBatchFromSupabase,
  loadPrewarmCandidatesFromSupabase,
  PrewarmRpcMissingError,
  type PrewarmCandidate,
} from "@/lib/services/drug-prewarm";
import {
  discoverGenericDrug,
  type ActiveIngredientRecord,
  type DrugLazyCacheDeps,
  type OpenFdaLabelData,
} from "@/lib/services/drug-lazy-cache";
import {
  isUnauthenticatedAllowedPath,
  updateSupabaseSession,
} from "@/lib/supabase/proxy";

const TEST_CRON_SECRET = "super-secret-supabase-cron-token-2026";
const FIXED_NOW_MS = Date.parse("2026-11-30T04:00:00.000Z");

function makeIngredient(
  overrides: Partial<ActiveIngredientRecord> = {},
): ActiveIngredientRecord {
  return {
    id: "ing-1",
    slug: "amoxicillin",
    inn_name: "Amoxicillin",
    usan_name: "Amoxicillin",
    rxcui: "723",
    atc_code: "J01CA04",
    drug_class: "Penicillin-class Antibacterial",
    indications: "Infeksi bakteri sensitif.",
    adult_dosing: "500 mg setiap 8 jam.",
    pediatric_dosing: "20-40 mg/kg/hari.",
    renal_hepatic_adjustment: "Sesuaikan bila GFR < 30 mL/menit.",
    adverse_effects: {
      common: ["Diare", "Mual"],
      serious: ["Anafilaksis"],
      summary: "Umumnya ditoleransi baik.",
    },
    pregnancy_profile: {
      source: "TGA Australia",
      category: "A",
      safety_statement: "Digunakan luas pada ibu hamil.",
      fda: {
        format: "legacy_letter",
        category: "B",
        risk_summary_id: "Studi hewan tidak menunjukkan risiko pada janin.",
        raw_text: "Pregnancy Category B. Animal studies showed no fetal harm.",
        source_url: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=abc",
      },
    },
    lactation_profile: {
      source: "lactmed",
      status: "safe",
      safety_level: "Aman",
      summary: "Kadar obat dalam ASI rendah dan kompatibel dengan menyusui.",
      infant_monitoring: "Pantau diare ringan pada bayi.",
      openfda_field: null,
      raw_text: null,
      openfda_url: null,
      accession_id: "NBK501190",
      lactmed_url: "https://www.ncbi.nlm.nih.gov/books/NBK501190/",
      url: "https://www.ncbi.nlm.nih.gov/books/NBK501190/",
    },
    raw_openfda_interactions: "Probenecid decreases renal tubular secretion.",
    source_citations: [
      { source: "openFDA", url: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=abc" },
      { source: "NCBI LactMed", url: "https://www.ncbi.nlm.nih.gov/books/NBK501190/" },
    ],
    needs_review: false,
    clinical_synced_at: new Date("2026-11-25T00:00:00.000Z").toISOString(),
    ...overrides,
  };
}

function makeOpenFdaLabel(overrides: Partial<OpenFdaLabelData> = {}): OpenFdaLabelData {
  return {
    setId: "set-id-1",
    citationUrl: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=set-id-1",
    productType: "HUMAN PRESCRIPTION DRUG",
    brandNames: ["SAMPLEBRAND"],
    genericNames: ["AMOXICILLIN"],
    substanceNames: ["AMOXICILLIN"],
    manufacturer: "Example Pharma",
    dosageForm: "ORAL",
    pharmClass: "Antibacterial",
    rxcui: "723",
    indicationsAndUsage: "Treatment of susceptible bacterial infections.",
    dosageAndAdministration: "500 mg every 8 hours.",
    pediatricUse: "20 to 40 mg/kg/day.",
    specificPopulations: "Adjust dose in severe renal impairment.",
    adverseReactions: "Diarrhea, nausea.",
    pregnancy: "Pregnancy Category B. Animal studies showed no fetal harm.",
    nursingMothers: "Excreted in human milk in low concentrations.",
    drugInteractions: "Probenecid decreases renal tubular secretion.",
    ...overrides,
  };
}

function createMockLazyCacheDeps(
  overrides: Partial<DrugLazyCacheDeps> = {},
): DrugLazyCacheDeps {
  return {
    findLocalIngredient: vi.fn().mockResolvedValue(null),
    findLocalIngredientById: vi.fn().mockResolvedValue(null),
    findLocalBrand: vi.fn().mockResolvedValue(null),
    upsertIngredient: vi.fn().mockImplementation(async (payload) =>
      makeIngredient({
        ...payload,
        id: payload.id ?? `ing-saved-${payload.slug}`,
      }),
    ),
    upsertSynonyms: vi.fn().mockResolvedValue(undefined),
    upsertBrandProduct: vi.fn(),
    upsertProductIngredients: vi.fn(),
    acquireLock: vi.fn().mockResolvedValue(true),
    releaseLock: vi.fn().mockResolvedValue(undefined),
    validateWithRxNav: vi.fn().mockImplementation(async (term: string) => ({
      rxcui: `rx-${term.toLowerCase().replace(/[^a-z0-9]/g, "")}`,
      canonicalName: term,
      synonyms: [],
    })),
    fetchOpenFdaByGeneric: vi.fn().mockResolvedValue(makeOpenFdaLabel()),
    fetchOpenFdaByBrand: vi.fn().mockResolvedValue(null),
    fetchLactMed: vi.fn().mockResolvedValue({
      accessionId: "NBK501190",
      title: "Sample Drug",
      summaryText: "Limited information indicates maternal doses produce low levels in milk.",
      citationUrl: "https://www.ncbi.nlm.nih.gov/books/NBK501190/",
    }),
    summarizeWithGemini: vi.fn().mockResolvedValue({
      drug_class: "Antibakteri",
      indications: "Infeksi bakteri sensitif.",
      adult_dosing: "500 mg setiap 8 jam.",
      pediatric_dosing: "20 sampai 40 mg/kg/hari.",
      renal_hepatic_adjustment: "Sesuaikan dosis pada gangguan ginjal berat.",
      adverse_effects: {
        common: ["Diare", "Mual"],
        serious: ["Ruam alergi"],
        summary: "Efek samping ringan.",
      },
      lactation_profile: {
        safety_level: "Aman",
        summary: "Kadar obat di ASI rendah berdasarkan data LactMed.",
        infant_monitoring: "Pantau saluran cerna bayi.",
      },
      pregnancy_summary_openfda: "Studi hewan tidak menunjukkan bahaya pada janin.",
    }),
    sleep: vi.fn().mockResolvedValue(undefined),
    now: () => FIXED_NOW_MS,
    ...overrides,
  };
}

function makeCronRequest(options: {
  authorization?: string;
  body?: unknown;
  rawBody?: string;
} = {}): Request {
  const headers = new Headers();
  if (options.authorization !== undefined) {
    headers.set("Authorization", options.authorization);
  }
  let body: string | undefined;
  if (options.rawBody !== undefined) {
    body = options.rawBody;
    headers.set("Content-Type", "application/json");
  } else if (options.body !== undefined) {
    body = JSON.stringify(options.body);
    headers.set("Content-Type", "application/json");
  }

  return new Request("https://appoteker.id/api/cron/prewarm", {
    method: "POST",
    headers,
    body,
  });
}

describe("POST /api/cron/prewarm route config & proxy bypass", () => {
  it("exports maxDuration = 60 and dynamic = 'force-dynamic'", () => {
    expect(maxDuration).toBe(60);
    expect(dynamic).toBe("force-dynamic");
  });

  it("exempts /api/cron/prewarm from user login cookie redirects in proxy", async () => {
    expect(isUnauthenticatedAllowedPath("/api/cron/prewarm")).toBe(true);

    const requestWithoutCookieOrBearer = new NextRequest(
      "https://appoteker.id/api/cron/prewarm",
      { method: "POST" },
    );
    const proxyRes = await updateSupabaseSession(requestWithoutCookieOrBearer);
    expect(proxyRes.status).toBe(200);
    expect(proxyRes.headers.get("location")).toBeNull();
  });
});

describe("CRON_SECRET authentication (timingSafeEqual, 503 & 401)", () => {
  const originalCronSecret = process.env.CRON_SECRET;

  beforeEach(() => {
    process.env.CRON_SECRET = TEST_CRON_SECRET;
  });

  afterEach(() => {
    if (originalCronSecret === undefined) {
      delete process.env.CRON_SECRET;
    } else {
      process.env.CRON_SECRET = originalCronSecret;
    }
  });

  it("returns HTTP 503 when CRON_SECRET is not configured", async () => {
    delete process.env.CRON_SECRET;

    const response = await POST(
      makeCronRequest({ authorization: `Bearer ${TEST_CRON_SECRET}` }),
    );
    expect(response.status).toBe(503);
    const json = await response.json();
    expect(json.error).toBeTruthy();
    expect(JSON.stringify(json)).not.toContain(TEST_CRON_SECRET);
  });

  it("returns HTTP 401 without leaking details when Authorization header is missing, malformed, or wrong", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    try {
      const invalidHeaders: Array<string | undefined> = [
        undefined,
        "",
        "Bearer ",
        `Basic ${TEST_CRON_SECRET}`,
        TEST_CRON_SECRET,
        "Bearer short",
        `Bearer ${"x".repeat(TEST_CRON_SECRET.length)}`,
        `Bearer ${TEST_CRON_SECRET}-extra`,
      ];

      for (const authHeader of invalidHeaders) {
        const response = await POST(
          makeCronRequest({ authorization: authHeader }),
        );
        expect(response.status).toBe(401);
        const bodyText = await response.text();
        expect(bodyText).not.toContain(TEST_CRON_SECRET);
        expect(bodyText.toLowerCase()).not.toContain("cron_secret");
        expect(bodyText.toLowerCase()).not.toContain("bearer");
      }

      const logged = [
        ...errorSpy.mock.calls,
        ...logSpy.mock.calls,
        ...warnSpy.mock.calls,
      ]
        .flat()
        .map(String)
        .join("\n");
      expect(logged).not.toContain(TEST_CRON_SECRET);
    } finally {
      errorSpy.mockRestore();
      logSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });

  it("timingSafeSecretEqual handles equal, unequal same-length, and unequal different-length strings safely", () => {
    expect(timingSafeSecretEqual(TEST_CRON_SECRET, TEST_CRON_SECRET)).toBe(true);
    expect(
      timingSafeSecretEqual("a".repeat(TEST_CRON_SECRET.length), TEST_CRON_SECRET),
    ).toBe(false);
    expect(timingSafeSecretEqual("short", TEST_CRON_SECRET)).toBe(false);
    expect(timingSafeSecretEqual("", TEST_CRON_SECRET)).toBe(false);
  });

  it("verifyCronSecretAuthorization authorizes exact Bearer token", () => {
    expect(
      verifyCronSecretAuthorization(`Bearer ${TEST_CRON_SECRET}`, TEST_CRON_SECRET),
    ).toEqual({ ok: true });
    expect(verifyCronSecretAuthorization(null, TEST_CRON_SECRET)).toEqual({
      ok: false,
      status: 401,
    });
    expect(
      verifyCronSecretAuthorization(`Bearer ${TEST_CRON_SECRET}`, ""),
    ).toEqual({
      ok: false,
      status: 503,
    });
  });
});

describe("Optional JSON body parsing & limit clamping (1..3, default 1)", () => {
  it("applies safe defaults and clamps limit to [1, 3]", () => {
    expect(CRON_PREWARM_MIN_LIMIT).toBe(1);
    expect(CRON_PREWARM_MAX_LIMIT).toBe(3);
    expect(CRON_PREWARM_DEFAULT_LIMIT).toBe(1);

    expect(parseCronPrewarmBody(undefined)).toEqual({
      ok: true,
      data: { limit: 1, priority: "all", refreshIncomplete: true },
    });

    expect(parseCronPrewarmBody({})).toEqual({
      ok: true,
      data: { limit: 1, priority: "all", refreshIncomplete: true },
    });

    expect(parseCronPrewarmBody({ limit: 10 })).toEqual({
      ok: true,
      data: { limit: 3, priority: "all", refreshIncomplete: true },
    });

    expect(parseCronPrewarmBody({ limit: 0, priority: "linked" })).toEqual({
      ok: true,
      data: { limit: 1, priority: "linked", refreshIncomplete: true },
    });

    expect(
      parseCronPrewarmBody({
        limit: -4,
        priority: "popular",
        refreshIncomplete: false,
      }),
    ).toEqual({
      ok: true,
      data: { limit: 1, priority: "popular", refreshIncomplete: false },
    });

    expect(parseCronPrewarmBody({ limit: 2 })).toEqual({
      ok: true,
      data: { limit: 2, priority: "all", refreshIncomplete: true },
    });
  });

  it("rejects malformed JSON or invalid field types with HTTP 400", async () => {
    const resInvalidJson = await handleCronPrewarmPost(
      makeCronRequest({
        authorization: `Bearer ${TEST_CRON_SECRET}`,
        rawBody: "{not-valid-json",
      }),
      { getCronSecret: () => TEST_CRON_SECRET },
    );
    expect(resInvalidJson.status).toBe(400);

    const resInvalidPriority = await handleCronPrewarmPost(
      makeCronRequest({
        authorization: `Bearer ${TEST_CRON_SECRET}`,
        body: { priority: "unknown_mode" },
      }),
      { getCronSecret: () => TEST_CRON_SECRET },
    );
    expect(resInvalidPriority.status).toBe(400);

    const resInvalidLimitType = await handleCronPrewarmPost(
      makeCronRequest({
        authorization: `Bearer ${TEST_CRON_SECRET}`,
        body: { limit: "3" },
      }),
      { getCronSecret: () => TEST_CRON_SECRET },
    );
    expect(resInvalidLimitType.status).toBe(400);
  });

  it("clamps limit > 3 to max 3 drugs processed per request", async () => {
    const candidates: PrewarmCandidate[] = [
      "DrugOne",
      "DrugTwo",
      "DrugThree",
      "DrugFour",
      "DrugFive",
    ].map((name, idx) => ({
      queryName: name,
      tier: "linked",
      existing: makeIngredient({
        id: `ing-${idx + 1}`,
        slug: name.toLowerCase(),
        inn_name: name,
        clinical_synced_at: null,
      }),
    }));

    const lazyDeps = createMockLazyCacheDeps({
      findLocalIngredient: vi.fn().mockImplementation(async (query: string) => {
        const hit = candidates.find(
          (c) => c.existing?.inn_name.toLowerCase() === query.toLowerCase(),
        );
        return hit?.existing ?? null;
      }),
    });

    const response = await handleCronPrewarmPost(
      makeCronRequest({
        authorization: `Bearer ${TEST_CRON_SECRET}`,
        body: { limit: 15, priority: "all", refreshIncomplete: true },
      }),
      {
        getCronSecret: () => TEST_CRON_SECRET,
        getGeminiApiKey: () => "server-gemini-test-key",
        loadCandidates: vi.fn().mockResolvedValue(candidates),
        createLazyCacheDeps: () => lazyDeps,
        delayMs: 0,
      },
    );

    expect(response.status).toBe(200);
    const json = await response.json();
    expect(json.status).toBe("ok");
    expect(json.processed).toBe(3);
    expect(json.remaining).toBe(2);
    expect(json.results).toHaveLength(3);
    expect(json.results.map((r: { drug: string }) => r.drug)).toEqual([
      "DrugOne",
      "DrugTwo",
      "DrugThree",
    ]);
  });

  it("defaults to limit=1, priority='all', refreshIncomplete=true when POST body is omitted", async () => {
    const candidates: PrewarmCandidate[] = [
      {
        queryName: "Paracetamol",
        tier: "linked",
        existing: makeIngredient({
          id: "ing-1",
          slug: "paracetamol",
          inn_name: "Paracetamol",
          clinical_synced_at: null,
        }),
      },
      {
        queryName: "Metformin",
        tier: "popular",
        existing: makeIngredient({
          id: "ing-2",
          slug: "metformin",
          inn_name: "Metformin",
          clinical_synced_at: null,
        }),
      },
    ];

    const loadCandidates = vi.fn().mockResolvedValue(candidates);
    const lazyDeps = createMockLazyCacheDeps({
      findLocalIngredient: vi.fn().mockResolvedValue(candidates[0].existing),
    });

    const response = await handleCronPrewarmPost(
      makeCronRequest({ authorization: `Bearer ${TEST_CRON_SECRET}` }),
      {
        getCronSecret: () => TEST_CRON_SECRET,
        getGeminiApiKey: () => "server-gemini-test-key",
        loadCandidates,
        createLazyCacheDeps: () => lazyDeps,
        delayMs: 0,
      },
    );

    expect(response.status).toBe(200);
    expect(loadCandidates).toHaveBeenCalledWith("all");
    const json = await response.json();
    expect(json.status).toBe("ok");
    expect(json.processed).toBe(1);
    expect(json.remaining).toBe(1);
    expect(json.results).toHaveLength(1);
    expect(json.results[0]?.drug).toBe("Paracetamol");
  });

  it("returns HTTP 503 when server GEMINI_API_KEY is missing", async () => {
    const response = await handleCronPrewarmPost(
      makeCronRequest({ authorization: `Bearer ${TEST_CRON_SECRET}` }),
      {
        getCronSecret: () => TEST_CRON_SECRET,
        getGeminiApiKey: () => null,
      },
    );
    expect(response.status).toBe(503);
    const json = await response.json();
    expect(json.status).toBe("unavailable");
  });
});

describe("Smart candidate priority ordering: linked -> popular -> remaining (TGA)", () => {
  it("orders priority='all' strictly as linked (by brand count desc) -> popular (deduped) -> remaining TGA", () => {
    const linkedHigh = makeIngredient({
      id: "ing-linked-high",
      slug: "paracetamol",
      inn_name: "Paracetamol",
      usan_name: "Acetaminophen",
      clinical_synced_at: null,
    });
    const linkedLow = makeIngredient({
      id: "ing-linked-low",
      slug: "ambroxol",
      inn_name: "Ambroxol",
      usan_name: null,
      clinical_synced_at: null,
    });
    const popularUnlinked = makeIngredient({
      id: "ing-popular-only",
      slug: "metformin",
      inn_name: "Metformin",
      usan_name: "Metformin",
      clinical_synced_at: null,
    });
    const tgaRemainingA = makeIngredient({
      id: "ing-tga-a",
      slug: "albendazole",
      inn_name: "Albendazole",
      usan_name: "Albendazole",
      clinical_synced_at: null,
    });
    const tgaRemainingZ = makeIngredient({
      id: "ing-tga-z",
      slug: "zidovudine",
      inn_name: "Zidovudine",
      usan_name: "Zidovudine",
      clinical_synced_at: null,
    });

    const linkedCounts = new Map<string, number>([
      ["ing-linked-high", 42],
      ["ing-linked-low", 5],
    ]);

    const orderedAll = buildPrioritizedPrewarmCandidates({
      priority: "all",
      allIngredients: [
        tgaRemainingZ,
        popularUnlinked,
        linkedLow,
        tgaRemainingA,
        linkedHigh,
      ],
      allSynonyms: [
        { ingredient_id: "ing-linked-high", synonym_term: "Parasetamol" },
      ],
      linkedBrandCounts: linkedCounts,
      popularDrugNames: ["Paracetamol", "Metformin", "Attapulgite"],
    });

    expect(orderedAll.map((c) => ({ name: c.queryName, tier: c.tier }))).toEqual([
      // 1. Linked (most brands first)
      { name: "Paracetamol", tier: "linked" },
      { name: "Ambroxol", tier: "linked" },
      // 2. Popular (Paracetamol deduped because already in linked; Metformin matched; Attapulgite unseeded)
      { name: "Metformin", tier: "popular" },
      { name: "Attapulgite", tier: "popular" },
      // 3. Remaining active_ingredients (TGA), alphabetical
      { name: "Albendazole", tier: "remaining" },
      { name: "Zidovudine", tier: "remaining" },
    ]);

    const orderedLinked = buildPrioritizedPrewarmCandidates({
      priority: "linked",
      allIngredients: [tgaRemainingA, linkedLow, linkedHigh, popularUnlinked],
      allSynonyms: [],
      linkedBrandCounts: linkedCounts,
      popularDrugNames: ["Paracetamol", "Metformin"],
    });
    expect(orderedLinked.map((c) => c.queryName)).toEqual([
      "Paracetamol",
      "Ambroxol",
    ]);

    const orderedPopular = buildPrioritizedPrewarmCandidates({
      priority: "popular",
      allIngredients: [tgaRemainingA, linkedHigh, popularUnlinked],
      allSynonyms: [],
      linkedBrandCounts: linkedCounts,
      popularDrugNames: ["Paracetamol", "Metformin", "Attapulgite"],
    });
    expect(orderedPopular.map((c) => c.queryName)).toEqual([
      "Paracetamol",
      "Metformin",
      "Attapulgite",
    ]);
  });

  it("processes only incomplete drugs in priority order (skipping complete ones) and returns completed when 0 remain", async () => {
    const completeLinked = makeIngredient({
      id: "ing-complete",
      slug: "amoxicillin",
      inn_name: "Amoxicillin",
    });
    const otcBoilerplateLinked = makeIngredient({
      id: "ing-otc",
      slug: "cetirizine",
      inn_name: "Cetirizine",
      pregnancy_profile: {
        source: "openFDA",
        category: null,
        fda: {
          format: "pllr",
          category: null,
          risk_summary_id:
            "Jika hamil atau menyusui, tanyakan kepada dokter atau apoteker sebelum menggunakan obat ini.",
          raw_text: "If pregnant or breast-feeding, ask a health professional before use.",
          source_url: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=otc",
        },
      },
    });
    const missingFdaPopular = makeIngredient({
      id: "ing-missing-fda",
      slug: "ibuprofen",
      inn_name: "Ibuprofen",
      pregnancy_profile: { source: "TGA Australia", category: "C" },
    });
    const uncachedTga = makeIngredient({
      id: "ing-tga",
      slug: "albendazole",
      inn_name: "Albendazole",
      clinical_synced_at: null,
    });

    const orderedCandidates: PrewarmCandidate[] = [
      { queryName: "Amoxicillin", existing: completeLinked, tier: "linked" },
      { queryName: "Cetirizine", existing: otcBoilerplateLinked, tier: "linked" },
      { queryName: "Ibuprofen", existing: missingFdaPopular, tier: "popular" },
      { queryName: "Albendazole", existing: uncachedTga, tier: "remaining" },
    ];

    const lazyDeps = createMockLazyCacheDeps({
      findLocalIngredient: vi.fn().mockImplementation(async (q: string) => {
        const hit = orderedCandidates.find(
          (c) => c.existing?.inn_name.toLowerCase() === q.toLowerCase(),
        );
        return hit?.existing ?? null;
      }),
    });

    // Limit 2: skips Amoxicillin (complete), refreshes Cetirizine (linked, otc_boilerplate)
    // and Ibuprofen (popular, missing_fda_pregnancy); Albendazole remains (1 remaining).
    const res1 = await handleCronPrewarmPost(
      makeCronRequest({
        authorization: `Bearer ${TEST_CRON_SECRET}`,
        body: { limit: 2, priority: "all", refreshIncomplete: true },
      }),
      {
        getCronSecret: () => TEST_CRON_SECRET,
        getGeminiApiKey: () => "server-gemini-test-key",
        loadCandidates: vi.fn().mockResolvedValue(orderedCandidates),
        createLazyCacheDeps: () => lazyDeps,
        delayMs: 0,
      },
    );

    expect(res1.status).toBe(200);
    const json1 = await res1.json();
    expect(json1.status).toBe("ok");
    expect(json1.processed).toBe(2);
    expect(json1.remaining).toBe(1);
    expect(json1.results.map((r: { drug: string }) => r.drug)).toEqual([
      "Cetirizine",
      "Ibuprofen",
    ]);

    // When all candidates are already complete (0 remaining), immediately return completed without API calls
    const unusedDeps = createMockLazyCacheDeps();
    const resCompleted = await handleCronPrewarmPost(
      makeCronRequest({
        authorization: `Bearer ${TEST_CRON_SECRET}`,
      }),
      {
        getCronSecret: () => TEST_CRON_SECRET,
        getGeminiApiKey: () => "server-gemini-test-key",
        loadCandidates: vi
          .fn()
          .mockResolvedValue([
            { queryName: "Amoxicillin", existing: completeLinked, tier: "linked" },
          ]),
        createLazyCacheDeps: () => unusedDeps,
        delayMs: 0,
      },
    );

    expect(resCompleted.status).toBe(200);
    const jsonCompleted = await resCompleted.json();
    expect(jsonCompleted).toMatchObject({
      status: "completed",
      processed: 0,
      remaining: 0,
    });
    expect(unusedDeps.validateWithRxNav).not.toHaveBeenCalled();
    expect(unusedDeps.fetchOpenFdaByGeneric).not.toHaveBeenCalled();
    expect(unusedDeps.summarizeWithGemini).not.toHaveBeenCalled();
  });

  it("marks FDA pregnancy as format:'unavailable' when openFDA has no label so cron does not infinite-loop", async () => {
    const domperidoneRow = makeIngredient({
      id: "ing-domperidone",
      slug: "domperidone",
      inn_name: "Domperidone",
      usan_name: "Domperidone",
      clinical_synced_at: null,
      pregnancy_profile: {
        source: "TGA Australia",
        category: "B2",
        safety_statement: "Limited human data.",
      },
    });

    const deps = createMockLazyCacheDeps({
      findLocalIngredient: vi.fn().mockResolvedValue(domperidoneRow),
      fetchOpenFdaByGeneric: vi.fn().mockResolvedValue(null),
      fetchLactMed: vi.fn().mockResolvedValue(null),
    });

    const result = await discoverGenericDrug("Domperidone", deps);
    expect(result.found).toBe(true);
    if (result.found) {
      expect(result.ingredient.pregnancy_profile).toEqual(
        expect.objectContaining({
          source: "TGA Australia",
          category: "B2",
          fda: expect.objectContaining({
            format: "unavailable",
            category: null,
          }),
        }),
      );
    }
  });

  it("loads active_ingredients, synonyms, and product_ingredients from Supabase and orders linked -> popular -> remaining", async () => {
    const linkedRow = makeIngredient({
      id: "ing-linked",
      slug: "amoxicillin",
      inn_name: "Amoxicillin",
      clinical_synced_at: null,
    });
    const popularRow = makeIngredient({
      id: "ing-popular",
      slug: "metformin",
      inn_name: "Metformin",
      clinical_synced_at: null,
    });
    const tgaRow = makeIngredient({
      id: "ing-tga",
      slug: "albendazole",
      inn_name: "Albendazole",
      clinical_synced_at: null,
    });

    const mockSupabase = {
      from(table: string) {
        return {
          select() {
            return {
              order() {
                return {
                  async range(from: number, to: number) {
                    const dataset =
                      table === "active_ingredients"
                        ? [tgaRow, popularRow, linkedRow]
                        : table === "product_ingredients"
                          ? [{ ingredient_id: "ing-linked" }, { ingredient_id: "ing-linked" }]
                          : [{ ingredient_id: "ing-linked", synonym_term: "Amoksisilin" }];
                    return { data: dataset.slice(from, to + 1), error: null };
                  },
                };
              },
            };
          },
        };
      },
    } as unknown as SupabaseClient;

    const candidates = await loadPrewarmCandidatesFromSupabase(mockSupabase, "all");
    expect(candidates[0]).toMatchObject({
      queryName: "Amoxicillin",
      tier: "linked",
      linkedBrandCount: 2,
    });
    const metforminIdx = candidates.findIndex((c) => c.queryName === "Metformin");
    const albendazoleIdx = candidates.findIndex((c) => c.queryName === "Albendazole");
    expect(metforminIdx).toBeGreaterThan(0);
    expect(candidates[metforminIdx]?.tier).toBe("popular");
    expect(albendazoleIdx).toBeGreaterThan(metforminIdx);
    expect(candidates[albendazoleIdx]?.tier).toBe("remaining");
  });

  it("queues synced monograph_schema_version=1 rows for schema v2 upgrade when refreshIncomplete is true", async () => {
    const v1Row = makeIngredient({
      id: "ing-v1-schema",
      slug: "paracetamol-oral",
      inn_name: "Paracetamol",
      monograph_schema_version: 1,
    });
    const v2Row = makeIngredient({
      id: "ing-v2-schema",
      slug: "amoxicillin-oral",
      inn_name: "Amoxicillin",
      monograph_schema_version: 2,
    });

    const lazyDeps = createMockLazyCacheDeps();
    const res = await handleCronPrewarmPost(
      makeCronRequest({
        authorization: `Bearer ${TEST_CRON_SECRET}`,
        body: { limit: 2, priority: "all", refreshIncomplete: true },
      }),
      {
        getCronSecret: () => TEST_CRON_SECRET,
        getGeminiApiKey: () => "server-gemini-test-key",
        loadCandidates: vi.fn().mockResolvedValue([
          { queryName: "Amoxicillin", existing: v2Row, tier: "linked" },
          { queryName: "Paracetamol", existing: v1Row, tier: "linked" },
        ]),
        createLazyCacheDeps: () => lazyDeps,
        delayMs: 0,
      },
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.status).toBe("completed");
    expect(json.processed).toBe(1);
    expect(json.results).toHaveLength(1);
    expect(json.results[0]).toMatchObject({
      drug: "Paracetamol",
      outcome: "succeeded",
      reasons: ["outdated_schema"],
    });
  });
});

describe("Low-egress SQL RPC prewarm candidate loader (migration 011)", () => {
  it("builds compact canonicalized popular RPC entries including USAN mappings", () => {
    const entries = buildPopularPrewarmRpcEntries(["Paracetamol", "Amoxicillin"]);
    expect(entries).toEqual([
      {
        ord: 1,
        query_name: "Paracetamol",
        raw_slug: "paracetamol",
        canonical_slug: "paracetamol",
        inn_lower: "paracetamol",
        usan_lower: "acetaminophen",
      },
      {
        ord: 2,
        query_name: "Amoxicillin",
        raw_slug: "amoxicillin",
        canonical_slug: "amoxicillin",
        inn_lower: "amoxicillin",
        usan_lower: "amoxicillin",
      },
    ]);
  });

  it("queries RPC get_prewarm_candidates and hydrates only returned IDs without full-table scans", async () => {
    const v1Row = makeIngredient({
      id: "ing-rpc-1",
      slug: "paracetamol-oral",
      inn_name: "Paracetamol",
      monograph_schema_version: 1,
    });

    const rpcMock = vi.fn().mockResolvedValue({
      data: [
        {
          total_incomplete: 42,
          tier: "linked",
          query_name: "Paracetamol",
          linked_brand_count: 15,
          ingredient_id: "ing-rpc-1",
        },
        {
          total_incomplete: 42,
          tier: "popular",
          query_name: "Attapulgite",
          linked_brand_count: 0,
          ingredient_id: null,
        },
      ],
      error: null,
    });
    const inMock = vi.fn().mockResolvedValue({
      data: [v1Row],
      error: null,
    });
    const fromMock = vi.fn().mockReturnValue({
      select: vi.fn().mockReturnValue({
        in: inMock,
      }),
    });

    const mockSupabase = {
      rpc: rpcMock,
      from: fromMock,
    } as unknown as SupabaseClient;

    const batch = await loadPrewarmBatchFromSupabase(mockSupabase, {
      priority: "all",
      limit: 2,
      refreshIncomplete: true,
    });

    expect(rpcMock).toHaveBeenCalledTimes(1);
    expect(rpcMock).toHaveBeenCalledWith(
      "get_prewarm_candidates",
      expect.objectContaining({
        p_priority: "all",
        p_limit: 2,
        p_refresh_incomplete: true,
        p_stale_days: 180,
        p_target_schema_version: 2,
      }),
    );
    expect(fromMock).toHaveBeenCalledTimes(1);
    expect(fromMock).toHaveBeenCalledWith("active_ingredients");
    expect(inMock).toHaveBeenCalledWith("id", ["ing-rpc-1"]);

    expect(batch.source).toBe("sql_rpc");
    expect(batch.totalIncomplete).toBe(42);
    expect(batch.candidates).toEqual([
      {
        queryName: "Paracetamol",
        existing: v1Row,
        tier: "linked",
        linkedBrandCount: 15,
      },
      {
        queryName: "Attapulgite",
        existing: null,
        tier: "popular",
        linkedBrandCount: 0,
      },
    ]);
  });

  it("performs zero table queries when RPC returns empty (0 remaining)", async () => {
    const rpcMock = vi.fn().mockResolvedValue({ data: [], error: null });
    const fromMock = vi.fn();

    const mockSupabase = {
      rpc: rpcMock,
      from: fromMock,
    } as unknown as SupabaseClient;

    const batch = await loadPrewarmBatchFromSupabase(mockSupabase, {
      priority: "all",
      limit: 3,
      refreshIncomplete: true,
    });

    expect(batch).toEqual({
      candidates: [],
      totalIncomplete: 0,
      source: "sql_rpc",
    });
    expect(fromMock).not.toHaveBeenCalled();
  });

  it("skips active_ingredients hydration when all RPC rows are unseeded popular items", async () => {
    const rpcMock = vi.fn().mockResolvedValue({
      data: [
        {
          total_incomplete: 1,
          tier: "popular",
          query_name: "Attapulgite",
          linked_brand_count: 0,
          ingredient_id: null,
        },
      ],
      error: null,
    });
    const fromMock = vi.fn();

    const mockSupabase = {
      rpc: rpcMock,
      from: fromMock,
    } as unknown as SupabaseClient;

    const batch = await loadPrewarmBatchFromSupabase(mockSupabase, {
      priority: "popular",
      limit: 1,
      refreshIncomplete: true,
    });

    expect(fromMock).not.toHaveBeenCalled();
    expect(batch.totalIncomplete).toBe(1);
    expect(batch.candidates).toEqual([
      {
        queryName: "Attapulgite",
        existing: null,
        tier: "popular",
        linkedBrandCount: 0,
      },
    ]);
  });

  it("throws PrewarmRpcMissingError by default (cron safety) when RPC is missing, and falls back only when allowFullScanFallback is true", async () => {
    const missingRpcError = {
      code: "PGRST202",
      message: "Could not find the function public.get_prewarm_candidates in the schema cache",
    };

    const uncachedRow = makeIngredient({
      id: "ing-fallback-1",
      slug: "amoxicillin",
      inn_name: "Amoxicillin",
      clinical_synced_at: null,
    });

    const mockSupabase = {
      rpc: vi.fn().mockResolvedValue({ data: null, error: missingRpcError }),
      from(table: string) {
        return {
          select() {
            return {
              order() {
                return {
                  async range(from: number, to: number) {
                    const dataset =
                      table === "active_ingredients"
                        ? [uncachedRow]
                        : table === "product_ingredients"
                          ? [{ ingredient_id: "ing-fallback-1" }]
                          : [];
                    return { data: dataset.slice(from, to + 1), error: null };
                  },
                };
              },
            };
          },
        };
      },
    } as unknown as SupabaseClient;

    await expect(
      loadPrewarmBatchFromSupabase(mockSupabase, {
        priority: "linked",
        limit: 1,
        refreshIncomplete: true,
      }),
    ).rejects.toBeInstanceOf(PrewarmRpcMissingError);

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const fallbackBatch = await loadPrewarmBatchFromSupabase(mockSupabase, {
        priority: "linked",
        limit: 1,
        refreshIncomplete: true,
        allowFullScanFallback: true,
      });
      expect(fallbackBatch.source).toBe("full_scan_fallback");
      expect(fallbackBatch.totalIncomplete).toBe(1);
      expect(fallbackBatch.candidates).toHaveLength(1);
      expect(fallbackBatch.candidates[0]?.queryName).toBe("Amoxicillin");
      expect(warnSpy).toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("uses SQL totalIncomplete in handleCronPrewarmPost and returns HTTP 503 PREWARM_RPC_MISSING when RPC is unavailable", async () => {
    const v1RowA = makeIngredient({
      id: "ing-batch-a",
      slug: "paracetamol-oral",
      inn_name: "Paracetamol",
      monograph_schema_version: 1,
    });
    const v1RowB = makeIngredient({
      id: "ing-batch-b",
      slug: "amoxicillin-oral",
      inn_name: "Amoxicillin",
      monograph_schema_version: 1,
    });

    const lazyDeps = createMockLazyCacheDeps();
    const res = await handleCronPrewarmPost(
      makeCronRequest({
        authorization: `Bearer ${TEST_CRON_SECRET}`,
        body: { limit: 2, priority: "all", refreshIncomplete: true },
      }),
      {
        getCronSecret: () => TEST_CRON_SECRET,
        getGeminiApiKey: () => "server-gemini-test-key",
        loadBatch: vi.fn().mockResolvedValue({
          candidates: [
            { queryName: "Paracetamol", existing: v1RowA, tier: "linked", linkedBrandCount: 20 },
            { queryName: "Amoxicillin", existing: v1RowB, tier: "linked", linkedBrandCount: 15 },
          ],
          totalIncomplete: 120,
          source: "sql_rpc",
        }),
        createLazyCacheDeps: () => lazyDeps,
        delayMs: 0,
      },
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.status).toBe("ok");
    expect(json.processed).toBe(2);
    expect(json.remaining).toBe(118);

    const resMissingRpc = await handleCronPrewarmPost(
      makeCronRequest({
        authorization: `Bearer ${TEST_CRON_SECRET}`,
      }),
      {
        getCronSecret: () => TEST_CRON_SECRET,
        getGeminiApiKey: () => "server-gemini-test-key",
        loadBatch: vi.fn().mockRejectedValue(new PrewarmRpcMissingError()),
        createLazyCacheDeps: () => lazyDeps,
        delayMs: 0,
      },
    );

    expect(resMissingRpc.status).toBe(503);
    const missingJson = await resMissingRpc.json();
    expect(missingJson.status).toBe("unavailable");
    expect(missingJson.code).toBe("PREWARM_RPC_MISSING");
  });
});
