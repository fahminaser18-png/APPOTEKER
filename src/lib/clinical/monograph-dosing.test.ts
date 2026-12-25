import { describe, expect, it } from "vitest";
import {
  CURRENT_MONOGRAPH_SCHEMA_VERSION,
  formatDosingSourceLabel,
  needsMonographSchemaUpgrade,
  normalizeSectionCitationsMap,
  parseStructuredDosingProfile,
  verifySectionCitations,
  type RegisteredEvidenceSource,
} from "@/lib/clinical/monograph-dosing";

describe("monograph-dosing contracts and Citation Guardrail", () => {
  it("resolves only registered safe HTTPS evidence IDs and strips unknown or unsafe URLs", () => {
    const registry: Record<string, RegisteredEvidenceSource> = {
      E1: {
        id: "E1",
        source: "DailyMed (US FDA)",
        sectionLabel: "Dosage and Administration",
        url: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=abc-123",
        tier: "openfda_dailymed",
        quoteSnippet: "Adults: 500 mg every 8 hours.",
        verifiedAt: "2026-12-25T00:00:00.000Z",
      },
      E2: {
        id: "E2",
        source: "Drugs.com Dosage",
        sectionLabel: "Usual Adult Dose",
        url: "https://www.drugs.com/dosage/triprolidine.html",
        tier: "drugs_com",
        quoteSnippet: "2.5 mg orally every 4 to 6 hours; max 10 mg/day.",
        verifiedAt: "2026-12-25T00:00:00.000Z",
      },
      EVIL: {
        id: "EVIL",
        source: "Fake",
        sectionLabel: "XSS",
        url: "javascript:alert(1)",
        tier: "drugs_com",
      },
    };

    const verified = verifySectionCitations(
      {
        adult_dosing: ["E2", "HALLUCINATED_ID", "EVIL", "E2"],
        indications: ["E1"],
      },
      registry,
    );

    expect(verified.adult_dosing).toHaveLength(1);
    expect(verified.adult_dosing?.[0]?.url).toBe(
      "https://www.drugs.com/dosage/triprolidine.html",
    );
    expect(verified.adult_dosing?.[0]?.sectionLabel).toBe("Usual Adult Dose");
    expect(verified.indications?.[0]?.source).toBe("DailyMed (US FDA)");
  });

  it("flags synced v1 records for automatic lazy schema upgrade and skips v2 or unsynced rows", () => {
    expect(
      needsMonographSchemaUpgrade({
        clinical_synced_at: "2026-12-01T00:00:00.000Z",
        monograph_schema_version: 1,
      }),
    ).toBe(true);

    expect(
      needsMonographSchemaUpgrade({
        clinical_synced_at: "2026-12-01T00:00:00.000Z",
        monograph_schema_version: undefined,
      }),
    ).toBe(true);

    expect(
      needsMonographSchemaUpgrade({
        clinical_synced_at: "2026-12-25T00:00:00.000Z",
        monograph_schema_version: CURRENT_MONOGRAPH_SCHEMA_VERSION,
      }),
    ).toBe(false);

    expect(
      needsMonographSchemaUpgrade({
        clinical_synced_at: null,
        monograph_schema_version: 1,
      }),
    ).toBe(false);
  });

  it("normalizes stored section_citations JSON safely and drops unsafe URLs", () => {
    const normalized = normalizeSectionCitationsMap({
      adult_dosing: [
        {
          source: "Drugs.com Dosage",
          sectionLabel: "Usual Adult Dose",
          url: "https://www.drugs.com/dosage/paracetamol.html",
          tier: "drugs_com",
        },
        {
          source: "Bad",
          sectionLabel: "Bad",
          url: "javascript:void(0)",
          tier: "drugs_com",
        },
      ],
      unknown_section: [
        {
          source: "Ignored",
          sectionLabel: "Ignored",
          url: "https://example.com",
          tier: "drugs_com",
        },
      ],
    });

    expect(normalized.adult_dosing).toHaveLength(1);
    expect(
      (normalized as Record<string, unknown>).unknown_section,
    ).toBeUndefined();
  });

  it("parses structured dosing_profile JSON and returns readable Indonesian source labels", () => {
    const parsed = parseStructuredDosingProfile({
      sourceTier: "curated_local",
      completeness: "complete",
      isCuratedVerified: true,
      verifiedBy: "apt. Tim Kurasi Appoteker",
      verifiedAt: "2026-12-25T00:00:00.000Z",
      adultRegimens: [
        {
          indication: "Demam & Nyeri Ringan-Sedang",
          route: "Oral",
          dose: "500–1000 mg",
          interval: "tiap 4–6 jam",
          maxDose: "4000 mg/hari",
          notes: "Kurangi dosis maksimal menjadi 2000–3000 mg/hari pada gangguan hati.",
        },
      ],
      pediatricRegimens: [
        {
          indication: "Demam & Nyeri Anak",
          route: "Oral",
          dose: "10–15 mg/kgBB/dosis",
          interval: "tiap 4–6 jam",
          maxDose: "60 mg/kgBB/hari (maks. 4000 mg/hari)",
          notes: null,
        },
      ],
      renalHepaticSummary: "Perpanjang interval menjadi tiap 6–8 jam bila CrCl < 50 mL/menit.",
    });

    expect(parsed).not.toBeNull();
    expect(parsed?.adultRegimens).toHaveLength(1);
    expect(parsed?.adultRegimens[0]?.maxDose).toBe("4000 mg/hari");
    expect(formatDosingSourceLabel("curated_local")).toBe("Terverifikasi Apoteker");
    expect(formatDosingSourceLabel("drugs_com")).toBe("Drugs.com Dosage");
    expect(formatDosingSourceLabel("smpc_uk_ema")).toBe("SmPC UK/EMA");
    expect(formatDosingSourceLabel("openfda_dailymed")).toBe("US FDA / DailyMed");
  });
});
