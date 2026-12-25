import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseEssentialDosingCsv } from "./dosing-parser";

const CSV_HEADER = [
  "inn_name",
  "route_group",
  "population",
  "min_mg_per_kg_day",
  "max_mg_per_kg_day",
  "max_single_dose_mg",
  "max_daily_dose_mg",
  "frequency_options",
  "dosing_text_id",
  "regimens",
  "renal_hepatic_note",
  "reference_source",
  "reference_url",
  "verified_by",
  "verified_at",
].join(",");

function csvCell(value: string): string {
  if (value.includes(",") || value.includes('"') || value.includes("\n")) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function buildRow(overrides: Record<string, string> = {}): string {
  const defaults = {
    inn_name: "Triprolidine",
    route_group: "oral",
    population: "adult",
    min_mg_per_kg_day: "",
    max_mg_per_kg_day: "",
    max_single_dose_mg: "2.5",
    max_daily_dose_mg: "10",
    frequency_options: JSON.stringify(["tiap 4–6 jam"]),
    dosing_text_id:
      "Rinitis alergi: 2.5 mg oral tiap 4–6 jam. Dosis maksimal 10 mg/hari.",
    regimens: JSON.stringify([
      {
        indication: "Rinitis alergi",
        route: "Oral",
        dose: "2.5 mg",
        interval: "tiap 4–6 jam",
        maxDose: "10 mg/hari",
        notes: "Dapat menyebabkan kantuk.",
      },
    ]),
    renal_hepatic_note: "Gunakan hati-hati pada gangguan hati berat.",
    reference_source: "Drugs.com Dosage (Triprolidine)",
    reference_url: "https://www.drugs.com/dosage/triprolidine.html",
    verified_by: "Kurasi Apoteker Appoteker",
    verified_at: "2026-12-25T00:00:00Z",
  };
  const merged = { ...defaults, ...overrides };
  return [
    merged.inn_name,
    merged.route_group,
    merged.population,
    merged.min_mg_per_kg_day,
    merged.max_mg_per_kg_day,
    merged.max_single_dose_mg,
    merged.max_daily_dose_mg,
    merged.frequency_options,
    merged.dosing_text_id,
    merged.regimens,
    merged.renal_hepatic_note,
    merged.reference_source,
    merged.reference_url,
    merged.verified_by,
    merged.verified_at,
  ]
    .map(csvCell)
    .join(",");
}

describe("dosing-parser", () => {
  it("parses valid CSV rows into typed ParsedEssentialDosingRow entries", () => {
    const csv = [
      `\uFEFF${CSV_HEADER}`,
      buildRow(),
      buildRow({
        inn_name: "Paracetamol",
        population: "pediatric",
        min_mg_per_kg_day: "40",
        max_mg_per_kg_day: "60",
        max_single_dose_mg: "1000",
        max_daily_dose_mg: "4000",
        frequency_options: JSON.stringify(["tiap 4–6 jam", "maksimal 4–5 dosis/hari"]),
        dosing_text_id:
          "Demam dan nyeri anak: 10–15 mg/kg/dosis tiap 4–6 jam (maksimal 60 mg/kg/hari atau 4000 mg/hari).",
        regimens: JSON.stringify([
          {
            indication: "Demam & nyeri ringan-sedang",
            route: "Oral",
            dose: "10–15 mg/kg",
            interval: "tiap 4–6 jam",
            maxDose: "60 mg/kg/hari (maks 4000 mg/hari)",
            notes: null,
          },
        ]),
        reference_source: "DailyMed / US FDA (Acetaminophen)",
        reference_url: "https://dailymed.nlm.nih.gov/dailymed/search.gx?query=acetaminophen",
      }),
    ].join("\r\n");

    const parsed = parseEssentialDosingCsv(csv);
    expect(parsed).toHaveLength(2);

    const adult = parsed[0]!;
    expect(adult.inn_name).toBe("Triprolidine");
    expect(adult.base_name_norm).toBe("triprolidine");
    expect(adult.route_group).toBe("oral");
    expect(adult.population).toBe("adult");
    expect(adult.min_mg_per_kg_day).toBeNull();
    expect(adult.max_mg_per_kg_day).toBeNull();
    expect(adult.max_single_dose_mg).toBe(2.5);
    expect(adult.max_daily_dose_mg).toBe(10);
    expect(adult.frequency_options).toEqual(["tiap 4–6 jam"]);
    expect(adult.regimens).toHaveLength(1);
    expect(adult.regimens[0]?.dose).toBe("2.5 mg");
    expect(adult.reference_source).toBe("Drugs.com Dosage (Triprolidine)");
    expect(adult.reference_url).toBe("https://www.drugs.com/dosage/triprolidine.html");
    expect(adult.verified_by).toBe("Kurasi Apoteker Appoteker");
    expect(adult.verified_at).toBe("2026-12-25T00:00:00Z");

    const ped = parsed[1]!;
    expect(ped.base_name_norm).toBe("paracetamol");
    expect(ped.population).toBe("pediatric");
    expect(ped.min_mg_per_kg_day).toBe(40);
    expect(ped.max_mg_per_kg_day).toBe(60);
    expect(ped.max_daily_dose_mg).toBe(4000);
  });

  it("throws explicit validation errors for unsafe or non-https reference_url values", () => {
    for (const badUrl of [
      "javascript:alert(1)",
      "http://www.drugs.com/dosage/triprolidine.html",
      "data:text/html,<script>alert(1)</script>",
      "not-a-url",
      "",
    ]) {
      const csv = [CSV_HEADER, buildRow({ reference_url: badUrl })].join("\n");
      expect(() => parseEssentialDosingCsv(csv)).toThrow(/reference_url/i);
    }
  });

  it("throws explicit validation errors for negative or inverted numeric bounds", () => {
    const negativeMin = [
      CSV_HEADER,
      buildRow({ min_mg_per_kg_day: "-5", max_mg_per_kg_day: "10" }),
    ].join("\n");
    expect(() => parseEssentialDosingCsv(negativeMin)).toThrow(/min_mg_per_kg_day/i);

    const invertedKgBounds = [
      CSV_HEADER,
      buildRow({ min_mg_per_kg_day: "60", max_mg_per_kg_day: "40" }),
    ].join("\n");
    expect(() => parseEssentialDosingCsv(invertedKgBounds)).toThrow(
      /min_mg_per_kg_day.*max_mg_per_kg_day/i,
    );

    const invertedSingleVsDaily = [
      CSV_HEADER,
      buildRow({ max_single_dose_mg: "1500", max_daily_dose_mg: "1000" }),
    ].join("\n");
    expect(() => parseEssentialDosingCsv(invertedSingleVsDaily)).toThrow(
      /max_single_dose_mg.*max_daily_dose_mg/i,
    );

    const nonNumeric = [
      CSV_HEADER,
      buildRow({ max_daily_dose_mg: "sepuluh" }),
    ].join("\n");
    expect(() => parseEssentialDosingCsv(nonNumeric)).toThrow(/max_daily_dose_mg/i);
  });

  it("throws explicit validation errors for invalid regimens JSON, invalid route_group, or duplicate keys", () => {
    const badRegimens = [
      CSV_HEADER,
      buildRow({ regimens: JSON.stringify([{ indication: "", dose: "" }]) }),
    ].join("\n");
    expect(() => parseEssentialDosingCsv(badRegimens)).toThrow(/regimens/i);

    const emptyRegimens = [
      CSV_HEADER,
      buildRow({ regimens: "[]" }),
    ].join("\n");
    expect(() => parseEssentialDosingCsv(emptyRegimens)).toThrow(/regimens/i);

    const badRoute = [
      CSV_HEADER,
      buildRow({ route_group: "invalid_route" }),
    ].join("\n");
    expect(() => parseEssentialDosingCsv(badRoute)).toThrow(/route_group/i);

    const duplicateKeys = [
      CSV_HEADER,
      buildRow({ inn_name: "Triprolidine", route_group: "oral", population: "adult" }),
      buildRow({ inn_name: "Triprolidine", route_group: "oral", population: "adult" }),
    ].join("\n");
    expect(() => parseEssentialDosingCsv(duplicateKeys)).toThrow(/duplikat/i);
  });

  const realCsvPath = path.join(process.cwd(), "data_master", "essential_dosing.csv");

  it.skipIf(!fs.existsSync(realCsvPath))(
    "parses the real data_master/essential_dosing.csv with zero silent skips and unique keys",
    () => {
      const content = fs.readFileSync(realCsvPath, "utf8");
    const nonEmptyDataLines = content
      .replace(/^\uFEFF/, "")
      .split(/\r?\n/)
      .filter((line) => line.trim().length > 0).length - 1;

    const rows = parseEssentialDosingCsv(content);
    expect(rows.length).toBeGreaterThanOrEqual(12);
    // Ensure zero silent skips against single-line CSV records
    expect(rows.length).toBe(nonEmptyDataLines);

    const compositeKeys = new Set(
      rows.map(
        (r) =>
          `${r.inn_name.toLowerCase()}|${r.route_group}|${r.population}`,
      ),
    );
    expect(compositeKeys.size).toBe(rows.length);

    const normalizedCompositeKeys = new Set(
      rows.map(
        (r) =>
          `${r.base_name_norm}|${r.route_group}|${r.population}`,
      ),
    );
    expect(normalizedCompositeKeys.size).toBe(rows.length);

    const expectedStarterDrugs = [
      "paracetamol",
      "amoxicillin",
      "ambroxol",
      "domperidone",
      "betahistine",
      "cinnarizine",
      "triprolidine",
      "pseudoephedrine",
      "cetirizine",
      "omeprazole",
      "metformin",
      "amlodipine",
    ];
    const presentBaseNames = new Set(rows.map((r) => r.base_name_norm));
    for (const drug of expectedStarterDrugs) {
      expect(presentBaseNames.has(drug)).toBe(true);
    }

    for (const row of rows) {
      expect(row.reference_url.startsWith("https://")).toBe(true);
      expect(row.reference_url).not.toMatch(/pionas\.pom\.go\.id|bnf\.nice\.org\.uk/i);
      expect(row.regimens.length).toBeGreaterThan(0);
      expect(row.verified_at.length).toBeGreaterThan(0);
    }
  });
});
