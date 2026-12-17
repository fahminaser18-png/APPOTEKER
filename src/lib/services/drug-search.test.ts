import { describe, expect, it, vi } from "vitest";
import {
  computeLevenshteinDistance,
  filterAndPruneBrandResults,
  filterAndPruneGenericResults,
  parseDrugSearchParams,
  searchDrugs,
  type BrandSearchItem,
  type GenericSearchItem,
} from "./drug-search";

describe("parseDrugSearchParams", () => {
  it("parses valid brand and generic queries and normalizes whitespace", () => {
    const parsed = parseDrugSearchParams(
      new URLSearchParams("q=  Parasetamol   500 &mode=generic&limit=15"),
    );
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data).toEqual({
        q: "Parasetamol 500",
        mode: "generic",
        limit: 15,
      });
    }
  });

  it("defaults mode to generic and limit to 20", () => {
    const parsed = parseDrugSearchParams(new URLSearchParams("q=Ketoconazole"));
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data).toEqual({
        q: "Ketoconazole",
        mode: "generic",
        limit: 20,
      });
    }
  });

  it("rejects queries shorter than 2 characters or invalid modes", () => {
    expect(parseDrugSearchParams(new URLSearchParams("q=a")).success).toBe(false);
    expect(parseDrugSearchParams(new URLSearchParams("q=Paracetamol&mode=invalid")).success).toBe(
      false,
    );
  });
});

describe("searchDrugs", () => {
  it("executes pg_trgm RPC search_drugs_by_brand in brand mode", async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: [
        {
          id: "prod-1",
          slug: "sanmol-500-mg-tablet",
          source_type: "indeks_obat_2021",
          brand_name: "Sanmol",
          is_generic_branded: false,
          manufacturer: "Sanbe Farma",
          dosage_form: "Tablet",
          packaging: "Strip 4 tablet",
          nie_bpom: null,
          registration_status: "Aktif",
          similarity_score: 0.92,
          ingredients: [
            {
              id: "ing-1",
              slug: "paracetamol",
              inn_name: "Paracetamol",
              usan_name: "Acetaminophen",
              strength_value: 500,
              strength_unit: "mg",
              pregnancy_category: "A",
              has_clinical_profile: true,
            },
          ],
        },
      ],
      error: null,
    });

    const result = await searchDrugs(
      { q: "Sanml", mode: "brand", limit: 10 },
      { rpc } as unknown as Parameters<typeof searchDrugs>[1],
    );

    expect(rpc).toHaveBeenCalledWith("search_drugs_by_brand", {
      p_query: "Sanml",
      p_limit: 10,
    });
    expect(result.mode).toBe("brand");
    expect(result.total).toBe(1);
    expect(result.canDiscover).toBe(false);
    expect(result.meta.searchEngine).toBe("pg_trgm_rpc");
    if (result.mode === "brand") {
      expect(result.items[0]?.brand_name).toBe("Sanmol");
    }
  });

  it("executes pg_trgm RPC search_drugs_by_generic in generic mode including synonyms", async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: [
        {
          id: "ing-1",
          slug: "paracetamol",
          inn_name: "Paracetamol",
          usan_name: "Acetaminophen",
          rxcui: "161",
          atc_code: "N02BE01",
          drug_class: "Analgesic",
          pregnancy_profile: { category: "A", source: "TGA Australia" },
          lactation_profile: null,
          clinical_synced_at: "2026-10-01T00:00:00.000Z",
          needs_review: false,
          matched_term: "Parasetamol",
          matched_via: "synonym",
          similarity_score: 0.88,
          synonyms: ["Acetaminophen", "PCT", "Parasetamol"],
        },
      ],
      error: null,
    });

    const result = await searchDrugs(
      { q: "Parasetmol", mode: "generic", limit: 20 },
      { rpc } as unknown as Parameters<typeof searchDrugs>[1],
    );

    expect(rpc).toHaveBeenCalledWith("search_drugs_by_generic", {
      p_query: "Parasetmol",
      p_limit: 20,
    });
    expect(result.mode).toBe("generic");
    if (result.mode === "generic") {
      expect(result.items[0]?.inn_name).toBe("Paracetamol");
      expect(result.items[0]?.matched_via).toBe("synonym");
      expect(result.items[0]?.matched_term).toBe("Parasetamol");
    }
    expect(result.canDiscover).toBe(false);
  });

  it("sets canDiscover = true when search yields zero matches", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: [], error: null });

    const result = await searchDrugs(
      { q: "Tirzepatide", mode: "generic", limit: 20 },
      { rpc } as unknown as Parameters<typeof searchDrugs>[1],
    );

    expect(result.total).toBe(0);
    expect(result.canDiscover).toBe(true);
  });

  it("throws explicit error when RPC fails with a non-missing-function database error", async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: null,
      error: { code: "57014", message: "statement timeout" },
    });

    await expect(
      searchDrugs(
        { q: "Amoxicillin", mode: "generic", limit: 20 },
        { rpc } as unknown as Parameters<typeof searchDrugs>[1],
      ),
    ).rejects.toThrow(/statement timeout/);
  });
});

function makeGenericCandidate(
  overrides: Partial<GenericSearchItem> & { inn_name: string; matched_term: string },
): GenericSearchItem {
  return {
    id: `id-${overrides.inn_name.toLowerCase().replace(/\s+/g, "-")}`,
    slug: overrides.inn_name.toLowerCase().replace(/\s+/g, "-"),
    usan_name: null,
    rxcui: null,
    atc_code: null,
    drug_class: null,
    pregnancy_profile: null,
    lactation_profile: null,
    clinical_synced_at: null,
    needs_review: false,
    matched_via: "inn_name",
    similarity_score: 0.4,
    synonyms: [],
    ...overrides,
  };
}

function makeBrandCandidate(
  overrides: Partial<BrandSearchItem> & { brand_name: string },
): BrandSearchItem {
  return {
    id: `prod-${overrides.brand_name.toLowerCase().replace(/\s+/g, "-")}`,
    slug: overrides.brand_name.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
    source_type: "indeks_obat_2021",
    is_generic_branded: false,
    manufacturer: "Industri Farmasi",
    dosage_form: "Tablet",
    packaging: null,
    nie_bpom: null,
    registration_status: "Aktif",
    similarity_score: 0.5,
    ingredients: [],
    ...overrides,
  };
}

describe("fuzzy search precision and dominant-match pruning (regression)", () => {
  it("computes exact Levenshtein edit distance", () => {
    expect(computeLevenshteinDistance("paracetmol", "paracetamol")).toBe(1);
    expect(computeLevenshteinDistance("parasetamol", "salbutamol")).toBe(5);
    expect(computeLevenshteinDistance("actfed", "actifed")).toBe(1);
    expect(computeLevenshteinDistance("adna", "adona")).toBe(1);
    expect(computeLevenshteinDistance("adna", "adacel")).toBe(4);
    expect(computeLevenshteinDistance("mounjro", "mounjaro")).toBe(1);
  });

  it('returns ONLY Paracetamol for "paracetmol", "parasetmol", and "parasetamol" (prunes Salbutamol, Fosfomycin trometamol, Lodoxamide trometamol, Paraldehyde, Brivaracetam)', () => {
    const noisyPoolForParasetamol: GenericSearchItem[] = [
      makeGenericCandidate({
        inn_name: "Paracetamol",
        usan_name: "Acetaminophen",
        matched_term: "Parasetamol",
        matched_via: "synonym",
        similarity_score: 1.0,
        synonyms: ["Parasetamol", "Acetaminophen", "PCT"],
        pregnancy_profile: { source: "TGA Australia", category: "A" },
      }),
      makeGenericCandidate({
        inn_name: "Fosfomycin trometamol",
        matched_term: "Fosfomycin trometamol",
        similarity_score: 0.416667,
        pregnancy_profile: { source: "TGA Australia", category: "B2" },
      }),
      makeGenericCandidate({
        inn_name: "Lodoxamide trometamol",
        matched_term: "Lodoxamide trometamol",
        similarity_score: 0.416667,
      }),
      makeGenericCandidate({
        inn_name: "Paraldehyde",
        matched_term: "Paraldehyde",
        similarity_score: 0.333333,
      }),
      makeGenericCandidate({
        inn_name: "Salbutamol",
        matched_term: "Salbutamol",
        similarity_score: 0.333333,
      }),
    ];

    const exactRes = filterAndPruneGenericResults("parasetamol", noisyPoolForParasetamol);
    expect(exactRes.map((r) => r.inn_name)).toEqual(["Paracetamol"]);

    const noisyPoolForParacetmol: GenericSearchItem[] = [
      makeGenericCandidate({
        inn_name: "Paracetamol",
        usan_name: "Acetaminophen",
        matched_term: "Paracetamol",
        matched_via: "inn_name",
        similarity_score: 0.642857,
        synonyms: ["Parasetamol", "Acetaminophen", "PCT"],
      }),
      makeGenericCandidate({
        inn_name: "Brivaracetam",
        matched_term: "Brivaracetam",
        similarity_score: 0.363636,
      }),
      makeGenericCandidate({
        inn_name: "Paraldehyde",
        matched_term: "Paraldehyde",
        similarity_score: 0.363636,
      }),
      makeGenericCandidate({
        inn_name: "Paricalcitol",
        matched_term: "Paricalcitol",
        similarity_score: 0.272727,
      }),
      makeGenericCandidate({
        inn_name: "Salbutamol",
        matched_term: "Salbutamol",
        similarity_score: 0.3,
      }),
      makeGenericCandidate({
        inn_name: "Fosfomycin trometamol",
        matched_term: "Fosfomycin trometamol",
        similarity_score: 0.35,
      }),
    ];

    const typoRes1 = filterAndPruneGenericResults("paracetmol", noisyPoolForParacetmol);
    expect(typoRes1.map((r) => r.inn_name)).toEqual(["Paracetamol"]);

    const typoRes2 = filterAndPruneGenericResults("parasetmol", noisyPoolForParacetmol);
    expect(typoRes2.map((r) => r.inn_name)).toEqual(["Paracetamol"]);
  });

  it('matches genuine 1-2 char brand typos ("Actfed" -> ACTIFED, "Adna" -> ADONA, "Mounjro" -> MOUNJARO) while pruning unrelated noise', () => {
    const actfedResults = filterAndPruneBrandResults("Actfed", [
      makeBrandCandidate({
        brand_name: "ACTIFED (Sirup Kuning / Reguler)",
        similarity_score: 0.5,
      }),
      makeBrandCandidate({
        brand_name: "ACT-HIB",
        similarity_score: 0.428571,
      }),
    ]);
    expect(actfedResults.map((r) => r.brand_name)).toEqual([
      "ACTIFED (Sirup Kuning / Reguler)",
    ]);

    const adnaResults = filterAndPruneBrandResults("Adna", [
      makeBrandCandidate({
        brand_name: "ADACEL",
        similarity_score: 0.4,
      }),
      makeBrandCandidate({
        brand_name: "ADONA (AC-17) & ADONA FORTE",
        similarity_score: 0.4,
      }),
    ]);
    expect(adnaResults.map((r) => r.brand_name)).toEqual([
      "ADONA (AC-17) & ADONA FORTE",
    ]);

    const mounjroResults = filterAndPruneBrandResults("Mounjro", [
      makeBrandCandidate({
        brand_name: "MOUNJARO",
        source_type: "openfda_global",
        similarity_score: 0.625,
      }),
    ]);
    expect(mounjroResults.map((r) => r.brand_name)).toEqual(["MOUNJARO"]);
  });

  it("preserves multiple valid variants for exact brand prefix searches like Acran", () => {
    const acranResults = filterAndPruneBrandResults("Acran", [
      makeBrandCandidate({ brand_name: "ACRAN 300 Caplet", similarity_score: 1 }),
      makeBrandCandidate({ brand_name: "ACRAN Injeksi", similarity_score: 1 }),
      makeBrandCandidate({ brand_name: "ACETIN 600 Effervescent", similarity_score: 0.35 }),
    ]);
    expect(acranResults.map((r) => r.brand_name)).toEqual([
      "ACRAN 300 Caplet",
      "ACRAN Injeksi",
    ]);
  });
});

describe("route-separated generic search and brand route matching", () => {
  it("separates ketoconazole search results into ketoconazole-oral and ketoconazole-topical without mixing them", async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: [
        {
          id: "ing-keto-topical",
          slug: "ketoconazole-topical",
          base_name_norm: "ketoconazole",
          route_group: "topical",
          route_label_id: "Topikal",
          inn_name: "Ketoconazole",
          usan_name: "Ketoconazole",
          rxcui: "6135",
          atc_code: "D01AC08",
          drug_class: "Antijamur Azol Topikal",
          pregnancy_profile: { source: "TGA Australia", category: "B3" },
          lactation_profile: { source: "lactmed", status: "safe", safety_level: "Aman" },
          clinical_synced_at: "2026-12-01T00:00:00.000Z",
          needs_review: false,
          matched_term: "Ketoconazole",
          matched_via: "inn_name",
          similarity_score: 1,
          synonyms: ["Ketokonazol"],
        },
        {
          id: "ing-keto-oral",
          slug: "ketoconazole-oral",
          base_name_norm: "ketoconazole",
          route_group: "oral",
          route_label_id: "Oral",
          inn_name: "Ketoconazole",
          usan_name: "Ketoconazole",
          rxcui: "6135",
          atc_code: "J02AB02",
          drug_class: "Antijamur Azol Sistemik",
          pregnancy_profile: { source: "TGA Australia", category: "B3" },
          lactation_profile: { source: "lactmed", status: "caution", safety_level: "Waspada" },
          clinical_synced_at: "2026-12-01T00:00:00.000Z",
          needs_review: false,
          matched_term: "Ketoconazole",
          matched_via: "inn_name",
          similarity_score: 1,
          synonyms: ["Ketokonazol"],
        },
        {
          id: "ing-keto-legacy",
          slug: "ketoconazole",
          base_name_norm: "ketoconazole",
          route_group: "unspecified",
          route_label_id: "Umum",
          inn_name: "Ketoconazole",
          usan_name: "Ketoconazole",
          rxcui: null,
          atc_code: null,
          drug_class: null,
          pregnancy_profile: { source: "TGA Australia", category: "B3" },
          lactation_profile: null,
          clinical_synced_at: null,
          needs_review: false,
          matched_term: "Ketoconazole",
          matched_via: "inn_name",
          similarity_score: 1,
          synonyms: ["Ketokonazol"],
        },
      ],
      error: null,
    });

    const result = await searchDrugs(
      { q: "ketoconazole", mode: "generic", limit: 20 },
      { rpc } as unknown as Parameters<typeof searchDrugs>[1],
    );

    expect(result.mode).toBe("generic");
    if (result.mode === "generic") {
      // Legacy unspecified row suppressed when specific routes exist; ordered Oral -> Topikal
      expect(result.items.map((item) => item.slug)).toEqual([
        "ketoconazole-oral",
        "ketoconazole-topical",
      ]);
      expect(result.items.map((item) => item.route_group)).toEqual([
        "oral",
        "topical",
      ]);
      expect(result.items.map((item) => item.route_label_id)).toEqual([
        "Oral",
        "Topikal",
      ]);
      expect(result.items[0]?.drug_class).toBe("Antijamur Azol Sistemik");
      expect(result.items[1]?.drug_class).toBe("Antijamur Azol Topikal");
    }
  });

  it("expands a single legacy unspecified ketoconazole row into oral and topical discovery choices via openFDA route lookup", async () => {
    const rpc = vi.fn().mockImplementation(async (_fn: string, args: { p_query: string }) => {
      if (args.p_query.toLowerCase() === "ketoconazole") {
        return {
          data: [
            {
              id: "ing-keto-legacy",
              slug: "ketoconazole",
              base_name_norm: "ketoconazole",
              route_group: "unspecified",
              route_label_id: "Umum",
              inn_name: "Ketoconazole",
              usan_name: "Ketoconazole",
              rxcui: null,
              atc_code: "J02AB02",
              drug_class: "Antijamur Azol",
              pregnancy_profile: { source: "TGA Australia", category: "B3" },
              lactation_profile: null,
              clinical_synced_at: null,
              needs_review: false,
              matched_term: "Ketoconazole",
              matched_via: "inn_name",
              similarity_score: 1,
              synonyms: ["Ketokonazol"],
            },
          ],
          error: null,
        };
      }
      return { data: [], error: null };
    });

    const discoverRoutes = vi.fn().mockResolvedValue([
      { routeGroup: "oral", routeLabelId: "Oral", labelCount: 30, rawRoutes: ["ORAL"] },
      { routeGroup: "topical", routeLabelId: "Topikal", labelCount: 120, rawRoutes: ["TOPICAL"] },
    ]);

    const result = await searchDrugs(
      { q: "ketokonazol", mode: "generic", limit: 20 },
      { rpc } as unknown as Parameters<typeof searchDrugs>[1],
      { discoverRoutes },
    );

    expect(discoverRoutes).toHaveBeenCalledWith("Ketoconazole");
    expect(result.mode).toBe("generic");
    if (result.mode === "generic") {
      expect(result.items.map((item) => item.slug)).toEqual([
        "ketoconazole-oral",
        "ketoconazole-topical",
      ]);
      expect(result.items.every((item) => item.is_route_discovery_candidate === true)).toBe(true);
      expect(result.items[0]?.pregnancy_profile).toEqual({
        source: "TGA Australia",
        category: "B3",
      });
      expect(result.items[1]?.route_label_id).toBe("Topikal");
    }
  });

  it("offers route-separated choices from openFDA even when the database has 0 rows for the queried drug", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: [], error: null });
    const discoverRoutes = vi.fn().mockResolvedValue([
      { routeGroup: "oral", routeLabelId: "Oral", labelCount: 25, rawRoutes: ["ORAL"] },
      { routeGroup: "topical", routeLabelId: "Topikal", labelCount: 95, rawRoutes: ["TOPICAL"] },
    ]);

    const result = await searchDrugs(
      { q: "ketokonazol", mode: "generic", limit: 20 },
      { rpc } as unknown as Parameters<typeof searchDrugs>[1],
      { discoverRoutes },
    );

    expect(result.mode).toBe("generic");
    if (result.mode === "generic") {
      expect(result.items.map((item) => item.slug)).toEqual([
        "ketoconazole-oral",
        "ketoconazole-topical",
      ]);
      expect(result.items.map((item) => item.inn_name)).toEqual([
        "Ketoconazole",
        "Ketoconazole",
      ]);
      expect(result.items.every((item) => item.is_route_discovery_candidate === true)).toBe(true);
    }
  });

  it("matches brand product dosage_form to route-specific active_ingredients in brand mode with safe fallback", async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: [
        {
          id: "prod-mycoral-krim",
          slug: "mycoral-krim-2-persen",
          source_type: "indeks_obat_2021",
          brand_name: "Mycoral Krim",
          is_generic_branded: false,
          manufacturer: "Kalbe Farma",
          dosage_form: "Krim",
          packaging: "Tube 5 g",
          nie_bpom: null,
          registration_status: "Aktif",
          similarity_score: 0.95,
          ingredients: [
            {
              id: "ing-keto-legacy",
              slug: "ketoconazole",
              base_name_norm: "ketoconazole",
              route_group: "unspecified",
              route_label_id: "Umum",
              inn_name: "Ketoconazole",
              usan_name: "Ketoconazole",
              strength_value: 2,
              strength_unit: "%",
              pregnancy_category: "B3",
              has_clinical_profile: false,
            },
          ],
        },
      ],
      error: null,
    });

    const from = vi.fn().mockReturnValue({
      select: vi.fn().mockReturnValue({
        in: vi.fn().mockResolvedValue({
          data: [
            {
              id: "ing-keto-topical",
              slug: "ketoconazole-topical",
              base_name_norm: "ketoconazole",
              route_group: "topical",
              route_label_id: "Topikal",
              inn_name: "Ketoconazole",
              usan_name: "Ketoconazole",
              pregnancy_profile: {
                source: "TGA Australia",
                category: "B3",
                fda: { format: "pllr", category: null },
              },
              clinical_synced_at: "2026-12-01T00:00:00.000Z",
              indications: "Infeksi jamur kulit topikal.",
            },
          ],
          error: null,
        }),
      }),
    });

    const result = await searchDrugs(
      { q: "Mycoral", mode: "brand", limit: 10 },
      { rpc, from } as unknown as Parameters<typeof searchDrugs>[1],
    );

    expect(result.mode).toBe("brand");
    if (result.mode === "brand") {
      expect(result.items[0]?.ingredients[0]?.slug).toBe("ketoconazole-topical");
      expect(result.items[0]?.ingredients[0]?.route_group).toBe("topical");
      expect(result.items[0]?.ingredients[0]?.route_label_id).toBe("Topikal");
      expect(result.items[0]?.ingredients[0]?.has_clinical_profile).toBe(true);
    }
  });

  it("suppresses legacy salt-form unspecified row (Ruxolitinib phosphate) when route-specific row exists and inherits TGA C to all routes", async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: [
        {
          id: "ing-rux-oral",
          slug: "ruxolitinib-oral",
          base_name_norm: "ruxolitinib",
          route_group: "oral",
          route_label_id: "Oral",
          inn_name: "Ruxolitinib",
          usan_name: "ruxolitinib",
          rxcui: "1193326",
          atc_code: null,
          drug_class: "Kinase Inhibitor",
          pregnancy_profile: {
            source: "openFDA",
            category: null,
            fda: { format: "pllr", category: null },
          },
          lactation_profile: {
            source: "lactmed",
            status: "avoid",
            safety_level: "Hindari",
          },
          clinical_synced_at: "2026-12-17T00:00:00.000Z",
          needs_review: false,
          matched_term: "Ruxolitinib",
          matched_via: "inn_name",
          similarity_score: 1,
          synonyms: ["RUXOLITINIB"],
        },
        {
          id: "ing-rux-phosphate-legacy",
          slug: "ruxolitinib-phosphate",
          base_name_norm: "ruxolitinib phosphate",
          route_group: "unspecified",
          route_label_id: "Umum",
          inn_name: "Ruxolitinib phosphate",
          usan_name: "ruxolitinib phosphate",
          rxcui: "1193325",
          atc_code: "L01EJ01",
          drug_class: "Inhibitor Janus kinase (JAK)",
          pregnancy_profile: {
            source: "TGA Australia",
            category: "C",
            safety_statement: "Risiko perkembangan janin pada studi hewan.",
            fda: { format: "pllr", category: null },
          },
          lactation_profile: {
            source: "lactmed",
            status: "avoid",
            safety_level: "Hindari",
          },
          clinical_synced_at: "2026-12-16T00:00:00.000Z",
          needs_review: false,
          matched_term: "RUXOLITINIB",
          matched_via: "synonym",
          similarity_score: 0.9,
          synonyms: ["RUXOLITINIB"],
        },
      ],
      error: null,
    });

    const discoverRoutes = vi.fn().mockResolvedValue([
      { routeGroup: "oral", routeLabelId: "Oral", labelCount: 10, rawRoutes: ["ORAL"] },
      { routeGroup: "topical", routeLabelId: "Topikal", labelCount: 3, rawRoutes: ["TOPICAL"] },
    ]);

    const result = await searchDrugs(
      { q: "ruxolitinib", mode: "generic", limit: 20 },
      { rpc } as unknown as Parameters<typeof searchDrugs>[1],
      { discoverRoutes },
    );

    expect(result.mode).toBe("generic");
    if (result.mode === "generic") {
      // Hanya 2 kartu bersih (Oral & Topikal) — baris legacy `Ruxolitinib phosphate (Umum)` disembunyikan
      expect(result.items.map((item) => item.slug)).toEqual([
        "ruxolitinib-oral",
        "ruxolitinib-topical",
      ]);
      // Kedua kartu mewarisi kategori TGA C secara konsisten
      expect(result.items[0]?.pregnancy_profile).toMatchObject({
        source: "TGA Australia",
        category: "C",
        fda: { format: "pllr", category: null },
      });
      expect(result.items[1]?.pregnancy_profile).toMatchObject({
        source: "TGA Australia",
        category: "C",
      });
      // Kandidat Topikal tidak boleh ikut mewarisi objek `fda` dari rute lain
      expect(
        (result.items[1]?.pregnancy_profile as Record<string, unknown>)?.fda,
      ).toBeUndefined();
    }
  });
});
