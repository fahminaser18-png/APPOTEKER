import { describe, expect, it, vi } from "vitest";
import {
  CLINICAL_REFRESH_TTL_DAYS,
  discoverBrandDrug,
  discoverGenericDrug,
  isClinicalSyncStale,
  parseLactMedXmlSummary,
  resolveGeminiApiKey,
  runWithGeminiModelFallback,
  type ActiveIngredientRecord,
  type DrugLazyCacheDeps,
  type DrugProductRecord,
  type OpenFdaLabelData,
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
          openfda_summary: "Data klinis tidak menunjukkan peningkatan risiko cacat lahir.",
        }),
      );
    }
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
