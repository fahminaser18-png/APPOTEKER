import { describe, expect, it, vi } from "vitest";
import {
  buildDailyMedSectionUrl,
  extractHtmlTableToClinicalText,
  isUsableSingleIngredientDosingLabel,
} from "@/lib/services/dosing-grounding";
import {
  fetchOpenFdaLabelByGeneric,
  type OpenFdaLabelData,
} from "@/lib/services/drug-lazy-cache";

function makeBaseOpenFdaLabel(
  overrides: Partial<OpenFdaLabelData> = {},
): OpenFdaLabelData {
  return {
    setId: "set-123",
    citationUrl: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=set-123",
    productType: "HUMAN PRESCRIPTION DRUG",
    routes: ["ORAL"],
    brandNames: ["TestDrug"],
    genericNames: ["TRIPROLIDINE HYDROCHLORIDE"],
    substanceNames: ["TRIPROLIDINE HYDROCHLORIDE"],
    manufacturer: "Test Pharma",
    dosageForm: "ORAL",
    pharmClass: "Histamine-1 Receptor Antagonist",
    rxcui: "10862",
    indicationsAndUsage: "Allergic rhinitis.",
    dosageAndAdministration: "Adults: 2.5 mg every 4 to 6 hours; max 10 mg/day.",
    dosageAndAdministrationTable: "",
    pediatricUse: "",
    geriatricUse: "",
    specificPopulations: "",
    adverseReactions: "Drowsiness.",
    pregnancy: "",
    nursingMothers: "",
    drugInteractions: "",
    ...overrides,
  };
}

describe("dosing-grounding openFDA table parsing & OTC combo purity guard", () => {
  it("converts openFDA dosage_and_administration_table HTML rows without dropping doses or CrCl cutoffs", () => {
    const html = [
      "<table><thead><tr><th>CrCl (mL/min)</th><th>Adult Dose</th><th>Interval</th></tr></thead>" +
        "<tbody><tr><td>&gt; 30</td><td>500 mg</td><td>Every 12 hours</td></tr>" +
        "<tr><td>10 - 30</td><td>250 mg</td><td>Every 12 hours</td></tr>" +
        "<tr><td>&lt; 10</td><td>250 mg</td><td>Every 24 hours</td></tr></tbody></table>",
    ];

    const text = extractHtmlTableToClinicalText(html, 4000);
    expect(text).toContain("CrCl (mL/min) | Adult Dose | Interval");
    expect(text).toContain("> 30 | 500 mg | Every 12 hours");
    expect(text).toContain("10 - 30 | 250 mg | Every 12 hours");
    expect(text).toContain("< 10 | 250 mg | Every 24 hours");
  });

  it("rejects OTC multi-ingredient Cold & Flu caplet labels for single-ingredient Triprolidine", () => {
    const triprolidineOtcCombo = makeBaseOpenFdaLabel({
      productType: "HUMAN OTC DRUG",
      brandNames: ["Day & Night Severe Cold & Flu"],
      genericNames: [
        "ACETAMINOPHEN, DEXTROMETHORPHAN HYDROBROMIDE, PHENYLEPHRINE HYDROCHLORIDE, TRIPROLIDINE HYDROCHLORIDE",
      ],
      substanceNames: [
        "ACETAMINOPHEN",
        "DEXTROMETHORPHAN HYDROBROMIDE",
        "PHENYLEPHRINE HYDROCHLORIDE",
        "TRIPROLIDINE HYDROCHLORIDE",
      ],
      dosageAndAdministration:
        "Adults and children 12 years and over: take 2 caplets every 4 hours. Do not exceed 8 caplets in 24 hours for Night Severe Cold & Flu or 12 caplets in 24 hours for Day Cold & Flu.",
    });

    const check = isUsableSingleIngredientDosingLabel(
      triprolidineOtcCombo,
      true,
      "Triprolidine",
    );
    expect(check.usable).toBe(false);
    expect(check.reason).toBe("multi_ingredient_otc_combination");
  });

  it("accepts clean single-ingredient Rx labels", () => {
    const clean = makeBaseOpenFdaLabel({
      genericNames: ["AMOXICILLIN"],
      substanceNames: ["AMOXICILLIN"],
      dosageAndAdministration:
        "Adults: 500 mg every 8 hours or 875 mg every 12 hours. Severe renal impairment (GFR 10 to 30 mL/min): 500 mg or 250 mg every 12 hours.",
    });

    const check = isUsableSingleIngredientDosingLabel(clean, true, "Amoxicillin");
    expect(check.usable).toBe(true);
    expect(check.reason).toBeNull();
  });

  it("rejects OTC unit-only dosing without strength for single-ingredient queries and allows multi-ingredient queries", () => {
    const otcUnitOnly = makeBaseOpenFdaLabel({
      productType: "HUMAN OTC DRUG",
      brandNames: ["Allergy Relief"],
      genericNames: ["TRIPROLIDINE HYDROCHLORIDE"],
      substanceNames: ["TRIPROLIDINE HYDROCHLORIDE"],
      dosageAndAdministration: "Adults: take 1 caplet every 6 hours. Do not take more than 4 caplets.",
    });

    const rejected = isUsableSingleIngredientDosingLabel(otcUnitOnly, true, "Triprolidine");
    expect(rejected).toEqual({
      usable: false,
      reason: "otc_unit_only_without_strength",
    });

    const allowedForComboQuery = isUsableSingleIngredientDosingLabel(otcUnitOnly, false);
    expect(allowedForComboQuery).toEqual({ usable: true, reason: null });
  });

  it("builds DailyMed URL from setId and falls back cleanly when setId is null or blank", () => {
    expect(buildDailyMedSectionUrl("abc 123", "https://api.fda.gov/fallback")).toBe(
      "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=abc%20123",
    );
    expect(buildDailyMedSectionUrl(null, "https://api.fda.gov/fallback")).toBe(
      "https://api.fda.gov/fallback",
    );
    expect(buildDailyMedSectionUrl("   ", "https://api.fda.gov/fallback")).toBe(
      "https://api.fda.gov/fallback",
    );
  });

  it("maps dosage_and_administration_table, geriatric_use, and up to 9000 chars of dosage_and_administration", async () => {
    const longDosage = `${"A".repeat(4500)} Adult maintenance: 500 mg every 12 hours.`;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          results: [
            {
              set_id: "amox-set-1",
              openfda: {
                product_type: ["HUMAN PRESCRIPTION DRUG"],
                generic_name: ["AMOXICILLIN"],
                substance_name: ["AMOXICILLIN"],
                route: ["ORAL"],
              },
              dosage_and_administration: [longDosage],
              dosage_and_administration_table: [
                "<table><tr><th>GFR</th><th>Dose</th></tr><tr><td>&lt; 10 mL/min</td><td>250 mg q24h</td></tr></table>",
              ],
              geriatric_use: ["Elderly patients are more likely to have decreased renal function."],
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    try {
      const label = await fetchOpenFdaLabelByGeneric("Amoxicillin");
      expect(label).not.toBeNull();
      expect(label?.dosageAndAdministration.length).toBeGreaterThan(4000);
      expect(label?.dosageAndAdministration).toContain("Adult maintenance: 500 mg every 12 hours.");
      expect(label?.dosageAndAdministrationTable).toBe(
        "GFR | Dose\n< 10 mL/min | 250 mg q24h",
      );
      expect(label?.geriatricUse).toBe(
        "Elderly patients are more likely to have decreased renal function.",
      );
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
