import { describe, expect, it } from "vitest";
import {
  extractLactationLevel,
  extractPregnancyCategory,
  formatStrength,
  getCatalogSourceMeta,
  getLactationRiskTone,
  getTgaRiskTone,
  isSafeHttpUrl,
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
    it("maps Aman to safe", () => {
      expect(getLactationRiskTone("Aman")).toBe("safe");
      expect(getLactationRiskTone("aman")).toBe("safe");
    });

    it("maps Waspada and Data Terbatas to warning", () => {
      expect(getLactationRiskTone("Waspada")).toBe("warning");
      expect(getLactationRiskTone("Data Terbatas")).toBe("warning");
    });

    it("maps Hindari to danger", () => {
      expect(getLactationRiskTone("Hindari")).toBe("danger");
    });

    it("maps empty values to neutral", () => {
      expect(getLactationRiskTone(null)).toBe("neutral");
      expect(getLactationRiskTone("")).toBe("neutral");
    });
  });

  describe("profile extractors and strength formatting", () => {
    it("extracts TGA category and lactation safety level cleanly", () => {
      expect(extractPregnancyCategory({ category: "b1" })).toBe("B1");
      expect(extractPregnancyCategory({ category: "" })).toBeNull();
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
});
