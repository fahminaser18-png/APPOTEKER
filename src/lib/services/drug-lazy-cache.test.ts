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
