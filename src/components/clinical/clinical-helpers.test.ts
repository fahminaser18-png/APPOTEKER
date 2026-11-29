import { describe, expect, it } from "vitest";
import {
  extractLactationLevel,
  extractPregnancyCategory,
  formatClinicalSyncDate,
  formatStrength,
  getCatalogSourceMeta,
  getFdaPregnancyBadgeDisplay,
  getFdaPregnancyRiskTone,
  getLactationBadgeDisplay,
  getLactationRiskTone,
  getTgaRiskTone,
  isSafeHttpUrl,
  normalizeLactationStatus,
  normalizeOfficialFdaCategory,
  parseAdverseEffectsProfile,
  parseFdaPregnancyDetails,
  parseLactationProfileDetails,
  parsePregnancyProfileDetails,
  pickStrictestFdaPregnancy,
  pickStrictestLactationLevel,
  pickStrictestTgaCategory,
  tokenizeClinicalNumericText,
} from "@/components/clinical/clinical-helpers";

describe("clinical-helpers", () => {
  describe("getTgaRiskTone", () => {
    it("maps A and B1-B3 categories to safe", () => {
      expect(getTgaRiskTone("A")).toBe("safe");
      expect(getTgaRiskTone("B1")).toBe("safe");
      expect(getTgaRiskTone("b2")).toBe("safe");
      expect(getTgaRiskTone(" B3 ")).toBe("safe");
    });

    it("maps C category to warning", () => {
      expect(getTgaRiskTone("C")).toBe("warning");
      expect(getTgaRiskTone("c")).toBe("warning");
    });

    it("maps D and X categories to danger", () => {
      expect(getTgaRiskTone("D")).toBe("danger");
      expect(getTgaRiskTone("X")).toBe("danger");
    });

    it("maps empty or unknown categories to neutral", () => {
      expect(getTgaRiskTone(null)).toBe("neutral");
      expect(getTgaRiskTone(undefined)).toBe("neutral");
      expect(getTgaRiskTone("")).toBe("neutral");
      expect(getTgaRiskTone("Unknown")).toBe("neutral");
    });
  });

  describe("getLactationRiskTone", () => {
    it("maps Aman/safe to safe", () => {
      expect(getLactationRiskTone("Aman")).toBe("safe");
      expect(getLactationRiskTone("aman")).toBe("safe");
      expect(getLactationRiskTone("safe")).toBe("safe");
    });

    it("maps Waspada, caution, and Data Terbatas to warning", () => {
      expect(getLactationRiskTone("Waspada")).toBe("warning");
      expect(getLactationRiskTone("caution")).toBe("warning");
      expect(getLactationRiskTone("Data Terbatas")).toBe("warning");
    });

    it("maps Hindari/avoid to danger", () => {
      expect(getLactationRiskTone("Hindari")).toBe("danger");
      expect(getLactationRiskTone("avoid")).toBe("danger");
    });

    it("maps Lihat Ringkasan FDA / info to info", () => {
      expect(getLactationRiskTone("Lihat Ringkasan FDA")).toBe("info");
      expect(getLactationRiskTone("info")).toBe("info");
    });

    it("maps unavailable, Data tidak tersedia, and empty values to neutral", () => {
      expect(getLactationRiskTone("unavailable")).toBe("neutral");
      expect(getLactationRiskTone("Data tidak tersedia")).toBe("neutral");
      expect(getLactationRiskTone(null)).toBe("neutral");
      expect(getLactationRiskTone("")).toBe("neutral");
    });

    it("returns normalized status and badge display labels", () => {
      expect(normalizeLactationStatus("Lihat Ringkasan FDA")).toBe("info");
      expect(normalizeLactationStatus("Data tidak tersedia")).toBe("unavailable");
      expect(getLactationBadgeDisplay("info")).toEqual({
        status: "info",
        tone: "info",
        valueText: "Lihat Ringkasan FDA",
      });
      expect(getLactationBadgeDisplay(null)).toEqual({
        status: "unavailable",
        tone: "neutral",
        valueText: "Data tidak tersedia",
      });
    });
  });

  describe("profile extractors and strength formatting", () => {
    it("extracts TGA category and lactation safety level cleanly", () => {
      expect(extractPregnancyCategory({ source: "TGA Australia", category: "b1" })).toBe("B1");
      expect(extractPregnancyCategory({ category: "b1" })).toBe("B1");
      expect(extractPregnancyCategory({ source: "openFDA", category: "B2" })).toBeNull();
      expect(extractPregnancyCategory({ source: "Gemini", category: "B2" })).toBeNull();
      expect(extractPregnancyCategory({ category: "" })).toBeNull();
      expect(extractPregnancyCategory({ category: null })).toBeNull();
      expect(extractPregnancyCategory(null)).toBeNull();

      expect(extractLactationLevel({ safety_level: "Aman" })).toBe("Aman");
      expect(extractLactationLevel({ safety_level: "  " })).toBeNull();
      expect(extractLactationLevel(undefined)).toBeNull();
    });

    it("formats numeric strengths with clean precision", () => {
      expect(formatStrength(500, "mg")).toBe("500 mg");
      expect(formatStrength(0.5, "mL")).toBe("0.5 mL");
      expect(formatStrength(125, "mg/5 mL")).toBe("125 mg/5 mL");
      expect(formatStrength(null, "mg")).toBe("mg");
      expect(formatStrength(null, null)).toBeNull();
    });
  });

  describe("getCatalogSourceMeta", () => {
    it("returns exact DESIGN.md non-link labels for each source_type", () => {
      expect(getCatalogSourceMeta("indeks_obat_2021")).toEqual({
        prefix: "Indeks Obat",
        year: "2021",
        fullLabel: "Indeks Obat (2021)",
      });
      expect(getCatalogSourceMeta("openfda_global")).toEqual({
        prefix: "openFDA Global",
        year: null,
        fullLabel: "openFDA Global",
      });
      expect(getCatalogSourceMeta("admin_verified")).toEqual({
        prefix: "Terverifikasi Admin",
        year: null,
        fullLabel: "Terverifikasi Admin",
      });
    });
  });

  describe("isSafeHttpUrl", () => {
    it("permits only http and https protocols", () => {
      expect(isSafeHttpUrl("https://api.fda.gov/drug/label.json")).toBe(true);
      expect(isSafeHttpUrl("http://example.com")).toBe(true);
      expect(isSafeHttpUrl("javascript:alert(1)")).toBe(false);
      expect(isSafeHttpUrl("data:text/html,hi")).toBe(false);
      expect(isSafeHttpUrl("not-a-url")).toBe(false);
      expect(isSafeHttpUrl(null)).toBe(false);
    });
  });

  describe("strictest safety pickers for combination drugs", () => {
    it("picks strictest TGA pregnancy category", () => {
      expect(pickStrictestTgaCategory(["A", "B2", "C"])).toBe("C");
      expect(pickStrictestTgaCategory(["B1", "D", "A"])).toBe("D");
      expect(pickStrictestTgaCategory(["A", "X"])).toBe("X");
      expect(pickStrictestTgaCategory([null, undefined, ""])).toBeNull();
    });

    it("picks strictest lactation safety level across LactMed and openFDA fallback statuses", () => {
      expect(pickStrictestLactationLevel(["Aman", "Lihat Ringkasan FDA"])).toBe(
        "Lihat Ringkasan FDA",
      );
      expect(pickStrictestLactationLevel(["Lihat Ringkasan FDA", "Waspada"])).toBe(
        "Waspada",
      );
      expect(pickStrictestLactationLevel(["Aman", "Waspada"])).toBe("Waspada");
      expect(pickStrictestLactationLevel(["Aman", "Data Terbatas"])).toBe("Data Terbatas");
      expect(pickStrictestLactationLevel(["Waspada", "Hindari"])).toBe("Hindari");
      expect(pickStrictestLactationLevel(["Data tidak tersedia", "Aman"])).toBe("Aman");
      expect(pickStrictestLactationLevel(["Data tidak tersedia", null, undefined])).toBeNull();
    });
  });

  describe("clinical profile parsers", () => {
    it("parses adverse effects, pregnancy, and lactation profiles safely", () => {
      expect(
        parseAdverseEffectsProfile({
          common: ["Mual", "  ", 42],
          serious: ["Anafilaksis"],
          summary: "Umumnya ringan.",
        }),
      ).toEqual({
        common: ["Mual"],
        serious: ["Anafilaksis"],
        summary: "Umumnya ringan.",
      });

      expect(
        parsePregnancyProfileDetails({
          source: "TGA Australia",
          category: "b3",
          safety_statement: "Data terbatas pada manusia.",
          openfda_summary: "Ringkasan openFDA.",
          entries: [{ tga_name: "Drug (oral)", category: "b3", safety_statement: "Oral" }],
        }),
      ).toEqual({
        source: "TGA Australia",
        category: "B3",
        safetyStatement: "Data terbatas pada manusia.",
        openFdaSummary: "Ringkasan openFDA.",
        entries: [{ tgaName: "Drug (oral)", category: "B3", safetyStatement: "Oral" }],
        fda: {
          format: "pllr",
          category: null,
          riskSummaryId: "Ringkasan openFDA.",
          rawText: null,
          sourceUrl: null,
          isSynced: true,
        },
      });

      expect(
        parseLactationProfileDetails({
          source: "NCBI LactMed",
          safety_level: "Waspada",
          summary: "Pantau sedasi bayi.",
          infant_monitoring: "Pantau kantuk berlebih.",
          accession_id: "NBK501922",
          url: "https://www.ncbi.nlm.nih.gov/books/NBK501922/",
        }),
      ).toEqual({
        source: "NCBI LactMed",
        sourceType: "lactmed",
        status: "caution",
        safetyLevel: "Waspada",
        summary: "Pantau sedasi bayi.",
        infantMonitoring: "Pantau kantuk berlebih.",
        openFdaField: null,
        rawText: null,
        accessionId: "NBK501922",
        lactMedUrl: "https://www.ncbi.nlm.nih.gov/books/NBK501922/",
        openFdaUrl: null,
        url: "https://www.ncbi.nlm.nih.gov/books/NBK501922/",
      });

      expect(
        parseLactationProfileDetails({
          source: "openfda",
          status: "info",
          safety_level: "Lihat Ringkasan FDA",
          summary: "Obat diekskresikan dalam jumlah kecil ke ASI.",
          infant_monitoring: null,
          openfda_field: "lactation",
          raw_text: "8.2 Lactation: Present in human milk.",
          openfda_url: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=1",
          accession_id: "NBK585000",
          lactmed_url: "https://www.ncbi.nlm.nih.gov/books/NBK585000/",
          url: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=1",
        }),
      ).toEqual({
        source: "openfda",
        sourceType: "openfda",
        status: "info",
        safetyLevel: "Lihat Ringkasan FDA",
        summary: "Obat diekskresikan dalam jumlah kecil ke ASI.",
        infantMonitoring: null,
        openFdaField: "lactation",
        rawText: "8.2 Lactation: Present in human milk.",
        accessionId: "NBK585000",
        lactMedUrl: "https://www.ncbi.nlm.nih.gov/books/NBK585000/",
        openFdaUrl: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=1",
        url: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=1",
      });

      expect(
        parseLactationProfileDetails({
          source: "unavailable",
          status: "unavailable",
          safety_level: "Data tidak tersedia",
          summary: null,
        }),
      ).toEqual({
        source: "unavailable",
        sourceType: "unavailable",
        status: "unavailable",
        safetyLevel: null,
        summary: null,
        infantMonitoring: null,
        openFdaField: null,
        rawText: null,
        accessionId: null,
        lactMedUrl: null,
        openFdaUrl: null,
        url: null,
      });
    });
  });

  describe("tokenizeClinicalNumericText", () => {
    it("wraps dosing figures and clinical units in numeric segments without matching non-unit words", () => {
      const segments = tokenizeClinicalNumericText(
        "Dosis anak 10–15 mg/kgBB tiap 6 jam (maks 4 g/hari). Hindari bila CrCl < 30 mL/menit atau ada 2 gejala berat.",
      );
      const numericTokens = segments.filter((s) => s.isNumeric).map((s) => s.text);

      expect(numericTokens).toEqual([
        "10–15 mg/kgBB",
        "6 jam",
        "4 g/hari",
        "< 30 mL/menit",
      ]);
      expect(segments.map((s) => s.text).join("")).toBe(
        "Dosis anak 10–15 mg/kgBB tiap 6 jam (maks 4 g/hari). Hindari bila CrCl < 30 mL/menit atau ada 2 gejala berat.",
      );
    });
  });

  describe("formatClinicalSyncDate", () => {
    it("formats valid ISO dates and returns null for invalid inputs", () => {
      expect(formatClinicalSyncDate("2026-03-15T00:00:00.000Z")).toMatch(/2026/);
      expect(formatClinicalSyncDate("invalid-date")).toBeNull();
      expect(formatClinicalSyncDate(null)).toBeNull();
    });
  });

  describe("US FDA pregnancy helpers and combination aggregation", () => {
    it("validates official US FDA letters strictly (A/B/C/D/X only, rejects B1/B2/PLLR)", () => {
      expect(normalizeOfficialFdaCategory("a")).toBe("A");
      expect(normalizeOfficialFdaCategory(" B ")).toBe("B");
      expect(normalizeOfficialFdaCategory("C")).toBe("C");
      expect(normalizeOfficialFdaCategory("D")).toBe("D");
      expect(normalizeOfficialFdaCategory("x")).toBe("X");
      expect(normalizeOfficialFdaCategory("B2")).toBeNull();
      expect(normalizeOfficialFdaCategory("PLLR")).toBeNull();
      expect(normalizeOfficialFdaCategory("")).toBeNull();
      expect(normalizeOfficialFdaCategory(null)).toBeNull();
    });

    it("maps US FDA categories and PLLR to required semantic colors and labels", () => {
      expect(getFdaPregnancyRiskTone({ format: "legacy_letter", category: "A" })).toBe("safe");
      expect(getFdaPregnancyRiskTone({ format: "legacy_letter", category: "B" })).toBe("safe");
      expect(getFdaPregnancyRiskTone({ format: "legacy_letter", category: "C" })).toBe("warning");
      expect(getFdaPregnancyRiskTone({ format: "legacy_letter", category: "D" })).toBe("danger");
      expect(getFdaPregnancyRiskTone({ format: "legacy_letter", category: "X" })).toBe("danger");
      expect(getFdaPregnancyRiskTone({ format: "pllr", category: null })).toBe("info");
      expect(getFdaPregnancyRiskTone({ format: "unavailable", category: null })).toBe("neutral");
      expect(getFdaPregnancyRiskTone(null)).toBe("neutral");

      expect(getFdaPregnancyBadgeDisplay({ format: "pllr", category: null })).toEqual({
        valueText: "PLLR",
        isMonoCode: true,
        tone: "info",
        status: "pllr",
      });
      expect(getFdaPregnancyBadgeDisplay({ format: "unavailable", category: null })).toEqual({
        valueText: "Data tidak tersedia",
        isMonoCode: false,
        tone: "neutral",
        status: "unavailable",
      });
    });

    it("parses nested fda field cleanly and never invents a letter for invalid data", () => {
      expect(
        parseFdaPregnancyDetails({
          source: "TGA Australia",
          category: "A",
          fda: {
            format: "legacy_letter",
            category: "C",
            risk_summary_id: "Ringkasan FDA.",
            raw_text: "Pregnancy Category C.",
            source_url: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=1",
          },
        }),
      ).toEqual({
        format: "legacy_letter",
        category: "C",
        riskSummaryId: "Ringkasan FDA.",
        rawText: "Pregnancy Category C.",
        sourceUrl: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=1",
        isSynced: true,
      });

      expect(parseFdaPregnancyDetails(null)).toEqual({
        format: "unavailable",
        category: null,
        riskSummaryId: null,
        rawText: null,
        sourceUrl: null,
        isSynced: false,
      });
    });

    it("aggregates strictest US FDA pregnancy risk for combination products (X > D > C > PLLR > B > A > unavailable)", () => {
      expect(
        pickStrictestFdaPregnancy([
          { format: "legacy_letter", category: "A", isSynced: true },
          { format: "legacy_letter", category: "B", isSynced: true },
        ]),
      ).toEqual({ format: "legacy_letter", category: "B", isSynced: true });

      expect(
        pickStrictestFdaPregnancy([
          { format: "legacy_letter", category: "B", isSynced: true },
          { format: "pllr", category: null, isSynced: true },
        ]),
      ).toEqual({ format: "pllr", category: null, isSynced: true });

      expect(
        pickStrictestFdaPregnancy([
          { format: "pllr", category: null, isSynced: true },
          { format: "legacy_letter", category: "C", isSynced: true },
        ]),
      ).toEqual({ format: "legacy_letter", category: "C", isSynced: true });

      expect(
        pickStrictestFdaPregnancy([
          { format: "legacy_letter", category: "C", isSynced: true },
          { format: "legacy_letter", category: "X", isSynced: true },
        ]),
      ).toEqual({ format: "legacy_letter", category: "X", isSynced: true });

      expect(
        pickStrictestFdaPregnancy([
          { format: "unavailable", category: null, isSynced: false },
          null,
        ]),
      ).toEqual({ format: "unavailable", category: null, isSynced: false });
    });
  });
});
