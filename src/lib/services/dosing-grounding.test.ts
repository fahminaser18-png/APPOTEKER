import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import {
  buildDailyMedSectionUrl,
  extractHtmlTableToClinicalText,
  extractTargetedDosageChunks,
  fetchTavilyDrugsComDosage,
  fetchTavilySmpcDosage,
  isSpecificDrugsComDosageUrl,
  isSpecificSmpcUrl,
  isUsableSingleIngredientDosingLabel,
  loadCuratedLocalDosing,
  resolveMultiPassDosingEvidence,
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

function createMockSupabaseCuratedClient(options: {
  rows: Record<string, unknown>[] | null;
  error?: { message: string } | null;
}) {
  const eqCalls: Array<[string, unknown]> = [];
  const notCalls: Array<[string, string, unknown]> = [];

  const queryBuilder = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn((column: string, value: unknown) => {
      eqCalls.push([column, value]);
      return queryBuilder;
    }),
    not: vi.fn((column: string, operator: string, value: unknown) => {
      notCalls.push([column, operator, value]);
      return queryBuilder;
    }),
    then: (
      onFulfilled: (value: {
        data: Record<string, unknown>[] | null;
        error: { message: string } | null;
      }) => unknown,
    ) =>
      Promise.resolve({
        data: options.rows,
        error: options.error ?? null,
      }).then(onFulfilled),
  };

  const client = {
    from: vi.fn(() => queryBuilder),
  } as unknown as SupabaseClient;

  return { client, queryBuilder, eqCalls, notCalls };
}

describe("URL gates, targeted chunk extraction, Pass 0/2A/2B, and 4-pass orchestration", () => {
  it("accepts only drug-matched drugs.com /dosage/ or /pro/ URLs and rejects /international/, /mtm/, and unrelated drugs", () => {
    expect(
      isSpecificDrugsComDosageUrl(
        "https://www.drugs.com/dosage/triprolidine.html",
        ["Triprolidine"],
      ),
    ).toBe(true);
    expect(
      isSpecificDrugsComDosageUrl(
        "https://www.drugs.com/pro/triprolidine.html",
        ["Triprolidine"],
      ),
    ).toBe(true);
    expect(
      isSpecificDrugsComDosageUrl(
        "https://www.drugs.com/pro/amoxicillin.html",
        ["Amoxicillin"],
      ),
    ).toBe(true);
    expect(
      isSpecificDrugsComDosageUrl(
        "https://www.drugs.com/dosage/acetaminophen.html",
        ["Paracetamol"],
      ),
    ).toBe(true);
    expect(
      isSpecificDrugsComDosageUrl(
        "https://www.drugs.com/international/triprolidine.html",
        ["Triprolidine"],
      ),
    ).toBe(false);
    expect(
      isSpecificDrugsComDosageUrl(
        "https://www.drugs.com/mtm/triprolidine.html",
        ["Triprolidine"],
      ),
    ).toBe(false);
    expect(
      isSpecificDrugsComDosageUrl(
        "https://www.drugs.com/cdi/triprolidine.html",
        ["Triprolidine"],
      ),
    ).toBe(false);
    expect(
      isSpecificDrugsComDosageUrl(
        "https://www.drugs.com/dosage/ibuprofen.html",
        ["Triprolidine"],
      ),
    ).toBe(false);
    expect(
      isSpecificDrugsComDosageUrl(
        "https://www.drugs.com/dosage/acetaminophen-and-triprolidine.html",
        ["Triprolidine"],
      ),
    ).toBe(false);
    expect(
      isSpecificDrugsComDosageUrl(
        "https://notdrugs.com/dosage/triprolidine.html",
        ["Triprolidine"],
      ),
    ).toBe(false);
  });

  it("accepts specific SmPC URLs from medicines.org.uk, ema.europa.eu, and products.mhra.gov.uk and rejects forbidden/unrelated domains", () => {
    expect(
      isSpecificSmpcUrl(
        "https://www.medicines.org.uk/emc/product/5432/smpc",
        ["Domperidone"],
        "Domperidone 10 mg Tablets - Summary of Product Characteristics (SmPC)",
      ),
    ).toBe(true);
    expect(
      isSpecificSmpcUrl(
        "https://www.ema.europa.eu/en/documents/product-information/x-epar-product-information_en.pdf",
        ["Domperidone"],
        "Domperidone EPAR Product Information Section 4.2 Posology",
      ),
    ).toBe(true);
    expect(
      isSpecificSmpcUrl(
        "https://products.mhra.gov.uk/substance/?substance=AMBROXOL",
        ["Ambroxol"],
      ),
    ).toBe(true);
    expect(
      isSpecificSmpcUrl(
        "https://www.medicines.org.uk/emc/product/5432/pil",
        ["Domperidone"],
        "Domperidone Patient Information Leaflet",
      ),
    ).toBe(false);
    expect(
      isSpecificSmpcUrl(
        "https://pionas.pom.go.id/monografi/domperidon",
        ["Domperidone"],
        "Domperidon",
      ),
    ).toBe(false);
    expect(
      isSpecificSmpcUrl(
        "https://bnf.nice.org.uk/drugs/domperidone/",
        ["Domperidone"],
        "Domperidone BNF",
      ),
    ).toBe(false);
    expect(
      isSpecificSmpcUrl(
        "https://www.medicines.org.uk/emc/product/9999/smpc",
        ["Domperidone"],
        "Ibuprofen 400 mg Tablets - SmPC",
      ),
    ).toBe(false);
  });

  it("extracts Usual Adult, Pediatric, Renal, Liver, 4.2 Posology, Max Dose, and CrCl cutoffs ahead of 30,000-char boilerplate", () => {
    const filler = "Navigation menu privacy policy cookie banner ".repeat(350);
    const body = `${filler}\n## Usual Adult Dose for Allergic Rhinitis\n2.5 mg orally every 4 to 6 hours. Maximum dose: 10 mg/day.\n## Usual Pediatric Dose for Allergic Rhinitis\n6 to 11 years: 1.25 mg every 4 to 6 hours.\n## Renal Dose Adjustments\nCrCl < 30 mL/min: reduce dose by 50%.\n## Liver Dose Adjustments\nUse with caution in severe hepatic impairment.\n`;
    const extracted = extractTargetedDosageChunks(body, 1200);
    expect(extracted.length).toBeLessThanOrEqual(1200);
    expect(extracted).toContain("2.5 mg orally every 4 to 6 hours");
    expect(extracted).toContain("Maximum dose: 10 mg/day");
    expect(extracted).toContain("1.25 mg every 4 to 6 hours");
    expect(extracted).toContain("CrCl < 30 mL/min");

    const hugeSmpc = `${"Header menu ".repeat(2600)}\n## 4.2 Posology and method of administration\nAdults and adolescents >= 12 years and >= 35 kg: 10 mg up to three times daily. Maximum dose: 30 mg/day.\n## Renal impairment\nCrCl < 30 mL/min: dosing frequency should be reduced to once or twice daily.\n${"Footer links ".repeat(600)}`;
    expect(hugeSmpc.length).toBeGreaterThan(30_000);
    const smpcExtracted = extractTargetedDosageChunks(hugeSmpc, 2000);
    expect(smpcExtracted.length).toBeLessThanOrEqual(2000);
    expect(smpcExtracted).toContain("Maximum dose: 30 mg/day");
    expect(smpcExtracted).toContain("CrCl < 30 mL/min");

    const nestedMarkdown = `${"Site header ".repeat(300)}\n## Usual Adult Dose\n### Allergic Rhinitis\n2.5 mg orally every 4 to 6 hours. Maximum dose: 10 mg/day.\n### Urticaria\n2.5 mg orally every 6 hours.\n## Usual Pediatric Dose\n### Allergic Rhinitis\n6 to 11 years: 1.25 mg every 4 to 6 hours.\n`;
    const nestedExtracted = extractTargetedDosageChunks(nestedMarkdown, 1200);
    expect(nestedExtracted).toContain("2.5 mg orally every 4 to 6 hours");
    expect(nestedExtracted).toContain("2.5 mg orally every 6 hours");
    expect(nestedExtracted).toContain("1.25 mg every 4 to 6 hours");
  });

  it("loads curated local dosing deterministically from verified essential_dosing_rules rows (Pass 0)", async () => {
    const { client, eqCalls, notCalls } = createMockSupabaseCuratedClient({
      rows: [
        {
          id: "rule-adult",
          ingredient_id: "ing-trip",
          population: "adult",
          route_group: "oral",
          dosing_text_id:
            "Rinitis alergi: 2.5 mg oral tiap 4–6 jam. Dosis maksimal 10 mg/hari.",
          regimens: [
            {
              indication: "Rinitis alergi",
              route: "Oral",
              dose: "2.5 mg",
              interval: "tiap 4–6 jam",
              maxDose: "10 mg/hari",
              notes: "Dapat menyebabkan kantuk.",
            },
            { invalid: "entry" },
          ],
          renal_hepatic_note: "Hati-hati pada gangguan hati berat.",
          reference_source: "Kurasi Klinis Apoteker (BPOM & MIMS)",
          reference_url: "https://www.drugs.com/dosage/triprolidine.html",
          verified_by: "apt. Rina, M.Farm.Klin",
          verified_at: "2026-12-20T08:00:00Z",
        },
        {
          id: "rule-ped",
          ingredient_id: "ing-trip",
          population: "pediatric",
          route_group: "oral",
          dosing_text_id: null,
          regimens: [
            {
              indication: "Rinitis alergi (6–11 tahun)",
              route: "Oral",
              dose: "1.25 mg",
              interval: "tiap 4–6 jam",
              maxDose: "5 mg/hari",
              notes: null,
            },
          ],
          renal_hepatic_note: null,
          reference_source: "Kurasi Klinis Apoteker",
          reference_url: "javascript:alert(1)",
          verified_by: "apt. Rina, M.Farm.Klin",
          verified_at: "2026-12-21T08:00:00Z",
        },
      ],
    });

    const result = await loadCuratedLocalDosing(client, {
      ingredientId: "ing-trip",
      routeGroup: "oral",
    });

    expect(eqCalls).toContainEqual(["ingredient_id", "ing-trip"]);
    expect(eqCalls).toContainEqual(["route_group", "oral"]);
    expect(notCalls).toContainEqual(["verified_at", "is", null]);

    expect(result).not.toBeNull();
    expect(result?.profile.sourceTier).toBe("curated_local");
    expect(result?.profile.isCuratedVerified).toBe(true);
    expect(result?.profile.completeness).toBe("complete");
    expect(result?.profile.verifiedBy).toBe("apt. Rina, M.Farm.Klin");
    expect(result?.profile.adultRegimens).toHaveLength(1);
    expect(result?.profile.pediatricRegimens).toHaveLength(1);
    expect(result?.adultDosingText).toContain("2.5 mg oral tiap 4–6 jam");
    expect(result?.pediatricDosingText).toContain("1.25 mg");
    expect(result?.pediatricDosingText).toContain("5 mg/hari");
    expect(result?.renalHepaticText).toContain("Hati-hati pada gangguan hati berat.");
    expect(result?.citations).toHaveLength(1);
    expect(result?.citations[0]?.url).toBe("https://www.drugs.com/dosage/triprolidine.html");
    expect(result?.evidenceSources).toHaveLength(1);
    expect(result?.evidenceSources[0]?.id).toBe("E0");
  });

  it("skips Pass 0 curated_local completely and proceeds straight to Pass 1/2A/2B (zero curated override)", async () => {
    const loadCuratedSpy = vi.fn().mockResolvedValue({
      profile: {
        sourceTier: "curated_local" as const,
        completeness: "complete" as const,
        adultRegimens: [],
        pediatricRegimens: [],
        renalHepaticSummary: null,
        isCuratedVerified: true,
        verifiedBy: "apt. Budi",
        verifiedAt: "2026-12-20T00:00:00Z",
        rejectedOpenFdaCombo: false,
      },
      adultDosingText: "Override lokal tidak boleh dipakai.",
      pediatricDosingText: null,
      renalHepaticText: null,
      citations: [],
      evidenceSources: [],
      sourceText: "Override lokal tidak boleh dipakai.",
    });
    const fetchDrugsComSpy = vi.fn().mockResolvedValue({
      tier: "drugs_com" as const,
      source: "Drugs.com Dosage",
      sectionLabel: "Usual Adult Dose",
      url: "https://www.drugs.com/dosage/triprolidine.html",
      text: "Usual Adult Dose: 2.5 mg orally every 4 to 6 hours; max 10 mg/day.",
      completeness: "complete" as const,
      quoteSnippet: "2.5 mg orally every 4 to 6 hours.",
    });
    const fetchSmpcSpy = vi.fn();

    const res = await resolveMultiPassDosingEvidence(
      {
        ingredientId: "ing-trip",
        innName: "Triprolidine",
        usanName: "Triprolidine",
        routeGroup: "oral",
        isSingleIngredientQuery: true,
        openFda: null,
      },
      {
        loadCurated: loadCuratedSpy,
        fetchDrugsComDosage: fetchDrugsComSpy,
        fetchSmpcDosage: fetchSmpcSpy,
      },
    );

    expect(loadCuratedSpy).not.toHaveBeenCalled();
    expect(res.sourceTier).toBe("drugs_com");
    expect(res.curatedDosing).toBeNull();
    expect(res.dosingEvidence?.url).toBe(
      "https://www.drugs.com/dosage/triprolidine.html",
    );
    expect(fetchDrugsComSpy).toHaveBeenCalledTimes(1);
    expect(fetchSmpcSpy).not.toHaveBeenCalled();
  });

  it("falls back from rejected openFDA OTC combo to Pass 2A drugs.com/dosage/ and then Pass 2B SmPC", async () => {
    const rejectedCombo = makeBaseOpenFdaLabel({
      productType: "HUMAN OTC DRUG",
      substanceNames: ["ACETAMINOPHEN", "TRIPROLIDINE HYDROCHLORIDE"],
      dosageAndAdministration: "Take 2 caplets every 4 hours for Day Cold & Flu.",
    });

    const fetchSmpcSpy = vi.fn().mockResolvedValue(null);
    const res2A = await resolveMultiPassDosingEvidence(
      {
        ingredientId: "ing-trip",
        innName: "Triprolidine",
        usanName: "Triprolidine",
        routeGroup: "oral",
        isSingleIngredientQuery: true,
        openFda: rejectedCombo,
      },
      {
        loadCurated: async () => null,
        fetchDrugsComDosage: async () => ({
          tier: "drugs_com",
          source: "Drugs.com Dosage",
          sectionLabel: "Usual Adult & Pediatric Dose",
          url: "https://www.drugs.com/dosage/triprolidine.html",
          text: "Usual Adult Dose: 2.5 mg orally every 4 to 6 hours; max 10 mg/day.",
          completeness: "complete",
          quoteSnippet: "Usual Adult Dose: 2.5 mg orally every 4 to 6 hours; max 10 mg/day.",
        }),
        fetchSmpcDosage: fetchSmpcSpy,
      },
    );

    expect(res2A.sourceTier).toBe("drugs_com");
    expect(res2A.rejectedOpenFdaCombo).toBe(true);
    expect(res2A.rejectedOpenFdaReason).toBe("multi_ingredient_otc_combination");
    expect(res2A.openFdaUsableForDosing).toBe(false);
    expect(res2A.dosingEvidence?.url).toBe(
      "https://www.drugs.com/dosage/triprolidine.html",
    );
    expect(res2A.evidenceSources.some((e) => e.id === "E2")).toBe(true);
    expect(fetchSmpcSpy).not.toHaveBeenCalled();

    const res2B = await resolveMultiPassDosingEvidence(
      {
        ingredientId: "ing-domp",
        innName: "Domperidone",
        usanName: null,
        routeGroup: "oral",
        isSingleIngredientQuery: true,
        openFda: null,
      },
      {
        loadCurated: async () => null,
        fetchDrugsComDosage: async () => null,
        fetchSmpcDosage: async () => ({
          tier: "smpc_uk_ema",
          source: "SmPC UK/EMA",
          sectionLabel: "Section 4.2 Posology",
          url: "https://www.medicines.org.uk/emc/product/5432/smpc",
          text: "4.2 Posology: Adults and adolescents (>=12 years and >=35 kg): 10 mg up to three times daily with a maximum dose of 30 mg per day.",
          completeness: "complete",
          quoteSnippet: "Adults and adolescents: 10 mg up to three times daily; max 30 mg/day.",
        }),
      },
    );

    expect(res2B.sourceTier).toBe("smpc_uk_ema");
    expect(res2B.dosingEvidence?.url).toBe(
      "https://www.medicines.org.uk/emc/product/5432/smpc",
    );
    expect(res2B.evidenceSources.some((e) => e.id === "E3")).toBe(true);
  });

  it("enriches Pass 1 openFDA with Pass 2A supplementary evidence when openFDA lacks pediatric or renal detail", async () => {
    const adultOnlyOpenFda = makeBaseOpenFdaLabel({
      genericNames: ["CETIRIZINE HYDROCHLORIDE"],
      substanceNames: ["CETIRIZINE HYDROCHLORIDE"],
      dosageAndAdministration: "Adults: 10 mg once daily.",
      pediatricUse: "",
      specificPopulations: "",
    });

    const res = await resolveMultiPassDosingEvidence(
      {
        ingredientId: "ing-cet",
        innName: "Cetirizine",
        usanName: "Cetirizine",
        routeGroup: "oral",
        isSingleIngredientQuery: true,
        openFda: adultOnlyOpenFda,
      },
      {
        loadCurated: async () => null,
        fetchDrugsComDosage: async () => ({
          tier: "drugs_com",
          source: "Drugs.com Dosage",
          sectionLabel: "Usual Adult & Pediatric Dose",
          url: "https://www.drugs.com/dosage/cetirizine.html",
          text: "Usual Pediatric Dose: 6 years or older: 5 to 10 mg once daily. Renal Dose Adjustments: CrCl 11-31 mL/min: 5 mg once daily.",
          completeness: "complete",
          quoteSnippet: "Usual Pediatric Dose: 6 years or older: 5 to 10 mg once daily.",
        }),
        fetchSmpcDosage: async () => null,
      },
    );

    expect(res.sourceTier).toBe("openfda_dailymed");
    expect(res.openFdaUsableForDosing).toBe(true);
    expect(res.supplementaryDosingEvidence?.url).toBe(
      "https://www.drugs.com/dosage/cetirizine.html",
    );
    expect(res.dosingSourceText).toContain("CrCl 11-31 mL/min");
    expect(res.evidenceSources.map((s) => s.id)).toEqual(["E1_DOS", "E2"]);
  });

  it("marks completeness as partial when Tavily returns only a short snippet without raw_content", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          results: [
            {
              title: "Triprolidine Dosage Guide - Drugs.com",
              url: "https://www.drugs.com/dosage/triprolidine.html",
              content: "Usual Adult Dose for Allergic Rhinitis: 2.5 mg every 4 to 6 hours.",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const evidence = await fetchTavilyDrugsComDosage(["Triprolidine"], "oral", {
      env: { TAVILY_API_KEY: "tvly-test-key" },
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(evidence).not.toBeNull();
    expect(evidence?.tier).toBe("drugs_com");
    expect(evidence?.completeness).toBe("partial");
    expect(evidence?.url).toBe("https://www.drugs.com/dosage/triprolidine.html");

    const smpcFetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          results: [
            {
              title: "Domperidone 10 mg Tablets - SmPC",
              url: "https://www.medicines.org.uk/emc/product/5432/smpc",
              content: "4.2 Posology: Adults 10 mg up to three times daily.",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const smpcEvidence = await fetchTavilySmpcDosage(["Domperidone"], "oral", {
      env: { TAVILY_API_KEY: "tvly-test-key" },
      fetchImpl: smpcFetchMock as unknown as typeof fetch,
    });

    expect(smpcEvidence).not.toBeNull();
    expect(smpcEvidence?.tier).toBe("smpc_uk_ema");
    expect(smpcEvidence?.completeness).toBe("partial");
  });

  it("degrades gracefully without throwing when TAVILY_API_KEY is missing or Tavily returns HTTP 429", async () => {
    const fetchMock = vi.fn();

    const missingKeyDrugs = await fetchTavilyDrugsComDosage(["Triprolidine"], "oral", {
      env: {},
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const missingKeySmpc = await fetchTavilySmpcDosage(["Domperidone"], "oral", {
      env: {},
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(missingKeyDrugs).toBeNull();
    expect(missingKeySmpc).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();

    const rateLimitedFetch = vi
      .fn()
      .mockResolvedValue(new Response("Too Many Requests", { status: 429 }));

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const rateLimitedDrugs = await fetchTavilyDrugsComDosage(["Triprolidine"], "oral", {
        env: { TAVILY_API_KEY: "tvly-test-key" },
        fetchImpl: rateLimitedFetch as unknown as typeof fetch,
      });
      const rateLimitedSmpc = await fetchTavilySmpcDosage(["Domperidone"], "oral", {
        env: { TAVILY_API_KEY: "tvly-test-key" },
        fetchImpl: rateLimitedFetch as unknown as typeof fetch,
      });

      expect(rateLimitedDrugs).toBeNull();
      expect(rateLimitedSmpc).toBeNull();
      expect(warnSpy).toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("sends advanced markdown Tavily requests, skips rejected URLs, and marks rich raw_content as complete", async () => {
    const drugsFetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          results: [
            {
              title: "Triprolidine International Brands",
              url: "https://www.drugs.com/international/triprolidine.html",
              content: "International brand list...",
              raw_content: "Triprolidine is available in Indonesia...",
            },
            {
              title: "Triprolidine Dosage Guide - Drugs.com",
              url: "https://www.drugs.com/dosage/triprolidine.html",
              content: "Usual Adult Dose: 2.5 mg every 4 to 6 hours.",
              raw_content:
                "## Usual Adult Dose for Allergic Rhinitis\n2.5 mg orally every 4 to 6 hours. Maximum dose: 10 mg/day.\n## Usual Pediatric Dose for Allergic Rhinitis\n6 to 11 years: 1.25 mg orally every 4 to 6 hours. Maximum dose: 5 mg/day.",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const drugsRes = await fetchTavilyDrugsComDosage(["Triprolidine"], "oral", {
      env: { TAVILY_API_KEY: "tvly-test-key" },
      fetchImpl: drugsFetchMock as unknown as typeof fetch,
    });

    expect(drugsRes).not.toBeNull();
    expect(drugsRes?.url).toBe("https://www.drugs.com/dosage/triprolidine.html");
    expect(drugsRes?.completeness).toBe("complete");
    expect(drugsRes?.text).toContain("Maximum dose: 10 mg/day");

    const [, drugsInit] = drugsFetchMock.mock.calls[0] as [string, RequestInit];
    const drugsBody = JSON.parse(String(drugsInit.body)) as Record<string, unknown>;
    expect(drugsBody.search_depth).toBe("advanced");
    expect(drugsBody.include_raw_content).toBe("markdown");
    expect(drugsBody.max_results).toBe(4);
    expect(drugsBody.include_domains).toEqual(["drugs.com"]);

    const smpcFetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          results: [
            {
              title: "Domperidone - BNF",
              url: "https://bnf.nice.org.uk/drugs/domperidone/",
              content: "Should be blocked",
              raw_content: "Should be blocked",
            },
            {
              title: "Domperidone 10 mg Tablets - SmPC",
              url: "https://www.medicines.org.uk/emc/product/5432/smpc",
              content: "4.2 Posology: 10 mg up to three times daily.",
              raw_content:
                "## 4.2 Posology and method of administration\nAdults and adolescents (12 years of age and older and weighing 35 kg or more): 10 mg up to three times daily with a maximum dose of 30 mg per day.\n## Renal impairment\nDosing frequency should be reduced.",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const smpcRes = await fetchTavilySmpcDosage(["Domperidone"], "oral", {
      env: { TAVILY_API_KEY: "tvly-test-key" },
      fetchImpl: smpcFetchMock as unknown as typeof fetch,
    });

    expect(smpcRes).not.toBeNull();
    expect(smpcRes?.url).toBe("https://www.medicines.org.uk/emc/product/5432/smpc");
    expect(smpcRes?.completeness).toBe("complete");
    expect(smpcRes?.text).toContain("maximum dose of 30 mg per day");

    const [, smpcInit] = smpcFetchMock.mock.calls[0] as [string, RequestInit];
    const smpcBody = JSON.parse(String(smpcInit.body)) as Record<string, unknown>;
    expect(smpcBody.search_depth).toBe("advanced");
    expect(smpcBody.include_raw_content).toBe("markdown");
    expect(smpcBody.max_results).toBe(4);
    expect(smpcBody.include_domains).toEqual([
      "medicines.org.uk",
      "ema.europa.eu",
      "products.mhra.gov.uk",
    ]);
  });

  it("returns unavailable cleanly when all 4 passes yield no dosing evidence", async () => {
    const res = await resolveMultiPassDosingEvidence(
      {
        ingredientId: "ing-unknown",
        innName: "ObatLangkaX",
        usanName: null,
        routeGroup: "oral",
        isSingleIngredientQuery: true,
        openFda: null,
      },
      {
        loadCurated: async () => null,
        fetchDrugsComDosage: async () => null,
        fetchSmpcDosage: async () => null,
      },
    );

    expect(res.sourceTier).toBe("unavailable");
    expect(res.completeness).toBe("unavailable");
    expect(res.openFdaUsableForDosing).toBe(false);
    expect(res.dosingEvidence).toBeNull();
    expect(res.supplementaryDosingEvidence).toBeNull();
    expect(res.dosingSourceText).toBe("");
    expect(res.evidenceSources).toEqual([]);
  });

  it("keeps complete Pass 1 openFDA (adult + pediatric + renal) without calling Pass 2A or Pass 2B", async () => {
    const fetchDrugsComSpy = vi.fn();
    const fetchSmpcSpy = vi.fn();

    const completeOpenFda = makeBaseOpenFdaLabel({
      genericNames: ["AMOXICILLIN"],
      substanceNames: ["AMOXICILLIN"],
      dosageAndAdministration:
        "Adults: 500 mg every 8 hours or 875 mg every 12 hours. Severe renal impairment (GFR 10 to 30 mL/min): 500 mg or 250 mg every 12 hours.",
      pediatricUse:
        "Pediatric patients aged 3 months and older: 25 mg/kg/day to 45 mg/kg/day divided every 12 hours.",
    });

    const res = await resolveMultiPassDosingEvidence(
      {
        ingredientId: "ing-amox",
        innName: "Amoxicillin",
        usanName: "Amoxicillin",
        routeGroup: "oral",
        isSingleIngredientQuery: true,
        openFda: completeOpenFda,
      },
      {
        loadCurated: async () => null,
        fetchDrugsComDosage: fetchDrugsComSpy,
        fetchSmpcDosage: fetchSmpcSpy,
      },
    );

    expect(res.sourceTier).toBe("openfda_dailymed");
    expect(res.completeness).toBe("complete");
    expect(res.openFdaUsableForDosing).toBe(true);
    expect(res.rejectedOpenFdaCombo).toBe(false);
    expect(res.supplementaryDosingEvidence).toBeNull();
    expect(res.evidenceSources.map((s) => s.id)).toEqual(["E1_DOS"]);
    expect(fetchDrugsComSpy).not.toHaveBeenCalled();
    expect(fetchSmpcSpy).not.toHaveBeenCalled();
  });

  it("rejects hyphen-joined multi-drug drugs.com slugs while allowing single-ingredient salt/route qualifiers and ranking exact slugs first", async () => {
    expect(
      isSpecificDrugsComDosageUrl(
        "https://www.drugs.com/dosage/pseudoephedrine-triprolidine.html",
        ["Triprolidine"],
      ),
    ).toBe(false);
    expect(
      isSpecificDrugsComDosageUrl(
        "https://www.drugs.com/dosage/acetaminophen-hydrocodone.html",
        ["Paracetamol"],
      ),
    ).toBe(false);
    expect(
      isSpecificDrugsComDosageUrl(
        "https://www.drugs.com/dosage/triprolidine-oral.html",
        ["Triprolidine"],
      ),
    ).toBe(true);
    expect(
      isSpecificDrugsComDosageUrl(
        "https://www.drugs.com/dosage/triprolidine-hydrochloride.html",
        ["Triprolidine"],
      ),
    ).toBe(true);
    expect(
      isSpecificDrugsComDosageUrl(
        "https://www.drugs.com/dosage/dipyrone.html",
        ["Metamizole"],
      ),
    ).toBe(true);

    const rankingFetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          results: [
            {
              title: "Pseudoephedrine and Triprolidine Dosage",
              url: "https://www.drugs.com/dosage/pseudoephedrine-triprolidine.html",
              content: "Usual Adult Dose: 60 mg / 2.5 mg every 4 to 6 hours.",
              raw_content:
                "## Usual Adult Dose\n60 mg pseudoephedrine / 2.5 mg triprolidine every 4 to 6 hours; max 4 doses/day.",
              score: 0.99,
            },
            {
              title: "Triprolidine Oral Dosage",
              url: "https://www.drugs.com/dosage/triprolidine-oral.html",
              content: "Usual Adult Dose: 2.5 mg orally every 4 to 6 hours.",
              raw_content:
                "## Usual Adult Dose\n2.5 mg orally every 4 to 6 hours. Maximum dose: 10 mg/day.",
              score: 0.96,
            },
            {
              title: "Triprolidine Dosage Guide",
              url: "https://www.drugs.com/dosage/triprolidine.html",
              content: "Usual Adult Dose: 2.5 mg orally every 4 to 6 hours.",
              raw_content:
                "## Usual Adult Dose\n2.5 mg orally every 4 to 6 hours. Maximum dose: 10 mg/day.",
              score: 0.82,
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const exactWinner = await fetchTavilyDrugsComDosage(["Triprolidine"], "oral", {
      env: { TAVILY_API_KEY: "tvly-test-key" },
      fetchImpl: rankingFetchMock as unknown as typeof fetch,
    });
    expect(exactWinner?.url).toBe("https://www.drugs.com/dosage/triprolidine.html");

    const completenessFetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          results: [
            {
              title: "Triprolidine Dosage",
              url: "https://www.drugs.com/dosage/triprolidine.html",
              content: "Usual Adult Dose: 2.5 mg every 4 to 6 hours.",
              score: 0.98,
            },
            {
              title: "Triprolidine Professional Monograph",
              url: "https://www.drugs.com/pro/triprolidine.html",
              content: "Usual Adult Dose: 2.5 mg every 4 to 6 hours.",
              raw_content:
                "## Usual Adult Dose\n2.5 mg orally every 4 to 6 hours. Maximum dose: 10 mg/day.",
              score: 0.75,
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const completeWinner = await fetchTavilyDrugsComDosage(["Triprolidine"], "oral", {
      env: { TAVILY_API_KEY: "tvly-test-key" },
      fetchImpl: completenessFetchMock as unknown as typeof fetch,
    });
    expect(completeWinner?.url).toBe("https://www.drugs.com/pro/triprolidine.html");
    expect(completeWinner?.completeness).toBe("complete");
  });

  it("rejects unrelated SmPCs mentioning the target drug only in snippet/interactions and rejects multi-ingredient SmPC titles", async () => {
    expect(
      isSpecificSmpcUrl(
        "https://www.medicines.org.uk/emc/product/1111/smpc",
        ["Amoxicillin"],
        "Co-amoxiclav (Amoxicillin / Clavulanic acid) 500 mg / 125 mg Film-coated Tablets - Summary of Product Characteristics (SmPC)",
      ),
    ).toBe(false);
    expect(
      isSpecificSmpcUrl(
        "https://www.medicines.org.uk/emc/product/1112/smpc",
        ["Amoxicillin"],
        "Amoxicillin + Clavulanic acid 500 mg / 125 mg Tablets - SmPC",
      ),
    ).toBe(false);
    expect(
      isSpecificSmpcUrl(
        "https://www.medicines.org.uk/emc/product/2222/smpc",
        ["Triprolidine"],
        "Pseudoephedrine / Triprolidine 60 mg / 2.5 mg Tablets - SmPC",
      ),
    ).toBe(false);
    expect(
      isSpecificSmpcUrl(
        "https://www.medicines.org.uk/emc/product/3333/smpc",
        ["Amoxicillin"],
        "Amoxicillin 250 mg/5 ml Oral Suspension - Summary of Product Characteristics (SmPC)",
      ),
    ).toBe(true);
    expect(
      isSpecificSmpcUrl(
        "https://www.medicines.org.uk/emc/product/4444/smpc",
        ["Metamizole"],
        "Dipyrone 500 mg Tablets - Summary of Product Characteristics (SmPC)",
      ),
    ).toBe(true);

    const wrongDrugSmpcFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          results: [
            {
              title: "Ketoconazole 200 mg Tablets - Summary of Product Characteristics (SmPC)",
              url: "https://www.medicines.org.uk/emc/product/8888/smpc",
              content:
                "4.3 Contraindications: Concomitant administration with domperidone is contraindicated due to QT prolongation.",
              raw_content:
                "## 1. Name of the medicinal product\nKetoconazole 200 mg Tablets\n## 4.2 Posology\nAdults: 200 mg once daily; maximum dose 400 mg/day.\n## 4.3 Contraindications\nConcomitant administration with domperidone is contraindicated.",
              score: 0.95,
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const rejected = await fetchTavilySmpcDosage(["Domperidone"], "oral", {
      env: { TAVILY_API_KEY: "tvly-test-key" },
      fetchImpl: wrongDrugSmpcFetch as unknown as typeof fetch,
    });
    expect(rejected).toBeNull();

    const emptyTitleWrongDrugFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          results: [
            {
              title: "",
              url: "https://www.medicines.org.uk/emc/product/8889/smpc",
              content: "domperidone contraindicated in 4.3",
              raw_content:
                `## 1. Name of the medicinal product\nKetoconazole 200 mg Tablets\n${"Clinical details ".repeat(35)}\n## 4.3 Contraindications\nDomperidone is contraindicated.`,
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const rejectedEmptyTitle = await fetchTavilySmpcDosage(["Domperidone"], "oral", {
      env: { TAVILY_API_KEY: "tvly-test-key" },
      fetchImpl: emptyTitleWrongDrugFetch as unknown as typeof fetch,
    });
    expect(rejectedEmptyTitle).toBeNull();
  });

  it("recognizes topical percentage concentrations (e.g. 1% cream, 2% gel) as complete dosing and extracts bold/nested SmPC subsections", async () => {
    const topicalFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          results: [
            {
              title: "Hydrocortisone Topical Dosage",
              url: "https://www.drugs.com/dosage/hydrocortisone-topical.html",
              content: "Usual Adult Dose: Apply 1% cream twice daily.",
              raw_content:
                "**Usual Adult Dose for Dermatitis**\nApply 1% cream thinly to affected area twice daily. Maximum duration: 7 days.",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const topicalRes = await fetchTavilyDrugsComDosage(
      ["Hydrocortisone"],
      "topical",
      {
        env: { TAVILY_API_KEY: "tvly-test-key" },
        fetchImpl: topicalFetch as unknown as typeof fetch,
      },
    );

    expect(topicalRes).not.toBeNull();
    expect(topicalRes?.completeness).toBe("complete");
    expect(topicalRes?.quoteSnippet).toContain("1% cream");

    const boldAndNestedSmpc = `${"Navigation links ".repeat(250)}\n### **4.2 Posology and method of administration**\nAdults: ${"Standard adult dosing instructions for severe nausea and vomiting. ".repeat(28)} Maximum dose: 30 mg/day.\n### Paediatric population\nChildren < 12 years and < 35 kg: safety and efficacy not established; use 0.25 mg/kg only when indicated.\n### Renal impairment\nCrCl < 30 mL/min: reduce dosing frequency to once or twice daily.\n## 4.3 Contraindications\nHypersensitivity.\n`;
    const extracted = extractTargetedDosageChunks(boldAndNestedSmpc, 1200);
    expect(extracted.length).toBeLessThanOrEqual(1200);
    expect(extracted).toContain("4.2 Posology");
    expect(extracted).toContain("Paediatric population");
    expect(extracted).toContain("0.25 mg/kg");
    expect(extracted).toContain("Renal impairment");
    expect(extracted).toContain("CrCl < 30 mL/min");
  });

  it("accepts single-ingredient SmPC dosage-form/route slash phrases while still rejecting multi-ingredient SmPC slash combos", () => {
    expect(
      isSpecificSmpcUrl(
        "https://www.medicines.org.uk/emc/product/6100/smpc",
        ["Ceftriaxone"],
        "Ceftriaxone 1 g Powder for Solution for Injection/Infusion - SmPC",
      ),
    ).toBe(true);
    expect(
      isSpecificSmpcUrl(
        "https://www.medicines.org.uk/emc/product/6101/smpc",
        ["Dexamethasone"],
        "Dexamethasone 0.1% Eye/Ear Drops - SmPC",
      ),
    ).toBe(true);
    expect(
      isSpecificSmpcUrl(
        "https://www.medicines.org.uk/emc/product/6102/smpc",
        ["Triprolidine"],
        "Pseudoephedrine / Triprolidine 60 mg / 2.5 mg Tablets - SmPC",
      ),
    ).toBe(false);
    expect(
      isSpecificSmpcUrl(
        "https://www.medicines.org.uk/emc/product/6103/smpc",
        ["Amoxicillin"],
        "Amoxicillin / Clavulanic acid 500 mg / 125 mg Tablets - SmPC",
      ),
    ).toBe(false);
  });

  it("stops extractSmpcProductHeader at 4.1 Therapeutic indications when title is empty so co-therapy text cannot spoof identity", async () => {
    const coTherapyFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          results: [
            {
              title: "",
              url: "https://www.medicines.org.uk/emc/product/7777/smpc",
              content: "Used with amoxicillin for H. pylori eradication.",
              raw_content:
                "## 1. Name of the medicinal product\nClarithromycin 500 mg Film-coated Tablets\n## 4.1 Therapeutic indications\nIn combination with amoxicillin and omeprazole for Helicobacter pylori eradication.\n## 4.2 Posology\nAdults: 500 mg twice daily for 7 days.",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const rejected = await fetchTavilySmpcDosage(["Amoxicillin"], "oral", {
      env: { TAVILY_API_KEY: "tvly-test-key" },
      fetchImpl: coTherapyFetch as unknown as typeof fetch,
    });
    expect(rejected).toBeNull();
  });

  it("matches nested subsection boundaries case-insensitively without letting '4.2 mg' terminate a dosing chunk", () => {
    const doc = [
      "Navigation menu ".repeat(260),
      "## 4.2 Posology and method of administration",
      "Adults: start with",
      "4.2 mg twice daily for severe allergic rhinitis; continue maintenance dose of 8.4 mg/day.",
      `${"Additional clinical administration detail for adult patients. ".repeat(30)}`,
      "### PAEDIATRIC POPULATION",
      "Children 6 to 11 years: 1.25 mg every 6 hours.",
      "### RENAL IMPAIRMENT",
      "CrCl < 30 mL/min: reduce daily dose by 50%.",
      "## 4.3 Contraindications",
      "Hypersensitivity to active substance.",
    ].join("\n");

    const extracted = extractTargetedDosageChunks(doc, 1200);
    expect(extracted).toContain("4.2 mg twice daily");
    expect(extracted).toContain("maintenance dose of 8.4 mg/day");
    expect(extracted).toContain("PAEDIATRIC POPULATION");
    expect(extracted).toContain("1.25 mg every 6 hours");
    expect(extracted).toContain("RENAL IMPAIRMENT");
    expect(extracted).toContain("CrCl < 30 mL/min");
  });

  it("prioritizes completeness over exact slug / EMC preference while keeping them as tie-breakers", async () => {
    // Pass 2A: complete route-qualified slug beats snippet-only partial exact slug
    const drugsCompletenessFirst = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          results: [
            {
              title: "Triprolidine Dosage Guide",
              url: "https://www.drugs.com/dosage/triprolidine.html",
              content: "Usual Adult Dose: 2.5 mg every 4 to 6 hours.",
              score: 0.99,
            },
            {
              title: "Triprolidine Oral Dosage Guide",
              url: "https://www.drugs.com/dosage/triprolidine-oral.html",
              content: "Usual Adult Dose: 2.5 mg every 4 to 6 hours.",
              raw_content:
                "## Usual Adult Dose\n2.5 mg orally every 4 to 6 hours. Maximum dose: 10 mg/day.\n## Usual Pediatric Dose\n6 to 11 years: 1.25 mg every 4 to 6 hours.",
              score: 0.72,
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const drugsWinner = await fetchTavilyDrugsComDosage(["Triprolidine"], "oral", {
      env: { TAVILY_API_KEY: "tvly-test-key" },
      fetchImpl: drugsCompletenessFirst as unknown as typeof fetch,
    });
    expect(drugsWinner?.url).toBe("https://www.drugs.com/dosage/triprolidine-oral.html");
    expect(drugsWinner?.completeness).toBe("complete");

    // Pass 2B: complete EMA EPAR beats snippet-only partial EMC SmPC
    const smpcCompletenessFirst = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          results: [
            {
              title: "Domperidone 10 mg Tablets - SmPC",
              url: "https://www.medicines.org.uk/emc/product/5432/smpc",
              content: "4.2 Posology: Adults 10 mg up to three times daily.",
              score: 0.99,
            },
            {
              title: "Domperidone EPAR Product Information",
              url: "https://www.ema.europa.eu/en/documents/product-information/domperidone-epar-product-information_en.pdf",
              content: "4.2 Posology: Adults 10 mg up to three times daily.",
              raw_content:
                "## 4.2 Posology and method of administration\nAdults and adolescents >= 12 years: 10 mg up to three times daily; maximum dose 30 mg/day.\n## Renal impairment\nReduce dosing frequency.",
              score: 0.75,
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const smpcWinner = await fetchTavilySmpcDosage(["Domperidone"], "oral", {
      env: { TAVILY_API_KEY: "tvly-test-key" },
      fetchImpl: smpcCompletenessFirst as unknown as typeof fetch,
    });
    expect(smpcWinner?.url).toContain("ema.europa.eu");
    expect(smpcWinner?.completeness).toBe("complete");

    // Pass 2B tie-breaker: among equal 'complete' candidates, EMC SmPC beats EMA EPAR
    const smpcTieBreaker = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          results: [
            {
              title: "Domperidone EPAR Product Information",
              url: "https://www.ema.europa.eu/en/documents/product-information/domperidone-epar-product-information_en.pdf",
              raw_content:
                "## 4.2 Posology\nAdults: 10 mg up to three times daily; maximum dose 30 mg/day.",
              score: 0.99,
            },
            {
              title: "Domperidone 10 mg Tablets - SmPC",
              url: "https://www.medicines.org.uk/emc/product/5432/smpc",
              raw_content:
                "## 4.2 Posology\nAdults: 10 mg up to three times daily; maximum dose 30 mg/day.",
              score: 0.75,
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const tieWinner = await fetchTavilySmpcDosage(["Domperidone"], "oral", {
      env: { TAVILY_API_KEY: "tvly-test-key" },
      fetchImpl: smpcTieBreaker as unknown as typeof fetch,
    });
    expect(tieWinner?.url).toBe("https://www.medicines.org.uk/emc/product/5432/smpc");
  });

  it("preserves rich Drugs.com pages (>10,000 chars) including long adult blocks and all pediatric indications", () => {
    const adultBlock = Array.from({ length: 10 }, (_, idx) => {
      return `## Usual Adult Dose for Indication ${idx + 1}\nInitial dose: ${(idx + 1) * 100} mg orally every 6 to 8 hours; maximum dose 3200 mg/day. ${"Additional clinical dosing guidance and titration details. ".repeat(14)}`;
    }).join("\n\n");
    const pediatricBlock = [
      "## Usual Pediatric Dose for Fever",
      "6 months to 12 years: 5 to 10 mg/kg orally every 6 to 8 hours; max 40 mg/kg/day.",
      "## Usual Pediatric Dose for Juvenile Rheumatoid Arthritis",
      "6 months to 12 years: 30 to 40 mg/kg/day divided every 6 to 8 hours; max 2400 mg/day.",
      "## Usual Pediatric Dose for Pain",
      "6 months to 12 years: 4 to 10 mg/kg orally every 6 to 8 hours.",
    ].join("\n\n");
    const renalBlock = "## Renal Dose Adjustments\nAvoid in severe renal impairment (CrCl < 30 mL/min).";

    const richMarkdown = [adultBlock, pediatricBlock, renalBlock].join("\n\n");
    expect(richMarkdown.length).toBeGreaterThan(8000);

    const extracted = extractTargetedDosageChunks(richMarkdown);
    expect(extracted).toContain("Indication 10");
    expect(extracted).toContain("Usual Pediatric Dose for Fever");
    expect(extracted).toContain("Juvenile Rheumatoid Arthritis");
    expect(extracted).toContain("30 to 40 mg/kg/day");
    expect(extracted).toContain("Usual Pediatric Dose for Pain");
    expect(extracted).toContain("Renal Dose Adjustments");
  });

  it("triggers Pass 2A Drugs.com enrichment when openFDA pediatricUse is only a 'have not been conducted' disclaimer even if renal detail exists", async () => {
    const ibuprofenTabletOpenFda = makeBaseOpenFdaLabel({
      genericNames: ["IBUPROFEN"],
      substanceNames: ["IBUPROFEN"],
      dosageAndAdministration:
        "Rheumatoid arthritis: 1200 to 3200 mg daily. Mild to moderate pain: 400 mg every 4 to 6 hours.",
      pediatricUse:
        "Controlled clinical trials to establish the safety and effectiveness of ibuprofen tablets in children have not been conducted.",
      specificPopulations:
        "Advanced renal disease: Not recommended; closely monitor renal function.",
    });

    const fetchDrugsComSpy = vi.fn().mockResolvedValue({
      tier: "drugs_com" as const,
      source: "Drugs.com Dosage",
      sectionLabel: "Usual Adult & Pediatric Dose",
      url: "https://www.drugs.com/dosage/ibuprofen.html",
      text: "Usual Pediatric Dose for Fever: 5 to 10 mg/kg orally every 6 to 8 hours; max 40 mg/kg/day.",
      completeness: "complete" as const,
      quoteSnippet: "5 to 10 mg/kg orally every 6 to 8 hours.",
    });

    const res = await resolveMultiPassDosingEvidence(
      {
        ingredientId: "ing-ibuprofen",
        innName: "Ibuprofen",
        usanName: "Ibuprofen",
        routeGroup: "oral",
        isSingleIngredientQuery: true,
        openFda: ibuprofenTabletOpenFda,
      },
      {
        fetchDrugsComDosage: fetchDrugsComSpy,
        fetchSmpcDosage: vi.fn().mockResolvedValue(null),
      },
    );

    expect(fetchDrugsComSpy).toHaveBeenCalledTimes(1);
    expect(res.supplementaryDosingEvidence?.url).toBe(
      "https://www.drugs.com/dosage/ibuprofen.html",
    );
  });

  it("matches Drugs.com '-and-' combination dosage URLs when queried with slash/plus names like 'sacubitril/valsartan'", () => {
    expect(
      isSpecificDrugsComDosageUrl(
        "https://www.drugs.com/dosage/sacubitril-and-valsartan.html",
        ["sacubitril/valsartan"],
      ),
    ).toBe(true);
    expect(
      isSpecificDrugsComDosageUrl(
        "https://www.drugs.com/dosage/sacubitril-and-valsartan.html",
        ["valsartan/sacubitril"],
      ),
    ).toBe(true);
    expect(
      isSpecificDrugsComDosageUrl(
        "https://www.drugs.com/dosage/acetaminophen-and-tramadol.html",
        ["paracetamol/tramadol"],
      ),
    ).toBe(true);
    // Single-ingredient query still strictly rejects '-and-' combo URLs
    expect(
      isSpecificDrugsComDosageUrl(
        "https://www.drugs.com/dosage/sacubitril-and-valsartan.html",
        ["sacubitril"],
      ),
    ).toBe(false);
  });

  it("falls back to Rx Fixed-Dose Combination openFDA label (Pass 3) ONLY when Pass 2A & 2B find no standalone monograph, while still blocking OTC combos", async () => {
    const entrestoRxFdc = makeBaseOpenFdaLabel({
      setId: "000dc81d-ab91-450c-8eae-8eb74e72296f",
      productType: "HUMAN PRESCRIPTION DRUG",
      brandNames: ["ENTRESTO"],
      genericNames: ["SACUBITRIL AND VALSARTAN"],
      substanceNames: ["SACUBITRIL", "VALSARTAN"],
      dosageAndAdministration:
        "Adult Heart Failure: Starting dose 49/51 mg orally twice daily; double after 2 to 4 weeks to target maintenance dose 97/103 mg twice daily.",
      pediatricUse:
        "Pediatric patients 1 year and older: 1.6 mg/kg twice daily up to 3.1 mg/kg twice daily.",
      specificPopulations:
        "Severe renal impairment (eGFR < 30 mL/min/1.73 m2): start at 24/26 mg twice daily.",
    });

    const fetchDrugsComSpy = vi.fn().mockResolvedValue(null);
    const fetchSmpcSpy = vi.fn().mockResolvedValue(null);

    const fdcRes = await resolveMultiPassDosingEvidence(
      {
        ingredientId: "ing-sacubitril",
        innName: "Sacubitril",
        usanName: "Sacubitril",
        routeGroup: "oral",
        isSingleIngredientQuery: true,
        openFda: entrestoRxFdc,
      },
      {
        fetchDrugsComDosage: fetchDrugsComSpy,
        fetchSmpcDosage: fetchSmpcSpy,
      },
    );

    expect(fdcRes.sourceTier).toBe("openfda_dailymed");
    expect(fdcRes.openFdaUsableForDosing).toBe(true);
    expect(fdcRes.rejectedOpenFdaCombo).toBe(false);
    expect(fdcRes.rejectedOpenFdaReason).toBeNull();
    expect(fdcRes.rxFdcCombinationLabel).toBe("Sacubitril / Valsartan");
    expect(fdcRes.evidenceSources.some((e) => e.id === "E1_DOS")).toBe(true);

    // OTC combo must NEVER fall back to Pass 3 even when Pass 2A & 2B return null
    const otcCombo = makeBaseOpenFdaLabel({
      productType: "HUMAN OTC DRUG",
      brandNames: ["Night Severe Cold & Flu"],
      genericNames: ["ACETAMINOPHEN, DEXTROMETHORPHAN, TRIPROLIDINE"],
      substanceNames: ["ACETAMINOPHEN", "TRIPROLIDINE HYDROCHLORIDE"],
      dosageAndAdministration: "Take 2 caplets every 4 hours for Day Cold & Flu.",
    });

    const otcRes = await resolveMultiPassDosingEvidence(
      {
        ingredientId: "ing-trip",
        innName: "Triprolidine",
        usanName: "Triprolidine",
        routeGroup: "oral",
        isSingleIngredientQuery: true,
        openFda: otcCombo,
      },
      {
        fetchDrugsComDosage: vi.fn().mockResolvedValue(null),
        fetchSmpcDosage: vi.fn().mockResolvedValue(null),
      },
    );

    expect(otcRes.sourceTier).toBe("unavailable");
    expect(otcRes.openFdaUsableForDosing).toBe(false);
    expect(otcRes.rejectedOpenFdaCombo).toBe(true);
    expect(otcRes.rejectedOpenFdaReason).toBe("multi_ingredient_otc_combination");
    expect(otcRes.rxFdcCombinationLabel).toBeNull();
  });
});
