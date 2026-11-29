import { describe, expect, it } from "vitest";
import {
  extractIngredientSearchHints,
  formatModerationTimestamp,
  parseOptionalStrengthValue,
} from "@/components/admin/moderation-helpers";

describe("admin moderation-helpers", () => {
  describe("extractIngredientSearchHints", () => {
    it("extracts clean ingredient names from single and combination packaging text", () => {
      expect(
        extractIngredientSearchHints("Paracetamol 500 mg + Kafein 65 mg"),
      ).toEqual(["Paracetamol", "Kafein"]);

      expect(
        extractIngredientSearchHints("Amoxicillin 500mg, Clavulanic Acid 125 mg"),
      ).toEqual(["Amoxicillin", "Clavulanic Acid"]);

      expect(extractIngredientSearchHints("Cetirizine HCl 10 mg")).toEqual([
        "Cetirizine HCl",
      ]);
    });

    it("deduplicates and skips empty strings", () => {
      expect(extractIngredientSearchHints("Paracetamol 500 mg + paracetamol")).toEqual([
        "Paracetamol",
      ]);
      expect(extractIngredientSearchHints("   ")).toEqual([]);
    });
  });

  describe("parseOptionalStrengthValue", () => {
    it("accepts blank as null and parses positive numbers with dot or comma", () => {
      expect(parseOptionalStrengthValue("")).toEqual({ ok: true, value: null });
      expect(parseOptionalStrengthValue("500")).toEqual({ ok: true, value: 500 });
      expect(parseOptionalStrengthValue("2,5")).toEqual({ ok: true, value: 2.5 });
    });

    it("rejects zero, negative, and non-numeric inputs", () => {
      expect(parseOptionalStrengthValue("0").ok).toBe(false);
      expect(parseOptionalStrengthValue("-10").ok).toBe(false);
      expect(parseOptionalStrengthValue("abc").ok).toBe(false);
    });
  });

  describe("formatModerationTimestamp", () => {
    it("formats ISO timestamps cleanly", () => {
      expect(formatModerationTimestamp("2026-05-10T08:30:00.000Z")).toMatch(/2026/);
    });
  });
});
