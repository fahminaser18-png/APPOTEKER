import { describe, expect, it, vi } from "vitest";
import { parseDrugSearchParams, searchDrugs } from "./drug-search";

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

  it("defaults mode to brand and limit to 20", () => {
    const parsed = parseDrugSearchParams(new URLSearchParams("q=Sanmol"));
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data).toEqual({
        q: "Sanmol",
        mode: "brand",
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
