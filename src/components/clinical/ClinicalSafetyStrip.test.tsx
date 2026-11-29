import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ClinicalSafetyStrip } from "@/components/clinical/ClinicalSafetyStrip";
import { IngredientMonographView } from "@/components/clinical/IngredientMonographView";
import type { ActiveIngredientRecord } from "@/lib/services/drug-lazy-cache";

describe("ClinicalSafetyStrip TGA null/unavailable safety", () => {
  it('renders neutral "TGA Hamil: Data tidak tersedia" and never falls back to "B2" when tgaCategory is null, undefined, or blank', () => {
    for (const missingCategory of [null, undefined, "", "   ", "Unknown"]) {
      const html = renderToStaticMarkup(
        <ClinicalSafetyStrip tgaCategory={missingCategory} />,
      );

      expect(html).toContain("TGA Hamil:");
      expect(html).toContain("Data tidak tersedia");
      expect(html).toContain('data-tga-status="unavailable"');
      expect(html).toContain("border-border bg-muted text-muted-foreground");
      expect(html).not.toContain("B2");
      expect(html).not.toContain("bg-clinical-safe-bg");
    }
  });

  it('still renders neutral "TGA Hamil: Data tidak tersedia" in compact mode (search cards & combination tabs)', () => {
    const html = renderToStaticMarkup(
      <ClinicalSafetyStrip compact tgaCategory={null} dosageForm="Injeksi" />,
    );

    expect(html).toContain("TGA Hamil:");
    expect(html).toContain("Data tidak tersedia");
    expect(html).toContain('data-tga-status="unavailable"');
    expect(html).toContain("border-border bg-muted text-muted-foreground");
    expect(html).not.toContain("B2");
    expect(html).not.toContain("bg-clinical-safe-bg");
  });

  it("renders official TGA categories with correct clinical risk color", () => {
    const htmlA = renderToStaticMarkup(<ClinicalSafetyStrip tgaCategory="A" />);
    expect(htmlA).toContain('data-tga-status="available"');
    expect(htmlA).toContain("bg-clinical-safe-bg");

    const htmlD = renderToStaticMarkup(<ClinicalSafetyStrip tgaCategory="D" />);
    expect(htmlD).toContain('data-tga-status="available"');
    expect(htmlD).toContain("bg-clinical-danger-bg");
  });

  it('renders "Data tidak tersedia" (never "B2") in IngredientMonographView when pregnancy_profile is null or openFDA-only', () => {
    const ingredientWithoutTga: ActiveIngredientRecord = {
      id: "ing-carbazochrome",
      slug: "carbazochrome-sodium-sulfonate",
      inn_name: "Carbazochrome sodium sulfonate",
      usan_name: null,
      rxcui: null,
      atc_code: null,
      drug_class: "Hemostatik",
      indications: "Pencegahan dan terapi perdarahan kapiler.",
      adult_dosing: "30-90 mg per hari.",
      pediatric_dosing: "Informasi tidak tersedia pada referensi",
      renal_hepatic_adjustment: "Informasi tidak tersedia pada referensi",
      adverse_effects: { common: [], serious: [], summary: "Reaksi hipersensitivitas jarang." },
      pregnancy_profile: {
        source: "openFDA",
        category: null,
        safety_statement: "Belum ada studi memadai pada wanita hamil.",
      },
      lactation_profile: {
        safety_level: "Data Terbatas",
        summary: "Informasi tidak tersedia pada referensi",
        infant_monitoring: null,
      },
      raw_openfda_interactions: null,
      source_citations: [],
      needs_review: false,
      clinical_synced_at: "2026-11-28T10:00:00.000Z",
    };

    const html = renderToStaticMarkup(
      <IngredientMonographView
        ingredient={ingredientWithoutTga}
        showSafetyStrip
      />,
    );

    expect(html).toContain("TGA Hamil:");
    expect(html).toContain("Data tidak tersedia");
    expect(html).toContain("TGA Australia");
    expect(html).toContain("US FDA");
    expect(html).toContain("FDA Hamil:");
    expect(html).toContain("PLLR");
    expect(html).toContain("Sejak");
    expect(html).not.toContain(">B2<");
  });

  it("renders US FDA legacy letters (A/B safe, C warning, D/X danger), PLLR (info), and unavailable (neutral) side-by-side with TGA", () => {
    const htmlLegacyB = renderToStaticMarkup(
      <ClinicalSafetyStrip
        tgaCategory="A"
        fdaPregnancy={{ format: "legacy_letter", category: "B", isSynced: true }}
      />,
    );
    expect(htmlLegacyB).toContain("TGA Hamil:");
    expect(htmlLegacyB).toContain("FDA Hamil:");
    expect(htmlLegacyB).toContain('data-fda-status="legacy_letter"');
    expect(htmlLegacyB).toContain("font-mono font-semibold tabular-nums\">B<");
    expect(htmlLegacyB).toContain("bg-clinical-safe-bg");

    const htmlLegacyC = renderToStaticMarkup(
      <ClinicalSafetyStrip
        tgaCategory="B1"
        fdaPregnancy={{ format: "legacy_letter", category: "C", isSynced: true }}
      />,
    );
    expect(htmlLegacyC).toContain('data-fda-status="legacy_letter"');
    expect(htmlLegacyC).toContain("bg-clinical-warning-bg");
    expect(htmlLegacyC).toContain("font-mono font-semibold tabular-nums\">C<");

    const htmlLegacyD = renderToStaticMarkup(
      <ClinicalSafetyStrip
        tgaCategory="D"
        fdaPregnancy={{ format: "legacy_letter", category: "D", isSynced: true }}
      />,
    );
    expect(htmlLegacyD).toContain("bg-clinical-danger-bg");
    expect(htmlLegacyD).toContain("font-mono font-semibold tabular-nums\">D<");

    const htmlPllr = renderToStaticMarkup(
      <ClinicalSafetyStrip
        tgaCategory="D"
        fdaPregnancy={{ format: "pllr", category: null, isSynced: true }}
      />,
    );
    expect(htmlPllr).toContain('data-fda-status="pllr"');
    expect(htmlPllr).toContain("bg-clinical-info-bg");
    expect(htmlPllr).toContain("PLLR");

    const htmlUnavailable = renderToStaticMarkup(
      <ClinicalSafetyStrip
        tgaCategory={null}
        fdaPregnancy={{ format: "unavailable", category: null, isSynced: false }}
      />,
    );
    expect(htmlUnavailable).toContain('data-fda-status="unavailable"');
    expect(htmlUnavailable).toContain("FDA Hamil:");
    expect(htmlUnavailable).toContain("Data tidak tersedia");
    expect(htmlUnavailable).not.toContain("bg-clinical-safe-bg");
    expect(htmlUnavailable).not.toContain(">B2<");
  });

  it("hides unsynced FDA badge in compact search card mode, but shows synced FDA badge", () => {
    const htmlUnsyncedCompact = renderToStaticMarkup(
      <ClinicalSafetyStrip
        compact
        tgaCategory="A"
        fdaPregnancy={{ format: "unavailable", category: null, isSynced: false }}
      />,
    );
    expect(htmlUnsyncedCompact).toContain("TGA Hamil:");
    expect(htmlUnsyncedCompact).not.toContain("FDA Hamil:");

    const htmlSyncedCompact = renderToStaticMarkup(
      <ClinicalSafetyStrip
        compact
        tgaCategory="D"
        fdaPregnancy={{ format: "pllr", category: null, isSynced: true }}
      />,
    );
    expect(htmlSyncedCompact).toContain("TGA Hamil:");
    expect(htmlSyncedCompact).toContain("FDA Hamil:");
    expect(htmlSyncedCompact).toContain("PLLR");
  });

  it("renders all lactation semantic states including info (Lihat Ringkasan FDA) and neutral unavailable (Data tidak tersedia)", () => {
    const htmlSafe = renderToStaticMarkup(
      <ClinicalSafetyStrip tgaCategory="A" lactationLevel="Aman" />,
    );
    expect(htmlSafe).toContain('data-lactation-status="safe"');
    expect(htmlSafe).toContain("Menyusui:");
    expect(htmlSafe).toContain("Aman");

    const htmlCaution = renderToStaticMarkup(
      <ClinicalSafetyStrip tgaCategory={null} lactationLevel="Waspada" />,
    );
    expect(htmlCaution).toContain('data-lactation-status="caution"');
    expect(htmlCaution).toContain("bg-clinical-warning-bg");

    const htmlAvoid = renderToStaticMarkup(
      <ClinicalSafetyStrip tgaCategory={null} lactationLevel="Hindari" />,
    );
    expect(htmlAvoid).toContain('data-lactation-status="avoid"');
    expect(htmlAvoid).toContain("bg-clinical-danger-bg");

    const htmlInfo = renderToStaticMarkup(
      <ClinicalSafetyStrip tgaCategory={null} lactationLevel="Lihat Ringkasan FDA" />,
    );
    expect(htmlInfo).toContain('data-lactation-status="info"');
    expect(htmlInfo).toContain("bg-clinical-info-bg");
    expect(htmlInfo).toContain("Lihat Ringkasan FDA");

    const htmlUnavailable = renderToStaticMarkup(
      <ClinicalSafetyStrip tgaCategory={null} lactationLevel={null} />,
    );
    expect(htmlUnavailable).toContain('data-lactation-status="unavailable"');
    expect(htmlUnavailable).toContain("Menyusui:");
    expect(htmlUnavailable).toContain("Data tidak tersedia");
    expect(htmlUnavailable).not.toContain("Data Terbatas");
  });

  it("renders openFDA lactation fallback transparently with both openFDA and preserved NCBI LactMed citations in IngredientMonographView", () => {
    const ingredientWithFdaFallback: ActiveIngredientRecord = {
      id: "ing-tirzepatide",
      slug: "tirzepatide",
      inn_name: "Tirzepatide",
      usan_name: "Tirzepatide",
      rxcui: "2601723",
      atc_code: null,
      drug_class: "Agonis reseptor GIP dan GLP-1",
      indications: "Terapi diabetes melitus tipe 2.",
      adult_dosing: "2,5 mg sekali seminggu.",
      pediatric_dosing: "Informasi tidak tersedia pada referensi",
      renal_hepatic_adjustment: "Tidak diperlukan penyesuaian dosis khusus.",
      adverse_effects: { common: ["Mual"], serious: [], summary: "Efek GI ringan." },
      pregnancy_profile: null,
      lactation_profile: {
        source: "openfda",
        status: "caution",
        safety_level: "Waspada",
        summary: "Belum tersedia data keberadaan tirzepatide dalam ASI manusia.",
        infant_monitoring: null,
        openfda_field: "lactation",
        raw_text: "There are no data on the presence of tirzepatide in human milk.",
        openfda_url: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=123",
        accession_id: "NBK585000",
        lactmed_url: "https://www.ncbi.nlm.nih.gov/books/NBK585000/",
        url: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=123",
      },
      raw_openfda_interactions: null,
      source_citations: [
        {
          source: "openFDA",
          url: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=123",
          note: "SPL Set ID: 123",
        },
        {
          source: "NCBI LactMed",
          url: "https://www.ncbi.nlm.nih.gov/books/NBK585000/",
          note: "NBK585000",
        },
      ],
      needs_review: false,
      clinical_synced_at: "2026-11-29T10:00:00.000Z",
    };

    const html = renderToStaticMarkup(
      <IngredientMonographView
        ingredient={ingredientWithFdaFallback}
        showSafetyStrip
      />,
    );

    expect(html).toContain("Keamanan Menyusui");
    expect(html).toContain('data-lactation-status="caution"');
    expect(html).toContain("Waspada");
    expect(html).toContain("label resmi US FDA (openFDA)");
    expect(html).toContain("NCBI LactMed");
    expect(html).toContain("openFDA");
    expect(html).toContain("https://www.ncbi.nlm.nih.gov/books/NBK585000/");
    expect(html).toContain("https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=123");
  });

  it("renders unavailable lactation neutrally without fabricating content in IngredientMonographView", () => {
    const ingredientUnavailableLactation: ActiveIngredientRecord = {
      id: "ing-no-lact",
      slug: "contoh-obat",
      inn_name: "Contoh Obat",
      usan_name: null,
      rxcui: null,
      atc_code: null,
      drug_class: null,
      indications: "Indikasi contoh.",
      adult_dosing: "500 mg tiap 8 jam.",
      pediatric_dosing: "Informasi tidak tersedia pada referensi",
      renal_hepatic_adjustment: "Informasi tidak tersedia pada referensi",
      adverse_effects: { common: [], serious: [], summary: "Informasi tidak tersedia pada referensi" },
      pregnancy_profile: null,
      lactation_profile: {
        source: "unavailable",
        status: "unavailable",
        safety_level: "Data tidak tersedia",
        summary: null,
        infant_monitoring: null,
        openfda_field: null,
        raw_text: null,
        openfda_url: null,
        accession_id: null,
        lactmed_url: null,
        url: null,
      },
      raw_openfda_interactions: null,
      source_citations: [],
      needs_review: false,
      clinical_synced_at: "2026-11-29T10:00:00.000Z",
    };

    const html = renderToStaticMarkup(
      <IngredientMonographView
        ingredient={ingredientUnavailableLactation}
        showSafetyStrip
      />,
    );

    expect(html).toContain('data-lactation-status="unavailable"');
    expect(html).toContain("Menyusui:");
    expect(html).toContain("Data tidak tersedia");
    expect(html).not.toContain("bg-clinical-safe-bg");
  });

  it("hides internal RxNav/RxNorm citations and RxCUI badges from user-facing UI", () => {
    const html = renderToStaticMarkup(
      <ClinicalSafetyStrip
        tgaCategory="A"
        verifiedSources={["RxNav / RxNorm", "openFDA", "NCBI LactMed"]}
      />,
    );

    expect(html).not.toContain("RxNav");
    expect(html).not.toContain("RxNorm");
    expect(html).toContain("openFDA");
    expect(html).toContain("NCBI LactMed");
  });
});
