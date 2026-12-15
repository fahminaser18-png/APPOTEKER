import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { DuplicationAlertCard } from "@/components/clinical/DuplicationAlertCard";
import {
  MAX_INTERACTION_DRUGS,
  addInteractionBuilderItem,
  buildBrandBuilderItem,
  buildGenericBuilderItem,
  buildManualBuilderItem,
  formatInteractionSummaryForClipboard,
  mapInteractionApiError,
  mergeRetriedPairIntoResult,
  removeInteractionBuilderItem,
  selectFocusedDisplayReferenceLinks,
  sortReferenceLinksForDisplay,
  toInteractionCheckPayload,
  type InteractionBuilderItem,
} from "@/components/clinical/interaction-helpers";
import { InteractionCard } from "@/components/clinical/InteractionCard";
import {
  InteractionByokGateNotice,
  InteractionCheckerWorkspace,
  InteractionQuotaExceededNotice,
} from "@/components/clinical/InteractionCheckerWorkspace";
import { DesktopSidebar } from "@/components/layout/DesktopSidebar";
import { createEmptyDailyUsageMap } from "@/lib/auth/features";
import type {
  ActiveIngredientDuplication,
  InteractionCheckResponse,
  InteractionPairOutcome,
} from "@/lib/clinical/interaction-engine";
import type {
  BrandSearchItem,
  GenericSearchItem,
} from "@/lib/services/drug-search";

const mockPush = vi.fn();
const mockOpenByokModal = vi.fn();
const mockUpdateFeatureQuota = vi.fn();
const mockRefreshAccount = vi.fn();
let mockPathname = "/interaksi";

const mockUsageMap = createEmptyDailyUsageMap();
mockUsageMap.interaction_check = {
  featureKey: "interaction_check",
  used: 1,
  remaining: 2,
  limit: 3,
  resetAt: "00:00 WIB",
  resetDate: "2026-12-15",
};

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush, refresh: vi.fn() }),
  usePathname: () => mockPathname,
}));

vi.mock("@/components/providers/account-provider", () => ({
  useAccount: () => ({
    user: {
      id: "user-free-1",
      email: "apoteker@klinik.id",
      fullName: "apt. Rina Pratama",
      role: "user",
      tier: "free",
      isProActive: false,
      proExpiresAt: null,
      dailyLimit: 3,
      resetAt: "00:00 WIB",
      dailyUsage: mockUsageMap,
    },
    isLoading: false,
    isSigningOut: false,
    hasByokKey: true,
    maskedByokKey: "AIza••••••9xQ2",
    byokModalOpen: false,
    byokModalReason: null,
    openByokModal: mockOpenByokModal,
    closeByokModal: vi.fn(),
    saveVerifiedByokKey: vi.fn(),
    removeByokKey: vi.fn(),
    getFeatureQuota: (featureKey: keyof typeof mockUsageMap) =>
      mockUsageMap[featureKey],
    updateFeatureQuota: mockUpdateFeatureQuota,
    refreshAccount: mockRefreshAccount,
    signOut: vi.fn(),
  }),
}));

function makeBrandSample(
  id: string,
  brandName: string,
  ingredients: Array<{ id: string; inn: string; strength: number; unit: string }>,
): BrandSearchItem {
  return {
    id,
    slug: brandName.toLowerCase().replace(/\s+/g, "-"),
    source_type: "indeks_obat_2021",
    brand_name: brandName,
    is_generic_branded: false,
    manufacturer: "PT Contoh Farma",
    dosage_form: "Tablet",
    packaging: "Strip 10 Tablet",
    nie_bpom: null,
    registration_status: "Aktif",
    similarity_score: 0.95,
    ingredients: ingredients.map((ing) => ({
      id: ing.id,
      slug: ing.inn.toLowerCase(),
      inn_name: ing.inn,
      usan_name: ing.inn,
      strength_value: ing.strength,
      strength_unit: ing.unit,
      pregnancy_category: "A",
      has_clinical_profile: true,
    })),
  };
}

function makeGenericSample(id: string, innName: string): GenericSearchItem {
  return {
    id,
    slug: innName.toLowerCase(),
    inn_name: innName,
    usan_name: innName === "Paracetamol" ? "Acetaminophen" : innName,
    rxcui: "1234",
    atc_code: "C09AA01",
    drug_class: "ACE Inhibitor",
    pregnancy_profile: null,
    lactation_profile: null,
    clinical_synced_at: "2026-12-01T00:00:00.000Z",
    needs_review: false,
    matched_term: innName,
    matched_via: "inn_name",
    similarity_score: 1,
    synonyms: [],
  };
}

const sampleDuplication: ActiveIngredientDuplication = {
  ingredientNorm: "acetaminophen",
  ingredientDisplay: "Paracetamol",
  usanName: "Acetaminophen",
  sourceBrands: ["Sanmol", "Panadol"],
  sourceItems: [
    {
      inputIndex: 0,
      label: "Sanmol",
      sourceType: "brand",
      productId: "11111111-1111-4111-8111-111111111111",
    },
    {
      inputIndex: 1,
      label: "Panadol",
      sourceType: "brand",
      productId: "22222222-2222-4222-8222-222222222222",
    },
  ],
  severity: "critical",
  messageId:
    "Duplikasi zat aktif Paracetamol terdeteksi pada 2 obat berbeda (Sanmol, Panadol). Evaluasi risiko hepatotoksisitas akibat dosis kumulatif melebihi 4000 mg/hari.",
};

const sampleMajorDrugsCom: InteractionPairOutcome = {
  pairKey: "captopril::trimethoprim",
  drugANorm: "captopril",
  drugBNorm: "trimethoprim",
  drugADisplay: "Captopril",
  drugBDisplay: "Trimethoprim",
  drugASourceBrands: ["Tensicap"],
  drugBSourceBrands: ["Bactrim"],
  severity: "major",
  verificationStatus: "verified",
  fromCache: false,
  summaryId:
    "Kombinasi Captopril dan Trimethoprim meningkatkan risiko hiperkalemia berat yang berpotensi memicu aritmia fatal.",
  mechanismId:
    "Trimethoprim menghambat kanal natrium epitel tubulus ginjal serupa amiloride, sementara Captopril menurunkan sekresi aldosteron.",
  clinicalEffectId:
    "Peningkatan kalium serum di atas 5.5 mEq/L, kelemahan otot, hingga gangguan irama jantung terutama pada lansia dan gangguan ginjal.",
  managementId:
    "Hindari kombinasi bila tersedia antibiotik alternatif. Jika harus digunakan bersama, pantau kadar kalium serum dan fungsi ginjal dalam 3-5 hari.",
  monitoringParameters: ["Kalium serum", "Kreatinin / eGFR", "EKG bila risiko tinggi"],
  referenceLinks: [
    {
      title: "FDA Drug Safety Labeling — ACE Inhibitors",
      url: "https://www.fda.gov/drugs/example-acei",
      resolvedUrl: "https://www.fda.gov/drugs/example-acei",
      domain: "fda.gov",
      isSpecificInteractionPage: false,
      verifiedFromGrounding: true,
    },
    {
      title: "Captopril and Trimethoprim Drug Interactions — Drugs.com",
      url: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc123",
      resolvedUrl:
        "https://www.drugs.com/drug-interactions/captopril-with-trimethoprim-498-0-2247-0.html",
      domain: "drugs.com",
      isSpecificInteractionPage: true,
      verifiedFromGrounding: true,
    },
  ],
  primarySource: "Drugs.com",
  sourceTier: "drugs_com",
  verifiedAt: "2026-12-14T10:00:00.000Z",
};

const sampleModerateSecondary: InteractionPairOutcome = {
  pairKey: "acetaminophen::warfarin",
  drugANorm: "acetaminophen",
  drugBNorm: "warfarin",
  drugADisplay: "Paracetamol",
  drugBDisplay: "Warfarin",
  drugASourceBrands: ["Sanmol"],
  drugBSourceBrands: [],
  severity: "moderate",
  verificationStatus: "verified",
  fromCache: true,
  summaryId:
    "Penggunaan Paracetamol dosis tinggi jangka panjang dapat meningkatkan efek antikoagulan Warfarin.",
  mechanismId:
    "Metabolit Paracetamol menghambat enzim siklus vitamin K sehingga menurunkan faktor koagulasi.",
  clinicalEffectId: "Peningkatan nilai INR dan risiko perdarahan ringan hingga sedang.",
  managementId:
    "Batasi dosis Paracetamol maksimal 2000 mg/hari bila dikonsumsi rutin dan pantau INR secara berkala.",
  monitoringParameters: ["INR", "Tanda perdarahan"],
  referenceLinks: [
    {
      title: "BNF NICE — Warfarin Interactions",
      url: "https://bnf.nice.org.uk/interactions/warfarin/",
      resolvedUrl: "https://bnf.nice.org.uk/interactions/warfarin/",
      domain: "bnf.nice.org.uk",
      isSpecificInteractionPage: false,
      verifiedFromGrounding: true,
    },
  ],
  primarySource: "BNF/NHS",
  sourceTier: "secondary_clinical",
  verifiedAt: "2026-12-14T09:00:00.000Z",
};

const sampleUnverified: InteractionPairOutcome = {
  pairKey: "captopril::sulfamethoxazole",
  drugANorm: "captopril",
  drugBNorm: "sulfamethoxazole",
  drugADisplay: "Captopril",
  drugBDisplay: "Sulfamethoxazole",
  drugASourceBrands: ["Tensicap"],
  drugBSourceBrands: ["Bactrim"],
  severity: "unknown",
  verificationStatus: "unverified",
  fromCache: false,
  summaryId:
    "Interaksi pasangan obat ini belum dapat diverifikasi dari referensi klinis daring saat ini.",
  mechanismId: null,
  clinicalEffectId: null,
  managementId: "Verifikasi manual interaksi obat pada literatur resmi.",
  monitoringParameters: [],
  referenceLinks: [],
  primarySource: null,
  sourceTier: null,
  verifiedAt: null,
  unverifiedReason: "GROUNDING_PROVIDER_UNAVAILABLE",
};

const sampleNone: InteractionPairOutcome = {
  pairKey: "acetaminophen::captopril",
  drugANorm: "acetaminophen",
  drugBNorm: "captopril",
  drugADisplay: "Paracetamol",
  drugBDisplay: "Captopril",
  drugASourceBrands: ["Sanmol"],
  drugBSourceBrands: ["Tensicap"],
  severity: "none",
  verificationStatus: "verified",
  fromCache: true,
  summaryId:
    "Tidak ditemukan interaksi obat bermakna secara klinis antara Paracetamol dan Captopril.",
  mechanismId: null,
  clinicalEffectId: null,
  managementId: "Tidak diperlukan penyesuaian terapi khusus terkait interaksi ini.",
  monitoringParameters: [],
  referenceLinks: [
    {
      title: "Acetaminophen and Captopril — Drugs.com",
      url: "https://www.drugs.com/drug-interactions/acetaminophen-with-captopril.html",
      resolvedUrl:
        "https://www.drugs.com/drug-interactions/acetaminophen-with-captopril.html",
      domain: "drugs.com",
      isSpecificInteractionPage: true,
      verifiedFromGrounding: true,
    },
  ],
  primarySource: "Drugs.com",
  sourceTier: "drugs_com",
  verifiedAt: "2026-12-14T09:30:00.000Z",
};

const sampleFullResponse: InteractionCheckResponse = {
  resolvedIngredients: [
    {
      norm: "acetaminophen",
      displayName: "Paracetamol",
      usanName: "Acetaminophen",
      searchTerms: ["Acetaminophen", "Paracetamol"],
      sourceBrands: ["Sanmol", "Panadol"],
      sourceItems: sampleDuplication.sourceItems,
    },
    {
      norm: "captopril",
      displayName: "Captopril",
      usanName: "Captopril",
      searchTerms: ["Captopril"],
      sourceBrands: ["Tensicap"],
      sourceItems: [{ inputIndex: 2, label: "Tensicap", sourceType: "brand" }],
    },
  ],
  unresolvedItems: [],
  duplications: [sampleDuplication],
  interactions: [
    sampleMajorDrugsCom,
    sampleModerateSecondary,
    sampleUnverified,
    sampleNone,
  ],
  stats: {
    totalInputItems: 4,
    totalActiveIngredients: 4,
    totalPairsChecked: 4,
    duplicationCount: 1,
    majorCount: 1,
    moderateCount: 1,
    minorCount: 0,
    noneCount: 1,
    unknownCount: 0,
    unverifiedCount: 1,
    cacheHits: 2,
    cacheMisses: 2,
    drugsComGroundedCount: 2,
    secondaryGroundedCount: 1,
  },
  aiAccessUsed: true,
  quota: mockUsageMap.interaction_check,
  disclaimer:
    "Informasi interaksi obat pada Appoteker berfungsi sebagai alat bantu keputusan klinis (CDSS).",
};

describe("Interaction drug list builder (2-6 obat)", () => {
  it("menambah/menghapus obat merek, generik, dan manual, menjaga batas maks 6 obat, serta mengizinkan 2 merek berbeda dengan zat aktif sama", () => {
    const sanmol = buildBrandBuilderItem(
      makeBrandSample("11111111-1111-4111-8111-111111111111", "Sanmol", [
        { id: "ing-pct", inn: "Paracetamol", strength: 500, unit: "mg" },
      ]),
    );
    const panadol = buildBrandBuilderItem(
      makeBrandSample("22222222-2222-4222-8222-222222222222", "Panadol", [
        { id: "ing-pct", inn: "Paracetamol", strength: 500, unit: "mg" },
      ]),
    );
    const captopril = buildGenericBuilderItem(
      makeGenericSample("33333333-3333-4333-8333-333333333333", "Captopril"),
    );

    let list: InteractionBuilderItem[] = [];

    // 1. Tambah Sanmol
    const r1 = addInteractionBuilderItem(list, sanmol);
    expect(r1.ok).toBe(true);
    if (r1.ok) list = r1.items;

    // 2. Tolak duplikat persis Sanmol
    const dupSame = addInteractionBuilderItem(list, sanmol);
    expect(dupSame.ok).toBe(false);
    if (!dupSame.ok) expect(dupSame.reason).toBe("duplicate_entry");

    // 3. Izinkan Panadol (merek berbeda dengan zat aktif Paracetamol sama untuk deteksi duplikasi)
    const r2 = addInteractionBuilderItem(list, panadol);
    expect(r2.ok).toBe(true);
    if (r2.ok) list = r2.items;

    // 4. Tambah Generik & Manual hingga 6 obat
    const r3 = addInteractionBuilderItem(list, captopril);
    expect(r3.ok).toBe(true);
    if (r3.ok) list = r3.items;

    for (const manualName of ["Warfarin", "Simvastatin", "Clarithromycin"]) {
      const m = buildManualBuilderItem(manualName);
      expect(m).not.toBeNull();
      const added = addInteractionBuilderItem(list, m!);
      expect(added.ok).toBe(true);
      if (added.ok) list = added.items;
    }

    expect(list).toHaveLength(MAX_INTERACTION_DRUGS);

    // 5. Tolak obat ke-7
    const seventh = buildManualBuilderItem("Metformin")!;
    const overflow = addInteractionBuilderItem(list, seventh);
    expect(overflow.ok).toBe(false);
    if (!overflow.ok) expect(overflow.reason).toBe("limit_reached");

    // 6. Hapus 1 obat -> kembali jadi 5 dan payload sesuai kontrak API
    const reduced = removeInteractionBuilderItem(list, panadol.key);
    expect(reduced).toHaveLength(5);

    const payload = toInteractionCheckPayload(reduced.slice(0, 3));
    expect(payload).toEqual({
      items: [
        { productId: "11111111-1111-4111-8111-111111111111" },
        { ingredientId: "33333333-3333-4333-8333-333333333333" },
        { name: "Warfarin" },
      ],
    });
  });
});

describe("DuplicationAlertCard & InteractionCard rendering", () => {
  it("merender DuplicationAlertCard tegas di atas dengan aksen border-l-4 merah dan daftar merek asal", () => {
    const html = renderToStaticMarkup(
      <DuplicationAlertCard duplication={sampleDuplication} />,
    );

    expect(html).toContain('data-card-kind="duplication"');
    expect(html).toContain("border-l-4 border-l-clinical-danger");
    expect(html).toContain("Duplikasi Zat Aktif");
    expect(html).toContain("Paracetamol");
    expect(html).toContain("Sanmol");
    expect(html).toContain("Panadol");
    expect(html).toContain("font-mono");
    expect(html).toContain("tabular-nums");
    expect(html).not.toContain("animate-pulse");
    expect(html).not.toContain("animate-bounce");
  });

  it("merender InteractionCard Major terbuka permanen dengan prioritas tautan Drugs.com memakai resolvedUrl", () => {
    const sorted = sortReferenceLinksForDisplay(
      sampleMajorDrugsCom.referenceLinks,
    );
    expect(sorted[0].domain).toBe("drugs.com");
    expect(sorted[0].href).toBe(
      "https://www.drugs.com/drug-interactions/captopril-with-trimethoprim-498-0-2247-0.html",
    );

    const html = renderToStaticMarkup(
      <InteractionCard interaction={sampleMajorDrugsCom} />,
    );

    expect(html).toContain('data-severity="major"');
    expect(html).toContain("border-l-4 border-l-clinical-danger");
    expect(html).toContain('data-source-tier="drugs_com"');
    expect(html).toContain("Drugs.com");
    expect(html).toContain("Tensicap");
    expect(html).toContain("Bactrim");
    expect(html).toContain("Ringkasan Klinis");
    expect(html).toContain("Mekanisme");
    expect(html).toContain("Dampak Klinis");
    expect(html).toContain("Rekomendasi Manajemen Apoteker");
    expect(html).toContain("Parameter Monitoring");
    expect(html).toContain("Kalium serum");
    expect(html).toContain(
      'href="https://www.drugs.com/drug-interactions/captopril-with-trimethoprim-498-0-2247-0.html"',
    );
    expect(html).toContain('data-reference-primary="drugs_com"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    // Drugs.com harus muncul sebelum tautan FDA
    expect(html.indexOf("drugs.com/drug-interactions")).toBeLessThan(
      html.indexOf("fda.gov/drugs/example-acei"),
    );
  });

  it("merender InteractionCard sumber sekunder dengan label jujur primarySource dan penanda Sumber Klinis Sekunder", () => {
    const html = renderToStaticMarkup(
      <InteractionCard interaction={sampleModerateSecondary} defaultExpanded />,
    );

    expect(html).toContain('data-severity="moderate"');
    expect(html).toContain('data-source-tier="secondary_clinical"');
    expect(html).toContain("Sumber Klinis Sekunder");
    expect(html).toContain("BNF/NHS");
    expect(html).toContain('href="https://bnf.nice.org.uk/interactions/warfarin/"');
  });

  it("merender InteractionCard unverified secara jujur tanpa tautan palsu dan menampilkan tombol Coba Verifikasi Ulang", () => {
    const onRetry = vi.fn();
    const html = renderToStaticMarkup(
      <InteractionCard
        interaction={sampleUnverified}
        onRetryUnverified={onRetry}
      />,
    );

    expect(html).toContain('data-verification-status="unverified"');
    expect(html).toContain("border-dashed");
    expect(html).toContain("Belum Terverifikasi");
    expect(html).toContain("Jangan Dianggap Aman");
    expect(html).toContain("Coba Verifikasi Ulang");
    expect(html).not.toContain("Tautan Referensi Primer");
    expect(html).not.toContain("<a ");
  });

  it("menyaring monografi umum / package insert Drugs.com di tampilan kartu saat halaman interaksi spesifik tersedia", () => {
    const focused = selectFocusedDisplayReferenceLinks([
      {
        title: "Captopril and Spironolactone Interactions",
        url: "https://www.drugs.com/drug-interactions/captopril-with-spironolactone-498-0-2105-0.html",
        resolvedUrl:
          "https://www.drugs.com/drug-interactions/captopril-with-spironolactone-498-0-2105-0.html",
        domain: "drugs.com",
        isSpecificInteractionPage: true,
        verifiedFromGrounding: true,
      },
      {
        title: "Captopril Tablets: Package Insert",
        url: "https://www.drugs.com/pro/captopril.html",
        resolvedUrl: "https://www.drugs.com/pro/captopril.html",
        domain: "drugs.com",
        isSpecificInteractionPage: false,
        verifiedFromGrounding: true,
      },
      {
        title: "Captopril and Hydrochlorothiazide Tablet: Package Insert",
        url: "https://www.drugs.com/pro/captopril-and-hydrochlorothiazide.html",
        resolvedUrl:
          "https://www.drugs.com/pro/captopril-and-hydrochlorothiazide.html",
        domain: "drugs.com",
        isSpecificInteractionPage: false,
        verifiedFromGrounding: true,
      },
    ]);

    expect(focused).toHaveLength(1);
    expect(focused[0].title).toBe("Captopril and Spironolactone Interactions");
  });

  it("menampilkan pratinjau pemecahan zat aktif kombinasi untuk input manual seperti cotrimoksazol di panel kiri", () => {
    const html = renderToStaticMarkup(
      <InteractionCheckerWorkspace
        initialItems={[
          {
            key: "manual:cotrimoksazol",
            kind: "manual",
            name: "cotrimoksazol",
            label: "cotrimoksazol",
          },
        ]}
      />,
    );

    expect(html).toContain("cotrimoksazol");
    expect(html).toContain("Kombinasi");
    expect(html).toContain("Sulfamethoxazole");
    expect(html).toContain("Trimethoprim");
  });

  it("membuang URL tidak aman / kosong agar tidak pernah merender tautan palsu", () => {
    const links = sortReferenceLinksForDisplay([
      {
        title: "Empty",
        url: "",
        domain: "drugs.com",
        isSpecificInteractionPage: false,
        verifiedFromGrounding: true,
      },
      {
        title: "Unsafe",
        url: "javascript:alert(1)",
        domain: "drugs.com",
        isSpecificInteractionPage: false,
        verifiedFromGrounding: true,
      },
    ]);
    expect(links).toHaveLength(0);
  });
});

describe("BYOK & Quota Gatekeeper UI (Zero Developer Copy Leakage)", () => {
  it("memetakan BYOK_REQUIRED (403) ke pesan klinis ramah dan tombol 1-klik membuka ByokSettingsModal", () => {
    const mapped = mapInteractionApiError(403, {
      code: "BYOK_REQUIRED",
      action: "OPEN_BYOK_MODAL",
      error: "raw server message",
    });

    expect(mapped.type).toBe("byok_required");
    if (mapped.type !== "byok_required") return;

    expect(mapped.message).toContain("Gemini API Key pribadi (BYOK)");
    expect(mapped.message).not.toMatch(/403|BYOK_REQUIRED|endpoint|PostgreSQL/i);

    const onOpenModal = vi.fn();
    const noticeElement = InteractionByokGateNotice({
      message: mapped.message,
      isInvalidKey: mapped.isInvalidKey,
      onOpenByokModal: onOpenModal,
    });

    const html = renderToStaticMarkup(noticeElement);
    expect(html).toContain('data-notice-type="byok_required"');
    expect(html).toContain("Atur API Key (BYOK)");
    expect(html).toContain("Daftar obat yang sudah Anda susun tetap tersimpan");

    // Verifikasi handler klik pada tombol 1-klik benar-benar memanggil openByokModal
    const children = React.Children.toArray(
      (noticeElement.props as { children?: React.ReactNode }).children,
    );
    const ctaButton = children.find(
      (child): child is React.ReactElement<{ onClick?: () => void }> =>
        React.isValidElement(child) &&
        typeof (child.props as { onClick?: unknown }).onClick === "function",
    );
    expect(ctaButton).toBeDefined();
    ctaButton?.props.onClick?.();
    expect(onOpenModal).toHaveBeenCalledTimes(1);
  });

  it("merender pemberitahuan DAILY_FEATURE_QUOTA_EXCEEDED (429) dengan 3/3 dan 00:00 WIB dalam font-mono tabular-nums", () => {
    const mapped = mapInteractionApiError(429, {
      code: "DAILY_FEATURE_QUOTA_EXCEEDED",
      limit: 3,
      resetAt: "00:00 WIB",
    });

    expect(mapped.type).toBe("quota_exceeded");
    if (mapped.type !== "quota_exceeded") return;

    const html = renderToStaticMarkup(
      <InteractionQuotaExceededNotice
        limit={mapped.limit}
        resetAt={mapped.resetAt}
      />,
    );

    expect(html).toContain('data-notice-type="quota_exceeded"');
    expect(html).toContain("3/3");
    expect(html).toContain("00:00 WIB");
    expect(html).toContain("font-mono");
    expect(html).toContain("tabular-nums");
    expect(html).toContain("tetap dapat diperiksa tanpa memotong kuota");
  });
});

describe("Workspace, Clipboard SOAP Summary, Retry Merge & Sidebar Quota Sync", () => {
  it("merender state awal ruang kerja /interaksi dengan contoh cepat preset dan counter 0/6 obat", () => {
    const html = renderToStaticMarkup(<InteractionCheckerWorkspace />);

    expect(html).toContain("Cek Interaksi Obat");
    expect(html).toContain("0/6 obat");
    expect(html).toContain("Cotrimoxazole + Captopril");
    expect(html).toContain("Paracetamol + Warfarin");
    expect(html).toContain("Periksa Interaksi");
    expect(html).toContain("Kuota Cek Interaksi");
    expect(html).toContain("2/3 hari ini");
  });

  it("merender hasil lengkap dengan urutan Duplikasi -> Major -> Moderate -> Unverified -> Collapsible None", () => {
    const html = renderToStaticMarkup(
      <InteractionCheckerWorkspace initialResult={sampleFullResponse} />,
    );

    expect(html).toContain("Salin Ringkasan Interaksi");
    expect(html).toContain("pasangan dari cache instan");
    expect(html).toContain("pasangan baru diverifikasi");
    expect(html).toContain("Tidak Ditemukan Interaksi");

    const dupIdx = html.indexOf('data-card-kind="duplication"');
    const majorIdx = html.indexOf('data-severity="major"');
    const modIdx = html.indexOf('data-severity="moderate"');
    const unverifiedIdx = html.indexOf('data-verification-status="unverified"');
    const noneSectionIdx = html.indexOf("Tidak Ditemukan Interaksi");

    expect(dupIdx).toBeGreaterThan(-1);
    expect(majorIdx).toBeGreaterThan(dupIdx);
    expect(modIdx).toBeGreaterThan(majorIdx);
    expect(unverifiedIdx).toBeGreaterThan(modIdx);
    expect(noneSectionIdx).toBeGreaterThan(unverifiedIdx);
  });

  it("menyusun ringkasan interaksi klinis rapi untuk SOAP / komunikasi dokter", () => {
    const items: InteractionBuilderItem[] = [
      buildBrandBuilderItem(
        makeBrandSample("11111111-1111-4111-8111-111111111111", "Sanmol", [
          { id: "ing-pct", inn: "Paracetamol", strength: 500, unit: "mg" },
        ]),
      ),
      buildBrandBuilderItem(
        makeBrandSample("22222222-2222-4222-8222-222222222222", "Panadol", [
          { id: "ing-pct", inn: "Paracetamol", strength: 500, unit: "mg" },
        ]),
      ),
    ];

    const summary = formatInteractionSummaryForClipboard(
      items,
      sampleFullResponse,
    );

    expect(summary).toContain("RINGKASAN SKRINING INTERAKSI OBAT — APPOTEKER");
    expect(summary).toContain("[Merek] Sanmol");
    expect(summary).toContain("Paracetamol (500 mg)");
    expect(summary).toContain("PERINGATAN DUPLIKASI ZAT AKTIF");
    expect(summary).toContain("Sanmol, Panadol");
    expect(summary).toContain("[MAJOR] Captopril [Tensicap] + Trimethoprim [Bactrim]");
    expect(summary).toContain("Manajemen Apoteker:");
    expect(summary).toContain("Parameter Monitoring: Kalium serum");
    expect(summary).toContain(
      "https://www.drugs.com/drug-interactions/captopril-with-trimethoprim-498-0-2247-0.html",
    );
    expect(summary).toContain("BNF/NHS (Sumber Klinis Sekunder)");
  });

  it("menggabungkan hasil verifikasi ulang pasangan unverified dan memperbarui metrik dengan benar", () => {
    const verifiedSulfamethoxazole: InteractionPairOutcome = {
      ...sampleUnverified,
      severity: "minor",
      verificationStatus: "verified",
      summaryId: "Interaksi minor terverifikasi.",
      managementId: "Pantau tanda klinis rutin.",
      referenceLinks: [
        {
          title: "Captopril + Sulfamethoxazole — Drugs.com",
          url: "https://www.drugs.com/drug-interactions/captopril-with-sulfamethoxazole.html",
          resolvedUrl:
            "https://www.drugs.com/drug-interactions/captopril-with-sulfamethoxazole.html",
          domain: "drugs.com",
          isSpecificInteractionPage: true,
          verifiedFromGrounding: true,
        },
      ],
      primarySource: "Drugs.com",
      sourceTier: "drugs_com",
      verifiedAt: "2026-12-14T11:00:00.000Z",
    };

    const retriedPayload: InteractionCheckResponse = {
      ...sampleFullResponse,
      interactions: [
        {
          ...verifiedSulfamethoxazole,
          drugASourceBrands: [],
          drugBSourceBrands: [],
        },
      ],
    };

    const merged = mergeRetriedPairIntoResult(
      sampleFullResponse,
      retriedPayload,
      "captopril::sulfamethoxazole",
    );

    expect(merged.stats.unverifiedCount).toBe(0);
    expect(merged.stats.minorCount).toBe(1);
    expect(merged.stats.drugsComGroundedCount).toBe(3);

    const updatedPair = merged.interactions.find(
      (i) => i.pairKey === "captopril::sulfamethoxazole",
    );
    expect(updatedPair?.verificationStatus).toBe("verified");
    expect(updatedPair?.severity).toBe("minor");
    // Tag asal merek asli tetap dipertahankan setelah verifikasi ulang
    expect(updatedPair?.drugASourceBrands).toEqual(["Tensicap"]);
    expect(updatedPair?.drugBSourceBrands).toEqual(["Bactrim"]);
  });

  it("menampilkan sisa kuota fitur Cek Interaksi (x/3 hari ini) dan status nonaktif Kalkulator Dosis di DesktopSidebar saat di /interaksi", () => {
    mockPathname = "/interaksi";
    const html = renderToStaticMarkup(<DesktopSidebar />);

    expect(html).toContain('href="/interaksi"');
    expect(html).toContain('aria-current="page"');
    expect(html).toContain("Cek Interaksi");
    expect(html).toContain("2/3 hari ini");
    expect(html).toContain("Kalkulator Dosis");
    expect(html).toContain('aria-disabled="true"');
    expect(html).toContain("Segera");
  });
});
