import { describe, expect, it, vi } from "vitest";
import {
  CLINICAL_REFRESH_TTL_DAYS,
  ExternalApiRateLimitError,
  type ActiveIngredientRecord,
  type DrugLazyCacheDeps,
  type OpenFdaLabelData,
} from "@/lib/services/drug-lazy-cache";
import {
  ACTIVE_INGREDIENT_PREWARM_COLUMNS,
  hasExternalClinicalReference,
  inspectIngredientCompleteness,
  isIndonesianOrEnglishOtcBoilerplate,
  isQuotaOrRateLimitError,
  parsePrewarmArgs,
  POPULAR_INDONESIAN_DRUGS,
  runPrewarmBatch,
  type PrewarmCandidate,
} from "./prewarm-utils";

function makeCompleteIngredient(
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
    indications: "Infeksi bakteri gram positif dan gram negatif yang sensitif.",
    adult_dosing: "500 mg setiap 8 jam per oral.",
    pediatric_dosing: "20-40 mg/kg/hari terbagi tiap 8 jam.",
    renal_hepatic_adjustment: "GFR < 30 mL/menit: 500 mg tiap 12-24 jam.",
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
        risk_summary_id: "Studi reproduksi hewan tidak menunjukkan risiko pada janin.",
        raw_text: "Pregnancy Category B. Reproduction studies in mice and rats showed no fetal harm.",
        source_url: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=abc",
      },
    },
    lactation_profile: {
      source: "lactmed",
      status: "safe",
      safety_level: "Aman",
      summary: "Kadar amoksisilin dalam ASI sangat rendah dan umumnya kompatibel dengan menyusui.",
      infant_monitoring: "Pantau diare atau kandidiasis oral ringan pada bayi.",
      openfda_field: null,
      raw_text: null,
      openfda_url: null,
      accession_id: "NBK501190",
      lactmed_url: "https://www.ncbi.nlm.nih.gov/books/NBK501190/",
      url: "https://www.ncbi.nlm.nih.gov/books/NBK501190/",
    },
    raw_openfda_interactions: "Probenecid decreases renal tubular secretion of amoxicillin.",
    source_citations: [
      { source: "openFDA", url: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=abc" },
      { source: "NCBI LactMed", url: "https://www.ncbi.nlm.nih.gov/books/NBK501190/" },
    ],
    needs_review: false,
    clinical_synced_at: new Date("2026-11-20T00:00:00.000Z").toISOString(),
    ...overrides,
  };
}

function makeOpenFdaLabel(overrides: Partial<OpenFdaLabelData> = {}): OpenFdaLabelData {
  return {
    setId: "set-id-1",
    citationUrl: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=set-id-1",
    productType: "HUMAN PRESCRIPTION DRUG",
    brandNames: ["AMOXIL"],
    genericNames: ["AMOXICILLIN"],
    substanceNames: ["AMOXICILLIN"],
    manufacturer: "Example Pharma",
    dosageForm: "ORAL",
    pharmClass: "Penicillin-class Antibacterial",
    rxcui: "723",
    indicationsAndUsage: "Treatment of susceptible bacterial infections.",
    dosageAndAdministration: "500 mg every 8 hours.",
    pediatricUse: "20 to 40 mg/kg/day.",
    specificPopulations: "Adjust dose in severe renal impairment.",
    adverseReactions: "Diarrhea, nausea, rash.",
    pregnancy: "Pregnancy Category B. Animal studies showed no fetal harm.",
    nursingMothers: "Excreted in human milk in low concentrations.",
    drugInteractions: "Probenecid decreases renal tubular secretion.",
    ...overrides,
  };
}

function createMockDeps(overrides: Partial<DrugLazyCacheDeps> = {}): DrugLazyCacheDeps {
  return {
    findLocalIngredient: vi.fn().mockResolvedValue(null),
    findLocalIngredientById: vi.fn().mockResolvedValue(null),
    findLocalBrand: vi.fn().mockResolvedValue(null),
    upsertIngredient: vi.fn().mockImplementation(async (payload) =>
      makeCompleteIngredient({
        ...payload,
        id: payload.id ?? "ing-saved",
      }),
    ),
    upsertSynonyms: vi.fn().mockResolvedValue(undefined),
    upsertBrandProduct: vi.fn(),
    upsertProductIngredients: vi.fn(),
    acquireLock: vi.fn().mockResolvedValue(true),
    releaseLock: vi.fn().mockResolvedValue(undefined),
    validateWithRxNav: vi.fn().mockResolvedValue({
      rxcui: "723",
      canonicalName: "Amoxicillin",
      synonyms: [],
    }),
    fetchOpenFdaByGeneric: vi.fn().mockResolvedValue(makeOpenFdaLabel()),
    fetchOpenFdaByBrand: vi.fn().mockResolvedValue(null),
    fetchLactMed: vi.fn().mockResolvedValue({
      accessionId: "NBK501190",
      title: "Amoxicillin",
      summaryText: "Limited information indicates maternal doses produce low levels in milk.",
      citationUrl: "https://www.ncbi.nlm.nih.gov/books/NBK501190/",
    }),
    summarizeWithGemini: vi.fn().mockResolvedValue({
      drug_class: "Antibakteri Penisilin",
      indications: "Infeksi bakteri sensitif.",
      adult_dosing: "500 mg setiap 8 jam.",
      pediatric_dosing: "20 sampai 40 mg/kg/hari.",
      renal_hepatic_adjustment: "Sesuaikan dosis pada gangguan ginjal berat.",
      adverse_effects: {
        common: ["Diare", "Mual"],
        serious: ["Ruam alergi"],
        summary: "Efek samping gastrointestinal ringan.",
      },
      lactation_profile: {
        safety_level: "Aman",
        summary: "Kadar obat di ASI rendah berdasarkan data LactMed.",
        infant_monitoring: "Pantau flora saluran cerna bayi.",
      },
      pregnancy_summary_openfda: "Studi hewan tidak menunjukkan bahaya pada janin.",
    }),
    sleep: vi.fn().mockResolvedValue(undefined),
    now: () => Date.parse("2026-11-29T00:00:00.000Z"),
    ...overrides,
  };
}

describe("POPULAR_INDONESIAN_DRUGS", () => {
  it("contains 60-80 unique high-frequency Indonesian pharmacy drugs including core items", () => {
    expect(POPULAR_INDONESIAN_DRUGS.length).toBeGreaterThanOrEqual(60);
    expect(POPULAR_INDONESIAN_DRUGS.length).toBeLessThanOrEqual(80);

    const normalized = POPULAR_INDONESIAN_DRUGS.map((d) => d.trim().toLowerCase());
    expect(new Set(normalized).size).toBe(POPULAR_INDONESIAN_DRUGS.length);

    for (const required of [
      "Paracetamol",
      "Amoxicillin",
      "Amlodipine",
      "Metformin",
      "Omeprazole",
      "Cetirizine",
      "Ibuprofen",
      "Ciprofloxacin",
      "Dexamethasone",
      "Sertraline",
    ]) {
      expect(POPULAR_INDONESIAN_DRUGS).toContain(required);
    }
  });
});

describe("parsePrewarmArgs", () => {
  it("returns sensible defaults when no arguments are passed", () => {
    expect(parsePrewarmArgs([])).toEqual({
      priority: "popular",
      limit: 50,
      delayMs: 3000,
      refreshIncomplete: false,
      dryRun: false,
      help: false,
    });
  });

  it("parses --priority, --limit, --delay, --refresh-incomplete, and --dry-run", () => {
    expect(
      parsePrewarmArgs([
        "--priority=linked",
        "--limit=25",
        "--delay=1500",
        "--refresh-incomplete",
        "--dry-run",
      ]),
    ).toEqual({
      priority: "linked",
      limit: 25,
      delayMs: 1500,
      refreshIncomplete: true,
      dryRun: true,
      help: false,
    });

    expect(
      parsePrewarmArgs(["--priority", "all", "--limit", "10", "--delay", "0"]),
    ).toEqual({
      priority: "all",
      limit: 10,
      delayMs: 0,
      refreshIncomplete: false,
      dryRun: false,
      help: false,
    });
  });

  it("rejects invalid priorities, limits, delays, and unknown flags", () => {
    expect(() => parsePrewarmArgs(["--priority=invalid"])).toThrow(/--priority/);
    expect(() => parsePrewarmArgs(["--limit=0"])).toThrow(/--limit/);
    expect(() => parsePrewarmArgs(["--limit=abc"])).toThrow(/--limit/);
    expect(() => parsePrewarmArgs(["--delay=-1"])).toThrow(/--delay/);
    expect(() => parsePrewarmArgs(["--unknown-flag"])).toThrow(/tidak dikenal/);
  });
});

describe("inspectIngredientCompleteness", () => {
  const nowMs = Date.parse("2026-11-29T00:00:00.000Z");

  it("marks uncached and >180d stale rows as incomplete", () => {
    const uncached = makeCompleteIngredient({ clinical_synced_at: null });
    expect(inspectIngredientCompleteness(uncached, { nowMs, refreshIncomplete: false })).toEqual({
      complete: false,
      reasons: ["uncached"],
    });

    const staleMs = nowMs - (CLINICAL_REFRESH_TTL_DAYS + 2) * 24 * 60 * 60 * 1000;
    const stale = makeCompleteIngredient({
      clinical_synced_at: new Date(staleMs).toISOString(),
    });
    expect(inspectIngredientCompleteness(stale, { nowMs, refreshIncomplete: false })).toEqual({
      complete: false,
      reasons: ["stale_180d"],
    });
  });

  it("skips synced rows when refreshIncomplete is false", () => {
    const legacyRow = makeCompleteIngredient({
      pregnancy_profile: { source: "TGA Australia", category: "A" },
      lactation_profile: { safety_level: "Aman", summary: "Aman." },
    });

    expect(inspectIngredientCompleteness(legacyRow, { nowMs, refreshIncomplete: false })).toEqual({
      complete: true,
      reasons: [],
    });
  });

  it("flags missing FDA pregnancy, incomplete lactation/LactMed, and OTC boilerplate when refreshIncomplete is true", () => {
    const completeRow = makeCompleteIngredient();
    expect(inspectIngredientCompleteness(completeRow, { nowMs, refreshIncomplete: true })).toEqual({
      complete: true,
      reasons: [],
    });

    const missingFda = makeCompleteIngredient({
      pregnancy_profile: { source: "TGA Australia", category: "A" },
    });
    expect(
      inspectIngredientCompleteness(missingFda, { nowMs, refreshIncomplete: true }).reasons,
    ).toContain("missing_fda_pregnancy");

    const uidOnlyLactMed = makeCompleteIngredient({
      lactation_profile: {
        source: "openfda",
        status: "info",
        safety_level: "Lihat Ringkasan FDA",
        summary: "Narasi openFDA",
        accession_id: "NBK501190",
        lactmed_url: "https://www.ncbi.nlm.nih.gov/books/NBK501190/",
      },
    });
    expect(
      inspectIngredientCompleteness(uidOnlyLactMed, { nowMs, refreshIncomplete: true }).reasons,
    ).toContain("incomplete_lactation");

    const otcBoilerplateRow = makeCompleteIngredient({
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
    expect(
      inspectIngredientCompleteness(otcBoilerplateRow, { nowMs, refreshIncomplete: true }).reasons,
    ).toContain("otc_boilerplate");
  });

  it("includes v2 schema columns in ACTIVE_INGREDIENT_PREWARM_COLUMNS and flags monograph_schema_version < 2 when refreshIncomplete is true", () => {
    expect(ACTIVE_INGREDIENT_PREWARM_COLUMNS).toContain("dosing_profile");
    expect(ACTIVE_INGREDIENT_PREWARM_COLUMNS).toContain("section_citations");
    expect(ACTIVE_INGREDIENT_PREWARM_COLUMNS).toContain("monograph_schema_version");

    const v1Row = makeCompleteIngredient({ monograph_schema_version: 1 });
    expect(
      inspectIngredientCompleteness(v1Row, { nowMs, refreshIncomplete: true }),
    ).toEqual({
      complete: false,
      reasons: ["outdated_schema"],
    });
    expect(
      inspectIngredientCompleteness(v1Row, { nowMs, refreshIncomplete: false }),
    ).toEqual({
      complete: true,
      reasons: [],
    });

    const v2Row = makeCompleteIngredient({ monograph_schema_version: 2 });
    expect(
      inspectIngredientCompleteness(v2Row, { nowMs, refreshIncomplete: true }),
    ).toEqual({
      complete: true,
      reasons: [],
    });
  });

  it("distinguishes OTC boilerplate from professional clinical Indonesian summaries", () => {
    expect(
      isIndonesianOrEnglishOtcBoilerplate(
        "Jika hamil atau menyusui, tanyakan kepada tenaga kesehatan sebelum penggunaan.",
      ),
    ).toBe(true);

    expect(
      isIndonesianOrEnglishOtcBoilerplate(
        "Obat diekskresikan ke dalam ASI dalam kadar rendah; pada trimester ketiga dapat menyebabkan penutupan duktus arteriosus. Konsultasikan dengan dokter sebelum penggunaan.",
      ),
    ).toBe(false);
  });
});

describe("isQuotaOrRateLimitError & hasExternalClinicalReference", () => {
  it("detects HTTP 429 and Gemini quota errors", () => {
    expect(isQuotaOrRateLimitError(new ExternalApiRateLimitError("https://api.fda.gov"))).toBe(
      true,
    );
    expect(isQuotaOrRateLimitError({ statusCode: 429, message: "Too Many Requests" })).toBe(true);
    expect(isQuotaOrRateLimitError(new Error("RESOURCE_EXHAUSTED: exceeded current quota"))).toBe(
      true,
    );
    expect(isQuotaOrRateLimitError(new Error("Network ECONNRESET"))).toBe(false);
  });

  it("identifies whether an ingredient has official external clinical references", () => {
    expect(hasExternalClinicalReference(makeCompleteIngredient())).toBe(true);
    expect(
      hasExternalClinicalReference(
        makeCompleteIngredient({
          indications: "Informasi tidak tersedia pada referensi",
          adult_dosing: "Informasi tidak tersedia pada referensi",
          source_citations: [{ source: "TGA Australia" }],
        }),
      ),
    ).toBe(false);
  });
});

describe("runPrewarmBatch", () => {
  it("is resumable: skips complete drugs without burning limit or delay, and processes remaining up to limit", async () => {
    const completeDrug = makeCompleteIngredient({ id: "ing-1", slug: "amoxicillin", inn_name: "Amoxicillin" });
    const uncachedA = makeCompleteIngredient({
      id: "ing-2",
      slug: "metformin",
      inn_name: "Metformin",
      clinical_synced_at: null,
    });
    const uncachedB = makeCompleteIngredient({
      id: "ing-3",
      slug: "omeprazole",
      inn_name: "Omeprazole",
      clinical_synced_at: null,
    });
    const uncachedC = makeCompleteIngredient({
      id: "ing-4",
      slug: "cetirizine",
      inn_name: "Cetirizine",
      clinical_synced_at: null,
    });

    const deps = createMockDeps({
      findLocalIngredient: vi.fn().mockImplementation(async (query: string) => {
        if (query === "Metformin") return uncachedA;
        if (query === "Omeprazole") return uncachedB;
        if (query === "Cetirizine") return uncachedC;
        return null;
      }),
    });

    const candidates: PrewarmCandidate[] = [
      { queryName: "Amoxicillin", existing: completeDrug },
      { queryName: "Metformin", existing: uncachedA },
      { queryName: "Omeprazole", existing: uncachedB },
      { queryName: "Cetirizine", existing: uncachedC },
    ];

    const summary = await runPrewarmBatch({
      candidates,
      options: {
        priority: "popular",
        limit: 2,
        delayMs: 500,
        refreshIncomplete: false,
        dryRun: false,
        help: false,
      },
      deps,
    });

    expect(summary.skipped).toBe(1);
    expect(summary.succeeded).toBe(2);
    expect(summary.processed).toBe(2);
    expect(summary.stoppedReason).toBe("limit_reached");
    // Sleep is called only between the 2 processed drugs (1 time), not after skipped drug
    expect(deps.sleep).toHaveBeenCalledTimes(1);
    expect(deps.sleep).toHaveBeenCalledWith(500);
  });

  it("refreshes incomplete cached drugs when --refresh-incomplete is enabled", async () => {
    const incompleteDrug = makeCompleteIngredient({
      id: "ing-old",
      slug: "ibuprofen",
      inn_name: "Ibuprofen",
      pregnancy_profile: { source: "TGA Australia", category: "C" }, // belum ada properti fda
    });
    const deps = createMockDeps();

    const summary = await runPrewarmBatch({
      candidates: [{ queryName: "Ibuprofen", existing: incompleteDrug }],
      options: {
        priority: "popular",
        limit: 5,
        delayMs: 0,
        refreshIncomplete: true,
        dryRun: false,
        help: false,
      },
      deps,
    });

    expect(summary.succeeded).toBe(1);
    expect(summary.skipped).toBe(0);
    expect(deps.upsertIngredient).toHaveBeenCalledTimes(1);
  });

  it("stops gracefully after 3 consecutive quota/429 errors", async () => {
    const rateLimitErr = new ExternalApiRateLimitError("https://api.fda.gov/drug/label.json");
    const deps = createMockDeps({
      validateWithRxNav: vi.fn().mockRejectedValue(rateLimitErr),
    });

    const candidates: PrewarmCandidate[] = [
      { queryName: "DrugA", existing: null },
      { queryName: "DrugB", existing: null },
      { queryName: "DrugC", existing: null },
      { queryName: "DrugD", existing: null },
      { queryName: "DrugE", existing: null },
    ];

    const summary = await runPrewarmBatch({
      candidates,
      options: {
        priority: "popular",
        limit: 50,
        delayMs: 0,
        refreshIncomplete: false,
        dryRun: false,
        help: false,
      },
      deps,
    });

    expect(summary.failedTemporary).toBe(3);
    expect(summary.consecutiveRateLimitErrors).toBe(3);
    expect(summary.processed).toBe(3);
    expect(summary.stoppedReason).toBe("rate_limit_graceful_stop");
  });

  it("categorizes 404 RxNav/openFDA misses as notAvailable and does not call Gemini on dry-run", async () => {
    const deps = createMockDeps({
      validateWithRxNav: vi.fn().mockResolvedValue(null),
      fetchOpenFdaByGeneric: vi.fn().mockResolvedValue(null),
    });

    const drySummary = await runPrewarmBatch({
      candidates: [{ queryName: "Attapulgite", existing: null }],
      options: {
        priority: "popular",
        limit: 5,
        delayMs: 0,
        refreshIncomplete: false,
        dryRun: true,
        help: false,
      },
      deps,
    });
    expect(drySummary.dryRunQueued).toBe(1);
    expect(deps.summarizeWithGemini).not.toHaveBeenCalled();

    const liveSummary = await runPrewarmBatch({
      candidates: [{ queryName: "NonExistentDrugXYZ", existing: null }],
      options: {
        priority: "popular",
        limit: 5,
        delayMs: 0,
        refreshIncomplete: false,
        dryRun: false,
        help: false,
      },
      deps,
    });
    expect(liveSummary.notAvailable).toBe(1);
    expect(liveSummary.succeeded).toBe(0);
    expect(deps.summarizeWithGemini).not.toHaveBeenCalled();
  });
});
