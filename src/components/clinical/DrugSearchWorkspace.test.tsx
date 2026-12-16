import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { DrugSearchWorkspace } from "@/components/clinical/DrugSearchWorkspace";
import { GenericDetailView } from "@/components/clinical/GenericDetailView";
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
});
