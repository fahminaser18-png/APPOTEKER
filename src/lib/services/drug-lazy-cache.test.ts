import { describe, expect, it, vi } from "vitest";
import {
  CLINICAL_REFRESH_TTL_DAYS,
  buildClinicalMonographPrompts,
  buildLactationProfile,
  classifyOpenFdaLactationStatus,
  createDefaultDrugLazyCacheDeps,
  discoverBrandDrug,
  discoverGenericDrug,
  drugDiscoverInputSchema,
  extractFdaLactationProfile,
  extractFdaPregnancyProfile,
  extractLactMedSummaryFromHtml,
  fetchOpenFdaLabelByGeneric,
  isClinicalSyncStale,
  isOtcConsumerBoilerplate,
  parseLactMedSummaryFromPubChemView,
  parseLactMedXmlSummary,
  resolveGeminiApiKey,
  runWithGeminiModelFallback,
  scoreOpenFdaLabelRichness,
  selectBestOpenFdaResult,
  type ActiveIngredientRecord,
  type DrugLazyCacheDeps,
  type DrugProductRecord,
  type OpenFdaLabelData,
  type RawOpenFdaResult,
} from "./drug-lazy-cache";

function makeIngredient(
  overrides: Partial<ActiveIngredientRecord> = {},
): ActiveIngredientRecord {
  return {
    id: "ing-uuid-1",
    slug: "tirzepatide",
    inn_name: "Tirzepatide",
    usan_name: "Tirzepatide",
    rxcui: "2601723",
    atc_code: null,
    drug_class: "GIP and GLP-1 receptor agonist",
    indications: "Terapi diabetes melitus tipe 2.",
    adult_dosing: "Dosis awal 2,5 mg subkutan sekali seminggu, maksimal 15 mg sekali seminggu.",
    pediatric_dosing: "Informasi tidak tersedia pada referensi",
    renal_hepatic_adjustment: "Tidak diperlukan penyesuaian dosis khusus.",
    adverse_effects: {
      common: ["Mual", "Diare"],
      serious: ["Pankreatitis"],
      summary: "Efek gastrointestinal umum terjadi.",
    },
    pregnancy_profile: null,
    lactation_profile: {
      safety_level: "Data Terbatas",
      summary: "Data menyusui masih terbatas.",
      infant_monitoring: null,
    },
    raw_openfda_interactions: "Delays gastric emptying and may impact absorption of oral drugs.",
    source_citations: [],
    needs_review: false,
    clinical_synced_at: new Date().toISOString(),
    ...overrides,
  };
}

function makeOpenFdaLabel(overrides: Partial<OpenFdaLabelData> = {}): OpenFdaLabelData {
  return {
    setId: "set-id-123",
    citationUrl: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=set-id-123",
    brandNames: ["MOUNJARO"],
    genericNames: ["TIRZEPATIDE"],
    substanceNames: ["TIRZEPATIDE"],
    manufacturer: "Eli Lilly and Company",
    dosageForm: "Injection",
    pharmClass: "GIP and GLP-1 Receptor Agonist",
    rxcui: "2601723",
    indicationsAndUsage: "Indicated as an adjunct to diet and exercise for type 2 diabetes mellitus.",
    dosageAndAdministration:
      "Recommended starting dosage is 2.5 mg injected subcutaneously once weekly. Maximum dosage is 15 mg once weekly.",
    pediatricUse: "",
    specificPopulations: "No dosage adjustment is recommended for renal or hepatic impairment.",
    adverseReactions: "Most common adverse reactions are nausea, diarrhea, decreased appetite.",
    pregnancy: "Based on animal studies, may cause fetal harm.",
    nursingMothers: "There are no data on the presence of tirzepatide in human milk.",
    drugInteractions:
      "Tirzepatide delays gastric emptying and has the potential to impact the absorption of concomitantly administered oral medications.",
    ...overrides,
  };
}

function createMockDeps(overrides: Partial<DrugLazyCacheDeps> = {}): DrugLazyCacheDeps {
  return {
    findLocalIngredient: vi.fn().mockResolvedValue(null),
    findLocalIngredientById: vi.fn().mockResolvedValue(null),
    findLocalBrand: vi.fn().mockResolvedValue(null),
    upsertIngredient: vi.fn().mockImplementation(async (payload) =>
      makeIngredient({
        ...payload,
        id: payload.id ?? "ing-new-1",
      }),
    ),
    upsertSynonyms: vi.fn().mockResolvedValue(undefined),
    upsertBrandProduct: vi.fn().mockImplementation(async (payload) => ({
      id: "prod-new-1",
      slug: payload.slug,
      source_key: payload.source_key,
      source_type: payload.source_type,
      brand_name: payload.brand_name,
      manufacturer: payload.manufacturer,
      dosage_form: payload.dosage_form,
      packaging: payload.packaging,
      nie_bpom: payload.nie_bpom,
      is_generic_branded: payload.is_generic_branded,
      registration_status: "Aktif",
    })),
    upsertProductIngredients: vi.fn().mockResolvedValue(undefined),
    acquireLock: vi.fn().mockResolvedValue(true),
    releaseLock: vi.fn().mockResolvedValue(undefined),
    validateWithRxNav: vi.fn().mockResolvedValue(null),
    fetchOpenFdaByGeneric: vi.fn().mockResolvedValue(null),
    fetchOpenFdaByBrand: vi.fn().mockResolvedValue(null),
    fetchLactMed: vi.fn().mockResolvedValue(null),
    summarizeWithGemini: vi.fn().mockResolvedValue({
      drug_class: "Agonis reseptor GIP dan GLP-1",
      indications: "Terapi tambahan diet dan olahraga pada diabetes melitus tipe 2.",
      adult_dosing:
        "Dosis awal 2,5 mg subkutan sekali seminggu. Dosis maksimal 15 mg sekali seminggu.",
      pediatric_dosing: "Informasi tidak tersedia pada referensi",
      renal_hepatic_adjustment: "Tidak diperlukan penyesuaian dosis pada gangguan ginjal atau hati.",
      adverse_effects: {
        common: ["Mual", "Diare"],
        serious: ["Risiko pankreatitis"],
        summary: "Efek samping paling sering berupa mual dan diare.",
      },
      lactation_profile: {
        safety_level: "Data Terbatas",
        summary: "Belum tersedia data keberadaan tirzepatide pada ASI manusia.",
        infant_monitoring: null,
      },
      pregnancy_summary_openfda: "Berdasarkan studi hewan, berpotensi menyebabkan bahaya janin.",
    }),
    sleep: vi.fn().mockResolvedValue(undefined),
    now: () => Date.parse("2026-11-28T12:00:00.000Z"),
    pollIntervalMs: 1,
    maxPollAttempts: 3,
    ...overrides,
  };
}

describe("isClinicalSyncStale", () => {
  const nowMs = Date.parse("2026-11-28T12:00:00.000Z");

  it("returns true when clinical_synced_at is null or older than 180 days", () => {
    expect(isClinicalSyncStale(null, nowMs)).toBe(true);
    const oldDate = new Date(
      nowMs - (CLINICAL_REFRESH_TTL_DAYS + 1) * 24 * 60 * 60 * 1000,
    ).toISOString();
    expect(isClinicalSyncStale(oldDate, nowMs)).toBe(true);
  });

  it("returns false when clinical_synced_at is within 180 days", () => {
    const freshDate = new Date(nowMs - 30 * 24 * 60 * 60 * 1000).toISOString();
    expect(isClinicalSyncStale(freshDate, nowMs)).toBe(false);
  });
});

describe("discoverGenericDrug", () => {
  it("rejects non-drug / spam queries with 404 and calls Gemini 0 times (anti-spam)", async () => {
    const deps = createMockDeps({
      validateWithRxNav: vi.fn().mockResolvedValue(null),
      fetchOpenFdaByGeneric: vi.fn().mockResolvedValue(null),
    });

    const result = await discoverGenericDrug("bakso urat 999 xyz", deps);

    expect(result.found).toBe(false);
    if (!result.found) {
      expect(result.httpStatus).toBe(404);
    }
    expect(deps.summarizeWithGemini).not.toHaveBeenCalled();
    expect(deps.acquireLock).not.toHaveBeenCalled();
    expect(deps.upsertIngredient).not.toHaveBeenCalled();
  });

  it("serves fresh cached ingredient immediately without external API or Gemini calls", async () => {
    const cached = makeIngredient({
      clinical_synced_at: "2026-11-01T00:00:00.000Z",
    });
    const deps = createMockDeps({
      findLocalIngredient: vi.fn().mockResolvedValue(cached),
    });

    const result = await discoverGenericDrug("Tirzepatide", deps);

    expect(result.found).toBe(true);
    if (result.found) {
      expect(result.source).toBe("cache");
      expect(result.refreshTriggered).toBe(false);
      expect(result.ingredient.id).toBe(cached.id);
    }
    expect(deps.validateWithRxNav).not.toHaveBeenCalled();
    expect(deps.summarizeWithGemini).not.toHaveBeenCalled();
  });

  it("serves stale (>180 days) cached ingredient immediately and triggers lock-protected background refresh", async () => {
    const staleDate = "2025-12-01T00:00:00.000Z";
    const cached = makeIngredient({ clinical_synced_at: staleDate });
    const backgroundTasks: Array<() => Promise<void>> = [];

    const deps = createMockDeps({
      findLocalIngredient: vi.fn().mockResolvedValue(cached),
      fetchOpenFdaByGeneric: vi.fn().mockResolvedValue(makeOpenFdaLabel()),
      fetchLactMed: vi.fn().mockResolvedValue({
        accessionId: "NBK585000",
        title: "Tirzepatide",
        summaryText: "No data available on tirzepatide during lactation.",
        citationUrl: "https://www.ncbi.nlm.nih.gov/books/NBK585000/",
      }),
    });

    const result = await discoverGenericDrug("Tirzepatide", deps, {
      scheduleBackground: (task) => {
        backgroundTasks.push(task);
      },
    });

    expect(result.found).toBe(true);
    if (result.found) {
      expect(result.source).toBe("cache_stale_refreshing");
      expect(result.refreshTriggered).toBe(true);
      expect(result.ingredient.id).toBe(cached.id);
    }
    expect(backgroundTasks).toHaveLength(1);

    // Execute the scheduled background refresh task and confirm it acquires lock, refreshes, and releases lock
    await backgroundTasks[0]();
    expect(deps.acquireLock).toHaveBeenCalledTimes(1);
    expect(deps.summarizeWithGemini).toHaveBeenCalledTimes(1);
    expect(deps.upsertIngredient).toHaveBeenCalledTimes(1);
    expect(deps.releaseLock).toHaveBeenCalledTimes(1);
  });

  it("discovers a valid post-2021 drug via RxNav + openFDA + LactMed + Gemini, saves raw_openfda_interactions & clinical_synced_at, and releases lock", async () => {
    const deps = createMockDeps({
      validateWithRxNav: vi.fn().mockResolvedValue({
        rxcui: "2601723",
        canonicalName: "Tirzepatide",
        synonyms: ["LY3298176"],
      }),
      fetchOpenFdaByGeneric: vi.fn().mockResolvedValue(makeOpenFdaLabel()),
      fetchLactMed: vi.fn().mockResolvedValue({
        accessionId: "NBK585000",
        title: "Tirzepatide",
        summaryText: "No published information on use during breastfeeding.",
        citationUrl: "https://www.ncbi.nlm.nih.gov/books/NBK585000/",
      }),
    });

    const result = await discoverGenericDrug("Tirzepatide", deps);

    expect(result.found).toBe(true);
    if (result.found) {
      expect(result.source).toBe("discovered");
      expect(result.ingredient.rxcui).toBe("2601723");
      expect(result.ingredient.needs_review).toBe(false);
      expect(result.ingredient.raw_openfda_interactions).toContain("delays gastric emptying");
      expect(result.ingredient.clinical_synced_at).toBe("2026-11-28T12:00:00.000Z");
    }
    expect(deps.acquireLock).toHaveBeenCalledWith("rxcui:2601723", 30);
    expect(deps.releaseLock).toHaveBeenCalledWith("rxcui:2601723");
    expect(deps.upsertSynonyms).toHaveBeenCalledTimes(1);
  });

  it("marks needs_review = true when Gemini alters a clinical dose (500 mg -> 50 mg)", async () => {
    const deps = createMockDeps({
      validateWithRxNav: vi.fn().mockResolvedValue({
        rxcui: "161",
        canonicalName: "Acetaminophen",
        synonyms: ["Paracetamol"],
      }),
      fetchOpenFdaByGeneric: vi.fn().mockResolvedValue(
        makeOpenFdaLabel({
          genericNames: ["ACETAMINOPHEN"],
          substanceNames: ["ACETAMINOPHEN"],
          rxcui: "161",
          dosageAndAdministration: "Adults: 500 mg every 6 hours. Maximum 4000 mg per day.",
        }),
      ),
      summarizeWithGemini: vi.fn().mockResolvedValue({
        drug_class: "Analgesik dan antipiretik",
        indications: "Meredakan nyeri ringan dan demam.",
        adult_dosing: "Dewasa: 50 mg setiap 6 jam. Maksimal 4000 mg per hari.",
        pediatric_dosing: "Informasi tidak tersedia pada referensi",
        renal_hepatic_adjustment: "Informasi tidak tersedia pada referensi",
        adverse_effects: {
          common: ["Mual"],
          serious: ["Hepatotoksisitas"],
          summary: "Risiko hepatotoksisitas pada dosis berlebih.",
        },
        lactation_profile: {
          safety_level: "Aman",
          summary: "Kompatibel dengan menyusui.",
          infant_monitoring: null,
        },
        pregnancy_summary_openfda: null,
      }),
    });

    const result = await discoverGenericDrug("Acetaminophen", deps);

    expect(result.found).toBe(true);
    if (result.found) {
      expect(result.ingredient.needs_review).toBe(true);
    }
    expect(deps.releaseLock).toHaveBeenCalledTimes(1);
  });

  it("polls and returns leader result without duplicate Gemini call when lock is already held", async () => {
    const leaderRow = makeIngredient({ clinical_synced_at: "2026-11-28T12:00:00.000Z" });
    const findLocalIngredient = vi
      .fn()
      .mockResolvedValueOnce(null) // initial lookup
      .mockResolvedValueOnce(null) // re-check after RxNav
      .mockResolvedValueOnce(null) // poll 1
      .mockResolvedValueOnce(leaderRow); // poll 2 succeeds

    const deps = createMockDeps({
      findLocalIngredient,
      validateWithRxNav: vi.fn().mockResolvedValue({
        rxcui: "2601723",
        canonicalName: "Tirzepatide",
        synonyms: [],
      }),
      acquireLock: vi.fn().mockResolvedValue(false),
    });

    const result = await discoverGenericDrug("Tirzepatide", deps);

    expect(result.found).toBe(true);
    if (result.found) {
      expect(result.source).toBe("cache_after_wait");
      expect(result.ingredient.id).toBe(leaderRow.id);
    }
    expect(deps.summarizeWithGemini).not.toHaveBeenCalled();
    expect(deps.releaseLock).not.toHaveBeenCalled();
  });

  it("preserves existing TGA Australia pregnancy_profile when enriching an existing ingredient", async () => {
    const existingTgaRow = makeIngredient({
      id: "ing-tga-1",
      slug: "amoxicillin",
      inn_name: "Amoxicillin",
      usan_name: "Amoxicillin",
      rxcui: null,
      clinical_synced_at: null,
      pregnancy_profile: {
        source: "TGA Australia",
        category: "A",
        safety_statement: "Drugs which have been taken by a large number of pregnant women.",
        classifications: ["Antibiotic"],
        entries: [],
      },
    });

    const deps = createMockDeps({
      findLocalIngredient: vi.fn().mockResolvedValue(existingTgaRow),
      validateWithRxNav: vi.fn().mockResolvedValue({
        rxcui: "723",
        canonicalName: "Amoxicillin",
        synonyms: ["Amoksisilin"],
      }),
      fetchOpenFdaByGeneric: vi.fn().mockResolvedValue(
        makeOpenFdaLabel({
          genericNames: ["AMOXICILLIN"],
          substanceNames: ["AMOXICILLIN"],
          rxcui: "723",
          dosageAndAdministration: "Adults: 500 mg every 8 hours.",
        }),
      ),
      summarizeWithGemini: vi.fn().mockResolvedValue({
        drug_class: "Antibiotik Penisilin",
        indications: "Infeksi bakteri rentan.",
        adult_dosing: "Dewasa: 500 mg setiap 8 jam.",
        pediatric_dosing: "Informasi tidak tersedia pada referensi",
        renal_hepatic_adjustment: "Informasi tidak tersedia pada referensi",
        adverse_effects: { common: ["Diare"], serious: ["Anafilaksis"], summary: "Umumnya ditoleransi baik." },
        lactation_profile: { safety_level: "Aman", summary: "Kompatibel saat menyusui.", infant_monitoring: null },
        pregnancy_summary_openfda: "Data klinis tidak menunjukkan peningkatan risiko cacat lahir.",
      }),
    });

    const result = await discoverGenericDrug("Amoxicillin", deps);

    expect(result.found).toBe(true);
    if (result.found) {
      expect(result.ingredient.pregnancy_profile).toEqual(
        expect.objectContaining({
          source: "TGA Australia",
          category: "A",
          safety_statement: "Drugs which have been taken by a large number of pregnant women.",
          openfda_summary: "Data klinis tidak menunjukkan peningkatan risiko cacat lahir.",
          fda: expect.objectContaining({
            format: "pllr",
            category: null,
            risk_summary_id: "Data klinis tidak menunjukkan peningkatan risiko cacat lahir.",
          }),
        }),
      );
    }
  });

  it("extracts legacy FDA letter deterministically while preserving existing TGA profile", async () => {
    const existingTgaRow = makeIngredient({
      id: "ing-tga-legacy",
      slug: "ciprofloxacin",
      inn_name: "Ciprofloxacin",
      usan_name: "Ciprofloxacin",
      clinical_synced_at: null,
      pregnancy_profile: {
        source: "TGA Australia",
        category: "B3",
        safety_statement: "Fluoroquinolones cause arthropathy in juvenile animals.",
        classifications: ["Antimicrobials"],
        entries: [{ tga_name: "ciprofloxacin", category: "B3", safety_statement: null }],
      },
    });

    const deps = createMockDeps({
      findLocalIngredient: vi.fn().mockResolvedValue(existingTgaRow),
      validateWithRxNav: vi.fn().mockResolvedValue({
        rxcui: "2551",
        canonicalName: "Ciprofloxacin",
        synonyms: [],
      }),
      fetchOpenFdaByGeneric: vi.fn().mockResolvedValue(
        makeOpenFdaLabel({
          genericNames: ["CIPROFLOXACIN"],
          substanceNames: ["CIPROFLOXACIN"],
          pregnancy: "Teratogenic Effects. Pregnancy Category C: There are no adequate studies in pregnant women.",
        }),
      ),
      summarizeWithGemini: vi.fn().mockResolvedValue({
        drug_class: "Antibiotik Fluorokuinolon",
        indications: "Infeksi bakteri rentan.",
        adult_dosing: "500 mg tiap 12 jam.",
        pediatric_dosing: "Informasi tidak tersedia pada referensi",
        renal_hepatic_adjustment: "Sesuaikan bila CrCl < 50 mL/menit.",
        adverse_effects: { common: ["Mual"], serious: ["Tendinitis"], summary: "Umumnya ringan." },
        lactation_profile: { safety_level: "Waspada", summary: "Gunakan hati-hati.", infant_monitoring: null },
        pregnancy_summary_openfda: "Belum ada studi terkontrol memadai pada wanita hamil.",
      }),
    });

    const result = await discoverGenericDrug("Ciprofloxacin", deps);

    expect(result.found).toBe(true);
    if (result.found) {
      expect(result.ingredient.pregnancy_profile).toEqual(
        expect.objectContaining({
          source: "TGA Australia",
          category: "B3",
          safety_statement: "Fluoroquinolones cause arthropathy in juvenile animals.",
          entries: [{ tga_name: "ciprofloxacin", category: "B3", safety_statement: null }],
          fda: expect.objectContaining({
            format: "legacy_letter",
            category: "C",
            risk_summary_id: "Belum ada studi terkontrol memadai pada wanita hamil.",
          }),
        }),
      );
    }
  });

  it("never falls back to TGA category B2 when enriching an ingredient without official TGA data", async () => {
    const existingWithoutTga = makeIngredient({
      id: "ing-no-tga-1",
      slug: "carbazochrome-sodium-sulfonate",
      inn_name: "Carbazochrome sodium sulfonate",
      usan_name: null,
      rxcui: null,
      clinical_synced_at: null,
      pregnancy_profile: null,
    });

    const deps = createMockDeps({
      findLocalIngredient: vi.fn().mockResolvedValue(existingWithoutTga),
      validateWithRxNav: vi.fn().mockResolvedValue({
        rxcui: "999999",
        canonicalName: "Carbazochrome sodium sulfonate",
        synonyms: [],
      }),
      fetchOpenFdaByGeneric: vi.fn().mockResolvedValue(
        makeOpenFdaLabel({
          genericNames: ["CARBAZOCHROME SODIUM SULFONATE"],
          substanceNames: ["CARBAZOCHROME SODIUM SULFONATE"],
          pregnancy: "No adequate and well-controlled studies in pregnant women.",
        }),
      ),
      summarizeWithGemini: vi.fn().mockResolvedValue({
        drug_class: "Hemostatik",
        indications: "Terapi perdarahan kapiler.",
        adult_dosing: "30-90 mg per hari.",
        pediatric_dosing: "Informasi tidak tersedia pada referensi",
        renal_hepatic_adjustment: "Informasi tidak tersedia pada referensi",
        adverse_effects: { common: [], serious: [], summary: "Reaksi ringan." },
        lactation_profile: { safety_level: "Data Terbatas", summary: "Informasi tidak tersedia pada referensi", infant_monitoring: null },
        pregnancy_summary_openfda: "Belum ada studi terkontrol memadai pada wanita hamil.",
      }),
    });

    const result = await discoverGenericDrug("Carbazochrome sodium sulfonate", deps);

    expect(result.found).toBe(true);
    if (result.found) {
      expect(result.ingredient.pregnancy_profile).toEqual({
        source: "openFDA",
        category: null,
        safety_statement: "Belum ada studi terkontrol memadai pada wanita hamil.",
        fda: {
          format: "pllr",
          category: null,
          risk_summary_id: "Belum ada studi terkontrol memadai pada wanita hamil.",
          raw_text: "No adequate and well-controlled studies in pregnant women.",
          source_url: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=set-id-123",
        },
      });
    }
  });
});

describe("extractFdaPregnancyProfile", () => {
  it('extracts explicit legacy FDA letter when "Pregnancy Category C" is present', () => {
    const result = extractFdaPregnancyProfile({
      pregnancy:
        "PREGNANCY: Teratogenic Effects: Pregnancy Category C. Animal reproduction studies have shown an adverse effect on the fetus.",
    });

    expect(result).toEqual({
      format: "legacy_letter",
      category: "C",
      raw_text:
        "PREGNANCY: Teratogenic Effects: Pregnancy Category C. Animal reproduction studies have shown an adverse effect on the fetus.",
    });
  });

  it("checks teratogenic_effects and pregnancy_or_breast_feeding fields as well", () => {
    const fromTeratogenic = extractFdaPregnancyProfile({
      pregnancy: "",
      teratogenic_effects: ["Teratogenic Effects: Category B — No evidence of harm to the fetus."],
    });
    expect(fromTeratogenic.format).toBe("legacy_letter");
    expect(fromTeratogenic.category).toBe("B");

    const fromPregOrBf = extractFdaPregnancyProfile({
      pregnancy: "",
      pregnancy_or_breast_feeding: ["Contraindicated in pregnancy. Pregnancy Category X."],
    });
    expect(fromPregOrBf.format).toBe("legacy_letter");
    expect(fromPregOrBf.category).toBe("X");
  });

  it("classifies modern post-2015 PLLR narratives without letter as pllr and never guesses a letter", () => {
    const result = extractFdaPregnancyProfile({
      pregnancy:
        "8.1 Pregnancy Risk Summary: Available data on use in pregnant women with Hepatitis B or Vitamin B deficiency are insufficient to evaluate a drug-associated risk of major birth defects. In this risk category a clinician should discuss Child-Pugh Category B status and note TGA Category B2 in Australia.",
    });

    expect(result.format).toBe("pllr");
    expect(result.category).toBeNull();
    expect(result.raw_text).toContain("8.1 Pregnancy Risk Summary");
  });

  it("returns unavailable with null category and raw_text when all FDA pregnancy fields are empty", () => {
    expect(
      extractFdaPregnancyProfile({
        pregnancy: "",
        teratogenicEffects: "   ",
        pregnancyOrBreastFeeding: "",
      }),
    ).toEqual({
      format: "unavailable",
      category: null,
      raw_text: null,
    });

    expect(extractFdaPregnancyProfile(null)).toEqual({
      format: "unavailable",
      category: null,
      raw_text: null,
    });
  });
});

describe("discoverBrandDrug", () => {
  it("returns { found: false, suggestBrandFlow: true } with 0 Gemini calls when brand is absent from local DB and openFDA", async () => {
    const deps = createMockDeps({
      findLocalBrand: vi.fn().mockResolvedValue(null),
      fetchOpenFdaByBrand: vi.fn().mockResolvedValue(null),
    });

    const result = await discoverBrandDrug("MerekLokalBaru2026", deps);

    expect(result).toEqual({
      found: false,
      mode: "brand",
      query: "MerekLokalBaru2026",
      suggestBrandFlow: true,
    });
    expect(deps.summarizeWithGemini).not.toHaveBeenCalled();
    expect(deps.upsertBrandProduct).not.toHaveBeenCalled();
  });

  it("saves global brand with source_type = 'openfda_global' and links active ingredients when found in openFDA", async () => {
    const deps = createMockDeps({
      findLocalBrand: vi.fn().mockResolvedValue(null),
      fetchOpenFdaByBrand: vi.fn().mockResolvedValue(makeOpenFdaLabel()),
      validateWithRxNav: vi.fn().mockResolvedValue({
        rxcui: "2601723",
        canonicalName: "Tirzepatide",
        synonyms: [],
      }),
      fetchOpenFdaByGeneric: vi.fn().mockResolvedValue(makeOpenFdaLabel()),
      fetchLactMed: vi.fn().mockResolvedValue(null),
    });

    const result = await discoverBrandDrug("Mounjaro", deps);

    expect(result.found).toBe(true);
    if (result.found) {
      expect(result.source).toBe("openfda_global");
      expect(result.product.source_type).toBe("openfda_global");
      expect(result.product.brand_name).toBe("MOUNJARO");
      expect(result.ingredients).toHaveLength(1);
    }
    expect(deps.upsertBrandProduct).toHaveBeenCalledWith(
      expect.objectContaining({
        source_type: "openfda_global",
        brand_name: "MOUNJARO",
      }),
    );
    expect(deps.upsertProductIngredients).toHaveBeenCalledTimes(1);
  });

  it("returns existing local brand product directly if already present in drug_products", async () => {
    const existingProduct: DrugProductRecord = {
      id: "prod-local-1",
      slug: "sanmol-500-mg",
      source_key: "indeks_obat_2021:sanmol:abc",
      source_type: "indeks_obat_2021",
      brand_name: "Sanmol",
      manufacturer: "Sanbe Farma",
      dosage_form: "Tablet",
      packaging: null,
      nie_bpom: null,
      is_generic_branded: false,
      registration_status: "Aktif",
    };

    const deps = createMockDeps({
      findLocalBrand: vi.fn().mockResolvedValue({
        product: existingProduct,
        ingredients: [makeIngredient({ inn_name: "Paracetamol", slug: "paracetamol" })],
      }),
    });

    const result = await discoverBrandDrug("Sanmol", deps);

    expect(result.found).toBe(true);
    if (result.found) {
      expect(result.source).toBe("cache");
      expect(result.product.id).toBe("prod-local-1");
    }
    expect(deps.fetchOpenFdaByBrand).not.toHaveBeenCalled();
  });
});

describe("Gemini model fallback and API key resolution", () => {
  it("reads GEMINI_API_KEY explicitly before GOOGLE_GENERATIVE_AI_API_KEY", () => {
    expect(
      resolveGeminiApiKey({
        GEMINI_API_KEY: "  explicit-gemini-key  ",
        GOOGLE_GENERATIVE_AI_API_KEY: "fallback-key",
      }),
    ).toBe("explicit-gemini-key");

    expect(
      resolveGeminiApiKey({
        GEMINI_API_KEY: "",
        GOOGLE_GENERATIVE_AI_API_KEY: "  fallback-key  ",
      }),
    ).toBe("fallback-key");

    expect(resolveGeminiApiKey({})).toBeNull();
  });

  it("falls back to next Gemini flash model when a model returns 404 NOT_FOUND or 503 UNAVAILABLE", async () => {
    const attempted: string[] = [];
    const result = await runWithGeminiModelFallback(
      ["gemini-2.5-flash", "gemini-3.8-flash", "gemini-3.6-flash"],
      async (modelId) => {
        attempted.push(modelId);
        if (modelId === "gemini-2.5-flash") {
          const err = new Error("models/gemini-2.5-flash is no longer available to new users");
          (err as Error & { statusCode?: number }).statusCode = 404;
          throw err;
        }
        if (modelId === "gemini-3.8-flash") {
          const err = new Error("This model is currently experiencing high demand");
          (err as Error & { statusCode?: number }).statusCode = 503;
          throw err;
        }
        return { ok: true, usedModel: modelId };
      },
    );

    expect(attempted).toEqual([
      "gemini-2.5-flash",
      "gemini-3.8-flash",
      "gemini-3.6-flash",
    ]);
    expect(result).toEqual({ ok: true, usedModel: "gemini-3.6-flash" });
  });

  it("does not silently swallow non-recoverable 401/403 authentication errors", async () => {
    const attempted: string[] = [];
    await expect(
      runWithGeminiModelFallback(["gemini-3.8-flash", "gemini-3.6-flash"], async (modelId) => {
        attempted.push(modelId);
        const err = new Error("API key not valid");
        (err as Error & { statusCode?: number }).statusCode = 403;
        throw err;
      }),
    ).rejects.toThrow(/API key not valid/);

    expect(attempted).toEqual(["gemini-3.8-flash"]);
  });
});

describe("parseLactMedXmlSummary", () => {
  it("returns empty string when NCBI efetch returns only an IdList without clinical prose", () => {
    const idListXml = `<?xml version="1.0" ?>
<!DOCTYPE eEfetchResult PUBLIC "-//NLM//DTD efetch 20020605//EN" "https://eutils.ncbi.nlm.nih.gov/eutils/dtd/20020605/uilist.dtd">
<IdList>
    <Id>5341028</Id>
</IdList>`;

    expect(parseLactMedXmlSummary(idListXml)).toBe("");
  });

  it("extracts Summary of Use during Lactation text when clinical XML section is present", () => {
    const bookXml = `<book-part><sec><title>Summary of Use during Lactation</title><p>No published information is available on the clinical use of tirzepatide during breastfeeding.</p></sec></book-part>`;
    expect(parseLactMedXmlSummary(bookXml)).toContain("clinical use of tirzepatide");
  });
});

describe("extractFdaLactationProfile and openFDA lactation fallback", () => {
  it("prioritizes lactation (PLLR 8.2), then nursing_mothers, then pregnancy_or_breast_feeding", () => {
    const fromLactation = extractFdaLactationProfile({
      lactation: ["8.2 Lactation: There are no data on presence in human milk."],
      nursing_mothers: ["Legacy nursing mothers text."],
      pregnancy_or_breast_feeding: ["OTC ask health professional."],
    });
    expect(fromLactation).toEqual({
      available: true,
      openfda_field: "lactation",
      raw_text: "8.2 Lactation: There are no data on presence in human milk.",
    });

    const fromNursing = extractFdaLactationProfile({
      lactation: [],
      nursing_mothers: ["It is not known whether this drug is excreted in human milk."],
      pregnancy_or_breast_feeding: ["OTC text."],
    });
    expect(fromNursing).toEqual({
      available: true,
      openfda_field: "nursing_mothers",
      raw_text: "It is not known whether this drug is excreted in human milk.",
    });

    const fromOtcClinical = extractFdaLactationProfile({
      lactation: null,
      nursing_mothers: "",
      pregnancy_or_breast_feeding: [
        "Excreted in human milk in small amounts; monitor breastfed infants for drowsiness.",
      ],
    });
    expect(fromOtcClinical).toEqual({
      available: true,
      openfda_field: "pregnancy_or_breast_feeding",
      raw_text:
        "Excreted in human milk in small amounts; monitor breastfed infants for drowsiness.",
    });

    // Boilerplate kemasan konsumen OTC WAJIB ditolak (bukan fallback menyusui)
    expect(
      extractFdaLactationProfile({
        lactation: null,
        nursing_mothers: "",
        pregnancy_or_breast_feeding: [
          "If pregnant or breast-feeding, ask a health professional before use.",
        ],
      }),
    ).toEqual({
      available: false,
      openfda_field: null,
      raw_text: null,
    });

    expect(
      extractFdaLactationProfile({
        lactation: "",
        nursing_mothers: [],
        pregnancy_or_breast_feeding: null,
      }),
    ).toEqual({
      available: false,
      openfda_field: null,
      raw_text: null,
    });
  });

  it("never classifies unknown/missing human milk data as safe and restricts avoid to explicit prohibitions", () => {
    expect(
      classifyOpenFdaLactationStatus(
        "There are no data on the presence of tirzepatide in human milk, the effects on the breastfed infant, or the effects on milk production.",
        "Aman",
      ),
    ).toEqual({ status: "caution", safetyLevel: "Waspada" });

    expect(
      classifyOpenFdaLactationStatus(
        "It is not known whether this drug is excreted in human milk.",
        "Aman",
      ),
    ).toEqual({ status: "caution", safetyLevel: "Waspada" });

    expect(
      classifyOpenFdaLactationStatus(
        "Breastfeeding is not recommended during treatment with this drug and for 2 weeks after the final dose.",
        "Waspada",
      ),
    ).toEqual({ status: "avoid", safetyLevel: "Hindari" });

    expect(
      classifyOpenFdaLactationStatus(
        "Contraindicated in nursing mothers.",
        "Waspada",
      ),
    ).toEqual({ status: "avoid", safetyLevel: "Hindari" });

    expect(
      classifyOpenFdaLactationStatus(
        "Because of the potential for serious adverse reactions in nursing infants, discontinue nursing.",
        "Waspada",
      ),
    ).toEqual({ status: "avoid", safetyLevel: "Hindari" });

    // Neutral PLLR narrative without explicit prohibition -> info ("Lihat Ringkasan FDA")
    expect(
      classifyOpenFdaLactationStatus(
        "Drug X is present in human milk at 0.2 mcg/mL. The developmental and health benefits of breastfeeding should be considered along with the mother's clinical need.",
        "Lihat Ringkasan FDA",
      ),
    ).toEqual({ status: "info", safetyLevel: "Lihat Ringkasan FDA" });

    // Never escalates to avoid without explicit prohibition
    expect(
      classifyOpenFdaLactationStatus(
        "Drug X is present in human milk at 0.2 mcg/mL. Consider maternal clinical need.",
        "Hindari",
      ),
    ).toEqual({ status: "caution", safetyLevel: "Waspada" });

    // Explicit compatible/safe evidence + Gemini Aman -> safe
    expect(
      classifyOpenFdaLactationStatus(
        "Published data indicate this drug is compatible with breastfeeding with no adverse effects in breastfed infants.",
        "Aman",
      ),
    ).toEqual({ status: "safe", safetyLevel: "Aman" });
  });

  it("uses NCBI LactMed as primary source when clinical summary text is available", () => {
    const profile = buildLactationProfile({
      lactMed: {
        accessionId: "NBK501922",
        title: "Amoxicillin",
        summaryText: "Limited information indicates maternal doses produce low levels in milk and would not be expected to cause adverse effects in breastfed infants.",
        citationUrl: "https://www.ncbi.nlm.nih.gov/books/NBK501922/",
      },
      openFda: makeOpenFdaLabel({
        lactation: "8.2 Lactation: Excreted in human milk.",
      }),
      extractedFdaLactation: {
        available: true,
        openfda_field: "lactation",
        raw_text: "8.2 Lactation: Excreted in human milk.",
      },
      geminiLactation: {
        safety_level: "Aman",
        summary: "Kadar dalam ASI sangat rendah dan umumnya aman untuk bayi menyusu.",
        infant_monitoring: "Pantau diare ringan atau kandidiasis oral pada bayi.",
      },
    });

    expect(profile).toEqual({
      source: "lactmed",
      status: "safe",
      safety_level: "Aman",
      summary: "Kadar dalam ASI sangat rendah dan umumnya aman untuk bayi menyusu.",
      infant_monitoring: "Pantau diare ringan atau kandidiasis oral pada bayi.",
      openfda_field: null,
      raw_text: null,
      openfda_url: null,
      accession_id: "NBK501922",
      lactmed_url: "https://www.ncbi.nlm.nih.gov/books/NBK501922/",
      url: "https://www.ncbi.nlm.nih.gov/books/NBK501922/",
    });
  });

  it("falls back to openFDA lactation when LactMed returns UID/NBK link without clinical text, while preserving LactMed link", async () => {
    const openFdaLabel = makeOpenFdaLabel({
      lactation:
        "8.2 Lactation: There are no data on the presence of tirzepatide in human milk, the effects on the breastfed infant, or the effects on milk production.",
      nursingMothers: "",
    });

    const deps = createMockDeps({
      validateWithRxNav: vi.fn().mockResolvedValue({
        rxcui: "2601723",
        canonicalName: "Tirzepatide",
        synonyms: [],
      }),
      fetchOpenFdaByGeneric: vi.fn().mockResolvedValue(openFdaLabel),
      fetchLactMed: vi.fn().mockResolvedValue({
        accessionId: "NBK585000",
        title: "Tirzepatide",
        summaryText: "", // UID/NBK ditemukan, namun efetch hanya mengembalikan IdList tanpa teks klinis
        citationUrl: "https://www.ncbi.nlm.nih.gov/books/NBK585000/",
      }),
      summarizeWithGemini: vi.fn().mockResolvedValue({
        drug_class: "Agonis reseptor GIP dan GLP-1",
        indications: "Terapi diabetes melitus tipe 2.",
        adult_dosing: "Dosis awal 2,5 mg subkutan sekali seminggu, maksimal 15 mg sekali seminggu.",
        pediatric_dosing: "Informasi tidak tersedia pada referensi",
        renal_hepatic_adjustment: "Tidak diperlukan penyesuaian dosis khusus.",
        adverse_effects: { common: ["Mual"], serious: ["Pankreatitis"], summary: "Efek GI umum." },
        lactation_profile: {
          safety_level: "Aman", // Sengaja disimulasikan salah -> wajib diturunkan deterministik, bukan safe!
          summary: "Belum tersedia data keberadaan tirzepatide dalam ASI manusia maupun efeknya pada bayi menyusu.",
          infant_monitoring: null,
        },
        pregnancy_summary_openfda: "Berdasarkan studi hewan, berpotensi menyebabkan bahaya janin.",
      }),
    });

    const result = await discoverGenericDrug("Tirzepatide", deps);
    expect(result.found).toBe(true);
    if (result.found) {
      expect(result.ingredient.lactation_profile).toEqual({
        source: "openfda",
        status: "caution",
        safety_level: "Waspada",
        summary: "Belum tersedia data keberadaan tirzepatide dalam ASI manusia maupun efeknya pada bayi menyusu.",
        infant_monitoring: null,
        openfda_field: "lactation",
        raw_text:
          "8.2 Lactation: There are no data on the presence of tirzepatide in human milk, the effects on the breastfed infant, or the effects on milk production.",
        openfda_url: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=set-id-123",
        accession_id: "NBK585000",
        lactmed_url: "https://www.ncbi.nlm.nih.gov/books/NBK585000/",
        url: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=set-id-123",
      });
    }
  });

  it("returns unavailable with Data tidak tersedia and null summary when both LactMed and openFDA lactation are empty", async () => {
    const openFdaWithoutLactation = makeOpenFdaLabel({
      lactation: "",
      nursingMothers: "",
      pregnancyOrBreastFeeding: "",
    });

    const deps = createMockDeps({
      validateWithRxNav: vi.fn().mockResolvedValue({
        rxcui: "2601723",
        canonicalName: "Tirzepatide",
        synonyms: [],
      }),
      fetchOpenFdaByGeneric: vi.fn().mockResolvedValue(openFdaWithoutLactation),
      fetchLactMed: vi.fn().mockResolvedValue(null),
      summarizeWithGemini: vi.fn().mockResolvedValue({
        drug_class: "Agonis reseptor GIP dan GLP-1",
        indications: "Terapi diabetes melitus tipe 2.",
        adult_dosing: "Dosis awal 2,5 mg subkutan sekali seminggu, maksimal 15 mg sekali seminggu.",
        pediatric_dosing: "Informasi tidak tersedia pada referensi",
        renal_hepatic_adjustment: "Tidak diperlukan penyesuaian dosis khusus.",
        adverse_effects: { common: ["Mual"], serious: [], summary: "Efek GI ringan." },
        lactation_profile: {
          safety_level: "Aman", // Halusinasi model wajib diabaikan saat sumber kosong!
          summary: "Diasumsikan aman.",
          infant_monitoring: null,
        },
        pregnancy_summary_openfda: null,
      }),
    });

    const result = await discoverGenericDrug("Tirzepatide", deps);
    expect(result.found).toBe(true);
    if (result.found) {
      expect(result.ingredient.lactation_profile).toEqual({
        source: "unavailable",
        status: "unavailable",
        safety_level: "Data tidak tersedia",
        summary: null,
        infant_monitoring: null,
        openfda_field: null,
        raw_text: null,
        openfda_url: null,
        accession_id: null,
        lactmed_url: null,
        url: null,
      });
    }
  });
});

describe("openFDA Rx priority, OTC consumer boilerplate filter, and LactMed HTML/PubChem extraction", () => {
  it("prioritizes HUMAN PRESCRIPTION DRUG labels over HUMAN OTC DRUG labels and prefers single-ingredient clinical richness", () => {
    const otcLabel: RawOpenFdaResult = {
      set_id: "otc-1",
      openfda: {
        product_type: ["HUMAN OTC DRUG"],
        generic_name: ["ACETAMINOPHEN"],
        substance_name: ["ACETAMINOPHEN"],
      },
      pregnancy_or_breast_feeding: [
        "If pregnant or breast-feeding, ask a health professional before use.",
      ],
      dosage_and_administration: ["Take 2 tablets every 6 hours. Ask a doctor before use."],
    };

    const sparseRxLabel: RawOpenFdaResult = {
      set_id: "rx-sparse",
      openfda: {
        product_type: ["HUMAN PRESCRIPTION DRUG"],
        generic_name: ["ACETAMINOPHEN"],
        substance_name: ["ACETAMINOPHEN"],
      },
      indications_and_usage: ["Management of mild to moderate pain."],
    };

    const richRxLabel: RawOpenFdaResult = {
      set_id: "rx-rich",
      openfda: {
        product_type: ["HUMAN PRESCRIPTION DRUG"],
        generic_name: ["ACETAMINOPHEN"],
        substance_name: ["ACETAMINOPHEN"],
      },
      pregnancy: [
        "8.1 Pregnancy Risk Summary: Published epidemiological studies with oral acetaminophen use during pregnancy have not reported a clear association with major birth defects.",
      ],
      lactation: [
        "8.2 Lactation: Limited published studies report that acetaminophen passes rapidly into human milk with similar levels in milk and plasma.",
      ],
      dosage_and_administration: [
        "Adults weighing 50 kg and over: 1000 mg every 6 hours or 650 mg every 4 hours. Maximum daily dose 4000 mg.",
      ],
    };

    const comboOpioidRxLabel: RawOpenFdaResult = {
      set_id: "rx-combo-oxy",
      openfda: {
        product_type: ["HUMAN PRESCRIPTION DRUG"],
        generic_name: ["OXYCODONE AND ACETAMINOPHEN"],
        substance_name: ["OXYCODONE HYDROCHLORIDE", "ACETAMINOPHEN"],
      },
      pregnancy: ["Pregnancy Category C."],
      nursing_mothers: ["Nursing should not be undertaken."],
      dosage_and_administration: ["One tablet every 6 hours."],
    };

    expect(scoreOpenFdaLabelRichness(richRxLabel)).toBeGreaterThan(
      scoreOpenFdaLabelRichness(sparseRxLabel),
    );
    expect(scoreOpenFdaLabelRichness(sparseRxLabel)).toBeGreaterThan(
      scoreOpenFdaLabelRichness(otcLabel),
    );

    const best = selectBestOpenFdaResult(
      [otcLabel, comboOpioidRxLabel, sparseRxLabel, richRxLabel],
      { preferSingleIngredient: true },
    );
    expect(best?.set_id).toBe("rx-rich");

    // Falls back to OTC only when no Rx label exists
    const otcOnly = selectBestOpenFdaResult([otcLabel], { preferSingleIngredient: true });
    expect(otcOnly?.set_id).toBe("otc-1");
  });

  it("detects OTC consumer boilerplate and prevents it from becoming FDA PLLR or Menyusui: Waspada", async () => {
    const boilerplateSamples = [
      "If pregnant or breast-feeding, ask a health professional before use.",
      "Ask a doctor or pharmacist before use if you are pregnant or breastfeeding.",
      "Consult a health professional before use.",
      "If pregnant or breast-feeding, ask a health professional before use. It is especially important not to use ibuprofen at 20 weeks or later in pregnancy unless definitely directed to do so by a doctor.",
    ];

    for (const sample of boilerplateSamples) {
      expect(isOtcConsumerBoilerplate(sample)).toBe(true);
      expect(extractFdaPregnancyProfile({ pregnancy_or_breast_feeding: sample })).toEqual({
        format: "unavailable",
        category: null,
        raw_text: null,
      });
      expect(extractFdaLactationProfile({ pregnancy_or_breast_feeding: sample })).toEqual({
        available: false,
        openfda_field: null,
        raw_text: null,
      });
      expect(classifyOpenFdaLactationStatus(sample, "Waspada")).toEqual({
        status: "unavailable",
        safetyLevel: "Data tidak tersedia",
      });
    }

    // Real professional clinical text must NOT be flagged as OTC consumer boilerplate
    expect(
      isOtcConsumerBoilerplate(
        "8.1 Pregnancy Risk Summary: Use of NSAIDs at about 20 weeks gestation or later may cause fetal renal dysfunction leading to oligohydramnios and premature closure of the fetal ductus arteriosus.",
      ),
    ).toBe(false);
    expect(
      isOtcConsumerBoilerplate(
        "Teratogenic Effects: Pregnancy Category C. Animal reproduction studies have shown an adverse effect on the fetus.",
      ),
    ).toBe(false);

    // End-to-end: OTC-only boilerplate label without LactMed -> FDA unavailable (bukan PLLR) & Lactation unavailable (bukan Waspada)
    const otcOnlyLabel = makeOpenFdaLabel({
      productType: "HUMAN OTC DRUG",
      pregnancy: "",
      teratogenicEffects: "",
      pregnancyOrBreastFeeding:
        "If pregnant or breast-feeding, ask a health professional before use.",
      lactation: "",
      nursingMothers: "",
    });

    const deps = createMockDeps({
      validateWithRxNav: vi.fn().mockResolvedValue({
        rxcui: "2601723",
        canonicalName: "ContohOtc",
        synonyms: [],
      }),
      fetchOpenFdaByGeneric: vi.fn().mockResolvedValue(otcOnlyLabel),
      fetchLactMed: vi.fn().mockResolvedValue(null),
      summarizeWithGemini: vi.fn().mockResolvedValue({
        drug_class: "Antihistamin",
        indications: "Meredakan gejala rinitis alergi.",
        adult_dosing: "10 mg sekali sehari.",
        pediatric_dosing: "Informasi tidak tersedia pada referensi",
        renal_hepatic_adjustment: "Informasi tidak tersedia pada referensi",
        adverse_effects: { common: ["Mengantuk"], serious: [], summary: "Umumnya ringan." },
        lactation_profile: {
          safety_level: "Waspada",
          summary: "Konsultasikan dengan tenaga kesehatan sebelum penggunaan.",
          infant_monitoring: null,
        },
        pregnancy_summary_openfda: "Konsultasikan dengan tenaga kesehatan sebelum penggunaan.",
      }),
    });

    const result = await discoverGenericDrug("ContohOtc", deps);
    expect(result.found).toBe(true);
    if (result.found) {
      expect(result.ingredient.pregnancy_profile).toEqual(
        expect.objectContaining({
          fda: expect.objectContaining({
            format: "unavailable",
            category: null,
            risk_summary_id: null,
          }),
        }),
      );
      expect(result.ingredient.lactation_profile).toEqual(
        expect.objectContaining({
          source: "unavailable",
          status: "unavailable",
          safety_level: "Data tidak tersedia",
          summary: null,
        }),
      );
    }
  });

  it('extracts "Summary of Use during Lactation" cleanly from LactMed HTML, XML, and PubChem PUG-View JSON while rejecting reCAPTCHA pages', () => {
    const booksHtml = `
      <!doctype html>
      <html>
        <head><style>.hidden{display:none}</style><script>var x=1;</script></head>
        <body>
          <div id="sec1">
            <h2>Summary of Use during Lactation</h2>
            <p>Acetaminophen is a good choice for analgesia &amp; fever reduction in nursing mothers. Amounts in milk (10&ndash;15 mcg/mL) are much less than doses usually given to infants.</p>
          </div>
          <h2>Drug Levels</h2>
          <p>Maternal levels measured across 12 women.</p>
        </body>
      </html>
    `;
    const fromHtml = extractLactMedSummaryFromHtml(booksHtml);
    expect(fromHtml).toContain("Acetaminophen is a good choice for analgesia & fever reduction");
    expect(fromHtml).toContain("10–15 mcg/mL");
    expect(fromHtml).not.toContain("Maternal levels measured across 12 women");
    expect(fromHtml).not.toContain("<p>");

    const recaptchaHtml = `<!doctype html><html><head><base href="https://www.google.com/recaptcha/challengepage/"><script>window['ppConfig']={productName:'RecaptchaChallengePageUi'};</script></head><body></body></html>`;
    expect(extractLactMedSummaryFromHtml(recaptchaHtml)).toBe("");

    const pubChemJson = {
      Record: {
        Reference: [
          {
            ReferenceNumber: 10,
            SourceName: "Mother To Baby Fact Sheets",
            Name: "Acetaminophen",
            URL: "https://www.ncbi.nlm.nih.gov/books/n/mtb/acetaminophen-en/",
          },
          {
            ReferenceNumber: 58,
            SourceName: "Drugs and Lactation Database (LactMed)",
            SourceID: "LM330",
            Name: "Acetaminophen",
            URL: "https://www.ncbi.nlm.nih.gov/books/n/lactmed/LM330/",
          },
        ],
        Section: [
          {
            Section: [
              {
                Information: [
                  {
                    ReferenceNumber: 10,
                    Value: {
                      StringWithMarkup: [{ String: "Non-LactMed text should be ignored." }],
                    },
                  },
                  {
                    ReferenceNumber: 58,
                    Value: {
                      StringWithMarkup: [
                        { String: "◉ Summary of Use during Lactation" },
                        {
                          String:
                            "Acetaminophen is a good choice for analgesia and fever reduction in nursing mothers.",
                        },
                        { String: "◉ Effects in Breastfed Infants" },
                        {
                          String:
                            "Adverse effects in breastfed infants appear to be rare; a maculopapular rash was reported once.",
                        },
                        { String: "◉ Effects on Lactation and Breastmilk" },
                        { String: "No effect on milk supply." },
                      ],
                    },
                  },
                ],
              },
            ],
          },
        ],
      },
    };

    const parsedPubChem = parseLactMedSummaryFromPubChemView(pubChemJson);
    expect(parsedPubChem).not.toBeNull();
    expect(parsedPubChem?.sourceId).toBe("LM330");
    expect(parsedPubChem?.summaryText).toContain("Acetaminophen is a good choice for analgesia");
    expect(parsedPubChem?.summaryText).toContain("Effects in Breastfed Infants:");
    expect(parsedPubChem?.summaryText).not.toContain("Non-LactMed text");
    expect(parsedPubChem?.summaryText).not.toContain("No effect on milk supply");
  });
});

describe("route-isolated lazy caching (openFDA route filter & Gemini prompt isolation)", () => {
  it("validates optional route parameter on drugDiscoverInputSchema", () => {
    const valid = drugDiscoverInputSchema.safeParse({
      mode: "generic",
      q: "Ketoconazole",
      route: "topical",
    });
    expect(valid.success).toBe(true);
    if (valid.success) {
      expect(valid.data.route).toBe("topical");
    }

    const invalid = drugDiscoverInputSchema.safeParse({
      mode: "generic",
      q: "Ketoconazole",
      route: "intraperitoneal_custom",
    });
    expect(invalid.success).toBe(false);
  });

  it("filters openFDA queries strictly by openfda.route so oral and topical labels never overwrite each other", async () => {
    const requestedUrls: string[] = [];

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      requestedUrls.push(decodeURIComponent(url));

      if (url.includes(encodeURIComponent('openfda.route:"TOPICAL"'))) {
        return new Response(
          JSON.stringify({
            results: [
              // Deliberately include an ORAL label alongside TOPICAL to verify post-fetch route isolation too
              {
                set_id: "keto-oral-contaminated",
                openfda: {
                  product_type: ["HUMAN PRESCRIPTION DRUG"],
                  generic_name: ["KETOCONAZOLE"],
                  substance_name: ["KETOCONAZOLE"],
                  route: ["ORAL"],
                },
                indications_and_usage: ["Systemic blastomycosis oral tablet indication."],
                dosage_and_administration: ["200 mg oral tablet once daily."],
              },
              {
                set_id: "keto-topical-clean",
                openfda: {
                  product_type: ["HUMAN PRESCRIPTION DRUG"],
                  generic_name: ["KETOCONAZOLE"],
                  substance_name: ["KETOCONAZOLE"],
                  route: ["TOPICAL"],
                },
                indications_and_usage: ["Topical treatment of tinea corporis, tinea cruris, and seborrheic dermatitis."],
                dosage_and_administration: ["Apply ketoconazole 2% cream once daily to affected skin for 2 weeks."],
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url.includes(encodeURIComponent('openfda.route:"ORAL"'))) {
        return new Response(
          JSON.stringify({
            results: [
              {
                set_id: "keto-oral-clean",
                openfda: {
                  product_type: ["HUMAN PRESCRIPTION DRUG"],
                  generic_name: ["KETOCONAZOLE"],
                  substance_name: ["KETOCONAZOLE"],
                  route: ["ORAL"],
                },
                indications_and_usage: ["Systemic fungal infections such as blastomycosis and histoplasmosis."],
                dosage_and_administration: ["200 mg orally once daily; maximum 400 mg daily."],
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      return new Response(JSON.stringify({ error: { code: "NOT_FOUND" } }), { status: 404 });
    });

    try {
      const topicalLabel = await fetchOpenFdaLabelByGeneric("Ketoconazole", {
        routeGroup: "topical",
      });
      const oralLabel = await fetchOpenFdaLabelByGeneric("Ketoconazole", {
        routeGroup: "oral",
      });

      expect(topicalLabel?.setId).toBe("keto-topical-clean");
      expect(topicalLabel?.indicationsAndUsage).toContain("seborrheic dermatitis");
      expect(topicalLabel?.dosageAndAdministration).toContain("2% cream");
      expect(topicalLabel?.dosageAndAdministration).not.toContain("200 mg oral tablet");

      expect(oralLabel?.setId).toBe("keto-oral-clean");
      expect(oralLabel?.indicationsAndUsage).toContain("blastomycosis");
      expect(oralLabel?.dosageAndAdministration).toContain("200 mg orally");
      expect(oralLabel?.dosageAndAdministration).not.toContain("2% cream");

      expect(requestedUrls.some((u) => u.includes('openfda.route:"TOPICAL"'))).toBe(true);
      expect(requestedUrls.some((u) => u.includes('openfda.route:"ORAL"'))).toBe(true);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("never falls back to an oral label when topical openFDA query yields only non-topical or empty results", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(
        JSON.stringify({
          results: [
            {
              set_id: "oral-only",
              openfda: {
                product_type: ["HUMAN PRESCRIPTION DRUG"],
                generic_name: ["METFORMIN"],
                substance_name: ["METFORMIN HYDROCHLORIDE"],
                route: ["ORAL"],
              },
              dosage_and_administration: ["500 mg orally twice daily."],
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    try {
      const topicalResult = await fetchOpenFdaLabelByGeneric("Metformin", {
        routeGroup: "topical",
      });
      expect(topicalResult).toBeNull();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("discovers ketoconazole oral and topical as separate isolated rows with distinct slugs, lock keys, and Gemini route context", async () => {
    const storedBySlug = new Map<string, ActiveIngredientRecord>();
    const acquiredLocks: string[] = [];

    const deps = createMockDeps({
      findLocalIngredient: vi.fn().mockImplementation(async (query, _rxcui, routeGroup) => {
        const key = routeGroup && routeGroup !== "unspecified"
          ? `${query.toLowerCase()}-${routeGroup}`
          : query.toLowerCase();
        return storedBySlug.get(key) ?? null;
      }),
      findSiblingTgaProfile: vi.fn().mockResolvedValue({
        pregnancy_profile: {
          source: "TGA Australia",
          category: "B3",
          safety_statement: "Data studi hewan terbatas pada paparan sistemik.",
        },
        source_citations: [{ source: "TGA Australia", url: "https://www.tga.gov.au" }],
        atc_code: "J02AB02",
      }),
      upsertIngredient: vi.fn().mockImplementation(async (payload) => {
        const saved = makeIngredient({
          ...payload,
          id: payload.id ?? `ing-${payload.slug}`,
        });
        storedBySlug.set(saved.slug, saved);
        return saved;
      }),
      acquireLock: vi.fn().mockImplementation(async (lockKey: string) => {
        acquiredLocks.push(lockKey);
        return true;
      }),
      validateWithRxNav: vi.fn().mockResolvedValue({
        rxcui: "6135",
        canonicalName: "Ketoconazole",
        synonyms: ["Ketokonazol"],
      }),
      fetchOpenFdaByGeneric: vi.fn().mockImplementation(async (_term, opts) => {
        if (opts?.routeGroup === "topical") {
          return makeOpenFdaLabel({
            setId: "keto-topical",
            genericNames: ["KETOCONAZOLE"],
            substanceNames: ["KETOCONAZOLE"],
            dosageForm: "TOPICAL",
            routes: ["TOPICAL"],
            rxcui: "6135",
            indicationsAndUsage: "Topical antifungal for tinea corporis and seborrheic dermatitis.",
            dosageAndAdministration: "Apply 2% cream once daily to affected area.",
            pregnancy: "Systemic absorption after topical application is minimal.",
          });
        }
        return makeOpenFdaLabel({
          setId: "keto-oral",
          genericNames: ["KETOCONAZOLE"],
          substanceNames: ["KETOCONAZOLE"],
          dosageForm: "ORAL",
          routes: ["ORAL"],
          rxcui: "6135",
          indicationsAndUsage: "Oral antifungal for systemic blastomycosis.",
          dosageAndAdministration: "200 mg orally once daily. Risk of serious hepatotoxicity.",
          pregnancy: "Pregnancy Category C. Teratogenic in animal studies with high oral doses.",
        });
      }),
      summarizeWithGemini: vi.fn().mockImplementation(async (input) => {
        if (input.routeGroup === "topical") {
          return {
            drug_class: "Antijamur Azol Topikal",
            indications: "Terapi topikal tinea corporis dan dermatitis seboroik.",
            adult_dosing: "Oleskan krim 2% sekali sehari pada area kulit yang terkena.",
            pediatric_dosing: "Informasi tidak tersedia pada referensi",
            renal_hepatic_adjustment: "Informasi tidak tersedia pada referensi",
            adverse_effects: {
              common: ["Iritasi lokal", "Pruritus"],
              serious: [],
              summary: "Absorpsi sistemik minimal; reaksi umumnya lokal.",
            },
            lactation_profile: {
              safety_level: "Aman",
              summary: "Absorpsi sistemik dari sediaan topikal sangat minimal.",
              infant_monitoring: null,
            },
            pregnancy_summary_openfda: "Absorpsi sistemik setelah aplikasi topikal minimal.",
          };
        }
        return {
          drug_class: "Antijamur Azol Sistemik",
          indications: "Infeksi jamur sistemik seperti blastomikosis.",
          adult_dosing: "200 mg oral sekali sehari.",
          pediatric_dosing: "Informasi tidak tersedia pada referensi",
          renal_hepatic_adjustment: "Kontraindikasi pada penyakit hati akut/kronis.",
          adverse_effects: {
            common: ["Mual"],
            serious: ["Hepatotoksisitas berat"],
            summary: "Risiko hepatotoksisitas sistemik.",
          },
          lactation_profile: {
            safety_level: "Waspada",
            summary: "Diekskresikan ke dalam ASI pada pemberian oral.",
            infant_monitoring: null,
          },
          pregnancy_summary_openfda: "Studi hewan dosis oral tinggi menunjukkan teratogenisitas.",
        };
      }),
    });

    const oralResult = await discoverGenericDrug("Ketokonazol", deps, {
      routeGroup: "oral",
    });
    const topicalResult = await discoverGenericDrug("Ketokonazol", deps, {
      routeGroup: "topical",
    });

    expect(oralResult.found).toBe(true);
    expect(topicalResult.found).toBe(true);

    if (oralResult.found && topicalResult.found) {
      expect(oralResult.ingredient.slug).toBe("ketoconazole-oral");
      expect(oralResult.ingredient.route_group).toBe("oral");
      expect(oralResult.ingredient.route_label_id).toBe("Oral");
      expect(oralResult.ingredient.base_name_norm).toBe("ketoconazole");
      expect(oralResult.ingredient.adult_dosing).toContain("200 mg oral");

      expect(topicalResult.ingredient.slug).toBe("ketoconazole-topical");
      expect(topicalResult.ingredient.route_group).toBe("topical");
      expect(topicalResult.ingredient.route_label_id).toBe("Topikal");
      expect(topicalResult.ingredient.base_name_norm).toBe("ketoconazole");
      expect(topicalResult.ingredient.adult_dosing).toContain("krim 2%");
      expect(topicalResult.ingredient.adult_dosing).not.toContain("200 mg oral");

      // Sibling TGA profile inherited cleanly without dropping TGA category
      expect(topicalResult.ingredient.pregnancy_profile).toEqual(
        expect.objectContaining({
          source: "TGA Australia",
          category: "B3",
        }),
      );
    }

    expect(acquiredLocks).toEqual(["rxcui:6135:oral", "rxcui:6135:topical"]);
    expect(deps.fetchOpenFdaByGeneric).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ routeGroup: "oral" }),
    );
    expect(deps.fetchOpenFdaByGeneric).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ routeGroup: "topical" }),
    );
  });

  it("injects explicit route context and strict route isolation rules into Gemini monograph prompts", () => {
    const prompts = buildClinicalMonographPrompts({
      drugName: "Ketoconazole",
      combinedSourceText: "DRUG NAME: Ketoconazole\nDOSAGE: Apply 2% cream once daily.",
      routeGroup: "topical",
      routeLabelId: "Topikal",
    });

    expect(prompts.userPrompt).toContain("Rute Sediaan: Topikal");
    expect(prompts.systemPrompt).toContain("Rute Sediaan");
    expect(prompts.systemPrompt).toMatch(/absorpsi sistemik minimal/i);
    expect(prompts.systemPrompt).toMatch(/DILARANG mencampurkan/i);
  });

  it("findSiblingTgaProfile inherits TGA Australia category from salt-form sibling (ruxolitinib -> ruxolitinib phosphate) while ignoring combinations", async () => {
    const eqMock = vi.fn().mockReturnValue({
      not: vi.fn().mockReturnValue({
        limit: vi.fn().mockResolvedValue({ data: [], error: null }),
      }),
    });
    const orMock = vi.fn().mockReturnValue({
      not: vi.fn().mockReturnValue({
        limit: vi.fn().mockResolvedValue({
          data: [
            {
              base_name_norm: "ruxolitinib and prednisone",
              route_group: "unspecified",
              atc_code: null,
              pregnancy_profile: {
                source: "TGA Australia",
                category: "D",
              },
              source_citations: [],
            },
            {
              base_name_norm: "ruxolitinib phosphate",
              route_group: "unspecified",
              atc_code: "L01EJ01",
              pregnancy_profile: {
                source: "TGA Australia",
                category: "C",
                safety_statement: "Data studi hewan.",
                fda: { format: "pllr", category: null },
                openfda_summary: "Topical summary should be stripped",
              },
              source_citations: [
                { source: "TGA Australia", url: "https://www.tga.gov.au" },
              ],
            },
          ],
          error: null,
        }),
      }),
    });

    const mockSupabase = {
      from: vi.fn().mockReturnValue({
        select: vi.fn().mockReturnValue({
          eq: eqMock,
          or: orMock,
        }),
      }),
    };

    const deps = createDefaultDrugLazyCacheDeps(
      mockSupabase as unknown as Parameters<typeof createDefaultDrugLazyCacheDeps>[0],
    );

    const sibling = await deps.findSiblingTgaProfile?.("ruxolitinib");
    expect(sibling).not.toBeNull();
    expect(sibling?.pregnancy_profile).toEqual({
      source: "TGA Australia",
      category: "C",
      safety_statement: "Data studi hewan.",
    });
    expect(sibling?.atc_code).toBe("L01EJ01");
    expect(sibling?.source_citations).toEqual([
      { source: "TGA Australia", url: "https://www.tga.gov.au" },
    ]);
  });
});

describe("Task 4: Multi-Pass Dosing, Evidence Registry Citations, & Schema v2 Lazy Upgrade", () => {
  it("accepts upgradeIfOutdated and forceRefresh on drugDiscoverInputSchema with default false", () => {
    const defaults = drugDiscoverInputSchema.safeParse({
      mode: "generic",
      q: "Paracetamol",
    });
    expect(defaults.success).toBe(true);
    if (defaults.success) {
      expect(defaults.data.upgradeIfOutdated).toBe(false);
      expect(defaults.data.forceRefresh).toBe(false);
    }

    const explicit = drugDiscoverInputSchema.safeParse({
      mode: "generic",
      q: "Paracetamol",
      upgradeIfOutdated: true,
      forceRefresh: true,
    });
    expect(explicit.success).toBe(true);
    if (explicit.success) {
      expect(explicit.data.upgradeIfOutdated).toBe(true);
      expect(explicit.data.forceRefresh).toBe(true);
    }
  });

  it("persists monograph_schema_version = 2, structured dosing_profile, and strictly verified Evidence Registry section_citations (dropping raw LLM URLs)", async () => {
    const existingTgaRow = makeIngredient({
      id: "ing-amox-v1",
      slug: "amoxicillin",
      inn_name: "Amoxicillin",
      usan_name: "Amoxicillin",
      rxcui: "723",
      clinical_synced_at: null,
      pregnancy_profile: {
        source: "TGA Australia",
        category: "A",
        safety_statement: "Digunakan luas oleh wanita hamil tanpa peningkatan malformasi.",
      },
      source_citations: [
        {
          source: "TGA Australia",
          url: "https://www.tga.gov.au/products/medicines/find-information-about-medicine/prescribing-medicines-pregnancy-database",
        },
      ],
    });

    const summarizeMock = vi.fn().mockResolvedValue({
      drug_class: "Antibiotik Penisilin",
      indications: "Infeksi saluran napas dan saluran kemih akibat bakteri rentan.",
      adult_dosing: "500 mg setiap 8 jam. Maksimal 3000 mg per hari.",
      pediatric_dosing: "20-40 mg/kg/hari terbagi tiap 8 jam.",
      renal_hepatic_adjustment: "Jika CrCl < 30 mL/menit: 500 mg setiap 12 jam.",
      adverse_effects: {
        common: ["Diare", "Mual"],
        serious: ["Anafilaksis"],
        summary: "Efek samping paling umum berupa gangguan saluran cerna.",
      },
      lactation_profile: {
        safety_level: "Aman",
        summary: "Kadar dalam ASI sangat rendah dan kompatibel dengan menyusui.",
        infant_monitoring: "Pantau diare ringan pada bayi.",
      },
      pregnancy_summary_openfda: "Studi hewan tidak menunjukkan bahaya pada janin.",
      adult_regimens: [
        {
          indication: "Infeksi umum",
          route: "Oral",
          dose: "500 mg",
          interval: "tiap 8 jam",
          maxDose: "3000 mg/hari",
          notes: null,
        },
      ],
      pediatric_regimens: [
        {
          indication: "Infeksi pediatrik",
          route: "Oral",
          dose: "20-40 mg/kg/hari",
          interval: "terbagi tiap 8 jam",
          maxDose: null,
          notes: null,
        },
      ],
      section_evidence_ids: {
        indications: ["E1_IND", "https://hallucinated-url.example.com/fake", "E99"],
        adult_dosing: ["E1_DOS", "https://fake.drugs.com/amox"],
        pediatric_dosing: ["E1_DOS"],
        renal_hepatic_adjustment: [], // omitted by LLM -> deterministic fallback must fill E1_DOS
        adverse_effects: ["UNKNOWN_ID"], // invalid -> deterministic fallback must fill E1_AE
        pregnancy_fda: ["E1_PREG"],
        lactation: ["E4"],
      },
    });

    const deps = createMockDeps({
      findLocalIngredient: vi.fn().mockResolvedValue(existingTgaRow),
      validateWithRxNav: vi.fn().mockResolvedValue({
        rxcui: "723",
        canonicalName: "Amoxicillin",
        synonyms: ["Amoksisilin"],
      }),
      fetchOpenFdaByGeneric: vi.fn().mockResolvedValue(
        makeOpenFdaLabel({
          setId: "amox-set-1",
          citationUrl: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=amox-set-1",
          genericNames: ["AMOXICILLIN"],
          substanceNames: ["AMOXICILLIN"],
          rxcui: "723",
          indicationsAndUsage: "Treatment of susceptible bacterial infections.",
          dosageAndAdministration:
            "Adults: 500 mg every 8 hours. Maximum daily dose 3000 mg.",
          pediatricUse: "Pediatric patients: 20 to 40 mg/kg/day divided every 8 hours.",
          specificPopulations: "Renal impairment CrCl < 30 mL/min: 500 mg every 12 hours.",
          adverseReactions: "Diarrhea, nausea, rash.",
          pregnancy: "Pregnancy Category B. Animal studies showed no fetal harm.",
        }),
      ),
      fetchLactMed: vi.fn().mockResolvedValue({
        accessionId: "NBK501190",
        title: "Amoxicillin",
        summaryText: "Limited information indicates maternal doses produce low levels in milk.",
        citationUrl: "https://www.ncbi.nlm.nih.gov/books/NBK501190/",
      }),
      summarizeWithGemini: summarizeMock,
    });

    const result = await discoverGenericDrug("Amoxicillin", deps);

    expect(result.found).toBe(true);
    if (!result.found) return;

    // Prompt input must annotate sections with deterministic Evidence IDs
    const passedCombinedText = summarizeMock.mock.calls[0]?.[0]?.combinedSourceText as string;
    expect(passedCombinedText).toContain("[EVIDENCE ID: E1_IND]");
    expect(passedCombinedText).toContain("[EVIDENCE ID: E1_DOS]");
    expect(passedCombinedText).toContain("[EVIDENCE ID: E1_AE]");
    expect(passedCombinedText).toContain("[EVIDENCE ID: E1_PREG]");
    expect(passedCombinedText).toContain("[EVIDENCE ID: E4]");

    expect(result.ingredient.monograph_schema_version).toBe(2);
    expect(result.ingredient.needs_review).toBe(false);
    expect(result.ingredient.dosing_profile).toEqual(
      expect.objectContaining({
        sourceTier: "openfda_dailymed",
        isCuratedVerified: false,
        rejectedOpenFdaCombo: false,
        adultRegimens: [
          expect.objectContaining({
            indication: "Infeksi umum",
            dose: "500 mg",
            interval: "tiap 8 jam",
            maxDose: "3000 mg/hari",
          }),
        ],
        pediatricRegimens: [
          expect.objectContaining({
            indication: "Infeksi pediatrik",
            dose: "20-40 mg/kg/hari",
          }),
        ],
      }),
    );

    const citations = result.ingredient.section_citations ?? {};
    const serialized = JSON.stringify(citations);
    expect(serialized).not.toContain("hallucinated-url.example.com");
    expect(serialized).not.toContain("fake.drugs.com");

    expect(citations.indications?.[0]?.url).toContain("dailymed.nlm.nih.gov");
    expect(citations.adult_dosing?.[0]?.tier).toBe("openfda_dailymed");
    expect(citations.renal_hepatic_adjustment?.[0]?.tier).toBe("openfda_dailymed");
    expect(citations.adverse_effects?.[0]?.tier).toBe("openfda_dailymed");
    expect(citations.pregnancy_tga?.[0]).toMatchObject({
      source: "TGA Australia",
      tier: "tga",
      url: expect.stringContaining("tga.gov.au"),
    });
    expect(citations.pregnancy_fda?.[0]?.tier).toBe("openfda_dailymed");
    expect(citations.lactation?.[0]).toMatchObject({
      source: "NCBI LactMed",
      tier: "lactmed",
      url: "https://www.ncbi.nlm.nih.gov/books/NBK501190/",
    });
  });

  it("applies Pass 0 deterministic override from curated_local rules without letting Gemini overwrite curated dosing or trigger false needs_review", async () => {
    const existingRow = makeIngredient({
      id: "ing-pct-1",
      slug: "paracetamol",
      inn_name: "Paracetamol",
      usan_name: "Acetaminophen",
      rxcui: "161",
      clinical_synced_at: null,
    });

    const deps = createMockDeps({
      findLocalIngredient: vi.fn().mockResolvedValue(existingRow),
      validateWithRxNav: vi.fn().mockResolvedValue({
        rxcui: "161",
        canonicalName: "Acetaminophen",
        synonyms: ["Paracetamol"],
      }),
      fetchOpenFdaByGeneric: vi.fn().mockResolvedValue(
        makeOpenFdaLabel({
          setId: "apap-1",
          genericNames: ["ACETAMINOPHEN"],
          substanceNames: ["ACETAMINOPHEN"],
          indicationsAndUsage: "Temporary relief of minor aches, pains, and fever.",
          dosageAndAdministration: "Adults: 650 mg every 4 hours.",
          adverseReactions: "Rare hepatotoxicity at overdose.",
          pregnancy: "8.1 Pregnancy: Published epidemiological studies have not established risk.",
          lactation: "8.2 Lactation: Excreted in small amounts in human milk.",
        }),
      ),
      resolveMultiPassDosing: vi.fn().mockResolvedValue({
        sourceTier: "curated_local",
        completeness: "complete",
        rejectedOpenFdaCombo: false,
        rejectedOpenFdaReason: null,
        openFdaUsableForDosing: true,
        dosingEvidence: null,
        supplementaryDosingEvidence: null,
        curatedDosing: {
          profile: {
            sourceTier: "curated_local",
            completeness: "complete",
            adultRegimens: [
              {
                indication: "Nyeri & Demam",
                route: "Oral",
                dose: "500–1000 mg",
                interval: "tiap 4–6 jam",
                maxDose: "4000 mg/hari",
                notes: "Maks 2000 mg/hari pada gangguan hati kronik.",
              },
            ],
            pediatricRegimens: [
              {
                indication: "Demam Anak",
                route: "Oral",
                dose: "10–15 mg/kg",
                interval: "tiap 4–6 jam",
                maxDose: "75 mg/kg/hari",
                notes: null,
              },
            ],
            renalHepaticSummary: "Gangguan hati kronik: batasi maksimal 2000 mg/hari.",
            isCuratedVerified: true,
            verifiedBy: "apt. Nabila",
            verifiedAt: "2026-12-20T00:00:00.000Z",
            rejectedOpenFdaCombo: false,
          },
          adultDosingText: "500–1000 mg tiap 4–6 jam; maks 4000 mg/hari.",
          pediatricDosingText: "10–15 mg/kg tiap 4–6 jam; maks 75 mg/kg/hari.",
          renalHepaticText: "Gangguan hati kronik: batasi maksimal 2000 mg/hari.",
          citations: [
            {
              source: "Fornas Kemenkes RI",
              sectionLabel: "Dosis Terverifikasi Apoteker",
              url: "https://e-fornas.kemkes.go.id/paracetamol",
              tier: "curated_local",
              verifiedAt: "2026-12-20T00:00:00.000Z",
            },
          ],
          evidenceSources: [
            {
              id: "E0",
              source: "Fornas Kemenkes RI",
              sectionLabel: "Dosis Terverifikasi Apoteker",
              url: "https://e-fornas.kemkes.go.id/paracetamol",
              tier: "curated_local",
              verifiedAt: "2026-12-20T00:00:00.000Z",
            },
          ],
          sourceText:
            "Dosis Dewasa:\n500–1000 mg tiap 4–6 jam; maks 4000 mg/hari.\n\nDosis Pediatrik:\n10–15 mg/kg tiap 4–6 jam; maks 75 mg/kg/hari.",
        },
        dosingSourceText:
          "Dosis Dewasa:\n500–1000 mg tiap 4–6 jam; maks 4000 mg/hari.\n\nDosis Pediatrik:\n10–15 mg/kg tiap 4–6 jam; maks 75 mg/kg/hari.",
        evidenceSources: [
          {
            id: "E0",
            source: "Fornas Kemenkes RI",
            sectionLabel: "Dosis Terverifikasi Apoteker",
            url: "https://e-fornas.kemkes.go.id/paracetamol",
            tier: "curated_local",
            verifiedAt: "2026-12-20T00:00:00.000Z",
          },
        ],
      }),
      summarizeWithGemini: vi.fn().mockResolvedValue({
        drug_class: "Analgesik & Antipiretik",
        indications: "Meredakan nyeri ringan hingga sedang dan menurunkan demam.",
        // Gemini attempts to return different numbers — Pass 0 MUST overwrite deterministically!
        adult_dosing: "999 mg sekali sehari (HARUS DITIMPA PASS 0)",
        pediatric_dosing: "99 mg/kg (HARUS DITIMPA PASS 0)",
        renal_hepatic_adjustment: "Tidak ada (HARUS DITIMPA PASS 0)",
        adverse_effects: {
          common: [],
          serious: ["Hepatotoksisitas pada overdosis"],
          summary: "Umumnya ditoleransi baik pada dosis terapi.",
        },
        lactation_profile: {
          safety_level: "Aman",
          summary: "Diekskresikan dalam jumlah kecil ke ASI.",
          infant_monitoring: null,
        },
        pregnancy_summary_openfda: "Studi epidemiologi tidak menemukan risiko pasti.",
      }),
    });

    const result = await discoverGenericDrug("Paracetamol", deps);

    expect(result.found).toBe(true);
    if (!result.found) return;

    expect(result.ingredient.adult_dosing).toBe("500–1000 mg tiap 4–6 jam; maks 4000 mg/hari.");
    expect(result.ingredient.pediatric_dosing).toBe("10–15 mg/kg tiap 4–6 jam; maks 75 mg/kg/hari.");
    expect(result.ingredient.renal_hepatic_adjustment).toBe(
      "Gangguan hati kronik: batasi maksimal 2000 mg/hari.",
    );
    expect(result.ingredient.dosing_profile?.sourceTier).toBe("curated_local");
    expect(result.ingredient.dosing_profile?.isCuratedVerified).toBe(true);
    expect(result.ingredient.dosing_profile?.verifiedBy).toBe("apt. Nabila");
    expect(result.ingredient.needs_review).toBe(false);
    expect(result.ingredient.section_citations?.adult_dosing?.[0]?.tier).toBe("curated_local");
    expect(result.ingredient.section_citations?.indications?.[0]?.tier).toBe("openfda_dailymed");
    expect(result.ingredient.monograph_schema_version).toBe(2);
  });

  it("blocks BOTH dosing and non-dosing fields from rejected multi-ingredient OTC combo openFDA labels while grounding via Pass 2A + LactMed + TGA", async () => {
    const existingTgaRow = makeIngredient({
      id: "ing-trip-tga",
      slug: "triprolidine",
      inn_name: "Triprolidine",
      usan_name: "Triprolidine",
      rxcui: "10862",
      pregnancy_profile: {
        source: "TGA Australia",
        category: "A",
        safety_statement: "Digunakan luas pada kehamilan tanpa bukti peningkatan malformasi.",
      },
      source_citations: [
        {
          source: "TGA Australia",
          url: "https://www.tga.gov.au/products/medicines/find-information-about-medicine/prescribing-medicines-pregnancy-database",
        },
      ],
      raw_openfda_interactions: null,
      clinical_synced_at: null,
    });

    const summarizeMock = vi.fn().mockResolvedValue({
      drug_class: "Antihistamin H1 generasi pertama",
      indications: "Meredakan gejala rinitis alergi dan pilek.",
      adult_dosing: "2,5 mg setiap 4–6 jam. Maksimal 10 mg per hari.",
      pediatric_dosing: "1,25 mg setiap 4–6 jam pada anak 6–11 tahun.",
      renal_hepatic_adjustment: "Gunakan dengan hati-hati pada gangguan hati berat.",
      adverse_effects: {
        common: [],
        serious: [],
        summary: "Informasi tidak tersedia pada referensi",
      },
      lactation_profile: {
        safety_level: "Waspada",
        summary: "Kadar triprolidine pada ASI sangat rendah; pantau kantuk pada bayi.",
        infant_monitoring: "Pantau kantuk atau iritabilitas pada bayi.",
      },
      pregnancy_summary_openfda: null,
      adult_regimens: [
        {
          indication: "Rinitis alergi",
          route: "Oral",
          dose: "2,5 mg",
          interval: "tiap 4–6 jam",
          maxDose: "10 mg/hari",
          notes: null,
        },
      ],
      pediatric_regimens: [
        {
          indication: "Rinitis alergi (6–11 tahun)",
          route: "Oral",
          dose: "1,25 mg",
          interval: "tiap 4–6 jam",
          maxDose: null,
          notes: null,
        },
      ],
      section_evidence_ids: {
        // Even if the LLM attempts to emit E1_* IDs, they MUST NOT exist in the evidence registry
        indications: ["E1_IND", "E2"],
        adult_dosing: ["E2"],
        pediatric_dosing: ["E2"],
        renal_hepatic_adjustment: ["E2"],
        adverse_effects: ["E1_AE"],
        pregnancy_fda: ["E1_PREG"],
        lactation: ["E4", "E1_LACT"],
      },
    });

    const deps = createMockDeps({
      findLocalIngredient: vi.fn().mockResolvedValue(existingTgaRow),
      validateWithRxNav: vi.fn().mockResolvedValue({
        rxcui: "10862",
        canonicalName: "Triprolidine",
        synonyms: ["Triprolidin"],
      }),
      fetchOpenFdaByGeneric: vi.fn().mockResolvedValue(
        makeOpenFdaLabel({
          setId: "otc-combo-1",
          citationUrl: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=otc-combo-1",
          productType: "HUMAN OTC DRUG",
          brandNames: ["DAYQUIL COLD AND FLU"],
          genericNames: ["ACETAMINOPHEN, DEXTROMETHORPHAN, PHENYLEPHRINE, TRIPROLIDINE"],
          substanceNames: [
            "ACETAMINOPHEN",
            "DEXTROMETHORPHAN HYDROBROMIDE",
            "PHENYLEPHRINE",
            "TRIPROLIDINE HYDROCHLORIDE",
          ],
          pharmClass: "Multi-Symptom Cough and Cold Combination",
          indicationsAndUsage: "Temporarily relieves multi-symptom cold and flu cough and fever.",
          dosageAndAdministration:
            "Night Severe Cold & Flu: Take 2 liquicaps with water every 4 hours. Do not take more than 8 liquicaps in 24 hours.",
          dosageAndAdministrationTable: "Age | 2 liquicaps every 4 hours",
          pediatricUse: "Children under 12 years: do not use DayQuil caplets.",
          adverseReactions: "COMBO_LEAK_LIVER_WARNING: severe acetaminophen hepatotoxicity may occur.",
          pregnancy: "Pregnancy Category C. COMBO_LEAK_PREGNANCY phenylephrine vasoconstriction in animal studies.",
          teratogenicEffects: "COMBO_LEAK_TERATOGENIC dextromethorphan animal study.",
          pregnancyOrBreastFeeding: "COMBO_LEAK_PREG_BF excreted in human milk with phenylephrine.",
          lactation: "8.2 Lactation: COMBO_LEAK_LACTATION phenylephrine may decrease milk production.",
          nursingMothers: "COMBO_LEAK_NURSING_MOTHERS dextromethorphan excreted in milk.",
          drugInteractions: "COMBO_LEAK_INTERACTION: Do not use with MAOIs due to dextromethorphan serotonin syndrome.",
        }),
      ),
      fetchLactMed: vi.fn().mockResolvedValue({
        accessionId: "NBK501234",
        title: "Triprolidine",
        summaryText: "Small amounts of triprolidine are excreted into breastmilk; monitor infant for drowsiness.",
        citationUrl: "https://www.ncbi.nlm.nih.gov/books/NBK501234/",
      }),
      resolveMultiPassDosing: vi.fn().mockResolvedValue({
        sourceTier: "drugs_com",
        completeness: "complete",
        rejectedOpenFdaCombo: true,
        rejectedOpenFdaReason: "multi_ingredient_otc_combination",
        curatedDosing: null,
        openFdaUsableForDosing: false,
        dosingEvidence: {
          tier: "drugs_com",
          source: "Drugs.com Dosage",
          sectionLabel: "Usual Adult & Pediatric Dose",
          url: "https://www.drugs.com/dosage/triprolidine.html",
          text: "Usual Adult Dose for Allergic Rhinitis: 2.5 mg every 4 to 6 hours. Maximum 10 mg/day.\nUsual Pediatric Dose (6 to 11 years): 1.25 mg every 4 to 6 hours.\nLiver Dose Adjustments: use with caution in severe hepatic impairment.",
          completeness: "complete",
          quoteSnippet: "2.5 mg every 4 to 6 hours. Maximum 10 mg/day.",
        },
        supplementaryDosingEvidence: null,
        dosingSourceText:
          "Usual Adult Dose for Allergic Rhinitis: 2.5 mg every 4 to 6 hours. Maximum 10 mg/day.\nUsual Pediatric Dose (6 to 11 years): 1.25 mg every 4 to 6 hours.\nLiver Dose Adjustments: use with caution in severe hepatic impairment.",
        evidenceSources: [
          {
            id: "E2",
            source: "Drugs.com Dosage",
            sectionLabel: "Usual Adult & Pediatric Dose",
            url: "https://www.drugs.com/dosage/triprolidine.html",
            tier: "drugs_com",
            quoteSnippet: "2.5 mg every 4 to 6 hours. Maximum 10 mg/day.",
          },
        ],
      }),
      summarizeWithGemini: summarizeMock,
    });

    const result = await discoverGenericDrug("Triprolidine", deps);

    expect(result.found).toBe(true);
    if (!result.found) return;

    const combinedText = summarizeMock.mock.calls[0]?.[0]?.combinedSourceText as string;
    // Neither dosing NOR non-dosing fields from the multi-ingredient combo may enter the Gemini prompt
    expect(combinedText).not.toContain("liquicaps");
    expect(combinedText).not.toContain("Night Severe Cold");
    expect(combinedText).not.toContain("DayQuil caplets");
    expect(combinedText).not.toContain("multi-symptom cold and flu");
    expect(combinedText).not.toContain("Multi-Symptom Cough and Cold");
    expect(combinedText).not.toContain("COMBO_LEAK_LIVER_WARNING");
    expect(combinedText).not.toContain("COMBO_LEAK_PREGNANCY");
    expect(combinedText).not.toContain("COMBO_LEAK_TERATOGENIC");
    expect(combinedText).not.toContain("COMBO_LEAK_PREG_BF");
    expect(combinedText).not.toContain("COMBO_LEAK_LACTATION");
    expect(combinedText).not.toContain("COMBO_LEAK_NURSING_MOTHERS");
    expect(combinedText).not.toContain("E1_IND");
    expect(combinedText).not.toContain("E1_AE");
    expect(combinedText).not.toContain("E1_PREG");
    expect(combinedText).not.toContain("E1_LACT");
    expect(combinedText).not.toContain("E1_DOS");

    // Pass 2A (E2) and LactMed (E4) ARE cleanly present
    expect(combinedText).toContain("[EVIDENCE ID: E2]");
    expect(combinedText).toContain("10 mg/day");
    expect(combinedText).toContain("[EVIDENCE ID: E4]");
    expect(combinedText).toContain("triprolidine are excreted into breastmilk");

    // Multi-ingredient combo drugInteractions, pregnancy, lactation, citations, and synonyms must NOT leak
    expect(result.ingredient.raw_openfda_interactions).toBeNull();
    expect(result.ingredient.pregnancy_profile).toMatchObject({
      source: "TGA Australia",
      category: "A",
      fda: {
        format: "unavailable",
        category: null,
        raw_text: null,
        source_url: null,
      },
    });
    expect(result.ingredient.lactation_profile).toMatchObject({
      source: "lactmed",
      accession_id: "NBK501234",
      openfda_url: null,
      raw_text: null,
    });
    expect(
      result.ingredient.source_citations.some((c) => c.source.toLowerCase().includes("openfda")),
    ).toBe(false);
    expect(result.ingredient.source_citations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: "Drugs.com Dosage",
          url: "https://www.drugs.com/dosage/triprolidine.html",
        }),
        expect.objectContaining({
          source: "NCBI LactMed",
          url: "https://www.ncbi.nlm.nih.gov/books/NBK501234/",
        }),
        expect.objectContaining({
          source: "TGA Australia",
        }),
      ]),
    );

    const serializedSectionCitations = JSON.stringify(result.ingredient.section_citations ?? {});
    expect(serializedSectionCitations).not.toContain("otc-combo-1");
    expect(serializedSectionCitations).not.toContain("openfda_dailymed");
    expect(result.ingredient.section_citations?.pregnancy_fda).toBeUndefined();
    expect(result.ingredient.section_citations?.adverse_effects).toBeUndefined();
    expect(result.ingredient.section_citations?.adult_dosing?.[0]).toMatchObject({
      source: "Drugs.com Dosage",
      tier: "drugs_com",
      url: "https://www.drugs.com/dosage/triprolidine.html",
    });
    expect(result.ingredient.section_citations?.lactation?.[0]).toMatchObject({
      source: "NCBI LactMed",
      tier: "lactmed",
      url: "https://www.ncbi.nlm.nih.gov/books/NBK501234/",
    });
    expect(result.ingredient.section_citations?.pregnancy_tga?.[0]).toMatchObject({
      source: "TGA Australia",
      tier: "tga",
    });

    // Multi-ingredient co-ingredients must not be persisted as synonyms of Triprolidine
    const synonymCall = (deps.upsertSynonyms as ReturnType<typeof vi.fn>).mock.calls[0];
    const savedSynonyms = (synonymCall?.[1] as string[] | undefined) ?? [];
    expect(savedSynonyms.join(" ").toLowerCase()).not.toContain("dextromethorphan");
    expect(savedSynonyms.join(" ").toLowerCase()).not.toContain("phenylephrine");

    expect(result.ingredient.dosing_profile).toMatchObject({
      sourceTier: "drugs_com",
      completeness: "complete",
      rejectedOpenFdaCombo: true,
    });
    expect(result.ingredient.needs_review).toBe(false);
  });

  it("blocks non-dosing fields for rejected Rx multi_ingredient_label while allowing non-dosing fields for single-ingredient otc_unit_only_without_strength", async () => {
    const rxComboSummarize = vi.fn().mockResolvedValue({
      drug_class: "Antibakteri",
      indications: "Infeksi bakteri sensitif.",
      adult_dosing: "500 mg tiap 8 jam.",
      pediatric_dosing: "Informasi tidak tersedia pada referensi",
      renal_hepatic_adjustment: "Informasi tidak tersedia pada referensi",
      adverse_effects: { common: [], serious: [], summary: "Informasi tidak tersedia pada referensi" },
      lactation_profile: {
        safety_level: "Data tidak tersedia",
        summary: "Informasi tidak tersedia pada referensi",
        infant_monitoring: null,
      },
      pregnancy_summary_openfda: null,
      adult_regimens: [],
      pediatric_regimens: [],
    });

    const rxComboDeps = createMockDeps({
      validateWithRxNav: vi.fn().mockResolvedValue({
        rxcui: "723",
        canonicalName: "Amoxicillin",
        synonyms: [],
      }),
      fetchOpenFdaByGeneric: vi.fn().mockResolvedValue(
        makeOpenFdaLabel({
          setId: "rx-combo-amox-clav",
          productType: "HUMAN PRESCRIPTION DRUG",
          genericNames: ["AMOXICILLIN AND CLAVULANATE POTASSIUM"],
          substanceNames: ["AMOXICILLIN", "CLAVULANATE POTASSIUM"],
          indicationsAndUsage: "RX_COMBO_LEAK beta-lactamase producing strains.",
          adverseReactions: "RX_COMBO_LEAK cholestatic jaundice from clavulanate.",
          drugInteractions: "RX_COMBO_LEAK interaction.",
        }),
      ),
      resolveMultiPassDosing: vi.fn().mockResolvedValue({
        sourceTier: "smpc_uk_ema",
        completeness: "complete",
        rejectedOpenFdaCombo: true,
        rejectedOpenFdaReason: "multi_ingredient_label",
        curatedDosing: null,
        openFdaUsableForDosing: false,
        dosingEvidence: {
          tier: "smpc_uk_ema",
          source: "SmPC UK/EMA",
          sectionLabel: "Section 4.2 Posology",
          url: "https://www.medicines.org.uk/emc/product/3333/smpc",
          text: "4.2 Posology: Adults: 500 mg every 8 hours.",
          completeness: "complete",
          quoteSnippet: "Adults: 500 mg every 8 hours.",
        },
        supplementaryDosingEvidence: null,
        dosingSourceText: "4.2 Posology: Adults: 500 mg every 8 hours.",
        evidenceSources: [
          {
            id: "E3",
            source: "SmPC UK/EMA",
            sectionLabel: "Section 4.2 Posology",
            url: "https://www.medicines.org.uk/emc/product/3333/smpc",
            tier: "smpc_uk_ema",
            quoteSnippet: "Adults: 500 mg every 8 hours.",
          },
        ],
      }),
      summarizeWithGemini: rxComboSummarize,
    });

    const rxComboResult = await discoverGenericDrug("Amoxicillin", rxComboDeps);
    expect(rxComboResult.found).toBe(true);
    if (rxComboResult.found) {
      const rxPrompt = rxComboSummarize.mock.calls[0]?.[0]?.combinedSourceText as string;
      expect(rxPrompt).not.toContain("RX_COMBO_LEAK");
      expect(rxComboResult.ingredient.raw_openfda_interactions).toBeNull();
      expect(
        rxComboResult.ingredient.source_citations.some((c) =>
          c.source.toLowerCase().includes("openfda"),
        ),
      ).toBe(false);
    }

    // Single-ingredient otc_unit_only_without_strength blocks ONLY dosing, preserving non-dosing single-ingredient sections
    const otcSingleSummarize = vi.fn().mockResolvedValue({
      drug_class: "Antihistamin",
      indications: "Meredakan gejala alergi.",
      adult_dosing: "2,5 mg tiap 4–6 jam.",
      pediatric_dosing: "Informasi tidak tersedia pada referensi",
      renal_hepatic_adjustment: "Informasi tidak tersedia pada referensi",
      adverse_effects: { common: ["Kantuk"], serious: [], summary: "Dapat menyebabkan kantuk." },
      lactation_profile: {
        safety_level: "Data tidak tersedia",
        summary: "Informasi tidak tersedia pada referensi",
        infant_monitoring: null,
      },
      pregnancy_summary_openfda: null,
      adult_regimens: [],
      pediatric_regimens: [],
      section_evidence_ids: {
        indications: ["E1_IND"],
        adult_dosing: ["E2"],
        adverse_effects: ["E1_AE"],
      },
    });

    const otcSingleDeps = createMockDeps({
      validateWithRxNav: vi.fn().mockResolvedValue({
        rxcui: "10862",
        canonicalName: "Triprolidine",
        synonyms: [],
      }),
      fetchOpenFdaByGeneric: vi.fn().mockResolvedValue(
        makeOpenFdaLabel({
          setId: "otc-single-unit-only",
          citationUrl: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=otc-single-unit-only",
          productType: "HUMAN OTC DRUG",
          brandNames: ["Allergy Relief"],
          genericNames: ["TRIPROLIDINE HYDROCHLORIDE"],
          substanceNames: ["TRIPROLIDINE HYDROCHLORIDE"],
          indicationsAndUsage: "SINGLE_OTC_IND: Temporarily relieves sneezing and runny nose.",
          dosageAndAdministration: "Adults: take 1 caplet every 6 hours. Do not take more than 4 caplets.",
          adverseReactions: "SINGLE_OTC_AE: May cause marked drowsiness.",
          pregnancy: "",
          nursingMothers: "",
        }),
      ),
      resolveMultiPassDosing: vi.fn().mockResolvedValue({
        sourceTier: "drugs_com",
        completeness: "complete",
        rejectedOpenFdaCombo: true,
        rejectedOpenFdaReason: "otc_unit_only_without_strength",
        curatedDosing: null,
        openFdaUsableForDosing: false,
        dosingEvidence: {
          tier: "drugs_com",
          source: "Drugs.com Dosage",
          sectionLabel: "Usual Adult & Pediatric Dose",
          url: "https://www.drugs.com/dosage/triprolidine.html",
          text: "Usual Adult Dose: 2.5 mg every 4 to 6 hours.",
          completeness: "complete",
          quoteSnippet: "2.5 mg every 4 to 6 hours.",
        },
        supplementaryDosingEvidence: null,
        dosingSourceText: "Usual Adult Dose: 2.5 mg every 4 to 6 hours.",
        evidenceSources: [
          {
            id: "E2",
            source: "Drugs.com Dosage",
            sectionLabel: "Usual Adult & Pediatric Dose",
            url: "https://www.drugs.com/dosage/triprolidine.html",
            tier: "drugs_com",
            quoteSnippet: "2.5 mg every 4 to 6 hours.",
          },
        ],
      }),
      summarizeWithGemini: otcSingleSummarize,
    });

    const otcSingleResult = await discoverGenericDrug("Triprolidine", otcSingleDeps);
    expect(otcSingleResult.found).toBe(true);
    if (otcSingleResult.found) {
      const singlePrompt = otcSingleSummarize.mock.calls[0]?.[0]?.combinedSourceText as string;
      expect(singlePrompt).not.toContain("1 caplet");
      expect(singlePrompt).toContain("SINGLE_OTC_IND");
      expect(singlePrompt).toContain("SINGLE_OTC_AE");
      expect(otcSingleResult.ingredient.section_citations?.indications?.[0]?.tier).toBe(
        "openfda_dailymed",
      );
      expect(otcSingleResult.ingredient.section_citations?.adverse_effects?.[0]?.tier).toBe(
        "openfda_dailymed",
      );
      expect(otcSingleResult.ingredient.section_citations?.adult_dosing?.[0]?.tier).toBe(
        "drugs_com",
      );
    }
  });

  it("flags needs_review = true when Gemini hallucinates a dose inside structured adult_regimens", async () => {
    const deps = createMockDeps({
      validateWithRxNav: vi.fn().mockResolvedValue({
        rxcui: "723",
        canonicalName: "Amoxicillin",
        synonyms: [],
      }),
      fetchOpenFdaByGeneric: vi.fn().mockResolvedValue(
        makeOpenFdaLabel({
          genericNames: ["AMOXICILLIN"],
          substanceNames: ["AMOXICILLIN"],
          dosageAndAdministration: "Adults: 500 mg every 8 hours.",
        }),
      ),
      summarizeWithGemini: vi.fn().mockResolvedValue({
        drug_class: "Antibiotik",
        indications: "Infeksi bakteri.",
        adult_dosing: "500 mg setiap 8 jam.",
        pediatric_dosing: "Informasi tidak tersedia pada referensi",
        renal_hepatic_adjustment: "Informasi tidak tersedia pada referensi",
        adverse_effects: { common: [], serious: [], summary: "Ringan." },
        lactation_profile: {
          safety_level: "Data tidak tersedia",
          summary: "Informasi tidak tersedia pada referensi",
          infant_monitoring: null,
        },
        pregnancy_summary_openfda: null,
        adult_regimens: [
          {
            indication: "Infeksi",
            route: "Oral",
            dose: "2500 mg", // Hallucinated dose NOT in openFDA!
            interval: "tiap 8 jam",
            maxDose: null,
            notes: null,
          },
        ],
      }),
    });

    const result = await discoverGenericDrug("Amoxicillin", deps);
    expect(result.found).toBe(true);
    if (result.found) {
      expect(result.ingredient.needs_review).toBe(true);
    }
  });

  it("upgrades an existing v1 cached ingredient to schema v2 under lock and returns source = 'upgraded' when upgradeIfOutdated is true", async () => {
    const v1Cached = makeIngredient({
      id: "ing-v1-row",
      slug: "tirzepatide",
      inn_name: "Tirzepatide",
      usan_name: "Tirzepatide",
      rxcui: "2601723",
      clinical_synced_at: "2026-11-20T00:00:00.000Z", // fresh (< 180d)
      monograph_schema_version: 1,
    });

    const deps = createMockDeps({
      findLocalIngredient: vi.fn().mockResolvedValue(v1Cached),
      fetchOpenFdaByGeneric: vi.fn().mockResolvedValue(makeOpenFdaLabel()),
      fetchLactMed: vi.fn().mockResolvedValue({
        accessionId: "NBK585000",
        title: "Tirzepatide",
        summaryText: "No published information on use during breastfeeding.",
        citationUrl: "https://www.ncbi.nlm.nih.gov/books/NBK585000/",
      }),
    });

    const result = await discoverGenericDrug("Tirzepatide", deps, {
      upgradeIfOutdated: true,
    });

    expect(result.found).toBe(true);
    if (!result.found) return;

    expect(result.source).toBe("upgraded");
    expect(result.refreshTriggered).toBe(false);
    expect(result.ingredient.monograph_schema_version).toBe(2);
    expect(result.ingredient.dosing_profile).toBeTruthy();
    expect(result.ingredient.section_citations).toBeTruthy();
    expect(deps.acquireLock).toHaveBeenCalledWith("rxcui:2601723", 30);
    expect(deps.releaseLock).toHaveBeenCalledWith("rxcui:2601723");
    expect(deps.summarizeWithGemini).toHaveBeenCalledTimes(1);
    expect(deps.upsertIngredient).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "ing-v1-row",
        monograph_schema_version: 2,
      }),
    );
  });

  it("serves an already-v2 fresh cached ingredient directly without re-sync when upgradeIfOutdated is true, unless forceRefresh is true", async () => {
    const v2Cached = makeIngredient({
      id: "ing-v2-row",
      slug: "tirzepatide",
      inn_name: "Tirzepatide",
      rxcui: "2601723",
      clinical_synced_at: "2026-11-20T00:00:00.000Z",
      monograph_schema_version: 2,
    });

    const deps = createMockDeps({
      findLocalIngredient: vi.fn().mockResolvedValue(v2Cached),
      fetchOpenFdaByGeneric: vi.fn().mockResolvedValue(makeOpenFdaLabel()),
    });

    const cacheResult = await discoverGenericDrug("Tirzepatide", deps, {
      upgradeIfOutdated: true,
    });
    expect(cacheResult.found).toBe(true);
    if (cacheResult.found) {
      expect(cacheResult.source).toBe("cache");
    }
    expect(deps.acquireLock).not.toHaveBeenCalled();
    expect(deps.summarizeWithGemini).not.toHaveBeenCalled();

    const forcedResult = await discoverGenericDrug("Tirzepatide", deps, {
      forceRefresh: true,
    });
    expect(forcedResult.found).toBe(true);
    if (forcedResult.found) {
      expect(forcedResult.source).toBe("upgraded");
    }
    expect(deps.acquireLock).toHaveBeenCalledTimes(1);
    expect(deps.releaseLock).toHaveBeenCalledTimes(1);
    expect(deps.summarizeWithGemini).toHaveBeenCalledTimes(1);
  });

  it("enforces MISSING_REFERENCE_FALLBACK and unavailable dosing_profile when openFDA combo is rejected and Pass 2A/2B return null", async () => {
    const deps = createMockDeps({
      validateWithRxNav: vi.fn().mockResolvedValue({
        rxcui: "161",
        canonicalName: "Acetaminophen",
        synonyms: ["Paracetamol"],
      }),
      fetchOpenFdaByGeneric: vi.fn().mockResolvedValue(
        makeOpenFdaLabel({
          setId: "otc-combo-unusable",
          productType: "HUMAN OTC DRUG",
          brandNames: ["SEVERE COLD AND FLU"],
          genericNames: ["ACETAMINOPHEN AND DEXTROMETHORPHAN"],
          substanceNames: ["ACETAMINOPHEN", "DEXTROMETHORPHAN HYDROBROMIDE"],
          dosageAndAdministration: "Take 2 caplets every 6 hours for Day/Night Cold & Flu.",
          adverseReactions: "Severe liver damage warning.",
          pregnancy: "",
          nursingMothers: "",
        }),
      ),
      summarizeWithGemini: vi.fn().mockResolvedValue({
        drug_class: "Analgesik",
        indications: "Meredakan demam.",
        // Simulate misbehaving LLM trying to invent dosing despite missing reference
        adult_dosing: "2 kaplet tiap 6 jam",
        pediatric_dosing: "1 kaplet tiap 6 jam",
        renal_hepatic_adjustment: "Kurangi dosis",
        adverse_effects: { common: [], serious: ["Hepatotoksisitas"], summary: "Risiko gangguan hati." },
        lactation_profile: {
          safety_level: "Data tidak tersedia",
          summary: "Informasi tidak tersedia pada referensi",
          infant_monitoring: null,
        },
        pregnancy_summary_openfda: null,
        adult_regimens: [
          {
            indication: "Flu",
            route: "Oral",
            dose: "2 kaplet",
            interval: "tiap 6 jam",
            maxDose: null,
            notes: null,
          },
        ],
      }),
    });

    const result = await discoverGenericDrug("Paracetamol", deps);

    expect(result.found).toBe(true);
    if (!result.found) return;

    expect(result.ingredient.adult_dosing).toBe("Informasi tidak tersedia pada referensi");
    expect(result.ingredient.pediatric_dosing).toBe("Informasi tidak tersedia pada referensi");
    expect(result.ingredient.renal_hepatic_adjustment).toBe("Informasi tidak tersedia pada referensi");
    expect(result.ingredient.dosing_profile).toMatchObject({
      sourceTier: "unavailable",
      completeness: "unavailable",
      adultRegimens: [],
      pediatricRegimens: [],
      rejectedOpenFdaCombo: true,
    });
    expect(result.ingredient.section_citations?.adult_dosing).toBeUndefined();
    expect(result.ingredient.section_citations?.pediatric_dosing).toBeUndefined();
    expect(result.ingredient.section_citations?.renal_hepatic_adjustment).toBeUndefined();
  });

  it("grounds non-US drugs (openFDA=null, LactMed=null) via Pass 2B SmPC UK/EMA and calls Gemini with E3 citation", async () => {
    const summarizeMock = vi.fn().mockResolvedValue({
      drug_class: "Antiemetik Prokinetik",
      indications: "Meredakan gejala mual dan muntah.",
      adult_dosing: "10 mg hingga 3 kali sehari. Dosis maksimal 30 mg per hari.",
      pediatric_dosing: "Informasi tidak tersedia pada referensi",
      renal_hepatic_adjustment: "Kontraindikasi pada gangguan hati sedang hingga berat.",
      adverse_effects: { common: [], serious: [], summary: "Informasi tidak tersedia pada referensi" },
      lactation_profile: {
        safety_level: "Data tidak tersedia",
        summary: "Informasi tidak tersedia pada referensi",
        infant_monitoring: null,
      },
      pregnancy_summary_openfda: null,
      adult_regimens: [
        {
          indication: "Mual & Muntah",
          route: "Oral",
          dose: "10 mg",
          interval: "hingga 3 kali sehari",
          maxDose: "30 mg/hari",
          notes: null,
        },
      ],
      section_evidence_ids: {
        indications: ["E3"],
        adult_dosing: ["E3"],
        pediatric_dosing: [],
        renal_hepatic_adjustment: ["E3"],
        adverse_effects: [],
        pregnancy_fda: [],
        lactation: [],
      },
    });

    const deps = createMockDeps({
      validateWithRxNav: vi.fn().mockResolvedValue({
        rxcui: "3626",
        canonicalName: "Domperidone",
        synonyms: ["Domperidon"],
      }),
      fetchOpenFdaByGeneric: vi.fn().mockResolvedValue(null),
      fetchLactMed: vi.fn().mockResolvedValue(null),
      resolveMultiPassDosing: vi.fn().mockResolvedValue({
        sourceTier: "smpc_uk_ema",
        completeness: "complete",
        rejectedOpenFdaCombo: false,
        rejectedOpenFdaReason: null,
        curatedDosing: null,
        openFdaUsableForDosing: false,
        dosingEvidence: {
          tier: "smpc_uk_ema",
          source: "SmPC UK/EMA",
          sectionLabel: "Section 4.2 Posology",
          url: "https://www.medicines.org.uk/emc/product/1234/smpc",
          text: "4.2 Posology: Adults: 10 mg up to three times daily. Maximum dose 30 mg per day. Contraindicated in moderate or severe hepatic impairment.",
          completeness: "complete",
          quoteSnippet: "Adults: 10 mg up to three times daily. Maximum dose 30 mg per day.",
        },
        supplementaryDosingEvidence: null,
        dosingSourceText:
          "4.2 Posology: Adults: 10 mg up to three times daily. Maximum dose 30 mg per day. Contraindicated in moderate or severe hepatic impairment.",
        evidenceSources: [
          {
            id: "E3",
            source: "SmPC UK/EMA",
            sectionLabel: "Section 4.2 Posology",
            url: "https://www.medicines.org.uk/emc/product/1234/smpc",
            tier: "smpc_uk_ema",
            quoteSnippet: "Adults: 10 mg up to three times daily. Maximum dose 30 mg per day.",
          },
        ],
      }),
      summarizeWithGemini: summarizeMock,
    });

    const result = await discoverGenericDrug("Domperidone", deps);

    expect(result.found).toBe(true);
    if (!result.found) return;

    expect(summarizeMock).toHaveBeenCalledTimes(1);
    expect(result.ingredient.dosing_profile?.sourceTier).toBe("smpc_uk_ema");
    expect(result.ingredient.section_citations?.adult_dosing?.[0]).toMatchObject({
      source: "SmPC UK/EMA",
      tier: "smpc_uk_ema",
      url: "https://www.medicines.org.uk/emc/product/1234/smpc",
    });
    expect(result.ingredient.source_citations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: "SmPC UK/EMA",
          url: "https://www.medicines.org.uk/emc/product/1234/smpc",
        }),
      ]),
    );
    expect(result.ingredient.needs_review).toBe(false);
  });

  it("catches a structured dosing number that appeared only in adverseReactions (not dosingSourceText) and releases lock when resolveAiApiKey throws during upgrade", async () => {
    const depsCrossSection = createMockDeps({
      validateWithRxNav: vi.fn().mockResolvedValue({
        rxcui: "723",
        canonicalName: "Amoxicillin",
        synonyms: [],
      }),
      fetchOpenFdaByGeneric: vi.fn().mockResolvedValue(
        makeOpenFdaLabel({
          genericNames: ["AMOXICILLIN"],
          substanceNames: ["AMOXICILLIN"],
          dosageAndAdministration: "Adults: 500 mg every 8 hours.",
          adverseReactions: "In a study cohort of 250 mg comparator, mild diarrhea occurred.",
        }),
      ),
      summarizeWithGemini: vi.fn().mockResolvedValue({
        drug_class: "Antibiotik",
        indications: "Infeksi bakteri.",
        adult_dosing: "500 mg setiap 8 jam.",
        pediatric_dosing: "Informasi tidak tersedia pada referensi",
        renal_hepatic_adjustment: "Informasi tidak tersedia pada referensi",
        adverse_effects: { common: ["Diare"], serious: [], summary: "Diare ringan." },
        lactation_profile: {
          safety_level: "Data tidak tersedia",
          summary: "Informasi tidak tersedia pada referensi",
          infant_monitoring: null,
        },
        pregnancy_summary_openfda: null,
        adult_regimens: [
          {
            indication: "Infeksi",
            route: "Oral",
            dose: "250 mg", // Came from adverseReactions, NOT dosingSourceText!
            interval: "tiap 8 jam",
            maxDose: null,
            notes: null,
          },
        ],
      }),
    });

    const crossResult = await discoverGenericDrug("Amoxicillin", depsCrossSection);
    expect(crossResult.found).toBe(true);
    if (crossResult.found) {
      expect(crossResult.ingredient.needs_review).toBe(true);
    }

    // Lock release check when upgrade fails auth/BYOK
    const v1Row = makeIngredient({
      id: "ing-v1-lock",
      slug: "amoxicillin",
      inn_name: "Amoxicillin",
      rxcui: "723",
      clinical_synced_at: "2026-11-20T00:00:00.000Z",
      monograph_schema_version: 1,
    });
    const matchedRows: ActiveIngredientRecord[] = [];
    const depsAuthFail = createMockDeps({
      findLocalIngredient: vi.fn().mockResolvedValue(v1Row),
      fetchOpenFdaByGeneric: vi.fn().mockResolvedValue(makeOpenFdaLabel()),
      resolveAiApiKey: vi.fn().mockRejectedValue(new Error("BYOK_REQUIRED_SIMULATED")),
    });

    await expect(
      discoverGenericDrug("Amoxicillin", depsAuthFail, {
        upgradeIfOutdated: true,
        onCachedRowMatched: (row) => matchedRows.push(row),
      }),
    ).rejects.toThrow("BYOK_REQUIRED_SIMULATED");

    expect(matchedRows).toHaveLength(1);
    expect(matchedRows[0]?.id).toBe("ing-v1-lock");
    expect(depsAuthFail.acquireLock).toHaveBeenCalledWith("rxcui:723", 30);
    expect(depsAuthFail.releaseLock).toHaveBeenCalledWith("rxcui:723");
  });

  it("instructs Gemini to emit structured regimens and evidence-ID-only citations without URLs in buildClinicalMonographPrompts", () => {
    const prompts = buildClinicalMonographPrompts({
      drugName: "Paracetamol",
      combinedSourceText: "[EVIDENCE ID: E2] DOSING REFERENCE: 500 mg every 6 hours.",
    });

    expect(prompts.systemPrompt).toContain("adult_regimens");
    expect(prompts.systemPrompt).toContain("pediatric_regimens");
    expect(prompts.systemPrompt).toContain("section_evidence_ids");
    expect(prompts.systemPrompt).toMatch(/DILARANG KERAS menulis URL/i);
  });

  it("checks preflightAiAccess BEFORE acquiring lock or calling openFDA/LactMed/Tavily during v1->v2 upgrade", async () => {
    const v1Row = makeIngredient({
      id: "ing-v1-preflight",
      slug: "paracetamol",
      inn_name: "Paracetamol",
      rxcui: null,
      clinical_synced_at: "2026-11-20T00:00:00.000Z",
      monograph_schema_version: 1,
    });

    const preflightError = new Error("BYOK_REQUIRED_PREFLIGHT");
    const resolveMultiPassDosing = vi.fn();
    const deps = createMockDeps({
      findLocalIngredient: vi.fn().mockResolvedValue(v1Row),
      preflightAiAccess: vi.fn().mockRejectedValue(preflightError),
      resolveMultiPassDosing,
    });

    await expect(
      discoverGenericDrug("Paracetamol", deps, { upgradeIfOutdated: true }),
    ).rejects.toThrow("BYOK_REQUIRED_PREFLIGHT");

    expect(deps.preflightAiAccess).toHaveBeenCalledTimes(1);
    expect(deps.validateWithRxNav).not.toHaveBeenCalled();
    expect(deps.acquireLock).not.toHaveBeenCalled();
    expect(deps.fetchOpenFdaByGeneric).not.toHaveBeenCalled();
    expect(deps.fetchLactMed).not.toHaveBeenCalled();
    expect(resolveMultiPassDosing).not.toHaveBeenCalled();
    expect(deps.summarizeWithGemini).not.toHaveBeenCalled();
    expect(deps.upsertIngredient).not.toHaveBeenCalled();
  });

  it("preserves existing v1 adverse_effects, lactation_profile, and schema version without upserting on total upstream outage", async () => {
    const v1Row = makeIngredient({
      id: "ing-v1-outage",
      slug: "domperidone",
      inn_name: "Domperidone",
      usan_name: "Domperidone",
      rxcui: "3626",
      adverse_effects: {
        common: ["Mulut kering"],
        serious: ["Perpanjangan QT"],
        summary: "Efek samping eksisting yang harus dipertahankan.",
      },
      lactation_profile: {
        source: "lactmed",
        status: "caution",
        safety_level: "Waspada",
        summary: "Data menyusui eksisting yang harus dipertahankan.",
        infant_monitoring: null,
      },
      clinical_synced_at: "2026-11-20T00:00:00.000Z",
      monograph_schema_version: 1,
    });

    const deps = createMockDeps({
      findLocalIngredient: vi.fn().mockResolvedValue(v1Row),
      fetchOpenFdaByGeneric: vi.fn().mockResolvedValue(null),
      fetchLactMed: vi.fn().mockResolvedValue(null),
      resolveMultiPassDosing: vi.fn().mockResolvedValue({
        sourceTier: "unavailable",
        completeness: "unavailable",
        rejectedOpenFdaCombo: false,
        rejectedOpenFdaReason: null,
        curatedDosing: null,
        openFdaUsableForDosing: false,
        dosingEvidence: null,
        supplementaryDosingEvidence: null,
        dosingSourceText: "",
        evidenceSources: [],
      }),
    });

    const result = await discoverGenericDrug("Domperidone", deps, {
      upgradeIfOutdated: true,
    });

    expect(result.found).toBe(true);
    if (!result.found) return;

    expect(result.source).toBe("cache");
    expect(result.ingredient.monograph_schema_version).toBe(1);
    expect(result.ingredient.adverse_effects).toEqual(v1Row.adverse_effects);
    expect(result.ingredient.lactation_profile).toEqual(v1Row.lactation_profile);
    expect(deps.upsertIngredient).not.toHaveBeenCalled();
    expect(deps.summarizeWithGemini).not.toHaveBeenCalled();
    expect(deps.releaseLock).toHaveBeenCalledTimes(1);
  });

  it("falls back to E3 (SmPC UK/EMA) for populated adverse_effects when openFDA is null and LLM omits section_evidence_ids.adverse_effects", async () => {
    const deps = createMockDeps({
      validateWithRxNav: vi.fn().mockResolvedValue({
        rxcui: "3626",
        canonicalName: "Domperidone",
        synonyms: [],
      }),
      fetchOpenFdaByGeneric: vi.fn().mockResolvedValue(null),
      fetchLactMed: vi.fn().mockResolvedValue(null),
      resolveMultiPassDosing: vi.fn().mockResolvedValue({
        sourceTier: "smpc_uk_ema",
        completeness: "complete",
        rejectedOpenFdaCombo: false,
        rejectedOpenFdaReason: null,
        curatedDosing: null,
        openFdaUsableForDosing: false,
        dosingEvidence: {
          tier: "smpc_uk_ema",
          source: "SmPC UK/EMA",
          sectionLabel: "Section 4.2 Posology",
          url: "https://www.medicines.org.uk/emc/product/1234/smpc",
          text: "4.2 Posology: 10 mg up to three times daily (max 30 mg/day). 4.8 Undesirable effects: Dry mouth, QT prolongation.",
          completeness: "complete",
          quoteSnippet: "10 mg up to three times daily (max 30 mg/day).",
        },
        supplementaryDosingEvidence: null,
        dosingSourceText:
          "4.2 Posology: 10 mg up to three times daily (max 30 mg/day). 4.8 Undesirable effects: Dry mouth, QT prolongation.",
        evidenceSources: [
          {
            id: "E3",
            source: "SmPC UK/EMA",
            sectionLabel: "Section 4.2 Posology",
            url: "https://www.medicines.org.uk/emc/product/1234/smpc",
            tier: "smpc_uk_ema",
            quoteSnippet: "10 mg up to three times daily (max 30 mg/day).",
          },
        ],
      }),
      summarizeWithGemini: vi.fn().mockResolvedValue({
        drug_class: "Antiemetik",
        indications: "Mual dan muntah.",
        adult_dosing: "10 mg hingga 3 kali sehari (maks 30 mg/hari).",
        pediatric_dosing: "Informasi tidak tersedia pada referensi",
        renal_hepatic_adjustment: "Informasi tidak tersedia pada referensi",
        adverse_effects: {
          common: ["Mulut kering"],
          serious: ["Perpanjangan QT"],
          summary: "Mulut kering dan risiko perpanjangan interval QT.",
        },
        lactation_profile: {
          safety_level: "Data tidak tersedia",
          summary: "Informasi tidak tersedia pada referensi",
          infant_monitoring: null,
        },
        pregnancy_summary_openfda: null,
        section_evidence_ids: {
          indications: ["E3"],
          adult_dosing: ["E3"],
          pediatric_dosing: [],
          renal_hepatic_adjustment: [],
          adverse_effects: [], // omitted by LLM -> must fall back to E3
          pregnancy_fda: [],
          lactation: [],
        },
      }),
    });

    const result = await discoverGenericDrug("Domperidone", deps);
    expect(result.found).toBe(true);
    if (!result.found) return;

    expect(result.ingredient.section_citations?.adverse_effects?.[0]).toMatchObject({
      source: "SmPC UK/EMA",
      tier: "smpc_uk_ema",
      url: "https://www.medicines.org.uk/emc/product/1234/smpc",
    });
  });

  it("treats comma/semicolon-separated ingredient names as multi-ingredient queries and labels openFDA pregnancy_or_breast_feeding lactation accurately", async () => {
    const resolveMultiPassDosing = vi.fn().mockResolvedValue({
      sourceTier: "openfda_dailymed",
      completeness: "complete",
      rejectedOpenFdaCombo: false,
      rejectedOpenFdaReason: null,
      curatedDosing: null,
      openFdaUsableForDosing: true,
      dosingEvidence: null,
      supplementaryDosingEvidence: null,
      dosingSourceText: "500 mg every 6 hours.",
      evidenceSources: [
        {
          id: "E1_DOS",
          source: "US FDA / DailyMed",
          sectionLabel: "Dosage and Administration",
          url: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=combo-1",
          tier: "openfda_dailymed",
        },
      ],
    });

    const deps = createMockDeps({
      validateWithRxNav: vi.fn().mockResolvedValue({
        rxcui: "999111",
        canonicalName: "Acetaminophen, Caffeine",
        synonyms: [],
      }),
      fetchOpenFdaByGeneric: vi.fn().mockResolvedValue(
        makeOpenFdaLabel({
          setId: "combo-1",
          citationUrl: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=combo-1",
          genericNames: ["ACETAMINOPHEN, CAFFEINE"],
          substanceNames: ["ACETAMINOPHEN", "CAFFEINE"],
          dosageAndAdministration: "500 mg every 6 hours.",
          lactation: "",
          nursingMothers: "",
          pregnancyOrBreastFeeding:
            "Excreted in human milk in small amounts; monitor breastfed infants for irritability.",
        }),
      ),
      fetchLactMed: vi.fn().mockResolvedValue(null),
      resolveMultiPassDosing,
      summarizeWithGemini: vi.fn().mockResolvedValue({
        drug_class: "Analgesik kombinasi",
        indications: "Nyeri ringan.",
        adult_dosing: "500 mg setiap 6 jam.",
        pediatric_dosing: "Informasi tidak tersedia pada referensi",
        renal_hepatic_adjustment: "Informasi tidak tersedia pada referensi",
        adverse_effects: { common: [], serious: [], summary: "Ringan." },
        lactation_profile: {
          safety_level: "Waspada",
          summary: "Diekskresikan ke ASI dalam jumlah kecil; pantau iritabilitas bayi.",
          infant_monitoring: "Pantau iritabilitas bayi.",
        },
        pregnancy_summary_openfda: null,
      }),
    });

    const result = await discoverGenericDrug("Acetaminophen, Caffeine", deps);
    expect(result.found).toBe(true);
    if (!result.found) return;

    expect(resolveMultiPassDosing).toHaveBeenCalledWith(
      expect.objectContaining({
        isSingleIngredientQuery: false,
      }),
    );
    expect(result.ingredient.section_citations?.lactation?.[0]).toMatchObject({
      source: "US FDA / DailyMed",
      sectionLabel: "Pregnancy or Breast-Feeding",
      tier: "openfda_dailymed",
    });
  });

  it("preserves existing clinical safety fields and schema v1 without upserting when an already-synced Pass-0 curated drug hits openFDA + LactMed outage", async () => {
    const v1CuratedCached = makeIngredient({
      id: "ing-pct-v1-outage",
      slug: "paracetamol-oral",
      inn_name: "Paracetamol",
      usan_name: "Acetaminophen",
      rxcui: "161",
      adverse_effects: {
        common: ["Mual ringan"],
        serious: ["Hepatotoksisitas pada dosis berlebih"],
        summary: "Umumnya ditoleransi baik pada dosis terapi.",
      },
      pregnancy_profile: {
        source: "TGA Australia",
        category: "A",
        safety_statement: "Digunakan luas pada kehamilan.",
        openfda_summary: "Studi epidemiologi tidak menemukan risiko pasti.",
        fda: {
          format: "pllr",
          category: null,
          risk_summary_id: "Studi epidemiologi tidak menemukan risiko pasti.",
          raw_text: "8.1 Pregnancy Risk Summary...",
          source_url: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=apap-1",
        },
      },
      lactation_profile: {
        source: "lactmed",
        status: "safe",
        safety_level: "Aman",
        summary: "Kadar pada ASI sangat rendah dan kompatibel untuk menyusui.",
        infant_monitoring: null,
        openfda_field: null,
        raw_text: null,
        openfda_url: null,
        accession_id: "NBK501194",
        lactmed_url: "https://www.ncbi.nlm.nih.gov/books/NBK501194/",
        url: "https://www.ncbi.nlm.nih.gov/books/NBK501194/",
      },
      source_citations: [
        { source: "openFDA", url: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=apap-1" },
        { source: "NCBI LactMed", url: "https://www.ncbi.nlm.nih.gov/books/NBK501194/" },
      ],
      clinical_synced_at: "2026-11-20T00:00:00.000Z",
      monograph_schema_version: 1,
    });

    const deps = createMockDeps({
      findLocalIngredient: vi.fn().mockResolvedValue(v1CuratedCached),
      fetchOpenFdaByGeneric: vi.fn().mockResolvedValue(null),
      fetchLactMed: vi.fn().mockResolvedValue(null),
      resolveMultiPassDosing: vi.fn().mockResolvedValue({
        sourceTier: "curated_local",
        completeness: "complete",
        rejectedOpenFdaCombo: false,
        rejectedOpenFdaReason: null,
        openFdaUsableForDosing: false,
        dosingEvidence: null,
        supplementaryDosingEvidence: null,
        curatedDosing: {
          profile: {
            sourceTier: "curated_local",
            completeness: "complete",
            adultRegimens: [
              {
                indication: "Nyeri & Demam",
                route: "Oral",
                dose: "500–1000 mg",
                interval: "tiap 4–6 jam",
                maxDose: "4000 mg/hari",
                notes: null,
              },
            ],
            pediatricRegimens: [],
            renalHepaticSummary: "Batasi 2000 mg/hari pada gangguan hati kronik.",
            isCuratedVerified: true,
            verifiedBy: "apt. Nabila",
            verifiedAt: "2026-12-20T00:00:00.000Z",
            rejectedOpenFdaCombo: false,
          },
          adultDosingText: "500–1000 mg tiap 4–6 jam; maks 4000 mg/hari.",
          pediatricDosingText: "10–15 mg/kg tiap 4–6 jam.",
          renalHepaticText: "Batasi 2000 mg/hari pada gangguan hati kronik.",
          citations: [
            {
              source: "Fornas Kemenkes RI",
              sectionLabel: "Dosis Terverifikasi Apoteker",
              url: "https://e-fornas.kemkes.go.id/paracetamol",
              tier: "curated_local",
            },
          ],
          evidenceSources: [
            {
              id: "E0",
              source: "Fornas Kemenkes RI",
              sectionLabel: "Dosis Terverifikasi Apoteker",
              url: "https://e-fornas.kemkes.go.id/paracetamol",
              tier: "curated_local",
            },
          ],
          sourceText: "500–1000 mg tiap 4–6 jam; maks 4000 mg/hari.",
        },
        dosingSourceText: "500–1000 mg tiap 4–6 jam; maks 4000 mg/hari.",
        evidenceSources: [
          {
            id: "E0",
            source: "Fornas Kemenkes RI",
            sectionLabel: "Dosis Terverifikasi Apoteker",
            url: "https://e-fornas.kemkes.go.id/paracetamol",
            tier: "curated_local",
          },
        ],
      }),
    });

    const result = await discoverGenericDrug("Paracetamol", deps, {
      upgradeIfOutdated: true,
    });

    expect(result.found).toBe(true);
    if (!result.found) return;

    expect(result.source).toBe("cache");
    expect(result.ingredient.monograph_schema_version).toBe(1);
    expect(result.ingredient.adverse_effects).toEqual(v1CuratedCached.adverse_effects);
    expect(result.ingredient.lactation_profile).toEqual(v1CuratedCached.lactation_profile);
    expect(result.ingredient.pregnancy_profile).toEqual(v1CuratedCached.pregnancy_profile);
    expect(deps.upsertIngredient).not.toHaveBeenCalled();
    expect(deps.summarizeWithGemini).not.toHaveBeenCalled();
    expect(deps.releaseLock).toHaveBeenCalledTimes(1);
  });

  it("preserves existing TGA pregnancy_profile on curated-only discovery without upstream openFDA/LactMed data", async () => {
    const unsyncedTgaRow = makeIngredient({
      id: "ing-tga-curated-only",
      slug: "paracetamol-oral",
      inn_name: "Paracetamol",
      usan_name: "Acetaminophen",
      rxcui: "161",
      adverse_effects: null,
      lactation_profile: null,
      pregnancy_profile: {
        source: "TGA Australia",
        category: "A",
        safety_statement: "Digunakan luas pada kehamilan.",
      },
      source_citations: [
        {
          source: "TGA Australia",
          url: "https://www.tga.gov.au/products/medicines/find-information-about-medicine/prescribing-medicines-pregnancy-database",
        },
      ],
      clinical_synced_at: null,
    });

    const deps = createMockDeps({
      findLocalIngredient: vi.fn().mockResolvedValue(unsyncedTgaRow),
      validateWithRxNav: vi.fn().mockResolvedValue({
        rxcui: "161",
        canonicalName: "Acetaminophen",
        synonyms: ["Paracetamol"],
      }),
      fetchOpenFdaByGeneric: vi.fn().mockResolvedValue(null),
      fetchLactMed: vi.fn().mockResolvedValue(null),
      resolveMultiPassDosing: vi.fn().mockResolvedValue({
        sourceTier: "curated_local",
        completeness: "complete",
        rejectedOpenFdaCombo: false,
        rejectedOpenFdaReason: null,
        openFdaUsableForDosing: false,
        dosingEvidence: null,
        supplementaryDosingEvidence: null,
        curatedDosing: {
          profile: {
            sourceTier: "curated_local",
            completeness: "complete",
            adultRegimens: [
              {
                indication: "Nyeri & Demam",
                route: "Oral",
                dose: "500–1000 mg",
                interval: "tiap 4–6 jam",
                maxDose: "4000 mg/hari",
                notes: null,
              },
            ],
            pediatricRegimens: [],
            renalHepaticSummary: null,
            isCuratedVerified: true,
            verifiedBy: "apt. Nabila",
            verifiedAt: "2026-12-20T00:00:00.000Z",
            rejectedOpenFdaCombo: false,
          },
          adultDosingText: "500–1000 mg tiap 4–6 jam; maks 4000 mg/hari.",
          pediatricDosingText: null,
          renalHepaticText: null,
          citations: [
            {
              source: "Fornas Kemenkes RI",
              sectionLabel: "Dosis Terverifikasi Apoteker",
              url: "https://e-fornas.kemkes.go.id/paracetamol",
              tier: "curated_local",
            },
          ],
          evidenceSources: [
            {
              id: "E0",
              source: "Fornas Kemenkes RI",
              sectionLabel: "Dosis Terverifikasi Apoteker",
              url: "https://e-fornas.kemkes.go.id/paracetamol",
              tier: "curated_local",
            },
          ],
          sourceText: "500–1000 mg tiap 4–6 jam; maks 4000 mg/hari.",
        },
        dosingSourceText: "500–1000 mg tiap 4–6 jam; maks 4000 mg/hari.",
        evidenceSources: [
          {
            id: "E0",
            source: "Fornas Kemenkes RI",
            sectionLabel: "Dosis Terverifikasi Apoteker",
            url: "https://e-fornas.kemkes.go.id/paracetamol",
            tier: "curated_local",
          },
        ],
      }),
    });

    const result = await discoverGenericDrug("Paracetamol", deps);
    expect(result.found).toBe(true);
    if (!result.found) return;

    expect(result.source).toBe("discovered");
    expect(result.ingredient.dosing_profile?.sourceTier).toBe("curated_local");
    expect(result.ingredient.pregnancy_profile).toEqual(unsyncedTgaRow.pregnancy_profile);
    expect(result.ingredient.section_citations?.adult_dosing?.[0]?.tier).toBe("curated_local");
    expect(result.ingredient.section_citations?.pregnancy_tga?.[0]?.tier).toBe("tga");
    expect(deps.summarizeWithGemini).not.toHaveBeenCalled();
  });

  it("instructs Gemini to extract ALL dosing indications and prefer concrete E2 pediatric dosing over openFDA 'not conducted' disclaimers", () => {
    const { systemPrompt } = buildClinicalMonographPrompts({
      drugName: "Ibuprofen",
      combinedSourceText: "Sample text",
      routeGroup: "oral",
      routeLabelId: "Oral",
    });

    expect(systemPrompt).toMatch(/SEMUA indikasi/i);
    expect(systemPrompt).toMatch(/have not been conducted|has not been established/i);
    expect(systemPrompt).toMatch(/E2/);
    expect(systemPrompt).toMatch(/Bahasa Indonesia/i);
  });

  it("adds explicit Rx FDC disclosure rule to system prompt when rxFdcCombinationLabel is provided and normalizes slash combo queries for openFDA", async () => {
    const { systemPrompt } = buildClinicalMonographPrompts({
      drugName: "Sacubitril",
      combinedSourceText: "ENTRESTO (sacubitril and valsartan)",
      routeGroup: "oral",
      routeLabelId: "Oral",
      rxFdcCombinationLabel: "Sacubitril / Valsartan",
    });

    expect(systemPrompt).toMatch(/kombinasi tetap/i);
    expect(systemPrompt).toContain("Sacubitril / Valsartan");

    const seenUrls: string[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      seenUrls.push(url);
      return new Response(
        JSON.stringify({
          results: [
            {
              set_id: "000dc81d-ab91-450c-8eae-8eb74e72296f",
              openfda: {
                product_type: ["HUMAN PRESCRIPTION DRUG"],
                brand_name: ["ENTRESTO"],
                generic_name: ["SACUBITRIL AND VALSARTAN"],
                substance_name: ["SACUBITRIL", "VALSARTAN"],
                route: ["ORAL"],
              },
              dosage_and_administration: ["49/51 mg twice daily."],
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    try {
      const label = await fetchOpenFdaLabelByGeneric("sacubitril/valsartan", {
        routeGroup: "oral",
      });
      expect(label?.setId).toBe("000dc81d-ab91-450c-8eae-8eb74e72296f");
      expect(
        seenUrls.some((u) =>
          decodeURIComponent(u).toLowerCase().includes("sacubitril and valsartan"),
        ),
      ).toBe(true);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("uses Pass 3 Rx FDC fallback end-to-end for Sacubitril without leaking partner drug synonyms or combo RxCUI", async () => {
    const savedSynonyms: string[] = [];
    const summarizeSpy = vi.fn().mockResolvedValue({
      drug_class: "Neprilysin Inhibitor (dalam kombinasi ARNI)",
      indications:
        "Gagal jantung kronis (kombinasi tetap Sacubitril / Valsartan) untuk menurunkan risiko kematian kardiovaskular dan rawat inap.",
      adult_dosing:
        "Kombinasi tetap Sacubitril / Valsartan: dosis awal 49/51 mg oral dua kali sehari, dititrasi menjadi 97/103 mg dua kali sehari.",
      pediatric_dosing:
        "Kombinasi tetap Sacubitril / Valsartan pada anak ≥1 tahun: 1,6 mg/kg dua kali sehari hingga 3,1 mg/kg dua kali sehari.",
      renal_hepatic_adjustment:
        "Gangguan ginjal berat (eGFR < 30 mL/min/1.73 m2): mulai 24/26 mg dua kali sehari.",
      adverse_effects: {
        common: ["Hipotensi", "Hiperkalemia"],
        serious: ["Angioedema"],
        summary: "Hipotensi dan angioedema pada kombinasi tetap Sacubitril / Valsartan.",
      },
      lactation_profile: {
        safety_level: "Waspada" as const,
        summary: "Data terbatas pada ASI; pantau bayi.",
        infant_monitoring: "Pantau tekanan darah dan tanda intoleransi bayi.",
      },
      pregnancy_summary_openfda:
        "Obat yang bekerja pada sistem renin-angiotensin dapat menyebabkan toksisitas janin pada kombinasi tetap Sacubitril / Valsartan.",
      adult_regimens: [
        {
          indication: "Gagal jantung kronis (kombinasi tetap Sacubitril / Valsartan)",
          route: "Oral",
          dose: "49/51 mg dua kali sehari (target 97/103 mg dua kali sehari)",
          frequency: "Tiap 12 jam",
          maxDose: "97/103 mg dua kali sehari",
          notes: "Berlaku pada kombinasi tetap Sacubitril / Valsartan",
        },
      ],
      pediatric_regimens: [],
      section_evidence_ids: {
        indications: ["E1_IND"],
        adult_dosing: ["E1_DOS"],
        pediatric_dosing: ["E1_DOS"],
        renal_hepatic_adjustment: ["E1_DOS"],
        adverse_effects: ["E1_AE"],
        pregnancy_fda: ["E1_PREG"],
        lactation: ["E4"],
      },
    });

    const deps = createMockDeps({
      validateWithRxNav: vi.fn().mockResolvedValue({
        rxcui: "1656328",
        canonicalName: "Sacubitril",
        synonyms: [],
      }),
      fetchOpenFdaByGeneric: vi.fn().mockResolvedValue(
        makeOpenFdaLabel({
          setId: "000dc81d-ab91-450c-8eae-8eb74e72296f",
          productType: "HUMAN PRESCRIPTION DRUG",
          brandNames: ["ENTRESTO"],
          genericNames: ["SACUBITRIL AND VALSARTAN"],
          substanceNames: ["SACUBITRIL", "VALSARTAN"],
          rxcui: "1656354",
          indicationsAndUsage:
            "ENTRESTO (sacubitril and valsartan) is indicated to reduce the risk of cardiovascular death and hospitalization for heart failure.",
          dosageAndAdministration:
            "Starting dose 49/51 mg orally twice daily; target maintenance dose 97/103 mg twice daily.",
          pediatricUse:
            "Pediatric patients 1 year and older: 1.6 mg/kg twice daily up to 3.1 mg/kg twice daily.",
          specificPopulations:
            "Severe renal impairment (eGFR < 30 mL/min/1.73 m2): start at 24/26 mg twice daily.",
          pregnancy:
            "Drugs that act directly on the renin-angiotensin system can cause fetal toxicity.",
        }),
      ),
      upsertSynonyms: vi.fn().mockImplementation(async (_id: string, terms: string[]) => {
        savedSynonyms.push(...terms);
      }),
      summarizeWithGemini: summarizeSpy,
    });

    const result = await discoverGenericDrug("Sacubitril", deps);
    expect(result.found).toBe(true);
    if (result.found) {
      expect(summarizeSpy).toHaveBeenCalledTimes(1);
      const summarizeArg = summarizeSpy.mock.calls[0]?.[0];
      expect(summarizeArg?.rxFdcCombinationLabel).toBe("Sacubitril / Valsartan");
      expect(summarizeArg?.combinedSourceText).toContain("KONTEKS LABEL KOMBINASI TETAP");

      expect(result.ingredient.rxcui).toBe("1656328");
      expect(result.ingredient.usan_name?.toLowerCase()).not.toContain("valsartan");
      expect(result.ingredient.dosing_profile).toMatchObject({
        sourceTier: "openfda_dailymed",
        rejectedOpenFdaCombo: false,
      });
      expect(result.ingredient.indications).toContain("Gagal jantung kronis");
      expect(savedSynonyms.join(" ").toLowerCase()).not.toContain("valsartan");
    }
  });
});
