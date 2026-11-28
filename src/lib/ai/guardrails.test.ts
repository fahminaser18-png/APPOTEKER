import { describe, expect, it } from "vitest";
import { validateClinicalNumbers } from "./guardrails";

describe("validateClinicalNumbers", () => {
  it("passes when all clinical doses, units, and intervals match source text exactly", () => {
    const sourceText =
      "Adults: 500 mg every 6 hours as needed. Maximum daily dose is 4000 mg per day. Pediatric: 10-15 mg/kg every 6 hours.";
    const translatedJson = {
      indications: "Meredakan nyeri ringan hingga sedang dan menurunkan demam.",
      adult_dosing:
        "Dewasa: 500 mg setiap 6 jam bila perlu. Dosis maksimal 4000 mg per hari.",
      pediatric_dosing: "Anak: 10-15 mg/kg setiap 6 jam.",
      renal_hepatic_adjustment: "Informasi tidak tersedia pada referensi",
    };

    const result = validateClinicalNumbers(sourceText, translatedJson);

    expect(result.isValid).toBe(true);
    expect(result.needsReview).toBe(false);
    expect(result.unexpectedInTranslation).toEqual([]);
    expect(result.missingCriticalNumbers).toEqual([]);
  });

  it("handles equivalent clinical units and locale number formatting (4 g vs 4000 mg, 0.5 mL vs 0,5 mL, hours vs jam)", () => {
    const sourceText =
      "Do not exceed 4 g per day. Oral suspension: 125 mg/5 mL or 0.5 mL every 4 to 6 hours. Vitamin D 1,000 IU daily.";
    const translatedJson = {
      adult_dosing: "Tidak melebihi 4000 mg per hari. Vitamin D 1.000 IU per hari.",
      pediatric_dosing: "Suspensi oral 125 mg/5 mL atau 0,5 mL setiap 4 hingga 6 jam.",
    };

    const result = validateClinicalNumbers(sourceText, translatedJson);

    expect(result.isValid).toBe(true);
    expect(result.needsReview).toBe(false);
    expect(result.unexpectedInTranslation).toEqual([]);
    expect(result.missingCriticalNumbers).toEqual([]);
  });

  it("flags needsReview when a dose is altered tenfold (500 mg changed to 50 mg)", () => {
    const sourceText =
      "Recommended adult dose is 500 mg every 8 hours for 7 days.";
    const translatedJson = {
      adult_dosing: "Dosis dewasa yang dianjurkan adalah 50 mg setiap 8 jam.",
    };

    const result = validateClinicalNumbers(sourceText, translatedJson);

    expect(result.isValid).toBe(false);
    expect(result.needsReview).toBe(true);
    expect(result.unexpectedInTranslation.some((m) => m.raw.includes("50 mg"))).toBe(true);
    expect(result.missingCriticalNumbers.some((m) => m.raw.includes("500 mg"))).toBe(true);
  });

  it("flags needsReview when unit is changed dangerously (250 mcg changed to 250 mg)", () => {
    const sourceText = "Maintenance dose: 250 mcg once daily.";
    const translatedJson = {
      adult_dosing: "Dosis pemeliharaan: 250 mg sekali sehari.",
    };

    const result = validateClinicalNumbers(sourceText, translatedJson);

    expect(result.isValid).toBe(false);
    expect(result.needsReview).toBe(true);
    expect(result.unexpectedInTranslation.some((m) => m.raw.includes("250 mg"))).toBe(true);
  });

  it("flags needsReview when decimal shifts in liquid volume (0.5 mL changed to 5 mL)", () => {
    const sourceText = "Administer 0.5 mL intramuscularly.";
    const translatedJson = {
      adult_dosing: "Berikan 5 mL secara intramuskular.",
    };

    const result = validateClinicalNumbers(sourceText, translatedJson);

    expect(result.isValid).toBe(false);
    expect(result.needsReview).toBe(true);
    expect(result.unexpectedInTranslation.some((m) => m.raw.includes("5 mL"))).toBe(true);
  });

  it("flags needsReview when a critical maximum dose from source is dropped in translation", () => {
    const sourceText =
      "Adults: 500 mg every 6 hours. Maximum daily dose: 4000 mg to avoid hepatotoxicity. In clinical observations, patients took tablets with water over 12 hours, 24 hours, 48 hours, 72 hours, and 96 hours across 200 mg, 300 mg, and 600 mg test arms.";
    const translatedJson = {
      adult_dosing: "Dewasa: 500 mg setiap 6 jam.",
    };

    const result = validateClinicalNumbers(sourceText, translatedJson);

    expect(result.isValid).toBe(false);
    expect(result.needsReview).toBe(true);
    expect(result.missingCriticalNumbers.some((m) => m.canonicalValue === 4000)).toBe(true);
  });

  it("flags needsReview when translation hallucinates a dose not present in source", () => {
    const sourceText =
      "Indicated for temporary relief of minor aches and pains. Consult physician for dosing.";
    const translatedJson = {
      indications: "Meredakan nyeri ringan sementara.",
      adult_dosing: "500 mg setiap 6 jam.",
    };

    const result = validateClinicalNumbers(sourceText, translatedJson);

    expect(result.isValid).toBe(false);
    expect(result.needsReview).toBe(true);
    expect(result.unexpectedInTranslation.length).toBeGreaterThan(0);
  });

  it("flags needsReview when weight-based pediatric dosing unit (/kg) mismatches", () => {
    const sourceText = "Pediatric dose: 15 mg/kg every 6 hours.";
    const translatedJson = {
      pediatric_dosing: "Dosis anak: 50 mg/kg setiap 6 jam.",
    };

    const result = validateClinicalNumbers(sourceText, translatedJson);

    expect(result.isValid).toBe(false);
    expect(result.needsReview).toBe(true);
    expect(result.unexpectedInTranslation.some((m) => m.unitFamily === "mass_per_kg")).toBe(
      true,
    );
  });

  it("passes cleanly when neither source nor translation contains clinical measurements", () => {
    const sourceText = "Indicated for symptomatic relief of allergic rhinitis.";
    const translatedJson = {
      indications: "Diindikasikan untuk meredakan gejala rinitis alergi.",
      adult_dosing: "Informasi tidak tersedia pada referensi",
    };

    const result = validateClinicalNumbers(sourceText, translatedJson);

    expect(result.isValid).toBe(true);
    expect(result.needsReview).toBe(false);
  });

  it("correctly parses 3-decimal narrow therapeutic index doses like 0.125 mg (Digoxin) without treating them as thousands", () => {
    const sourceText = "Maintenance dose: 0.125 mg to 0.25 mg once daily.";
    const validTranslated = {
      adult_dosing: "Dosis pemeliharaan: 0,125 mg hingga 0,25 mg sekali sehari.",
    };
    const dangerousTranslated = {
      adult_dosing: "Dosis pemeliharaan: 125 mg hingga 0,25 mg sekali sehari.",
    };

    const okResult = validateClinicalNumbers(sourceText, validTranslated);
    expect(okResult.isValid).toBe(true);
    expect(okResult.sourceNumbers.some((n) => n.canonicalValue === 0.125)).toBe(true);

    const badResult = validateClinicalNumbers(sourceText, dangerousTranslated);
    expect(badResult.isValid).toBe(false);
    expect(badResult.needsReview).toBe(true);
  });
});
