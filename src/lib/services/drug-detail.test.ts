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
  });
});
