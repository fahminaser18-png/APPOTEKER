import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  DiscoveredBrandVariantsSection,
  DrugSearchWorkspace,
  resolveBrandDiscoveryFallbackNotice,
  type DiscoveredBrandVariantsPayload,
} from "@/components/clinical/DrugSearchWorkspace";
import { GenericDetailView } from "@/components/clinical/GenericDetailView";
import { CatalogSourceBadge } from "@/components/clinical/SourceCitationBadge";
import { createEmptyDailyUsageMap } from "@/lib/auth/features";
import type { GenericDetailData } from "@/lib/services/drug-detail";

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

describe("DrugSearchWorkspace default tab & route UI", () => {
  it("activates Mode Generik by default and places Mode Generik first before Mode Merek", () => {
    const html = renderToStaticMarkup(<DrugSearchWorkspace />);

    const genericTabIndex = html.indexOf("Mode Generik");
    const brandTabIndex = html.indexOf("Mode Merek");
    expect(genericTabIndex).toBeGreaterThan(-1);
    expect(brandTabIndex).toBeGreaterThan(-1);
    expect(genericTabIndex).toBeLessThan(brandTabIndex);

    // Tab Mode Generik wajib aktif (aria-selected="true" / data-state="active")
    expect(html).toMatch(
      /role="tab"[^>]*aria-selected="true"[^>]*data-state="active"[^>]*>[\s\S]*?Mode Generik/,
    );
    expect(html).toMatch(
      /role="tab"[^>]*aria-selected="false"[^>]*data-state="inactive"[^>]*>[\s\S]*?Mode Merek/,
    );
    // Input placeholder default sesuai Mode Generik
    expect(html).toContain("Ketik nama zat aktif generik");
    // Elemen pengantar & 2 card panduan idle telah dihapus
    expect(html).not.toContain(
      "Cari merek lokal, cek keamanan kehamilan dan menyusui",
    );
    expect(html).not.toContain(
      "Mendukung perbedaan ejaan internasional dan sinonim klinis",
    );
    expect(html).not.toContain("Alur penelusuran monografi");
    expect(html).not.toContain("Skrining interaksi resep");
    expect(html).not.toContain("Buka Cek Interaksi");
    expect(html).not.toContain("aria-describedby=");
  });

  it("supports switching initialMode explicitly to brand via URL query state", () => {
    const html = renderToStaticMarkup(<DrugSearchWorkspace initialMode="brand" />);

    expect(html).toMatch(
      /role="tab"[^>]*aria-selected="true"[^>]*data-state="active"[^>]*>[\s\S]*?Mode Merek/,
    );
    expect(html).toContain("Ketik nama merek dagang");
  });

  it("renders prominent active route badge, sibling route switcher chip, and honest TGA topical route note on GenericDetailView", () => {
    const detailData: GenericDetailData = {
      ingredient: {
        id: "ing-keto-topical",
        slug: "ketoconazole-topical",
        base_name_norm: "ketoconazole",
        route_group: "topical",
        route_label_id: "Topikal",
        inn_name: "Ketoconazole",
        usan_name: "Ketoconazole",
        rxcui: "6135",
        atc_code: "D01AC08",
        drug_class: "Antijamur Azol Topikal",
        indications: "Pengobatan topikal tinea corporis, tinea cruris, dan dermatitis seboroik.",
        adult_dosing: "Oleskan krim 2% sekali sehari selama 2 minggu.",
        pediatric_dosing: "Informasi tidak tersedia pada referensi",
        renal_hepatic_adjustment: "Informasi tidak tersedia pada referensi",
        adverse_effects: {
          common: ["Iritasi lokal", "Pruritus"],
          serious: [],
          summary: "Absorpsi sistemik minimal.",
        },
        pregnancy_profile: {
          source: "TGA Australia",
          category: "B3",
          safety_statement: "Data studi hewan terbatas pada paparan sistemik.",
          fda: {
            format: "legacy_letter",
            category: "C",
            risk_summary_id: "Absorpsi sistemik setelah aplikasi topikal pada kulit utuh sangat minimal.",
            raw_text: "Pregnancy Category C. Systemic absorption is minimal after topical use.",
            source_url: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=keto-top",
          },
        },
        lactation_profile: {
          source: "lactmed",
          status: "safe",
          safety_level: "Aman",
          summary: "Absorpsi sistemik ketokonazol topikal minimal sehingga aman selama menyusui.",
          infant_monitoring: null,
          openfda_field: null,
          raw_text: null,
          openfda_url: null,
          accession_id: "NBK501200",
          lactmed_url: "https://www.ncbi.nlm.nih.gov/books/NBK501200/",
          url: "https://www.ncbi.nlm.nih.gov/books/NBK501200/",
        },
        raw_openfda_interactions: null,
        source_citations: [
          { source: "TGA Australia", url: "https://www.tga.gov.au" },
          { source: "openFDA", url: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=keto-top" },
        ],
        needs_review: false,
        clinical_synced_at: "2026-12-01T00:00:00.000Z",
      },
      synonyms: ["Ketokonazol"],
      presentations: [{ dosageForm: "Krim", strengths: ["2 %"], productCount: 3 }],
      siblingRoutes: [
        {
          routeGroup: "oral",
          routeLabelId: "Oral",
          slug: "ketoconazole-oral",
          isCachedInDb: true,
          hasClinicalProfile: true,
        },
      ],
    };

    const html = renderToStaticMarkup(<GenericDetailView data={detailData} />);

    // Active route badge next to drug name
    expect(html).toContain('data-active-route="topical"');
    expect(html).toContain("Topikal");
    expect(html).toContain("Ketoconazole");

    // Quick-switch chip to sibling route
    expect(html).toContain("Lihat sediaan Oral");
    expect(html).toContain('href="/obat/generik/ketoconazole-oral"');

    // Honest TGA route-context note for topical/local dosage forms
    expect(html).toContain("Catatan konteks rute");
    expect(html).toContain("absorpsi sistemik");

    // Anti-slop: no emojis
    expect(html).not.toMatch(/[💊🚀✨🔥⚠️✅]/u);
  });

  it("renders multi-route discovered brand variants with KFA Kemenkes external link badge and separated route labels", () => {
    const kfaUrl = "https://satusehat.kemkes.go.id/kfa-browser/farmasi/93001234";
    const payload: DiscoveredBrandVariantsPayload = {
      query: "Nizoral",
      sourceOrigin: "kfa_lazy_cache",
      sourceUrl: kfaUrl,
      fromCache: false,
      products: [
        {
          product: {
            id: "prod-nizoral-tab",
            slug: "nizoral-tablet",
            source_key: "kfa_lazy_cache:nizoral-tablet:111",
            source_type: "indeks_obat_2021",
            source_origin: "kfa_lazy_cache",
            source_url: kfaUrl,
            kfa_code: "93001234",
            verified_at: "2026-12-17T00:00:00.000Z",
            brand_name: "Nizoral Tablet",
            manufacturer: "Taisho Pharmaceutical",
            dosage_form: "Tablet",
            packaging: null,
            nie_bpom: "DKL1124401210A1",
            is_generic_branded: false,
            registration_status: "Aktif",
          },
          routeGroup: "oral",
          routeLabelId: "Oral",
          ingredients: [
            {
              strength_value: 200,
              strength_unit: "mg",
              ingredient: {
                id: "ing-keto-oral",
                slug: "ketoconazole-oral",
                base_name_norm: "ketoconazole",
                route_group: "oral",
                route_label_id: "Oral",
                inn_name: "Ketoconazole",
                usan_name: "Ketoconazole",
                rxcui: "6135",
                atc_code: "J02AB02",
                drug_class: "Antijamur Azol Sistemik",
                indications: "Infeksi jamur sistemik.",
                adult_dosing: "200 mg sekali sehari.",
                pediatric_dosing: "Informasi tidak tersedia pada referensi",
                renal_hepatic_adjustment: "Pantau fungsi hati.",
                adverse_effects: null,
                pregnancy_profile: { source: "TGA Australia", category: "B3" },
                lactation_profile: { source: "lactmed", status: "caution", safety_level: "Waspada" },
                raw_openfda_interactions: null,
                source_citations: [{ source: "openFDA", url: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=keto-oral" }],
                needs_review: false,
                clinical_synced_at: "2026-12-17T00:00:00.000Z",
              },
            },
          ],
        },
        {
          product: {
            id: "prod-nizoral-krim",
            slug: "nizoral-krim",
            source_key: "kfa_lazy_cache:nizoral-krim:222",
            source_type: "indeks_obat_2021",
            source_origin: "kfa_lazy_cache",
            source_url: kfaUrl,
            kfa_code: null,
            verified_at: "2026-12-17T00:00:00.000Z",
            brand_name: "Nizoral Krim",
            manufacturer: "Taisho Pharmaceutical",
            dosage_form: "Krim",
            packaging: null,
            nie_bpom: null,
            is_generic_branded: false,
            registration_status: "Aktif",
          },
          routeGroup: "topical",
          routeLabelId: "Topikal",
          ingredients: [
            {
              strength_value: 2,
              strength_unit: "%",
              ingredient: {
                id: "ing-keto-topical",
                slug: "ketoconazole-topical",
                base_name_norm: "ketoconazole",
                route_group: "topical",
                route_label_id: "Topikal",
                inn_name: "Ketoconazole",
                usan_name: "Ketoconazole",
                rxcui: "6135",
                atc_code: "D01AC08",
                drug_class: "Antijamur Azol Topikal",
                indications: "Infeksi jamur kulit superfisial.",
                adult_dosing: "Oleskan krim 2% sekali sehari.",
                pediatric_dosing: "Informasi tidak tersedia pada referensi",
                renal_hepatic_adjustment: "Absorpsi sistemik minimal.",
                adverse_effects: null,
                pregnancy_profile: { source: "TGA Australia", category: "B3" },
                lactation_profile: { source: "lactmed", status: "safe", safety_level: "Aman" },
                raw_openfda_interactions: null,
                source_citations: [{ source: "openFDA", url: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=keto-top" }],
                needs_review: false,
                clinical_synced_at: "2026-12-17T00:00:00.000Z",
              },
            },
          ],
        },
      ],
    };

    const html = renderToStaticMarkup(
      <DiscoveredBrandVariantsSection data={payload} onNavigate={vi.fn()} />,
    );

    expect(html).toContain("Nizoral Tablet");
    expect(html).toContain("Nizoral Krim");
    expect(html).toContain('data-brand-variant-route="oral"');
    expect(html).toContain('data-brand-variant-route="topical"');
    expect(html).toContain("Semua Varian");
    expect(html).toContain("KFA Kemenkes");
    expect(html).toContain(`href="${kfaUrl}"`);
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain("93001234");
    expect(html).not.toMatch(/[💊🚀✨🔥⚠️✅]/u);
  });

  it("renders Katalog Farmasi Indonesia clickable badge for Pass 2 fallback and blocks unsafe URLs", () => {
    const fallbackHtml = renderToStaticMarkup(
      <CatalogSourceBadge
        sourceType="indeks_obat_2021"
        sourceOrigin="bpom_fallback_cache"
        sourceUrl="https://cekbpom.pom.go.id/produk/DBL123"
      />,
    );
    expect(fallbackHtml).toContain("Katalog Farmasi Indonesia");
    expect(fallbackHtml).toContain('href="https://cekbpom.pom.go.id/produk/DBL123"');
    expect(fallbackHtml).toContain('target="_blank"');
    expect(fallbackHtml).toContain('rel="noopener noreferrer"');

    const unsafeHtml = renderToStaticMarkup(
      <CatalogSourceBadge
        sourceType="indeks_obat_2021"
        sourceOrigin="kfa_lazy_cache"
        sourceUrl="javascript:alert(1)"
      />,
    );
    expect(unsafeHtml).toContain("KFA Kemenkes");
    expect(unsafeHtml).not.toContain("<a ");
  });

  it("maps transient external discovery failures to honest clinical notices without developer jargon", () => {
    const tavilyDown = resolveBrandDiscoveryFallbackNotice({
      reason: "TAVILY_UNAVAILABLE",
    });
    expect(tavilyDown).not.toBeNull();
    expect(tavilyDown?.title).toBeTruthy();
    expect(tavilyDown?.message).not.toMatch(/tavily|504|endpoint|spa/i);

    const enrichTimeout = resolveBrandDiscoveryFallbackNotice({
      reason: "INGREDIENT_ENRICHMENT_EMPTY",
    });
    expect(enrichTimeout).not.toBeNull();
    expect(enrichTimeout?.message).not.toMatch(/tavily|504|endpoint|spa/i);

    const httpTimeout = resolveBrandDiscoveryFallbackNotice({
      httpStatus: 504,
    });
    expect(httpTimeout).not.toBeNull();
    expect(httpTimeout?.message).not.toMatch(/tavily|504|endpoint|spa/i);

    const rateLimited = resolveBrandDiscoveryFallbackNotice({
      httpStatus: 429,
      code: "RATE_LIMITED",
    });
    expect(rateLimited).not.toBeNull();

    // Merek yang memang tidak ditemukan di katalog eksternal tidak menampilkan banner galat
    expect(
      resolveBrandDiscoveryFallbackNotice({ reason: "NO_VERIFIED_EVIDENCE" }),
    ).toBeNull();
    expect(
      resolveBrandDiscoveryFallbackNotice({ reason: "COMPOSITION_NOT_FOUND" }),
    ).toBeNull();
  });
});
