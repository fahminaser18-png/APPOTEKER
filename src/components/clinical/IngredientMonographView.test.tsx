import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { DrugCombinationTabs } from "@/components/clinical/DrugCombinationTabs";
import { GenericDetailView } from "@/components/clinical/GenericDetailView";
import {
  IngredientMonographView,
  classifyRenalHepaticStatus,
  resolveMonographScopeKey,
  resolveMonographSectionCitations,
} from "@/components/clinical/IngredientMonographView";
import { MonographAccordionCard } from "@/components/clinical/MonographAccordionCard";
import {
  SectionCitationFooter,
  SourceCitationBadge,
} from "@/components/clinical/SourceCitationBadge";
import { AppShell } from "@/components/layout/AppShell";
import { createEmptyDailyUsageMap } from "@/lib/auth/features";
import type { GenericDetailData } from "@/lib/services/drug-detail";
import type { ActiveIngredientRecord } from "@/lib/services/drug-lazy-cache";

const mockPush = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush, refresh: vi.fn() }),
  usePathname: () => "/",
}));

vi.mock("@/components/providers/account-provider", () => ({
  useAccount: () => ({
    user: {
      id: "user-1",
      email: "apoteker@klinik.id",
      fullName: "apt. Nadia",
      role: "user",
      tier: "free",
      isProActive: false,
      proExpiresAt: null,
      dailyLimit: 3,
      resetAt: "00:00 WIB",
      dailyUsage: createEmptyDailyUsageMap(),
    },
    isLoading: false,
    isSigningOut: false,
    hasByokKey: true,
    maskedByokKey: "AIza••••••1234",
    byokModalOpen: false,
    byokModalReason: null,
    openByokModal: vi.fn(),
    closeByokModal: vi.fn(),
    saveVerifiedByokKey: vi.fn(),
    removeByokKey: vi.fn(),
    getFeatureQuota: () => createEmptyDailyUsageMap().drug_info,
    updateFeatureQuota: vi.fn(),
    refreshAccount: vi.fn(),
    signOut: vi.fn(),
  }),
}));

describe("Full-width AppShell & DrugCombinationTabs layout", () => {
  it("renders AppShell desktop header and main at full width without max-w-[1440px] cap", () => {
    const html = renderToStaticMarkup(
      <AppShell>
        <div>Workspace Content</div>
      </AppShell>,
    );

    expect(html).not.toContain("max-w-[1440px]");
    expect(html).toContain("w-full");
    expect(html).toContain("px-4 sm:px-6 md:px-8");
  });

  it("distributes 2-4 DrugCombinationTabs evenly across full width without side gaps", () => {
    const html2 = renderToStaticMarkup(
      <DrugCombinationTabs
        ingredients={[
          { id: "1", slug: "pseudoephedrine-oral", innName: "Pseudoephedrine", strengthLabel: "30 mg" },
          { id: "2", slug: "triprolidine-oral", innName: "Triprolidine", strengthLabel: "1.25 mg" },
        ]}
      />,
    );
    expect(html2).toContain("grid-cols-2");
    expect(html2).toContain("grid w-full");
    expect(html2).not.toContain("w-max");
    expect(html2).not.toContain("group-data-horizontal/tabs:h-9");
    expect(html2).toMatch(/role="tablist"[^>]*class="[^"]*\bgrid w-full grid-cols-2\b/);
    expect(html2).not.toMatch(/role="tablist"[^>]*class="[^"]*\binline-flex\b/);
    expect(html2).toMatch(/role="tab"[^>]*class="[^"]*\bmin-w-0\b[^"]*\boverflow-hidden\b/);

    const html3 = renderToStaticMarkup(
      <DrugCombinationTabs
        ingredients={[
          { id: "1", slug: "paracetamol-oral", innName: "Paracetamol", strengthLabel: "500 mg" },
          { id: "2", slug: "caffeine-oral", innName: "Caffeine", strengthLabel: "50 mg" },
          { id: "3", slug: "chlorpheniramine-oral", innName: "Chlorpheniramine", strengthLabel: "2 mg" },
        ]}
      />,
    );
    expect(html3).toContain("grid-cols-3");
    expect(html3).not.toContain("w-max");

    const html4 = renderToStaticMarkup(
      <DrugCombinationTabs
        ingredients={[
          { id: "1", slug: "paracetamol-oral", innName: "Paracetamol", strengthLabel: "500 mg" },
          { id: "2", slug: "pseudoephedrine-oral", innName: "Pseudoephedrine", strengthLabel: "30 mg" },
          { id: "3", slug: "dextromethorphan-oral", innName: "Dextromethorphan", strengthLabel: "15 mg" },
          { id: "4", slug: "chlorpheniramine-oral", innName: "Chlorpheniramine", strengthLabel: "2 mg" },
        ]}
      />,
    );
    expect(html4).toContain("grid-cols-2 sm:grid-cols-4");
    expect(html4).not.toContain("w-max");
  });

  it("falls back to horizontal scrollable tabs when there are more than 4 ingredients", () => {
    const html5 = renderToStaticMarkup(
      <DrugCombinationTabs
        ingredients={[
          { id: "1", slug: "ing-1", innName: "Ingredient 1" },
          { id: "2", slug: "ing-2", innName: "Ingredient 2" },
          { id: "3", slug: "ing-3", innName: "Ingredient 3" },
          { id: "4", slug: "ing-4", innName: "Ingredient 4" },
          { id: "5", slug: "ing-5", innName: "Ingredient 5" },
        ]}
      />,
    );
    expect(html5).toContain("w-max");
    expect(html5).toContain("flex-none");
    expect(html5).not.toContain("grid-cols-");
  });
});

function buildV2IngredientFixture(
  overrides: Partial<ActiveIngredientRecord> = {},
): ActiveIngredientRecord {
  return {
    id: "ing-paracetamol-oral",
    slug: "paracetamol-oral",
    base_name_norm: "paracetamol",
    route_group: "oral",
    route_label_id: "Oral",
    inn_name: "Paracetamol",
    usan_name: "Acetaminophen",
    rxcui: "161",
    atc_code: "N02BE01",
    drug_class: "Analgesik & Antipiretik",
    indications: "Meredakan demam dan nyeri ringan hingga sedang.",
    adult_dosing: "500–1000 mg tiap 4–6 jam sesuai kebutuhan; maksimal 4000 mg/hari.",
    pediatric_dosing: "Informasi tidak tersedia pada referensi",
    renal_hepatic_adjustment:
      "Hindari atau batasi dosis maksimal <= 2000 mg/hari pada gangguan hati berat.",
    adverse_effects: {
      common: ["Mual ringan", "Ruam kulit"],
      serious: ["Hepatotoksisitas berat pada overdosis > 4000 mg/hari"],
      summary: "Umumnya ditoleransi dengan baik pada dosis terapeutik.",
    },
    pregnancy_profile: {
      source: "TGA Australia",
      category: "A",
      safety_statement: "Aman digunakan pada kehamilan pada dosis terapeutik.",
      fda: {
        format: "pllr",
        category: null,
        risk_summary_id:
          "Data observasional tidak menunjukkan peningkatan risiko malformasi mayor.",
        raw_text: "Published epidemiological studies have not established a clear association.",
        source_url:
          "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=pcm-oral-1#section-8.1",
      },
    },
    lactation_profile: {
      source: "lactmed",
      status: "caution",
      safety_level: "Waspada",
      summary: "Diekskresikan ke dalam ASI dalam jumlah kecil; pantau bayi.",
      infant_monitoring: "Pantau ruam atau mengantuk pada bayi.",
      openfda_field: null,
      raw_text: null,
      openfda_url: null,
      accession_id: "NBK501194",
      lactmed_url: "https://www.ncbi.nlm.nih.gov/books/NBK501194/",
      url: "https://www.ncbi.nlm.nih.gov/books/NBK501194/",
    },
    raw_openfda_interactions: null,
    source_citations: [
      {
        source: "Drugs.com",
        url: "https://www.drugs.com/dosage/acetaminophen.html",
        note: "Adult & Pediatric Dosage",
      },
      {
        source: "openFDA",
        url: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=pcm-oral-1",
        note: "US FDA Drug Label",
      },
      {
        source: "TGA Australia",
        url: "https://www.tga.gov.au/products/medicines/find-information-about-medicine/prescribing-medicines-pregnancy-database",
      },
      {
        source: "NCBI LactMed",
        url: "https://www.ncbi.nlm.nih.gov/books/NBK501194/",
        note: "NBK501194",
      },
    ],
    dosing_profile: {
      sourceTier: "drugs_com",
      completeness: "complete",
      adultRegimens: [
        {
          indication: "Demam dan nyeri ringan-sedang",
          route: "Oral",
          dose: "500–1000 mg",
          interval: "tiap 4–6 jam",
          maxDose: "4000 mg/hari",
          notes: "Kurangi batas harian menjadi 2000 mg/hari pada pasien dengan risiko gangguan hati.",
        },
      ],
      pediatricRegimens: [],
      renalHepaticSummary: null,
      isCuratedVerified: false,
      verifiedBy: null,
      verifiedAt: null,
      rejectedOpenFdaCombo: false,
    },
    section_citations: {
      indications: [
        {
          source: "DailyMed / US FDA",
          sectionLabel: "Indications & Usage",
          url: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=pcm-oral-1#section-1",
          tier: "openfda_dailymed",
        },
      ],
      adult_dosing: [
        {
          source: "Drugs.com",
          sectionLabel: "Adult Dosage",
          url: "https://www.drugs.com/dosage/acetaminophen.html",
          tier: "drugs_com",
          quoteSnippet: "Usual Adult Dose for Fever: 325 to 650 mg every 4 to 6 hours or 1000 mg 3 to 4 times a day.",
        },
      ],
      pediatric_dosing: [
        {
          source: "Drugs.com",
          sectionLabel: "Pediatric Dosage",
          url: "https://www.drugs.com/dosage/acetaminophen.html#pediatric",
          tier: "drugs_com",
        },
      ],
      renal_hepatic_adjustment: [
        {
          source: "Drugs.com",
          sectionLabel: "Liver Dose Adjustments",
          url: "https://www.drugs.com/dosage/acetaminophen.html#liver",
          tier: "drugs_com",
        },
      ],
      adverse_effects: [
        {
          source: "DailyMed / US FDA",
          sectionLabel: "Adverse Reactions",
          url: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=pcm-oral-1#section-6",
          tier: "openfda_dailymed",
        },
      ],
      pregnancy_tga: [
        {
          source: "TGA Australia",
          sectionLabel: "Prescribing Medicines in Pregnancy",
          url: "https://www.tga.gov.au/products/medicines/find-information-about-medicine/prescribing-medicines-pregnancy-database",
          tier: "tga",
        },
      ],
      pregnancy_fda: [
        {
          source: "DailyMed / US FDA",
          sectionLabel: "Pregnancy (PLLR)",
          url: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=pcm-oral-1#section-8.1",
          tier: "openfda_dailymed",
        },
      ],
      lactation: [
        {
          source: "NCBI LactMed",
          sectionLabel: "NBK501194",
          url: "https://www.ncbi.nlm.nih.gov/books/NBK501194/",
          tier: "lactmed",
        },
      ],
    },
    monograph_schema_version: 2,
    needs_review: true,
    clinical_synced_at: "2026-12-20T08:00:00.000Z",
    ...overrides,
  };
}

describe("SectionCitationFooter & MonographAccordionCard primitives", () => {
  it("renders verified clickable citations with source · sectionLabel and strictly blocks unsafe URLs", () => {
    const html = renderToStaticMarkup(
      <SectionCitationFooter
        citations={[
          {
            source: "Drugs.com",
            sectionLabel: "Adult Dosage",
            url: "https://www.drugs.com/dosage/acetaminophen.html",
            tier: "drugs_com",
            quoteSnippet: "500 to 1000 mg every 4 to 6 hours.",
          },
          {
            source: "Malicious Source",
            sectionLabel: "XSS Attempt",
            url: "javascript:alert(1)",
            tier: "drugs_com",
          },
          {
            source: "Data URI Source",
            sectionLabel: "Data Attempt",
            url: "data:text/html,<script>alert(1)</script>",
            tier: "openfda_dailymed",
          },
        ]}
      />,
    );

    expect(html).toContain("Sumber terverifikasi");
    expect(html).toContain("Drugs.com · Adult Dosage");
    expect(html).toContain('href="https://www.drugs.com/dosage/acetaminophen.html"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).not.toContain("500 to 1000 mg every 4 to 6 hours.");
    expect(html).not.toMatch(/<p[\s>]/i);
    expect(html).not.toContain("“");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("Malicious Source");
    expect(html).not.toContain("Data URI Source");
  });

  it("renders MonographAccordionCard collapsed by default with accessible button, hidden region, status pill, and citations", () => {
    const html = renderToStaticMarkup(
      <MonographAccordionCard
        id="dosis-dewasa-test"
        title="Dosis dewasa"
        isOpen={false}
        onToggle={() => {}}
        statusLabel="1 indikasi · Drugs.com Dosage"
        statusTone="info"
        citations={[
          {
            source: "Drugs.com",
            sectionLabel: "Adult Dosage",
            url: "https://www.drugs.com/dosage/acetaminophen.html",
            tier: "drugs_com",
          },
        ]}
      >
        <p>Isi dosis dewasa untuk SSR</p>
      </MonographAccordionCard>,
    );

    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-controls="dosis-dewasa-test-panel"');
    expect(html).toContain('id="dosis-dewasa-test-panel"');
    expect(html).toContain('role="region"');
    expect(html).toMatch(/id="dosis-dewasa-test-panel"[^>]*hidden=""/);
    expect(html).toContain("1 indikasi · Drugs.com Dosage");
    expect(html).toContain("Isi dosis dewasa untuk SSR");
    expect(html).toContain("Drugs.com · Adult Dosage");
  });
});

describe("IngredientMonographView collapsible accordion, equal 50/50 grid, per-card citations & structured dosing", () => {
  it("defaults all 8 monograph cards to collapsed with hidden SSR panels, status pills, and control bar buttons", () => {
    const ingredient = buildV2IngredientFixture();
    const html = renderToStaticMarkup(
      <IngredientMonographView ingredient={ingredient} showSafetyStrip />,
    );

    const expectedSectionTitles = [
      "Indikasi klinis",
      "Dosis dewasa",
      "Dosis anak (pediatrik)",
      "Penyesuaian ginjal &amp; hati",
      "Efek samping umum &amp; serius",
      "Keamanan kehamilan (TGA Australia &amp; US FDA)",
      "Keamanan Menyusui",
      "Referensi &amp; sitasi klinis",
    ];

    for (const title of expectedSectionTitles) {
      expect(html).toContain(title);
    }

    // All 8 accordion buttons start collapsed
    const expandedFalseMatches = html.match(/aria-expanded="false"/g) ?? [];
    expect(expandedFalseMatches.length).toBe(8);
    expect(html).not.toContain('aria-expanded="true"');

    // All 8 region panels preserve SSR content inside native hidden attribute
    const hiddenRegionMatches = html.match(/role="region"[^>]*hidden=""/g) ?? [];
    expect(hiddenRegionMatches.length).toBe(8);

    // Concise 1-line status pills on headers
    expect(html).toContain("1 indikasi · Drugs.com Dosage");
    expect(html).toContain("Tidak tersedia");
    expect(html).toContain("2 umum · 1 serius");
    expect(html).toContain("TGA: A · FDA: PLLR");
    expect(html).toContain("Menyusui: Waspada");

    // Top control bar actions
    expect(html).toContain("Buka semua");
    expect(html).toContain("Perbarui referensi");
  });

  it("keeps ClinicalSafetyStrip and needs_review alert permanently visible outside hidden panels", () => {
    const ingredient = buildV2IngredientFixture({ needs_review: true });
    const html = renderToStaticMarkup(
      <IngredientMonographView ingredient={ingredient} showSafetyStrip />,
    );

    const safetyStripIndex = html.indexOf("Ringkasan keamanan klinis obat");
    const needsReviewIndex = html.indexOf("Perlu verifikasi angka dosis oleh apoteker");
    const firstHiddenRegionIndex = html.indexOf('role="region"');

    expect(safetyStripIndex).toBeGreaterThan(-1);
    expect(needsReviewIndex).toBeGreaterThan(-1);
    expect(firstHiddenRegionIndex).toBeGreaterThan(-1);
    expect(safetyStripIndex).toBeLessThan(firstHiddenRegionIndex);
    expect(needsReviewIndex).toBeLessThan(firstHiddenRegionIndex);
  });

  it("uses equal 50/50 lg:grid-cols-2 items-start for paired cards with zero lg:col-span-5 / lg:col-span-7 zig-zag", () => {
    const ingredient = buildV2IngredientFixture();
    const html = renderToStaticMarkup(
      <IngredientMonographView ingredient={ingredient} showSafetyStrip />,
    );

    expect(html).toContain("grid grid-cols-1 items-start gap-4 lg:grid-cols-2");
    expect(html).not.toContain("lg:col-span-5");
    expect(html).not.toContain("lg:col-span-7");
    expect(html).not.toContain("lg:grid-cols-12");
  });

  it("renders per-card clickable verified citations and structured font-mono tabular-nums dosing regimens", () => {
    const ingredient = buildV2IngredientFixture({
      dosing_profile: {
        sourceTier: "drugs_com",
        completeness: "partial",
        adultRegimens: [
          {
            indication: "Demam dan nyeri ringan-sedang",
            route: "Oral",
            dose: "500–1000 mg",
            interval: "tiap 4–6 jam",
            maxDose: "4000 mg/hari",
            notes: "Batasi 2000 mg/hari pada gangguan hati.",
          },
        ],
        pediatricRegimens: [
          {
            indication: "Demam pediatrik",
            route: "Oral",
            dose: "10–15 mg/kgBB",
            interval: "tiap 4–6 jam",
            maxDose: "75 mg/kgBB/hari",
            notes: null,
          },
        ],
        renalHepaticSummary: null,
        isCuratedVerified: false,
        verifiedBy: null,
        verifiedAt: null,
        rejectedOpenFdaCombo: false,
      },
      pediatric_dosing: "10–15 mg/kgBB tiap 4–6 jam; maks 75 mg/kgBB/hari.",
    });

    const html = renderToStaticMarkup(
      <IngredientMonographView ingredient={ingredient} />,
    );

    // Per-card clickable citations
    expect(html).toContain("DailyMed / US FDA · Indications &amp; Usage");
    expect(html).toContain("Drugs.com · Adult Dosage");
    expect(html).toContain("Drugs.com · Pediatric Dosage");
    expect(html).toContain("Drugs.com · Liver Dose Adjustments");
    expect(html).toContain("DailyMed / US FDA · Adverse Reactions");
    expect(html).toContain("TGA Australia · Prescribing Medicines in Pregnancy");
    expect(html).toContain("DailyMed / US FDA · Pregnancy (PLLR)");
    expect(html).toContain("NCBI LactMed · NBK501194");

    // Structured per-indication dosing with font-mono tabular-nums
    expect(html).toContain("Demam dan nyeri ringan-sedang");
    expect(html).toMatch(/font-mono[^>]*tabular-nums[^>]*>500–1000 mg · tiap 4–6 jam</);
    expect(html).toMatch(/font-mono[^>]*tabular-nums[^>]*>4000 mg\/hari</);
    expect(html).toContain("Demam pediatrik");
    expect(html).toMatch(/font-mono[^>]*tabular-nums[^>]*>10–15 mg\/kgBB · tiap 4–6 jam</);
    expect(html).toMatch(/font-mono[^>]*tabular-nums[^>]*>75 mg\/kgBB\/hari</);

    // Partial completeness inline warning
    expect(html).toContain("parsial");

    // Anti-slop discipline
    expect(html).not.toMatch(/[💊🚀✨🔥⚠️✅]/u);
    expect(html).not.toContain("uppercase");
    expect(html).not.toContain("tracking-wider");
    expect(html).not.toContain("slate-");
  });

  it("derives deterministic per-card clickable fallback citations for v1 cached ingredients without section_citations", () => {
    const v1Ingredient = buildV2IngredientFixture({
      monograph_schema_version: 1,
      dosing_profile: null,
      section_citations: undefined,
    });

    const html = renderToStaticMarkup(
      <IngredientMonographView ingredient={v1Ingredient} />,
    );

    expect(html).toContain('href="https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=pcm-oral-1"');
    expect(html).toContain('href="https://www.tga.gov.au/products/medicines/find-information-about-medicine/prescribing-medicines-pregnancy-database"');
    expect(html).toContain('href="https://www.ncbi.nlm.nih.gov/books/NBK501194/"');
    expect(html).toContain("Sumber terverifikasi");
  });

  it("wraps DosagePresentationsCard inside GenericDetailView in a collapsed MonographAccordionCard", () => {
    const detailData: GenericDetailData = {
      ingredient: buildV2IngredientFixture(),
      synonyms: ["Acetaminophen"],
      presentations: [
        { dosageForm: "Tablet", strengths: ["500 mg"], productCount: 12 },
        { dosageForm: "Sirup", strengths: ["120 mg/5 mL"], productCount: 5 },
      ],
      siblingRoutes: [],
    };

    const html = renderToStaticMarkup(<GenericDetailView data={detailData} />);

    expect(html).toContain("Bentuk sediaan &amp; kekuatan lazim");
    expect(html).toContain("2 kelompok sediaan");
    // 1 DosagePresentationsCard + 8 IngredientMonographView accordion cards = 9 collapsed buttons
    const expandedFalseMatches = html.match(/aria-expanded="false"/g) ?? [];
    expect(expandedFalseMatches.length).toBe(9);
  });

  it("renders MonographAccordionCard expanded state and blocks unsafe URLs in SourceCitationBadge & resolveMonographSectionCitations", () => {
    const openCardHtml = renderToStaticMarkup(
      <MonographAccordionCard
        id="indikasi-open"
        title="Indikasi klinis"
        isOpen={true}
        onToggle={() => {}}
        statusLabel="Tersedia"
      >
        <p>Konten terbuka</p>
      </MonographAccordionCard>,
    );

    expect(openCardHtml).toContain('aria-expanded="true"');
    expect(openCardHtml).toContain("rotate-180");
    expect(openCardHtml).not.toMatch(/id="indikasi-open-panel"[^>]*hidden=""/);

    const unsafeBadgeHtml = renderToStaticMarkup(
      <SourceCitationBadge
        source="Drugs.com"
        sectionLabel="Adult Dosage"
        url="javascript:alert(1)"
      />,
    );
    expect(unsafeBadgeHtml).toContain("Drugs.com · Adult Dosage");
    expect(unsafeBadgeHtml).not.toContain("<a ");
    expect(unsafeBadgeHtml).not.toContain("javascript:");

    const unsafeV1Ingredient = buildV2IngredientFixture({
      monograph_schema_version: 1,
      section_citations: undefined,
      source_citations: [
        { source: "RxNav / RxNorm", url: "https://rxnav.nlm.nih.gov/REST/rxcui/161" },
        { source: "Drugs.com", url: "javascript:alert(1)" },
        { source: "openFDA", url: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=safe-1" },
      ],
    });
    const resolved = resolveMonographSectionCitations(unsafeV1Ingredient);
    expect(resolved.indications).toHaveLength(1);
    expect(resolved.indications[0]?.url).toBe(
      "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=safe-1",
    );
    expect(
      Object.values(resolved)
        .flat()
        .some((c) => c.source.toLowerCase().includes("rxnav") || c.url.startsWith("javascript:")),
    ).toBe(false);
  });

  it("never falsely reassures on mixed renal/hepatic warning text and classifies fail-safe", () => {
    const mixedHepatic =
      "Gangguan ginjal: tidak diperlukan penyesuaian dosis. Gangguan hati berat: kurangi dosis 50% / hindari.";
    expect(classifyRenalHepaticStatus(mixedHepatic)).toEqual({
      label: "Perlu perhatian",
      tone: "warning",
      accentTone: "warning",
    });

    const mixedRenalThreshold =
      "Gangguan ginjal ringan: tidak perlu penyesuaian; CrCl < 30 mL/menit: kurangi dosis.";
    expect(classifyRenalHepaticStatus(mixedRenalThreshold)).toEqual({
      label: "Perlu perhatian",
      tone: "warning",
      accentTone: "warning",
    });

    const pureThreshold = "CrCl < 30 mL/menit: perpanjang interval menjadi tiap 12 jam.";
    expect(classifyRenalHepaticStatus(pureThreshold)).toEqual({
      label: "Perlu perhatian",
      tone: "warning",
      accentTone: "warning",
    });

    const unambiguousNoAdjustment =
      "Tidak diperlukan penyesuaian dosis pada gangguan ginjal maupun hati.";
    expect(classifyRenalHepaticStatus(unambiguousNoAdjustment)).toEqual({
      label: "Tidak perlu penyesuaian",
      tone: "neutral",
    });

    expect(classifyRenalHepaticStatus("Informasi tidak tersedia pada referensi")).toEqual({
      label: "Tidak tersedia",
      tone: "neutral",
    });

    const html = renderToStaticMarkup(
      <IngredientMonographView
        ingredient={buildV2IngredientFixture({
          renal_hepatic_adjustment: mixedHepatic,
        })}
      />,
    );
    expect(html).toContain("Perlu perhatian");
    expect(html).not.toContain("Tidak perlu penyesuaian");
    expect(html).toContain("border-l-clinical-warning");
  });

  it("keeps ARIA landmarks clean without nested regions, truncates pill text via inner span, and renders empty fallback for RxNav-only citations", () => {
    const cardHtml = renderToStaticMarkup(
      <MonographAccordionCard
        id="aria-test"
        title="Dosis dewasa"
        isOpen={false}
        onToggle={() => {}}
        statusLabel="3 indikasi · Drugs.com Dosage"
        citations={[
          {
            source: "Drugs.com",
            sectionLabel: "Adult Dosage",
            url: "https://www.drugs.com/dosage/acetaminophen.html",
            tier: "drugs_com",
          },
        ]}
      >
        <p>Isi dosis</p>
      </MonographAccordionCard>,
    );

    // Outer container must not create a duplicate region landmark with aria-labelledby
    expect(cardHtml).not.toContain('<section aria-labelledby="aria-test-heading"');
    const labelledByMatches = cardHtml.match(/aria-labelledby="aria-test-heading"/g) ?? [];
    expect(labelledByMatches).toHaveLength(1);

    // Ellipsis truncation belongs on an inner span, not the inline-flex container
    expect(cardHtml).not.toMatch(/data-status-pill="true"[^>]*\btruncate\b/);
    expect(cardHtml).toMatch(/data-status-pill="true"[^>]*><span[^>]*\btruncate\b[^>]*>3 indikasi · Drugs\.com Dosage<\/span>/);

    // SectionCitationFooter must not put aria-label on a generic div
    expect(cardHtml).not.toContain('<div aria-label="Sumber terverifikasi bagian ini"');
    expect(cardHtml).toContain("<footer");

    // RxNav-only source_citations must show fallback text instead of an empty blank body
    const rxNavOnlyIngredient = buildV2IngredientFixture({
      source_citations: [
        { source: "RxNav / RxNorm", url: "https://rxnav.nlm.nih.gov/REST/rxcui/161" },
      ],
    });
    const rxNavHtml = renderToStaticMarkup(
      <IngredientMonographView ingredient={rxNavOnlyIngredient} />,
    );
    expect(rxNavHtml).toContain("Belum tersedia");
    expect(rxNavHtml).toContain(
      "Tautan referensi primer tampil setelah sinkronisasi monografi selesai",
    );
  });

  it("derives stable prop-scoped monograph keys invariant to route-resolved row ID changes", () => {
    const propIngredient = buildV2IngredientFixture({
      id: "ing-legacy-unspecified",
      route_group: "unspecified",
    });
    expect(resolveMonographScopeKey(propIngredient, "oral")).toBe(
      "ing-legacy-unspecified:oral",
    );
    expect(resolveMonographScopeKey(propIngredient, undefined)).toBe(
      "ing-legacy-unspecified:unspecified",
    );

    // Even when a route-specific row replaces the displayed ingredient, scoping to propIngredient stays stable
    const anotherTabIngredient = buildV2IngredientFixture({
      id: "ing-other-tab",
      route_group: "oral",
    });
    expect(resolveMonographScopeKey(anotherTabIngredient, "oral")).toBe(
      "ing-other-tab:oral",
    );
    expect(resolveMonographScopeKey(propIngredient, "oral")).not.toBe(
      resolveMonographScopeKey(anotherTabIngredient, "oral"),
    );
  });

  it("renders all dosing indications inside a single vertically scrollable card container and shows accurate per-card source label for pediatric Drugs.com citations", () => {
    const manyAdultRegimens = Array.from({ length: 8 }, (_, idx) => ({
      indication: `Indikasi dewasa ${idx + 1}`,
      route: "Oral",
      dose: `${(idx + 1) * 100} mg`,
      interval: "tiap 6–8 jam",
      maxDose: "3200 mg/hari",
      notes: null,
    }));

    const ingredient = buildV2IngredientFixture({
      dosing_profile: {
        sourceTier: "openfda_dailymed",
        completeness: "complete",
        adultRegimens: manyAdultRegimens,
        pediatricRegimens: [
          {
            indication: "Demam anak",
            route: "Oral",
            dose: "5–10 mg/kg",
            interval: "tiap 6–8 jam",
            maxDose: "40 mg/kg/hari",
            notes: null,
          },
        ],
        renalHepaticSummary: null,
        isCuratedVerified: false,
        verifiedBy: null,
        verifiedAt: null,
        rejectedOpenFdaCombo: false,
      },
      section_citations: {
        adult_dosing: [
          {
            source: "US FDA / DailyMed",
            sectionLabel: "Dosage and Administration",
            url: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=ibu-1",
            tier: "openfda_dailymed",
          },
        ],
        pediatric_dosing: [
          {
            source: "Drugs.com Dosage",
            sectionLabel: "Usual Pediatric Dose",
            url: "https://www.drugs.com/dosage/ibuprofen.html",
            tier: "drugs_com",
          },
        ],
      },
    });

    const html = renderToStaticMarkup(
      <IngredientMonographView ingredient={ingredient} />,
    );

    // All 8 adult indications rendered inside ONE bounded scrollable container
    for (let i = 1; i <= 8; i++) {
      expect(html).toContain(`Indikasi dewasa ${i}`);
    }
    expect(html).toContain("overflow-y-auto");
    expect(html).toContain("overscroll-contain");
    expect(html).toContain("max-h-[26rem]");
    expect(html).toMatch(/gulir ke bawah/i);

    // Pediatric card pill uses its own citation source (Drugs.com Dosage), not openFDA
    expect(html).toContain("1 indikasi · Drugs.com Dosage");
    expect(html).not.toContain("1 indikasi · US FDA / DailyMed");
  });
});
