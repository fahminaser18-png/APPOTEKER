import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  aggregateDosagePresentations,
  getBrandDetailBySlug,
  getGenericDetailBySlug,
  normalizeSourceCitations,
} from "@/lib/services/drug-detail";

describe("drug-detail service", () => {
  describe("aggregateDosagePresentations", () => {
    it("groups dosage forms, deduplicates strengths, and sorts numerically without manufacturer data", () => {
      const result = aggregateDosagePresentations([
        { dosage_form: "Tablet", strength_value: 500, strength_unit: "mg" },
        { dosage_form: "tablet", strength_value: 500, strength_unit: "MG" },
        { dosage_form: "Tablet", strength_value: 650, strength_unit: "mg" },
        { dosage_form: "Tablet", strength_value: 250, strength_unit: "mg" },
        { dosage_form: "Sirup", strength_value: 250, strength_unit: "mg/5 mL" },
        { dosage_form: "Sirup", strength_value: 120, strength_unit: "mg/5 mL" },
        { dosage_form: null, strength_value: 1000, strength_unit: "mg" },
      ]);

      expect(result).toEqual([
        {
          dosageForm: "Tablet",
          strengths: ["250 mg", "500 mg", "650 mg"],
          productCount: 4,
        },
        {
          dosageForm: "Sirup",
          strengths: ["120 mg/5 mL", "250 mg/5 mL"],
          productCount: 2,
        },
        {
          dosageForm: "Sediaan Umum",
          strengths: ["1000 mg"],
          productCount: 1,
        },
      ]);
    });

    it("handles dosage forms with null strength values gracefully", () => {
      const result = aggregateDosagePresentations([
        { dosage_form: "Krim", strength_value: null, strength_unit: null },
        { dosage_form: "Krim", strength_value: 2, strength_unit: "%" },
      ]);

      expect(result).toEqual([
        {
          dosageForm: "Krim",
          strengths: ["2 %"],
          productCount: 2,
        },
      ]);
    });

    it("returns empty list for empty rows", () => {
      expect(aggregateDosagePresentations([])).toEqual([]);
    });
  });

  describe("normalizeSourceCitations", () => {
    it("filters invalid entries and trims valid citations", () => {
      const normalized = normalizeSourceCitations([
        null,
        { source: "  openFDA ", url: " https://api.fda.gov ", note: " SPL " },
        { source: "" },
        { url: "https://example.com" },
      ]);

      expect(normalized).toEqual([
        { source: "openFDA", url: "https://api.fda.gov", note: "SPL" },
      ]);
    });
  });

  describe("getBrandDetailBySlug", () => {
    it("returns normalized brand detail with sorted ingredients", async () => {
      const maybeSingle = vi.fn().mockResolvedValue({
        data: {
          id: "prod-1",
          slug: "panadol-extra",
          source_key: "indeks_obat_2021:panadol-extra:abc",
          source_type: "indeks_obat_2021",
          brand_name: "Panadol Extra",
          manufacturer: "Sterling Products Indonesia",
          dosage_form: "Kaplet",
          packaging: "Strip 10 kaplet",
          nie_bpom: "DBL9424502004A1",
          is_generic_branded: false,
          registration_status: "Aktif",
          product_ingredients: [
            {
              strength_value: "500",
              strength_unit: "mg",
              active_ingredients: {
                id: "ing-2",
                slug: "paracetamol",
                inn_name: "Paracetamol",
                usan_name: "Acetaminophen",
                rxcui: "161",
                atc_code: "N02BE01",
                drug_class: "Analgesik non-opioid",
                indications: "Meredakan nyeri ringan hingga sedang dan demam.",
                adult_dosing: "500 mg tiap 4-6 jam.",
                pediatric_dosing: "10-15 mg/kgBB tiap 4-6 jam.",
                renal_hepatic_adjustment: "Hati-hati pada gangguan hati berat.",
                adverse_effects: { common: ["Mual"], serious: ["Hepatotoksisitas"], summary: "Umumnya ditoleransi baik." },
                pregnancy_profile: { source: "TGA Australia", category: "A", safety_statement: "Aman." },
                lactation_profile: { source: "NCBI LactMed", safety_level: "Aman", summary: "Aman digunakan." },
                raw_openfda_interactions: null,
                source_citations: [{ source: "openFDA", url: "https://dailymed.nlm.nih.gov" }],
                needs_review: false,
                clinical_synced_at: "2026-01-01T00:00:00.000Z",
              },
            },
            {
              strength_value: 65,
              strength_unit: "mg",
              active_ingredients: {
                id: "ing-1",
                slug: "caffeine",
                inn_name: "Caffeine",
                usan_name: "Caffeine",
                rxcui: "1886",
                atc_code: null,
                drug_class: "Stimulan SSP",
                indications: null,
                adult_dosing: null,
                pediatric_dosing: null,
                renal_hepatic_adjustment: null,
                adverse_effects: null,
                pregnancy_profile: { source: "TGA Australia", category: "A" },
                lactation_profile: null,
                raw_openfda_interactions: null,
                source_citations: [],
                needs_review: false,
                clinical_synced_at: null,
              },
            },
          ],
        },
        error: null,
      });

      const supabase = {
        from: vi.fn().mockReturnValue({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({ maybeSingle }),
          }),
        }),
      } as unknown as SupabaseClient;

      const detail = await getBrandDetailBySlug("panadol-extra", supabase);

      expect(detail).not.toBeNull();
      expect(detail?.product.brand_name).toBe("Panadol Extra");
      expect(detail?.ingredients).toHaveLength(2);
      expect(detail?.ingredients[0].ingredient.inn_name).toBe("Caffeine");
      expect(detail?.ingredients[0].strength_value).toBe(65);
      expect(detail?.ingredients[1].ingredient.inn_name).toBe("Paracetamol");
      expect(detail?.ingredients[1].strength_value).toBe(500);
    });

    it("returns null when slug is blank or not found", async () => {
      const maybeSingle = vi.fn().mockResolvedValue({ data: null, error: null });
      const supabase = {
        from: vi.fn().mockReturnValue({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({ maybeSingle }),
          }),
        }),
      } as unknown as SupabaseClient;

      expect(await getBrandDetailBySlug("   ", supabase)).toBeNull();
      expect(await getBrandDetailBySlug("tidak-ada", supabase)).toBeNull();
    });
  });

  describe("getGenericDetailBySlug", () => {
    it("returns monograph with synonyms and aggregated presentations without manufacturer info", async () => {
      const fromMock = vi.fn().mockImplementation((table: string) => {
        if (table === "active_ingredients") {
          return {
            select: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                maybeSingle: vi.fn().mockResolvedValue({
                  data: {
                    id: "ing-paracetamol",
                    slug: "paracetamol",
                    inn_name: "Paracetamol",
                    usan_name: "Acetaminophen",
                    rxcui: "161",
                    atc_code: "N02BE01",
                    drug_class: "Analgesik & Antipiretik",
                    indications: "Demam dan nyeri.",
                    adult_dosing: "500-1000 mg tiap 4-6 jam.",
                    pediatric_dosing: "10-15 mg/kgBB tiap 4-6 jam.",
                    renal_hepatic_adjustment: "Kurangi dosis pada gangguan hati.",
                    adverse_effects: null,
                    pregnancy_profile: { source: "TGA Australia", category: "A" },
                    lactation_profile: { safety_level: "Aman", summary: "Aman." },
                    raw_openfda_interactions: null,
                    source_citations: [{ source: "TGA Australia" }],
                    needs_review: false,
                    clinical_synced_at: "2026-01-10T00:00:00.000Z",
                    ingredient_synonyms: [
                      { synonym_term: "Parasetamol" },
                      { synonym_term: "PCT" },
                      { synonym_term: "Paracetamol" },
                    ],
                  },
                  error: null,
                }),
              }),
            }),
          };
        }

        return {
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockResolvedValue({
              data: [
                {
                  strength_value: 500,
                  strength_unit: "mg",
                  drug_products: { dosage_form: "Tablet" },
                },
                {
                  strength_value: 120,
                  strength_unit: "mg/5 mL",
                  drug_products: { dosage_form: "Sirup" },
                },
              ],
              error: null,
            }),
          }),
        };
      });

      const supabase = { from: fromMock } as unknown as SupabaseClient;
      const detail = await getGenericDetailBySlug("paracetamol", supabase);

      expect(detail).not.toBeNull();
      expect(detail?.ingredient.inn_name).toBe("Paracetamol");
      expect(detail?.synonyms).toEqual(["Parasetamol", "PCT"]);
      expect(detail?.presentations).toEqual([
        { dosageForm: "Sirup", strengths: ["120 mg/5 mL"], productCount: 1 },
        { dosageForm: "Tablet", strengths: ["500 mg"], productCount: 1 },
      ]);
      // Ensure manufacturer was never requested
      const presentationSelectArg = fromMock.mock.results[1].value.select.mock.calls[0][0] as string;
      expect(presentationSelectArg).not.toContain("manufacturer");
      expect(presentationSelectArg).not.toContain("brand_name");
    });

    it("resolves sibling routes for quick switching and falls back cleanly for legacy non-route slugs", async () => {
      const fromMock = vi.fn().mockImplementation((table: string) => {
        if (table === "active_ingredients") {
          return {
            select: vi.fn().mockImplementation((cols: string) => {
              // Sibling query selects route_group without ingredient_synonyms
              if (!cols.includes("ingredient_synonyms")) {
                return {
                  eq: vi.fn().mockResolvedValue({
                    data: [
                      {
                        id: "ing-keto-oral",
                        slug: "ketoconazole-oral",
                        route_group: "oral",
                        route_label_id: "Oral",
                        clinical_synced_at: "2026-12-01T00:00:00.000Z",
                        indications: "Infeksi jamur sistemik.",
                      },
                      {
                        id: "ing-keto-topical",
                        slug: "ketoconazole-topical",
                        route_group: "topical",
                        route_label_id: "Topikal",
                        clinical_synced_at: "2026-12-01T00:00:00.000Z",
                        indications: "Infeksi jamur kulit topikal.",
                      },
                    ],
                    error: null,
                  }),
                };
              }

              return {
                eq: vi.fn().mockImplementation((col: string, val: string) => {
                  if (col === "slug" && val === "ketoconazole-topical") {
                    return {
                      maybeSingle: vi.fn().mockResolvedValue({
                        data: {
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
                          indications: "Terapi topikal tinea dan dermatitis seboroik.",
                          adult_dosing: "Oleskan krim 2% sekali sehari.",
                          pediatric_dosing: "Informasi tidak tersedia pada referensi",
                          renal_hepatic_adjustment: "Informasi tidak tersedia pada referensi",
                          adverse_effects: null,
                          pregnancy_profile: { source: "TGA Australia", category: "B3" },
                          lactation_profile: { source: "lactmed", status: "safe", safety_level: "Aman" },
                          raw_openfda_interactions: null,
                          source_citations: [],
                          needs_review: false,
                          clinical_synced_at: "2026-12-01T00:00:00.000Z",
                          ingredient_synonyms: [{ synonym_term: "Ketokonazol" }],
                        },
                        error: null,
                      }),
                    };
                  }
                  // Legacy slug lookup returns null -> fallback by base_name_norm
                  if (col === "slug" && val === "ketoconazole") {
                    return {
                      maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
                    };
                  }
                  if (col === "base_name_norm" && val === "ketoconazole") {
                    return {
                      limit: vi.fn().mockResolvedValue({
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
                            indications: "Terapi topikal.",
                            adult_dosing: "Oleskan krim 2%.",
                            pediatric_dosing: null,
                            renal_hepatic_adjustment: null,
                            adverse_effects: null,
                            pregnancy_profile: null,
                            lactation_profile: null,
                            raw_openfda_interactions: null,
                            source_citations: [],
                            needs_review: false,
                            clinical_synced_at: "2026-12-01T00:00:00.000Z",
                            ingredient_synonyms: [],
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
                            indications: "Infeksi jamur sistemik.",
                            adult_dosing: "200 mg sekali sehari.",
                            pediatric_dosing: null,
                            renal_hepatic_adjustment: null,
                            adverse_effects: null,
                            pregnancy_profile: null,
                            lactation_profile: null,
                            raw_openfda_interactions: null,
                            source_citations: [],
                            needs_review: false,
                            clinical_synced_at: "2026-12-01T00:00:00.000Z",
                            ingredient_synonyms: [],
                          },
                        ],
                        error: null,
                      }),
                    };
                  }
                  return {
                    maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
                  };
                }),
              };
            }),
          };
        }

        // product_ingredients presentations
        return {
          select: vi.fn().mockReturnValue({
            in: vi.fn().mockResolvedValue({
              data: [
                { strength_value: 2, strength_unit: "%", drug_products: { dosage_form: "Krim" } },
                { strength_value: 200, strength_unit: "mg", drug_products: { dosage_form: "Tablet" } },
              ],
              error: null,
            }),
            eq: vi.fn().mockResolvedValue({ data: [], error: null }),
          }),
        };
      });

      const supabase = { from: fromMock } as unknown as SupabaseClient;

      const topicalDetail = await getGenericDetailBySlug("ketoconazole-topical", supabase);
      expect(topicalDetail).not.toBeNull();
      expect(topicalDetail?.ingredient.route_group).toBe("topical");
      expect(topicalDetail?.ingredient.route_label_id).toBe("Topikal");
      expect(topicalDetail?.siblingRoutes).toEqual([
        {
          routeGroup: "oral",
          routeLabelId: "Oral",
          slug: "ketoconazole-oral",
          isCachedInDb: true,
          hasClinicalProfile: true,
        },
      ]);
      // Topical page filters out Tablet presentation and keeps Krim
      expect(topicalDetail?.presentations).toEqual([
        { dosageForm: "Krim", strengths: ["2 %"], productCount: 1 },
      ]);

      // Legacy slug "ketoconazole" does NOT 404 — resolves to highest-priority existing route (oral)
      const legacyResolved = await getGenericDetailBySlug("ketoconazole", supabase);
      expect(legacyResolved).not.toBeNull();
      expect(legacyResolved?.ingredient.slug).toBe("ketoconazole-oral");
    });

    it("selects and normalizes dosing_profile, section_citations, and monograph_schema_version on generic and brand detail", async () => {
      const selectCalls: string[] = [];
      const fromMock = vi.fn().mockImplementation((table: string) => {
        if (table === "active_ingredients") {
          return {
            select: vi.fn().mockImplementation((cols: string) => {
              selectCalls.push(cols);
              if (!cols.includes("ingredient_synonyms")) {
                return {
                  eq: vi.fn().mockResolvedValue({ data: [], error: null }),
                };
              }
              return {
                eq: vi.fn().mockReturnValue({
                  maybeSingle: vi.fn().mockResolvedValue({
                    data: {
                      id: "ing-paracetamol-v2",
                      slug: "paracetamol-oral",
                      base_name_norm: "paracetamol",
                      route_group: "oral",
                      route_label_id: "Oral",
                      inn_name: "Paracetamol",
                      usan_name: "Acetaminophen",
                      rxcui: "161",
                      atc_code: "N02BE01",
                      drug_class: "Analgesik & Antipiretik",
                      indications: "Demam dan nyeri.",
                      adult_dosing: "500–1000 mg tiap 4–6 jam.",
                      pediatric_dosing: "10–15 mg/kg tiap 4–6 jam.",
                      renal_hepatic_adjustment: "Batasi 2000 mg/hari pada gangguan hati.",
                      adverse_effects: null,
                      pregnancy_profile: { source: "TGA Australia", category: "A" },
                      lactation_profile: { source: "lactmed", status: "safe", safety_level: "Aman" },
                      raw_openfda_interactions: null,
                      source_citations: [{ source: "Drugs.com Dosage", url: "https://www.drugs.com/dosage/acetaminophen.html" }],
                      dosing_profile: {
                        sourceTier: "drugs_com",
                        completeness: "complete",
                        adultRegimens: [
                          {
                            indication: "Demam & Nyeri",
                            route: "Oral",
                            dose: "500–1000 mg",
                            interval: "tiap 4–6 jam",
                            maxDose: "4000 mg/hari",
                            notes: null,
                          },
                        ],
                        pediatricRegimens: [],
                        renalHepaticSummary: "Batasi 2000 mg/hari pada gangguan hati.",
                        isCuratedVerified: false,
                        verifiedBy: null,
                        verifiedAt: null,
                        rejectedOpenFdaCombo: true,
                      },
                      section_citations: {
                        adult_dosing: [
                          {
                            source: "Drugs.com Dosage",
                            sectionLabel: "Usual Adult & Pediatric Dose",
                            url: "https://www.drugs.com/dosage/acetaminophen.html",
                            tier: "drugs_com",
                          },
                          {
                            source: "Invalid JS URL",
                            sectionLabel: "Bad",
                            url: "javascript:alert(1)",
                            tier: "drugs_com",
                          },
                        ],
                        pregnancy_tga: [
                          {
                            source: "TGA Australia",
                            sectionLabel: "Kategori A",
                            url: "https://www.tga.gov.au/products/medicines/find-information-about-medicine/prescribing-medicines-pregnancy-database",
                            tier: "tga",
                          },
                        ],
                      },
                      monograph_schema_version: 2,
                      needs_review: false,
                      clinical_synced_at: "2026-12-20T00:00:00.000Z",
                      ingredient_synonyms: [{ synonym_term: "Parasetamol" }],
                    },
                    error: null,
                  }),
                }),
              };
            }),
          };
        }

        return {
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockResolvedValue({ data: [], error: null }),
          }),
        };
      });

      const supabase = { from: fromMock } as unknown as SupabaseClient;
      const detail = await getGenericDetailBySlug("paracetamol-oral", supabase);

      expect(detail).not.toBeNull();
      expect(selectCalls[0]).toContain("dosing_profile");
      expect(selectCalls[0]).toContain("section_citations");
      expect(selectCalls[0]).toContain("monograph_schema_version");

      expect(detail?.ingredient.monograph_schema_version).toBe(2);
      expect(detail?.ingredient.dosing_profile).toMatchObject({
        sourceTier: "drugs_com",
        completeness: "complete",
        rejectedOpenFdaCombo: true,
        adultRegimens: [
          expect.objectContaining({
            indication: "Demam & Nyeri",
            dose: "500–1000 mg",
          }),
        ],
      });
      // Unsafe javascript: URL stripped by normalizeSectionCitationsMap
      expect(detail?.ingredient.section_citations?.adult_dosing).toEqual([
        {
          source: "Drugs.com Dosage",
          sectionLabel: "Usual Adult & Pediatric Dose",
          url: "https://www.drugs.com/dosage/acetaminophen.html",
          tier: "drugs_com",
        },
      ]);
      expect(detail?.ingredient.section_citations?.pregnancy_tga?.[0]?.tier).toBe("tga");

      // Also verify getBrandDetailBySlug selects and normalizes v2 fields (and defaults missing schema version to 1)
      const brandSelectCalls: string[] = [];
      const brandSupabase = {
        from: vi.fn().mockReturnValue({
          select: vi.fn().mockImplementation((cols: string) => {
            brandSelectCalls.push(cols);
            return {
              eq: vi.fn().mockReturnValue({
                maybeSingle: vi.fn().mockResolvedValue({
                  data: {
                    id: "prod-sanmol",
                    slug: "sanmol-500-mg",
                    source_key: "indeks_obat_2021:sanmol:123",
                    source_type: "indeks_obat_2021",
                    brand_name: "Sanmol",
                    manufacturer: "Sanbe Farma",
                    dosage_form: "Tablet",
                    packaging: "Strip 4 tablet",
                    nie_bpom: "DBL7622235610A1",
                    is_generic_branded: false,
                    registration_status: "Aktif",
                    product_ingredients: [
                      {
                        strength_value: 500,
                        strength_unit: "mg",
                        active_ingredients: {
                          id: "ing-pct-brand",
                          slug: "paracetamol-oral",
                          route_group: "oral",
                          route_label_id: "Oral",
                          inn_name: "Paracetamol",
                          usan_name: "Acetaminophen",
                          rxcui: "161",
                          atc_code: "N02BE01",
                          drug_class: "Analgesik",
                          indications: "Nyeri dan demam.",
                          adult_dosing: "500 mg tiap 4-6 jam.",
                          pediatric_dosing: null,
                          renal_hepatic_adjustment: null,
                          adverse_effects: null,
                          pregnancy_profile: null,
                          lactation_profile: null,
                          raw_openfda_interactions: null,
                          source_citations: [],
                          dosing_profile: {
                            sourceTier: "curated_local",
                            completeness: "complete",
                            adultRegimens: [],
                            pediatricRegimens: [],
                            isCuratedVerified: true,
                          },
                          section_citations: {
                            adult_dosing: [
                              {
                                source: "Fornas Kemenkes RI",
                                sectionLabel: "Dosis Terverifikasi Apoteker",
                                url: "https://e-fornas.kemkes.go.id/paracetamol",
                                tier: "curated_local",
                              },
                            ],
                          },
                          monograph_schema_version: 2,
                          needs_review: false,
                          clinical_synced_at: "2026-12-20T00:00:00.000Z",
                        },
                      },
                    ],
                  },
                  error: null,
                }),
              }),
            };
          }),
        }),
      } as unknown as SupabaseClient;

      const brandDetail = await getBrandDetailBySlug("sanmol-500-mg", brandSupabase);
      expect(brandSelectCalls[0]).toContain("dosing_profile");
      expect(brandSelectCalls[0]).toContain("section_citations");
      expect(brandSelectCalls[0]).toContain("monograph_schema_version");
      expect(brandDetail?.ingredients[0]?.ingredient.monograph_schema_version).toBe(2);
      expect(brandDetail?.ingredients[0]?.ingredient.dosing_profile?.isCuratedVerified).toBe(true);
      expect(
        brandDetail?.ingredients[0]?.ingredient.section_citations?.adult_dosing?.[0]?.tier,
      ).toBe("curated_local");

      // Legacy row with null/omitted monograph_schema_version, dosing_profile, and section_citations defaults cleanly
      const legacySupabase = {
        from: vi.fn().mockReturnValue({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              maybeSingle: vi.fn().mockResolvedValue({
                data: {
                  id: "prod-legacy",
                  slug: "legacy-brand",
                  source_key: "indeks_obat_2021:legacy:1",
                  source_type: "indeks_obat_2021",
                  brand_name: "LegacyBrand",
                  manufacturer: "PT Contoh",
                  dosage_form: "Tablet",
                  packaging: null,
                  nie_bpom: null,
                  is_generic_branded: false,
                  registration_status: "Aktif",
                  product_ingredients: [
                    {
                      strength_value: 100,
                      strength_unit: "mg",
                      active_ingredients: {
                        id: "ing-legacy-null",
                        slug: "legacy-drug",
                        inn_name: "LegacyDrug",
                        usan_name: null,
                        rxcui: null,
                        atc_code: null,
                        drug_class: null,
                        indications: null,
                        adult_dosing: null,
                        pediatric_dosing: null,
                        renal_hepatic_adjustment: null,
                        adverse_effects: null,
                        pregnancy_profile: null,
                        lactation_profile: null,
                        raw_openfda_interactions: null,
                        source_citations: [],
                        dosing_profile: null,
                        section_citations: null,
                        monograph_schema_version: null,
                        needs_review: false,
                        clinical_synced_at: "2026-01-01T00:00:00.000Z",
                      },
                    },
                  ],
                },
                error: null,
              }),
            }),
          }),
        }),
      } as unknown as SupabaseClient;

      const legacyBrandDetail = await getBrandDetailBySlug("legacy-brand", legacySupabase);
      expect(legacyBrandDetail?.ingredients[0]?.ingredient.monograph_schema_version).toBe(1);
      expect(legacyBrandDetail?.ingredients[0]?.ingredient.dosing_profile).toBeNull();
      expect(legacyBrandDetail?.ingredients[0]?.ingredient.section_citations).toEqual({});
    });
  });
});
