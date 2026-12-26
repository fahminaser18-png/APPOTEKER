import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  ConfirmationDrugList,
  applyExtractedDrugNameEdit,
  removeExtractedDrugRow,
  resolveConfirmationDraftItems,
} from "@/components/clinical/ConfirmationDrugList";
import { DuplicationAlertCard } from "@/components/clinical/DuplicationAlertCard";
import { ContextualInteractionCard } from "@/components/clinical/ContextualInteractionCard";
import {
  MAX_INTERACTION_DRUGS,
  addInteractionBuilderItem,
  addInteractionBuilderItemsBulk,
  buildBrandBuilderItem,
  buildGenericBuilderItem,
  buildManualBuilderItem,
  formatInteractionSummaryForClipboard,
  mapInteractionApiError,
  mergeBatchResultsIntoInteractionResponse,
  mergeContextualDrugOutcomes,
  mergeRetriedPairIntoResult,
  removeInteractionBuilderItem,
  selectFocusedDisplayReferenceLinks,
  sortReferenceLinksForDisplay,
  toBuilderItemFromExtractedDrug,
  toInteractionCheckPayload,
  type InteractionBuilderItem,
} from "@/components/clinical/interaction-helpers";
import {
  PrescriptionDropzone,
  resolveDropzoneDisplayedError,
} from "@/components/clinical/PrescriptionDropzone";
import { InteractionCard } from "@/components/clinical/InteractionCard";
import {
  InteractionByokGateNotice,
  InteractionCheckerWorkspace,
  InteractionMetricBar,
  InteractionQuotaExceededNotice,
  ProgressiveBatchStatusCard,
  mapPrescriptionOcrApiError,
  runProgressiveContextualBatchLoop,
  runProgressiveInteractionBatchLoop,
  shouldShowAllClearInteractionBanner,
} from "@/components/clinical/InteractionCheckerWorkspace";
import { InteractionConfirmView } from "@/components/clinical/InteractionConfirmView";
import { InteractionDrugPicker } from "@/components/clinical/InteractionDrugPicker";
import { InteractionInputView } from "@/components/clinical/InteractionInputView";
import { InteractionResultsView } from "@/components/clinical/InteractionResultsView";
import { InteractionStepBar } from "@/components/clinical/InteractionStepBar";
import {
  InteractionSessionProvider,
  createInitialContextualTabState,
  useInteractionSession,
} from "@/components/clinical/interaction-session-context";
import {
  buildPendingContextualDrugs,
  computeContextualByokRestored,
  executeContextualSingleDrugRetry,
  executeContextualTabLoad,
  type ContextualSessionCoordinator,
  type ContextualTabSessionState,
} from "@/components/clinical/interaction-contextual-controller";
import { DesktopSidebar } from "@/components/layout/DesktopSidebar";
import { createEmptyDailyUsageMap } from "@/lib/auth/features";
import type {
  ActiveIngredientDuplication,
  InteractionCheckResponse,
  InteractionPairOutcome,
} from "@/lib/clinical/interaction-engine";
import type {
  ContextualDrugOutcome,
  ContextualFlattenedItem,
} from "@/lib/clinical/contextual-interactions";
import type {
  BrandSearchItem,
  GenericSearchItem,
} from "@/lib/services/drug-search";
import type { ExtractedPrescriptionDrug } from "@/lib/services/prescription-ocr";

const mockPush = vi.fn();
const mockOpenByokModal = vi.fn();
const mockUpdateFeatureQuota = vi.fn();
const mockRefreshAccount = vi.fn();
let mockPathname = "/interaksi";
let mockHasByokKey = true;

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
    hasByokKey: mockHasByokKey,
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

describe("Interaction drug list builder (2-30 obat polifarmasi)", () => {
  it("mendukung penambahan 13+ obat polifarmasi tanpa batas 6 obat, menjaga batas keamanan 30 obat, serta mengizinkan 2 merek berbeda dengan zat aktif sama", () => {
    expect(MAX_INTERACTION_DRUGS).toBe(30);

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

    // 4. Tambah Generik & Manual melewati batas lama 6 obat hingga 13+ obat
    const r3 = addInteractionBuilderItem(list, captopril);
    expect(r3.ok).toBe(true);
    if (r3.ok) list = r3.items;

    for (let i = 4; i <= 15; i++) {
      const m = buildManualBuilderItem(`Obat Polifarmasi ${i}`);
      expect(m).not.toBeNull();
      const added = addInteractionBuilderItem(list, m!);
      expect(added.ok).toBe(true);
      if (added.ok) list = added.items;
    }

    expect(list).toHaveLength(15);

    // 5. Isi hingga batas keamanan server MAX_INTERACTION_DRUGS (30), lalu tolak ke-31
    for (let i = 16; i <= MAX_INTERACTION_DRUGS; i++) {
      const m = buildManualBuilderItem(`Obat Polifarmasi ${i}`)!;
      const added = addInteractionBuilderItem(list, m);
      expect(added.ok).toBe(true);
      if (added.ok) list = added.items;
    }

    expect(list).toHaveLength(MAX_INTERACTION_DRUGS);

    const overflow = addInteractionBuilderItem(
      list,
      buildManualBuilderItem("Obat Ke-31")!,
    );
    expect(overflow.ok).toBe(false);
    if (!overflow.ok) expect(overflow.reason).toBe("limit_reached");

    // 6. Hapus 1 obat -> kembali jadi 29 dan payload sesuai kontrak API
    const reduced = removeInteractionBuilderItem(list, panadol.key);
    expect(reduced).toHaveLength(MAX_INTERACTION_DRUGS - 1);

    const payload = toInteractionCheckPayload(reduced.slice(0, 3));
    expect(payload).toEqual({
      items: [
        { productId: "11111111-1111-4111-8111-111111111111" },
        { ingredientId: "33333333-3333-4333-8333-333333333333" },
        { name: "Obat Polifarmasi 4" },
      ],
    });
  });

  it("memetakan hasil ekstraksi OCR ke builder item dan mendukung penambahan massal append/replace dengan deduplikasi & batas 30", () => {
    const brandExtracted: ExtractedPrescriptionDrug = {
      id: "ocr-0",
      rawName: "Sanmol 500 mg",
      suggestedName: "Sanmol",
      strength: "500 mg",
      dosageForm: "Tablet",
      confidence: "high",
      matchedKind: "brand",
      productId: "11111111-1111-4111-8111-111111111111",
      ingredientId: null,
      brandManufacturer: "Sanbe Farma",
      brandIngredients: [
        { id: "pct", innName: "Paracetamol", strengthText: "500 mg" },
      ],
      usanName: null,
      drugClass: null,
    };
    const genericExtracted: ExtractedPrescriptionDrug = {
      id: "ocr-1",
      rawName: "Captopril 25mg",
      suggestedName: "Captopril",
      strength: "25 mg",
      dosageForm: "Tablet",
      confidence: "medium",
      matchedKind: "generic",
      productId: null,
      ingredientId: "33333333-3333-4333-8333-333333333333",
      brandManufacturer: null,
      brandIngredients: [],
      usanName: "Captopril",
      drugClass: "ACE Inhibitor",
    };
    const manualExtracted: ExtractedPrescriptionDrug = {
      id: "ocr-2",
      rawName: "Obat   Baru",
      suggestedName: "  Obat   Baru ",
      strength: null,
      dosageForm: null,
      confidence: "low",
      matchedKind: "manual",
      productId: null,
      ingredientId: null,
      brandManufacturer: null,
      brandIngredients: [],
      usanName: null,
      drugClass: null,
    };
    const tooShortExtracted: ExtractedPrescriptionDrug = {
      ...manualExtracted,
      id: "ocr-3",
      suggestedName: "A",
    };

    const bItem = toBuilderItemFromExtractedDrug(brandExtracted);
    const gItem = toBuilderItemFromExtractedDrug(genericExtracted);
    const mItem = toBuilderItemFromExtractedDrug(manualExtracted);
    expect(toBuilderItemFromExtractedDrug(tooShortExtracted)).toBeNull();

    expect(bItem).toMatchObject({
      key: "brand:11111111-1111-4111-8111-111111111111",
      kind: "brand",
      label: "Sanmol",
    });
    expect(gItem).toMatchObject({
      key: "generic:33333333-3333-4333-8333-333333333333",
      kind: "generic",
      label: "Captopril",
    });
    expect(mItem).toMatchObject({
      key: "manual:obat baru",
      kind: "manual",
      label: "Obat Baru",
    });

    // Append mode dengan duplikat eksisting + duplikat antar kandidat
    const existing = [bItem!];
    const bulkAppend = addInteractionBuilderItemsBulk(
      existing,
      [bItem!, gItem!, mItem!, gItem!],
      "append",
    );
    expect(bulkAppend.items).toHaveLength(3);
    expect(bulkAppend.addedCount).toBe(2);
    expect(bulkAppend.skippedDuplicateCount).toBe(2);
    expect(bulkAppend.truncatedByCapCount).toBe(0);

    // Replace mode + pemotongan batas cap 30
    const thirtyTwo = Array.from({ length: 32 }, (_, idx) =>
      buildManualBuilderItem(`Kandidat ${idx + 1}`)!,
    );
    const bulkReplace = addInteractionBuilderItemsBulk(
      existing,
      thirtyTwo,
      "replace",
    );
    expect(bulkReplace.items).toHaveLength(30);
    expect(bulkReplace.addedCount).toBe(30);
    expect(bulkReplace.truncatedByCapCount).toBe(2);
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

  it("merender InteractionCard Major tertutup secara default (dropdown) dan menampilkan detail lengkap dengan prioritas Drugs.com saat dibuka", () => {
    const sorted = sortReferenceLinksForDisplay(
      sampleMajorDrugsCom.referenceLinks,
    );
    expect(sorted[0].domain).toBe("drugs.com");
    expect(sorted[0].href).toBe(
      "https://www.drugs.com/drug-interactions/captopril-with-trimethoprim-498-0-2247-0.html",
    );

    const collapsedHtml = renderToStaticMarkup(
      <InteractionCard interaction={sampleMajorDrugsCom} />,
    );

    expect(collapsedHtml).toContain('data-severity="major"');
    expect(collapsedHtml).toContain("border-l-4 border-l-clinical-danger");
    expect(collapsedHtml).toContain('data-source-tier="drugs_com"');
    expect(collapsedHtml).toContain("Drugs.com");
    expect(collapsedHtml).toContain("Captopril");
    expect(collapsedHtml).toContain("Trimethoprim");
    expect(collapsedHtml).toContain('aria-expanded="false"');
    expect(collapsedHtml).toContain("Lihat detail");
    expect(collapsedHtml).not.toContain("Ringkasan Klinis");
    expect(collapsedHtml).not.toContain("Rekomendasi Manajemen Apoteker");
    expect(collapsedHtml).not.toContain(sampleMajorDrugsCom.summaryId);

    const expandedHtml = renderToStaticMarkup(
      <InteractionCard interaction={sampleMajorDrugsCom} defaultExpanded />,
    );

    expect(expandedHtml).toContain('aria-expanded="true"');
    expect(expandedHtml).toContain("Tensicap");
    expect(expandedHtml).toContain("Bactrim");
    expect(expandedHtml).toContain("Ringkasan Klinis");
    expect(expandedHtml).toContain("Mekanisme");
    expect(expandedHtml).toContain("Dampak Klinis");
    expect(expandedHtml).toContain("Rekomendasi Manajemen Apoteker");
    expect(expandedHtml).toContain("Parameter Monitoring");
    expect(expandedHtml).toContain("Kalium serum");
    expect(expandedHtml).toContain(
      'href="https://www.drugs.com/drug-interactions/captopril-with-trimethoprim-498-0-2247-0.html"',
    );
    expect(expandedHtml).toContain('data-reference-primary="drugs_com"');
    expect(expandedHtml).toContain('target="_blank"');
    expect(expandedHtml).toContain('rel="noopener noreferrer"');
    // Drugs.com harus muncul sebelum tautan FDA
    expect(expandedHtml.indexOf("drugs.com/drug-interactions")).toBeLessThan(
      expandedHtml.indexOf("fda.gov/drugs/example-acei"),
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

  it("merender InteractionCard unverified tertutup default dan saat dibuka menampilkan tombol Coba Verifikasi Ulang tanpa tautan palsu", () => {
    const onRetry = vi.fn();
    const collapsedHtml = renderToStaticMarkup(
      <InteractionCard
        interaction={sampleUnverified}
        onRetryUnverified={onRetry}
      />,
    );
    expect(collapsedHtml).toContain('data-verification-status="unverified"');
    expect(collapsedHtml).toContain("border-dashed");
    expect(collapsedHtml).toContain("Belum Terverifikasi");
    expect(collapsedHtml).toContain('aria-expanded="false"');
    expect(collapsedHtml).not.toContain("Jangan Dianggap Aman");

    const html = renderToStaticMarkup(
      <InteractionCard
        interaction={sampleUnverified}
        defaultExpanded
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
  it("merender state awal ruang kerja /interaksi yang ringkas tanpa subjudul panjang dan tanpa contoh cepat preset", () => {
    const html = renderToStaticMarkup(<InteractionCheckerWorkspace />);

    expect(html).toContain("Cek Interaksi Obat");
    expect(html).not.toContain(
      "Susun daftar obat pasien (termasuk resep polifarmasi)",
    );
    expect(html).toContain('data-drug-count="0"');
    expect(html).toContain("0 obat");
    expect(html).not.toContain("/30 obat");
    expect(html).not.toContain("/6 obat");
    expect(html).not.toContain("Contoh cepat");
    expect(html).not.toContain(
      "Merek kombinasi otomatis dipecah ke zat aktif penyusunnya",
    );
    expect(html).not.toContain("Cotrimoxazole + Captopril");
    expect(html).not.toContain("Paracetamol + Warfarin");
    expect(html).not.toContain("Simvastatin + Clarithromycin");
    expect(html).toContain("Periksa Interaksi");
    expect(html).toContain("Kuota Cek Interaksi");
    expect(html).toContain("2/3 hari ini");
  });

  it("merender hasil lengkap ringkas tanpa panel metrik/subjudul dengan seluruh kartu interaksi tertutup default dan urutan Duplikasi -> Major -> Moderate -> Unverified -> Collapsible None", () => {
    const html = renderToStaticMarkup(
      <InteractionCheckerWorkspace initialResult={sampleFullResponse} />,
    );

    expect(html).toContain("Salin Ringkasan Interaksi");
    expect(html).not.toContain("Temuan diurutkan mulai dari duplikasi zat aktif");
    expect(html).not.toContain("Obat Diperiksa");
    expect(html).not.toContain("Ringkasan hasil skrining");
    expect(html).not.toContain("pasangan dari cache instan");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('aria-expanded="true"');
    expect(html).not.toContain("Ringkasan Klinis");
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

  it("menggabungkan hasil batch progresif secara akurat, menghapus pendingPairs yang selesai, dan mengurutkan Major di atas Moderate", () => {
    const initial: InteractionCheckResponse = {
      resolvedIngredients: [],
      unresolvedItems: [],
      duplications: [],
      interactions: [sampleModerateSecondary],
      pendingPairs: [
        {
          drugANorm: "captopril",
          drugBNorm: "trimethoprim",
          drugADisplay: "Captopril",
          drugBDisplay: "Trimethoprim",
          drugAUsan: "Captopril",
          drugBUsan: "Trimethoprim",
          drugASearchTerms: ["Captopril"],
          drugBSearchTerms: ["Trimethoprim"],
          pairKey: "captopril::trimethoprim",
          drugASourceBrands: ["Tensicap"],
          drugBSourceBrands: ["Bactrim"],
        },
        {
          drugANorm: "captopril",
          drugBNorm: "ibuprofen",
          drugADisplay: "Captopril",
          drugBDisplay: "Ibuprofen",
          drugAUsan: "Captopril",
          drugBUsan: "Ibuprofen",
          drugASearchTerms: ["Captopril"],
          drugBSearchTerms: ["Ibuprofen"],
          pairKey: "captopril::ibuprofen",
          drugASourceBrands: ["Tensicap"],
          drugBSourceBrands: [],
        },
      ],
      stats: {
        totalInputItems: 4,
        totalActiveIngredients: 4,
        totalPairsChecked: 3,
        duplicationCount: 0,
        majorCount: 0,
        moderateCount: 1,
        minorCount: 0,
        noneCount: 0,
        unknownCount: 0,
        unverifiedCount: 0,
        cacheHits: 1,
        cacheMisses: 2,
        drugsComGroundedCount: 0,
        secondaryGroundedCount: 1,
      },
      aiAccessUsed: true,
      quota: null,
      disclaimer: "Disclaimer",
    };

    const merged = mergeBatchResultsIntoInteractionResponse(initial, [
      sampleMajorDrugsCom,
    ]);
    expect(merged.interactions).toHaveLength(2);
    expect(merged.interactions[0].severity).toBe("major");
    expect(merged.pendingPairs).toHaveLength(1);
    expect(merged.pendingPairs?.[0]?.pairKey).toBe("captopril::ibuprofen");
    expect(merged.stats.majorCount).toBe(1);
    expect(merged.stats.moderateCount).toBe(1);
    expect(merged.stats.drugsComGroundedCount).toBe(1);
    expect(merged.stats.secondaryGroundedCount).toBe(1);
  });

  it("memetakan INVALID_IMAGE, IMAGE_TOO_LARGE, INVALID_BATCH_TOKEN, dan DAILY_FEATURE_QUOTA_EXCEEDED scan_resep secara bersih tanpa istilah teknis", () => {
    const invalidImage = mapInteractionApiError(400, {
      code: "INVALID_IMAGE",
      error: "raw error",
    });
    expect(invalidImage.type).toBe("error");
    if (invalidImage.type === "error") {
      expect(invalidImage.message).toContain("PNG, JPG, atau WebP");
      expect(invalidImage.message).not.toMatch(/INVALID_IMAGE|400|endpoint/i);
    }

    const tooLarge = mapInteractionApiError(413, {
      code: "IMAGE_TOO_LARGE",
      error: "raw error",
    });
    expect(tooLarge.type).toBe("error");
    if (tooLarge.type === "error") {
      expect(tooLarge.message).toContain("5 MB");
      expect(tooLarge.message).not.toMatch(/IMAGE_TOO_LARGE|413|payload/i);
    }

    const invalidBatch = mapInteractionApiError(403, {
      code: "INVALID_BATCH_TOKEN",
      error: "raw error",
    });
    expect(invalidBatch.type).toBe("error");
    if (invalidBatch.type === "error") {
      expect(invalidBatch.message).toContain("Periksa Interaksi");
      expect(invalidBatch.message).not.toMatch(/INVALID_BATCH_TOKEN|HMAC|token|403/i);
    }

    const scanQuota = mapInteractionApiError(429, {
      code: "DAILY_FEATURE_QUOTA_EXCEEDED",
      featureKey: "scan_resep",
      limit: 3,
      resetAt: "00:00 WIB",
    });
    expect(scanQuota.type).toBe("quota_exceeded");
    if (scanQuota.type === "quota_exceeded") {
      expect(scanQuota.message).toContain("3/3");
      expect(scanQuota.message).toContain("00:00 WIB");
      expect(scanQuota.message).toContain("screenshot resep");
      expect(scanQuota.message).not.toMatch(/DAILY_FEATURE_QUOTA_EXCEEDED|scan_resep|429/i);
    }

    const scanByok = mapInteractionApiError(403, {
      code: "BYOK_REQUIRED",
      featureKey: "scan_resep",
      action: "OPEN_BYOK_MODAL",
    });
    expect(scanByok.type).toBe("byok_required");
    if (scanByok.type === "byok_required") {
      expect(scanByok.message).toContain("Gemini API Key pribadi (BYOK)");
      expect(scanByok.message).toContain("screenshot resep");
    }

    const generic400 = mapInteractionApiError(400, {
      code: "VALIDATION_ERROR",
    });
    expect(generic400.type).toBe("error");
    if (generic400.type === "error") {
      expect(generic400.message).toContain("maksimal 30 obat");
    }
  });
});

describe("PrescriptionDropzone & ConfirmationDrugList (HITL)", () => {
  it("merender PrescriptionDropzone bersih tanpa teks UU PDP dan menampilkan status proses serta error dengan benar", () => {
    const idleHtml = renderToStaticMarkup(
      <PrescriptionDropzone onFileSelected={vi.fn()} />,
    );
    expect(idleHtml).toContain("Ctrl+V");
    expect(idleHtml).toContain("Pilih Gambar");
    expect(idleHtml).toContain("border-dashed");
    expect(idleHtml).toContain("min-h-11");
    expect(idleHtml.toLowerCase()).not.toContain("uu pdp");

    const loadingHtml = renderToStaticMarkup(
      <PrescriptionDropzone
        isExtracting
        onFileSelected={vi.fn()}
        errorMessage="Error lama sebelum Ctrl+V."
      />,
    );
    expect(loadingHtml).toContain("Membaca daftar obat dari screenshot resep...");
    expect(loadingHtml).not.toContain('role="alert"');

    const errorHtml = renderToStaticMarkup(
      <PrescriptionDropzone
        onFileSelected={vi.fn()}
        errorMessage="Ukuran gambar melebihi batas 5 MB."
      />,
    );
    expect(errorHtml).toContain('role="alert"');
    expect(errorHtml).toContain("Ukuran gambar melebihi batas 5 MB.");
  });

  it("merender ConfirmationDrugList HITL dengan lencana Merek/Generik/Manual, Perlu cek, font-mono tabular-nums, dan tombol aksi", () => {
    const items: ExtractedPrescriptionDrug[] = [
      {
        id: "ocr-0",
        rawName: "Sanmol 500 mg",
        suggestedName: "Sanmol",
        strength: "500 mg",
        dosageForm: "Tablet",
        confidence: "high",
        matchedKind: "brand",
        productId: "11111111-1111-4111-8111-111111111111",
        ingredientId: null,
        brandManufacturer: "Sanbe Farma",
        brandIngredients: [
          { id: "pct", innName: "Paracetamol", strengthText: "500 mg" },
        ],
        usanName: null,
        drugClass: null,
      },
      {
        id: "ocr-1",
        rawName: "Captopril 25 mg",
        suggestedName: "Captopril",
        strength: "25 mg",
        dosageForm: "Tablet",
        confidence: "medium",
        matchedKind: "generic",
        productId: null,
        ingredientId: "33333333-3333-4333-8333-333333333333",
        brandManufacturer: null,
        brandIngredients: [],
        usanName: "Captopril",
        drugClass: "ACE Inhibitor",
      },
      {
        id: "ocr-2",
        rawName: "Amoxilin?",
        suggestedName: "Amoxilin?",
        strength: null,
        dosageForm: null,
        confidence: "low",
        matchedKind: "manual",
        productId: null,
        ingredientId: null,
        brandManufacturer: null,
        brandIngredients: [],
        usanName: null,
        drugClass: null,
      },
    ];

    const withExistingHtml = renderToStaticMarkup(
      <ConfirmationDrugList
        items={items}
        existingDrugCount={2}
        onConfirmAppend={vi.fn()}
        onConfirmReplace={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    expect(withExistingHtml).toContain("Konfirmasi Obat Hasil Bacaan");
    expect(withExistingHtml).toContain("Sanmol");
    expect(withExistingHtml).toContain("Merek");
    expect(withExistingHtml).toContain("Generik");
    expect(withExistingHtml).toContain("Manual");
    expect(withExistingHtml).toContain("Zat aktif: Paracetamol");
    expect(withExistingHtml).toContain("Perlu cek");
    expect(withExistingHtml).toContain("3 obat");
    expect(withExistingHtml).toContain("font-mono");
    expect(withExistingHtml).toContain("tabular-nums");
    expect(withExistingHtml).toContain("Tambahkan ke Daftar");
    expect(withExistingHtml).toContain("Ganti Daftar");
    expect(withExistingHtml).toContain("Batal");
    expect(withExistingHtml.toLowerCase()).not.toContain("uu pdp");

    const emptyExistingHtml = renderToStaticMarkup(
      <ConfirmationDrugList
        items={items}
        existingDrugCount={0}
        onConfirmAppend={vi.fn()}
        onConfirmReplace={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(emptyExistingHtml).toContain("Tambahkan ke Daftar");
    expect(emptyExistingHtml).not.toContain("Ganti Daftar");

    const zeroItemsHtml = renderToStaticMarkup(
      <ConfirmationDrugList
        items={[]}
        existingDrugCount={0}
        onConfirmAppend={vi.fn()}
        onConfirmReplace={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(zeroItemsHtml).toContain("Seluruh baris hasil bacaan dihapus.");
    expect(zeroItemsHtml).toContain("0 obat");
    expect(withExistingHtml).toContain('maxLength="160"');
    expect(withExistingHtml).toContain("text-base");
    expect(withExistingHtml).toContain("md:text-xs");
  });

  it("resolveDropzoneDisplayedError menyembunyikan error saat isExtracting, mengutamakan localError baru di atas serverError lama, dan menampilkan serverError baru saat berubah", () => {
    // 1. Saat sedang mengekstrak (mis. setelah Ctrl+V), error lama langsung disembunyikan
    expect(
      resolveDropzoneDisplayedError({
        isExtracting: true,
        serverError: "Error server lama",
        localError: {
          message: "Format gambar harus berupa PNG, JPG, atau WebP.",
          againstServerError: "Error server lama",
          againstIsExtracting: false,
        },
      }),
    ).toBeNull();

    // 2. Saat serverError belum berubah sejak localError dibuat, localError baru menang di atas serverError lama
    expect(
      resolveDropzoneDisplayedError({
        isExtracting: false,
        serverError: "Error server lama",
        localError: {
          message: "Format gambar harus berupa PNG, JPG, atau WebP.",
          againstServerError: "Error server lama",
          againstIsExtracting: false,
        },
      }),
    ).toBe("Format gambar harus berupa PNG, JPG, atau WebP.");

    // 3. Saat parent memperbarui serverError ke nilai berbeda setelah ekstraksi baru, tampilkan serverError terbaru
    expect(
      resolveDropzoneDisplayedError({
        isExtracting: false,
        serverError: "Ukuran gambar melebihi batas 5 MB.",
        localError: {
          message: "Format gambar harus berupa PNG, JPG, atau WebP.",
          againstServerError: "Error server lama",
          againstIsExtracting: false,
        },
      }),
    ).toBe("Ukuran gambar melebihi batas 5 MB.");

    // 4. Tanpa localError, kembalikan serverError apa adanya
    expect(
      resolveDropzoneDisplayedError({
        isExtracting: false,
        serverError: null,
        localError: null,
      }),
    ).toBeNull();
  });

  it("ConfirmationDrugList melepaskan ID katalog saat teks disunting manual, membatasi 160 karakter, menghapus baris, dan melakukan resync saat prop items berubah", () => {
    const brandItem: ExtractedPrescriptionDrug = {
      id: "ocr-0",
      rawName: "Sanmol 500 mg",
      suggestedName: "Sanmol",
      strength: "500 mg",
      dosageForm: "Tablet",
      confidence: "high",
      matchedKind: "brand",
      productId: "11111111-1111-4111-8111-111111111111",
      ingredientId: null,
      brandManufacturer: "Sanbe Farma",
      brandIngredients: [
        { id: "pct", innName: "Paracetamol", strengthText: "500 mg" },
      ],
      usanName: null,
      drugClass: null,
    };
    const genericItem: ExtractedPrescriptionDrug = {
      id: "ocr-1",
      rawName: "Captopril 25 mg",
      suggestedName: "Captopril",
      strength: "25 mg",
      dosageForm: "Tablet",
      confidence: "medium",
      matchedKind: "generic",
      productId: null,
      ingredientId: "33333333-3333-4333-8333-333333333333",
      brandManufacturer: null,
      brandIngredients: [],
      usanName: "Captopril",
      drugClass: "ACE Inhibitor",
    };

    const initialItems = [brandItem, genericItem];

    // Edit case/spasi saja -> tetap brand dengan productId utuh
    const preserved = applyExtractedDrugNameEdit(
      initialItems,
      "ocr-0",
      " sanmol ",
    );
    expect(preserved[0].matchedKind).toBe("brand");
    expect(preserved[0].productId).toBe("11111111-1111-4111-8111-111111111111");

    // Edit manual ke nama lain -> lepaskan ikatan katalog lama & batasi 160 karakter
    const detached = applyExtractedDrugNameEdit(
      initialItems,
      "ocr-0",
      "Sanmol Forte",
    );
    expect(detached[0].matchedKind).toBe("manual");
    expect(detached[0].productId).toBeNull();
    expect(detached[0].ingredientId).toBeNull();
    expect(detached[0].brandManufacturer).toBeNull();
    expect(detached[0].brandIngredients).toEqual([]);
    expect(detached[0].usanName).toBeNull();
    expect(detached[0].drugClass).toBeNull();

    const longName = "X".repeat(200);
    const clamped = applyExtractedDrugNameEdit(initialItems, "ocr-1", longName);
    expect(clamped[1].suggestedName).toHaveLength(160);

    // Hapus satu baris
    const afterRemove = removeExtractedDrugRow(detached, "ocr-1");
    expect(afterRemove).toHaveLength(1);
    expect(afterRemove[0].id).toBe("ocr-0");

    // Prop-resync: saat source sama -> pertahankan draft edit; saat prop items baru masuk -> resync ke items baru
    const state = { source: initialItems, drafts: afterRemove };
    expect(resolveConfirmationDraftItems(state, initialItems)).toEqual(
      afterRemove,
    );

    const nextScanItems: ExtractedPrescriptionDrug[] = [
      {
        ...genericItem,
        id: "ocr-new-0",
        rawName: "Metformin 500 mg",
        suggestedName: "Metformin",
      },
    ];
    const resynced = resolveConfirmationDraftItems(state, nextScanItems);
    expect(resynced).toHaveLength(1);
    expect(resynced[0].id).toBe("ocr-new-0");
    expect(resynced[0].suggestedName).toBe("Metformin");
  });
});

describe("Task 9 — Alur 3 Halaman Terpisah (Susun Obat -> Konfirmasi OCR -> Hasil Skrining)", () => {
  it("Halaman 1 (/interaksi — InteractionInputView) merender penghitung tanpa batas 6 obat, strip Ctrl+V, tanpa subjudul/preset, dan tanpa panel split-pane hasil", () => {
    mockPathname = "/interaksi";
    const html = renderToStaticMarkup(
      <InteractionSessionProvider>
        <InteractionInputView />
      </InteractionSessionProvider>,
    );
    expect(html).toContain("0 obat");
    expect(html).not.toContain("/6 obat");
    expect(html).not.toContain("2 hingga 6 obat");
    expect(html).not.toContain("Susun 2–6 Obat");
    expect(html).not.toContain("daftar obat pasien (termasuk resep polifarmasi)");
    expect(html).toContain("Tambah Obat ke Daftar");
    expect(html).toContain("Ctrl+V");
    expect(html).not.toContain("Contoh cepat");
    expect(html).not.toContain("Cotrimoxazole + Captopril");
    expect(html).not.toContain("Ringkasan Hasil Skrining");
    expect(html.toLowerCase()).not.toContain("uu pdp");
    expect((html.match(/data-variant="default"/g) ?? []).length).toBe(1);
  });

  it("Halaman 2 (/interaksi/konfirmasi — InteractionConfirmView) menampilkan tombol fleksibel sesuai isi daftar (kosong >=2, kosong 1, terisi >0) serta guard akses langsung", () => {
    mockPathname = "/interaksi/konfirmasi";

    // Guard akses langsung tanpa hasil OCR
    const emptyGuardHtml = renderToStaticMarkup(
      <InteractionSessionProvider>
        <InteractionConfirmView />
      </InteractionSessionProvider>,
    );
    expect(emptyGuardHtml).toContain("Belum Ada Hasil Bacaan Screenshot Resep");
    expect(emptyGuardHtml).toContain('href="/interaksi"');
    expect((emptyGuardHtml.match(/data-variant="default"/g) ?? []).length).toBe(1);

    const twoStagedItems: ExtractedPrescriptionDrug[] = [
      {
        id: "ocr-0",
        rawName: "Sanmol 500 mg",
        suggestedName: "Sanmol",
        strength: "500 mg",
        dosageForm: "Tablet",
        confidence: "high",
        matchedKind: "brand",
        productId: "11111111-1111-4111-8111-111111111111",
        ingredientId: null,
        brandManufacturer: "Sanbe Farma",
        brandIngredients: [
          { id: "pct", innName: "Paracetamol", strengthText: "500 mg" },
        ],
        usanName: null,
        drugClass: null,
      },
      {
        id: "ocr-1",
        rawName: "Captopril 25 mg",
        suggestedName: "Captopril",
        strength: "25 mg",
        dosageForm: "Tablet",
        confidence: "high",
        matchedKind: "generic",
        productId: null,
        ingredientId: "33333333-3333-4333-8333-333333333333",
        brandManufacturer: null,
        brandIngredients: [],
        usanName: "Captopril",
        drugClass: "ACE Inhibitor",
      },
    ];

    // Kondisi A1: Daftar sebelumnya kosong & >=2 obat valid -> Konfirmasi & Periksa Interaksi (Primary) + Simpan ke Daftar Dulu (Outline)
    const emptyListTwoOcrHtml = renderToStaticMarkup(
      <InteractionSessionProvider initialStagedOcrItems={twoStagedItems}>
        <InteractionConfirmView />
      </InteractionSessionProvider>,
    );
    expect(emptyListTwoOcrHtml).toContain("Konfirmasi Daftar Obat Resep");
    expect(emptyListTwoOcrHtml).toContain("Konfirmasi &amp; Periksa Interaksi");
    expect(emptyListTwoOcrHtml).toContain("Simpan ke Daftar Dulu");
    expect((emptyListTwoOcrHtml.match(/data-variant="default"/g) ?? []).length).toBe(1);
    expect(emptyListTwoOcrHtml.toLowerCase()).not.toContain("uu pdp");

    // Kondisi A2: Daftar sebelumnya kosong & hanya 1 obat valid -> Simpan ke Daftar (1 Obat)
    const emptyListOneOcrHtml = renderToStaticMarkup(
      <InteractionSessionProvider initialStagedOcrItems={[twoStagedItems[0]]}>
        <InteractionConfirmView />
      </InteractionSessionProvider>,
    );
    expect(emptyListOneOcrHtml).toContain("Simpan ke Daftar");
    expect(emptyListOneOcrHtml).not.toContain("Konfirmasi &amp; Periksa Interaksi");
    expect((emptyListOneOcrHtml.match(/data-variant="default"/g) ?? []).length).toBe(1);

    // Kondisi B: Daftar sebelumnya sudah ada obat -> Tambahkan ke Daftar (Primary) + Ganti Daftar (Outline)
    const existingListHtml = renderToStaticMarkup(
      <InteractionSessionProvider
        initialItems={[buildManualBuilderItem("Warfarin")!]}
        initialStagedOcrItems={twoStagedItems}
      >
        <InteractionConfirmView />
      </InteractionSessionProvider>,
    );
    expect(existingListHtml).toContain("Tambahkan ke Daftar");
    expect(existingListHtml).toContain("Ganti Daftar");
    expect((existingListHtml.match(/data-variant="default"/g) ?? []).length).toBe(1);
  });

  it("Halaman 1 merender daftar 13 obat polifarmasi dengan kontainer max-h-[420px] lega, dan Halaman 3 (/interaksi/hasil) merender progres batch, duplikasi, serta menahan banner aman hijau", () => {
    const polypharmacyItems: InteractionBuilderItem[] = Array.from(
      { length: 13 },
      (_, idx) => buildManualBuilderItem(`Obat Polifarmasi ${idx + 1}`)!,
    );

    mockPathname = "/interaksi";
    const inputPolyHtml = renderToStaticMarkup(
      <InteractionSessionProvider initialItems={polypharmacyItems}>
        <InteractionInputView />
      </InteractionSessionProvider>,
    );
    expect(inputPolyHtml).toContain("13 obat");
    expect(inputPolyHtml).toContain("max-h-[420px]");
    expect(inputPolyHtml).toContain("overflow-y-auto");
    expect(inputPolyHtml).toContain("md:grid-cols-2");

    const partialAllSafeSoFar: InteractionCheckResponse = {
      resolvedIngredients: [],
      unresolvedItems: [],
      duplications: [sampleDuplication],
      interactions: [sampleNone],
      pendingPairs: [
        {
          drugANorm: "captopril",
          drugBNorm: "trimethoprim",
          drugADisplay: "Captopril",
          drugBDisplay: "Trimethoprim",
          drugAUsan: "Captopril",
          drugBUsan: "Trimethoprim",
          drugASearchTerms: ["Captopril"],
          drugBSearchTerms: ["Trimethoprim"],
          pairKey: "captopril::trimethoprim",
          drugASourceBrands: ["Tensicap"],
          drugBSourceBrands: ["Bactrim"],
        },
      ],
      stats: {
        totalInputItems: 13,
        totalActiveIngredients: 13,
        totalPairsChecked: 78,
        duplicationCount: 1,
        majorCount: 0,
        moderateCount: 0,
        minorCount: 0,
        noneCount: 1,
        unknownCount: 0,
        unverifiedCount: 0,
        cacheHits: 1,
        cacheMisses: 12,
        drugsComGroundedCount: 1,
        secondaryGroundedCount: 0,
      },
      aiAccessUsed: true,
      quota: null,
      disclaimer: "Disclaimer klinis.",
    };

    mockPathname = "/interaksi/hasil";
    const batchingHtml = renderToStaticMarkup(
      <InteractionSessionProvider
        initialItems={polypharmacyItems}
        initialResult={partialAllSafeSoFar}
        initialBatchProgress={{ completed: 4, total: 12 }}
      >
        <InteractionResultsView />
      </InteractionSessionProvider>,
    );

    expect(batchingHtml).not.toContain("Obat Diperiksa");
    expect(batchingHtml).not.toContain("Ringkasan hasil skrining");
    expect(batchingHtml).not.toContain("cache instan");
    expect(batchingHtml).not.toContain("pasangan baru diverifikasi");
    expect(batchingHtml).not.toContain("Salin Ringkasan Interaksi");
    expect(batchingHtml).toContain("Ubah Daftar Obat");
    expect(batchingHtml).toContain("Memeriksa interaksi obat");
    expect(batchingHtml).toContain("4/12");
    expect(batchingHtml).toContain("bg-brand-primary");
    expect(batchingHtml).toContain("Hentikan");
    expect(batchingHtml).toContain("min-h-11");
    expect(batchingHtml).toContain("md:min-h-9");
    expect(batchingHtml).toContain("font-mono");
    expect(batchingHtml).toContain("tabular-nums");
    // Hasil duplikasi & interaksi tersedia tetap tampil selama batching berlangsung
    expect(batchingHtml).toContain('data-card-kind="duplication"');
    expect(batchingHtml).toContain("Paracetamol");
    expect(batchingHtml).toContain("Tidak Ditemukan Interaksi");
    expect(batchingHtml).not.toContain("Tidak Ditemukan Interaksi Klinis Bermakna");

    // Jika duplikasi = 0 dan hanya ada noneInteractions selama batching/stopped, banner aman hijau tetap ditahan
    const zeroDupPartialResult: InteractionCheckResponse = {
      ...partialAllSafeSoFar,
      duplications: [],
      stats: {
        ...partialAllSafeSoFar.stats,
        duplicationCount: 0,
      },
    };

    const batchingNoDupHtml = renderToStaticMarkup(
      <InteractionSessionProvider
        initialItems={polypharmacyItems}
        initialResult={zeroDupPartialResult}
        initialBatchProgress={{ completed: 4, total: 12 }}
      >
        <InteractionResultsView />
      </InteractionSessionProvider>,
    );
    expect(batchingNoDupHtml).toContain("4/12");
    expect(batchingNoDupHtml).toContain("Memeriksa interaksi obat");
    expect(batchingNoDupHtml).not.toContain(
      "Tidak Ditemukan Interaksi Klinis Bermakna",
    );

    const stoppedHtml = renderToStaticMarkup(
      <InteractionSessionProvider
        initialItems={polypharmacyItems}
        initialResult={zeroDupPartialResult}
        initialBatchWasStopped
      >
        <InteractionResultsView />
      </InteractionSessionProvider>,
    );
    expect(stoppedHtml).toContain("dihentikan sebelum selesai");
    expect(stoppedHtml).not.toContain(
      "Tidak Ditemukan Interaksi Klinis Bermakna",
    );

    expect(
      shouldShowAllClearInteractionBanner({
        isBatching: true,
        batchWasStopped: false,
        result: zeroDupPartialResult,
        notableCount: 0,
        noneCount: 1,
      }),
    ).toBe(false);
    expect(
      shouldShowAllClearInteractionBanner({
        isBatching: false,
        batchWasStopped: true,
        result: zeroDupPartialResult,
        notableCount: 0,
        noneCount: 1,
      }),
    ).toBe(false);
    expect(
      shouldShowAllClearInteractionBanner({
        isBatching: false,
        batchWasStopped: false,
        result: { ...zeroDupPartialResult, pendingPairs: [] },
        notableCount: 0,
        noneCount: 1,
      }),
    ).toBe(true);

    const cardHtml = renderToStaticMarkup(
      <ProgressiveBatchStatusCard completed={8} total={16} onStop={vi.fn()} />,
    );
    expect(cardHtml).toContain("8/16");
    expect(cardHtml).toContain("Memeriksa interaksi obat");
    expect(cardHtml).not.toContain("cache instan");
    expect(cardHtml).not.toContain("pasangan baru diverifikasi");
    expect(cardHtml).toContain('role="progressbar"');
    expect(cardHtml).toContain('aria-valuenow="8"');
    expect(cardHtml).toContain('aria-valuemax="16"');
    expect(cardHtml).toContain("Hentikan");

    // Saat 0/1 belum ada hasil tampil, tampilkan loading bar indeterminate halus + skeleton kartu tanpa teks teknis
    const singlePendingHtml = renderToStaticMarkup(
      <ProgressiveBatchStatusCard completed={0} total={1} onStop={vi.fn()} />,
    );
    expect(singlePendingHtml).toContain("Memeriksa interaksi obat");
    expect(singlePendingHtml).toContain("clinical-indeterminate-bar");
    expect(singlePendingHtml).toContain("clinical-shimmer-track");
    expect(singlePendingHtml).not.toContain("0/1");
    expect(singlePendingHtml).not.toContain("cache instan");
  });

  it("mapPrescriptionOcrApiError menjaga pesan khusus OCR untuk 400/413/500 dan merutekan 401/403/429 scan_resep secara akurat", () => {
    expect(mapPrescriptionOcrApiError(401, { code: "AUTH_REQUIRED" })).toEqual({
      type: "auth_required",
    });

    const byokErr = mapPrescriptionOcrApiError(403, {
      code: "BYOK_REQUIRED",
      featureKey: "scan_resep",
    });
    expect(byokErr.type).toBe("byok_required");
    if (byokErr.type === "byok_required") {
      expect(byokErr.message).toContain("screenshot resep");
    }

    const invalidByokErr = mapPrescriptionOcrApiError(403, {
      code: "INVALID_BYOK_KEY",
      featureKey: "scan_resep",
    });
    expect(invalidByokErr.type).toBe("byok_required");
    if (invalidByokErr.type === "byok_required") {
      expect(invalidByokErr.isInvalidKey).toBe(true);
    }

    const quotaErr = mapPrescriptionOcrApiError(429, {
      code: "DAILY_FEATURE_QUOTA_EXCEEDED",
      featureKey: "scan_resep",
      limit: 3,
      resetAt: "00:00 WIB",
    });
    expect(quotaErr.type).toBe("quota_exceeded");
    if (quotaErr.type === "quota_exceeded") {
      expect(quotaErr.message).toContain("screenshot resep");
      expect(quotaErr.message).toContain("3/3");
    }

    const ocr500 = mapPrescriptionOcrApiError(500, {
      code: "INTERNAL_ERROR",
      error: "raw server crash",
    });
    expect(ocr500.type).toBe("error");
    if (ocr500.type === "error") {
      expect(ocr500.message).toContain("screenshot resep");
      expect(ocr500.message).not.toContain("Pemeriksaan interaksi obat");
    }

    const ocr400Generic = mapPrescriptionOcrApiError(400, {
      code: "BAD_REQUEST",
    });
    expect(ocr400Generic.type).toBe("error");
    if (ocr400Generic.type === "error") {
      expect(ocr400Generic.message).not.toContain("minimal 2 obat");
    }

    const ocr413 = mapPrescriptionOcrApiError(413, {
      code: "IMAGE_TOO_LARGE",
    });
    expect(ocr413.type).toBe("error");
    if (ocr413.type === "error") {
      expect(ocr413.message).toContain("5 MB");
    }
  });

  it("runProgressiveInteractionBatchLoop memproses batch 4 per chunk, membedakan AbortError saat Hentikan dari error jaringan nyata", async () => {
    const makePending = (idx: number) => ({
      drugANorm: "captopril",
      drugBNorm: `drug${idx}`,
      drugADisplay: "Captopril",
      drugBDisplay: `Drug${idx}`,
      drugAUsan: "Captopril",
      drugBUsan: `Drug${idx}`,
      drugASearchTerms: ["Captopril"],
      drugBSearchTerms: [`Drug${idx}`],
      pairKey: `captopril::drug${idx}`,
      drugASourceBrands: ["Tensicap"],
      drugBSourceBrands: [],
    });

    const pendingPairs = [1, 2, 3, 4, 5, 6].map(makePending);
    const controller = new AbortController();
    const sentBodies: Array<{ continuationToken: string; count: number }> = [];
    const progressUpdates: Array<{ completed: number; total: number }> = [];
    const mergedBatches: InteractionPairOutcome[][] = [];

    const mockFetchSuccess: typeof fetch = async (_url, init) => {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as {
        continuationToken: string;
        pairs: typeof pendingPairs;
      };
      sentBodies.push({
        continuationToken: parsed.continuationToken,
        count: parsed.pairs.length,
      });
      const outcomes: InteractionPairOutcome[] = parsed.pairs.map((p) => ({
        ...sampleNone,
        pairKey: p.pairKey,
        drugANorm: p.drugANorm,
        drugBNorm: p.drugBNorm,
        drugADisplay: p.drugADisplay,
        drugBDisplay: p.drugBDisplay,
      }));
      return new Response(JSON.stringify({ interactions: outcomes }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const fullOutcome = await runProgressiveInteractionBatchLoop({
      pendingPairs,
      continuationToken: "tok-1234567890",
      batchSize: 4,
      signal: controller.signal,
      fetchFn: mockFetchSuccess,
      onChunkSuccess: (outcomes, completed, total) => {
        mergedBatches.push(outcomes);
        progressUpdates.push({ completed, total });
      },
    });

    expect(fullOutcome).toEqual({ status: "completed" });
    expect(sentBodies).toEqual([
      { continuationToken: "tok-1234567890", count: 4 },
      { continuationToken: "tok-1234567890", count: 2 },
    ]);
    expect(progressUpdates).toEqual([
      { completed: 4, total: 6 },
      { completed: 6, total: 6 },
    ]);
    expect(mergedBatches).toHaveLength(2);

    // Uji AbortError di tengah batch (Hentikan): harus berhenti bersih tanpa error jaringan
    const abortController = new AbortController();
    const abortProgress: Array<{ completed: number; total: number }> = [];
    let callCount = 0;

    const mockFetchAbort: typeof fetch = async () => {
      callCount += 1;
      if (callCount === 1) {
        return new Response(
          JSON.stringify({
            interactions: [
              {
                ...sampleMajorDrugsCom,
                pairKey: pendingPairs[0].pairKey,
              },
            ],
          }),
          { status: 200 },
        );
      }
      throw new DOMException("The operation was aborted.", "AbortError");
    };

    const abortOutcome = await runProgressiveInteractionBatchLoop({
      pendingPairs,
      continuationToken: "tok-1234567890",
      batchSize: 4,
      signal: abortController.signal,
      fetchFn: mockFetchAbort,
      onChunkSuccess: (_outcomes, completed, total) => {
        abortProgress.push({ completed, total });
        // Simulasikan pengguna menekan Hentikan setelah chunk pertama masuk dan sebelum chunk kedua berjalan
        abortController.abort();
      },
    });

    expect(abortOutcome).toEqual({ status: "aborted" });
    expect(callCount).toBe(1);
    expect(abortProgress).toEqual([{ completed: 4, total: 6 }]);

    // Uji error jaringan nyata (bukan AbortError)
    const networkController = new AbortController();
    const mockFetchNetworkError: typeof fetch = async () => {
      throw new TypeError("Failed to fetch");
    };

    const networkOutcome = await runProgressiveInteractionBatchLoop({
      pendingPairs,
      continuationToken: "tok-1234567890",
      batchSize: 4,
      signal: networkController.signal,
      fetchFn: mockFetchNetworkError,
      onChunkSuccess: vi.fn(),
    });

    expect(networkOutcome).toEqual({ status: "network_error" });
  });
});

describe("Final Whole-Branch Review Fixes", () => {
  it("InteractionDrugPicker merender disabledPlaceholder secara bersih dan tidak pernah memakai string batas maksimal 6 obat", () => {
    const customDisabledHtml = renderToStaticMarkup(
      <InteractionDrugPicker
        disabled
        disabledPlaceholder="Membaca daftar obat dari screenshot..."
        existingKeys={new Set()}
        onSelectItem={vi.fn()}
      />,
    );
    expect(customDisabledHtml).toContain(
      'placeholder="Membaca daftar obat dari screenshot..."',
    );
    expect(customDisabledHtml).not.toContain("Batas maksimal 6 obat tercapai");

    const defaultDisabledHtml = renderToStaticMarkup(
      <InteractionDrugPicker
        disabled
        existingKeys={new Set()}
        onSelectItem={vi.fn()}
      />,
    );
    expect(defaultDisabledHtml).toContain(
      'placeholder="Input obat sementara dinonaktifkan"',
    );
    expect(defaultDisabledHtml).not.toContain("Batas maksimal 6 obat tercapai");

    const thirtyItems: InteractionBuilderItem[] = Array.from(
      { length: MAX_INTERACTION_DRUGS },
      (_, idx) => buildManualBuilderItem(`Obat Batas ${idx + 1}`)!,
    );
    const fullCapWorkspaceHtml = renderToStaticMarkup(
      <InteractionCheckerWorkspace initialItems={thirtyItems} />,
    );
    expect(fullCapWorkspaceHtml).toContain(
      `Batas maksimal ${MAX_INTERACTION_DRUGS} obat tercapai`,
    );
    expect(fullCapWorkspaceHtml).not.toContain("Batas maksimal 6 obat tercapai");
  });

  it("InteractionMetricBar dan formatInteractionSummaryForClipboard menampilkan progres parsial serta peringatan belum selesai saat pendingPairs tidak kosong", () => {
    const pendingList = Array.from({ length: 73 }, (_, idx) => ({
      drugANorm: "captopril",
      drugBNorm: `drug${idx}`,
      drugADisplay: "Captopril",
      drugBDisplay: `Drug${idx}`,
      drugAUsan: "Captopril",
      drugBUsan: `Drug${idx}`,
      drugASearchTerms: ["Captopril"],
      drugBSearchTerms: [`Drug${idx}`],
      pairKey: `captopril::drug${idx}`,
      drugASourceBrands: ["Tensicap"],
      drugBSourceBrands: [],
    }));

    const partialResult: InteractionCheckResponse = {
      ...sampleFullResponse,
      pendingPairs: pendingList,
      stats: {
        ...sampleFullResponse.stats,
        totalInputItems: 13,
        totalActiveIngredients: 13,
        totalPairsChecked: 78,
        cacheHits: 1,
        cacheMisses: 77,
      },
    };

    const partialMetricHtml = renderToStaticMarkup(
      <InteractionMetricBar
        result={partialResult}
        copiedSummary={false}
        onCopySummary={vi.fn()}
      />,
    );
    expect(partialMetricHtml).toContain("5/78");
    expect(partialMetricHtml).toContain("pasangan unik");
    expect(partialMetricHtml).toContain("4/77");
    expect(partialMetricHtml).toContain("pasangan baru diverifikasi");

    const completeResult: InteractionCheckResponse = {
      ...partialResult,
      pendingPairs: [],
    };
    const completeMetricHtml = renderToStaticMarkup(
      <InteractionMetricBar
        result={completeResult}
        copiedSummary={false}
        onCopySummary={vi.fn()}
      />,
    );
    expect(completeMetricHtml).not.toContain("5/78");
    expect(completeMetricHtml).not.toContain("4/77");
    expect(completeMetricHtml).toContain(">78<");
    expect(completeMetricHtml).toContain(">77<");

    const partialSummary = formatInteractionSummaryForClipboard([], partialResult);
    expect(partialSummary).toContain(
      "PERHATIAN: Pemeriksaan belum selesai (73 pasangan obat belum diverifikasi).",
    );
    expect(partialSummary.indexOf("PERHATIAN: Pemeriksaan belum selesai")).toBeLessThan(
      partialSummary.indexOf("DAFTAR OBAT DIPERIKSA:"),
    );

    const completeSummary = formatInteractionSummaryForClipboard(
      [],
      completeResult,
    );
    expect(completeSummary).not.toContain("PERHATIAN: Pemeriksaan belum selesai");
  });

  it("runProgressiveInteractionBatchLoop mengembalikan aborted tanpa memanggil onChunkSuccess bila signal abort saat parsing JSON chunk terakhir dan banner stop-awal hanya tampil bila ada pendingPairs", async () => {
    const finalPending = [
      {
        drugANorm: "captopril",
        drugBNorm: "ibuprofen",
        drugADisplay: "Captopril",
        drugBDisplay: "Ibuprofen",
        drugAUsan: "Captopril",
        drugBUsan: "Ibuprofen",
        drugASearchTerms: ["Captopril"],
        drugBSearchTerms: ["Ibuprofen"],
        pairKey: "captopril::ibuprofen",
        drugASourceBrands: ["Tensicap"],
        drugBSourceBrands: [],
      },
    ];

    const controller = new AbortController();
    const onChunkSuccess = vi.fn();

    const mockFetchAbortDuringJson: typeof fetch = async () => {
      return {
        ok: true,
        status: 200,
        json: async () => {
          controller.abort();
          return {
            interactions: [
              {
                ...sampleMajorDrugsCom,
                pairKey: "captopril::ibuprofen",
              },
            ],
          };
        },
      } as unknown as Response;
    };

    const outcome = await runProgressiveInteractionBatchLoop({
      pendingPairs: finalPending,
      continuationToken: "tok-final-race-1234",
      batchSize: 4,
      signal: controller.signal,
      fetchFn: mockFetchAbortDuringJson,
      onChunkSuccess,
    });

    expect(outcome).toEqual({ status: "aborted" });
    expect(onChunkSuccess).not.toHaveBeenCalled();

    // Uji pula kondisi abort terjadi di akhir onChunkSuccess pada chunk terakhir -> status tetap aborted, bukan completed
    const postLoopController = new AbortController();
    const postLoopOnChunk = vi.fn(() => {
      postLoopController.abort();
    });
    const postLoopOutcome = await runProgressiveInteractionBatchLoop({
      pendingPairs: finalPending,
      continuationToken: "tok-final-race-5678",
      batchSize: 4,
      signal: postLoopController.signal,
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            interactions: [
              { ...sampleMajorDrugsCom, pairKey: "captopril::ibuprofen" },
            ],
          }),
          { status: 200 },
        ),
      onChunkSuccess: postLoopOnChunk,
    });
    expect(postLoopOnChunk).toHaveBeenCalledTimes(1);
    expect(postLoopOutcome).toEqual({ status: "aborted" });

    // Bila 0 pendingPairs tersisa meski initialBatchWasStopped=true, banner dihentikan sebelum selesai TIDAK boleh tampil
    const zeroPendingHtml = renderToStaticMarkup(
      <InteractionCheckerWorkspace
        initialResult={{ ...sampleFullResponse, pendingPairs: [] }}
        initialBatchWasStopped
      />,
    );
    expect(zeroPendingHtml).not.toContain(
      "Pemeriksaan bertahap dihentikan sebelum selesai.",
    );
  });

  it("InteractionByokGateNotice menghormati ctaVariant dan halaman /interaksi/hasil menjaga maks 1 Primary CTA saat notice BYOK tampil", () => {
    const outlineHtml = renderToStaticMarkup(
      <InteractionByokGateNotice
        message="Kunci API pribadi diperlukan."
        ctaVariant="outline"
        onOpenByokModal={vi.fn()}
      />,
    );
    expect(outlineHtml).toContain('data-variant="outline"');
    expect(outlineHtml).not.toContain('data-variant="default"');

    const defaultHtml = renderToStaticMarkup(
      <InteractionByokGateNotice
        message="Kunci API pribadi diperlukan."
        onOpenByokModal={vi.fn()}
      />,
    );
    expect(defaultHtml).toContain('data-variant="default"');

    mockPathname = "/interaksi/hasil";
    mockHasByokKey = false;
    try {
      const resultsByokHtml = renderToStaticMarkup(
        <InteractionSessionProvider
          initialItems={[
            buildManualBuilderItem("Warfarin")!,
            buildManualBuilderItem("Ibuprofen")!,
          ]}
          initialAccessNotice={{
            type: "byok_required",
            isInvalidKey: false,
            message:
              "Pasangan obat baru memerlukan Gemini API Key pribadi (BYOK).",
          }}
        >
          <InteractionResultsView />
        </InteractionSessionProvider>,
      );
      expect(resultsByokHtml).toContain("Atur API Key (BYOK)");
      expect(resultsByokHtml).toContain("Ubah Daftar Obat");
      expect(
        (resultsByokHtml.match(/data-variant="default"/g) ?? []).length,
      ).toBe(1);
    } finally {
      mockHasByokKey = true;
      mockPathname = "/interaksi";
    }
  });

  it("Guard akses langsung pada /interaksi/konfirmasi & /interaksi/hasil dan stepper 3 tahap bekerja sesuai rute aktif", () => {
    // 1. Guard /interaksi/konfirmasi saat belum ada hasil OCR
    mockPathname = "/interaksi/konfirmasi";
    const emptyConfirmHtml = renderToStaticMarkup(
      <InteractionSessionProvider>
        <InteractionConfirmView />
      </InteractionSessionProvider>,
    );
    expect(emptyConfirmHtml).toContain("Belum Ada Hasil Bacaan Screenshot Resep");
    expect(emptyConfirmHtml).toContain("Kembali ke Susun Obat");
    expect(
      (emptyConfirmHtml.match(/data-variant="default"/g) ?? []).length,
    ).toBe(1);

    // 2. Guard /interaksi/hasil saat 0 obat -> arahkan susun daftar obat
    mockPathname = "/interaksi/hasil";
    const emptyResultsHtml = renderToStaticMarkup(
      <InteractionSessionProvider>
        <InteractionResultsView />
      </InteractionSessionProvider>,
    );
    expect(emptyResultsHtml).toContain("Belum Ada Hasil Skrining Interaksi");
    expect(emptyResultsHtml).toContain("Susun Daftar Obat");
    expect(
      (emptyResultsHtml.match(/data-variant="default"/g) ?? []).length,
    ).toBe(1);

    // 3. Guard /interaksi/hasil saat >= 2 obat siap tapi belum diperiksa -> tombol Periksa Interaksi Sekarang
    const readyResultsHtml = renderToStaticMarkup(
      <InteractionSessionProvider
        initialItems={[
          buildManualBuilderItem("Warfarin")!,
          buildManualBuilderItem("Ibuprofen")!,
        ]}
      >
        <InteractionResultsView />
      </InteractionSessionProvider>,
    );
    expect(readyResultsHtml).toContain("Daftar Obat Siap Diperiksa");
    expect(readyResultsHtml).toContain("Periksa Interaksi Sekarang");
    expect(readyResultsHtml).toContain("Ubah Daftar Obat");
    expect(
      (readyResultsHtml.match(/data-variant="default"/g) ?? []).length,
    ).toBe(1);

    // 4. InteractionStepBar menandai langkah aktif dengan aria-current="step" di tiap rute
    mockPathname = "/interaksi";
    const step1Html = renderToStaticMarkup(
      <InteractionSessionProvider
        initialItems={[
          buildManualBuilderItem("Warfarin")!,
          buildManualBuilderItem("Ibuprofen")!,
        ]}
      >
        <InteractionStepBar />
      </InteractionSessionProvider>,
    );
    expect(step1Html).toContain("Susun Obat");
    expect(step1Html).toContain("Konfirmasi Resep");
    expect(step1Html).toContain("Hasil Skrining");
    expect(step1Html).toContain("2 obat");
    expect(step1Html).toContain('aria-current="step"');

    mockPathname = "/interaksi/hasil";
    const step3Html = renderToStaticMarkup(
      <InteractionSessionProvider
        initialItems={[
          buildManualBuilderItem("Warfarin")!,
          buildManualBuilderItem("Ibuprofen")!,
        ]}
        initialResult={sampleFullResponse}
      >
        <InteractionStepBar />
      </InteractionSessionProvider>,
    );
    expect(step3Html).toContain('href="/interaksi"');
    expect(step3Html).toContain("Siap");
    expect(step3Html).toContain('aria-current="step"');

    mockPathname = "/interaksi";
  });
});

describe("Contextual Food & Disease helpers, progressive loop, and SOAP export", () => {
  it("merges retried contextual outcomes without duplicating drugNorm and appends Food/Disease sections to SOAP clipboard", () => {
    const initialUnverified: ContextualDrugOutcome = {
      drugNorm: "warfarin",
      drugDisplay: "Warfarin",
      drugUsan: "Warfarin",
      interactionType: "food",
      overallStatus: "unknown",
      verificationStatus: "unverified",
      entries: [],
      sourceBrands: ["Simarc-2"],
      referenceLinks: [],
      primarySource: "Belum Terverifikasi",
      sourceTier: null,
      fromCache: false,
      verifiedAt: null,
    };

    const retriedVerified: ContextualDrugOutcome = {
      ...initialUnverified,
      overallStatus: "has_interactions",
      verificationStatus: "verified",
      sourceBrands: [],
      primarySource: "Drugs.com",
      sourceTier: "drugs_com",
      verifiedAt: "2026-12-26T00:00:00.000Z",
      entries: [
        {
          entryKey: "warfarin::food::alkohol",
          targetLabelId: "Alkohol",
          category: "alcohol",
          severity: "major",
          summaryId: "Alkohol meningkatkan risiko perdarahan bersama warfarin.",
          mechanismId: "Modulasi metabolisme CYP2C9.",
          clinicalEffectId: "Fluktuasi INR dan perdarahan.",
          managementId: "Hindari konsumsi alkohol berlebih dan pantau INR.",
          monitoringParameters: ["INR"],
        },
      ],
      referenceLinks: [
        {
          title: "Warfarin Food Interactions — Drugs.com",
          url: "https://www.drugs.com/food-interactions/warfarin.html",
          domain: "drugs.com",
          isSpecificInteractionPage: true,
          verifiedFromGrounding: true,
        },
      ],
    };

    const merged = mergeContextualDrugOutcomes([initialUnverified], [retriedVerified]);
    expect(merged).toHaveLength(1);
    expect(merged[0].verificationStatus).toBe("verified");
    expect(merged[0].sourceBrands).toEqual(["Simarc-2"]);

    const soap = formatInteractionSummaryForClipboard([], sampleFullResponse, {
      foodResults: merged,
    });
    expect(soap).toContain("INTERAKSI OBAT–MAKANAN:");
    expect(soap).toContain("[MAJOR] Warfarin [Simarc-2] × Alkohol");
    expect(soap).not.toContain("INTERAKSI OBAT–PENYAKIT:");
  });

  it("runProgressiveContextualBatchLoop sends 3-drug chunks and aborts cleanly", async () => {
    const controller = new AbortController();
    const seenChunkSizes: number[] = [];
    const pendingDrugs = ["warfarin", "ibuprofen", "captopril", "metformin"].map((n) => ({
      drugNorm: n,
      displayName: n,
      usanName: n,
      searchTerms: [n],
      sourceBrands: [],
    }));

    const outcome = await runProgressiveContextualBatchLoop({
      type: "disease",
      pendingDrugs,
      sessionToken: "tok-1",
      signal: controller.signal,
      fetchFn: (async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { drugs: unknown[] };
        seenChunkSizes.push(body.drugs.length);
        controller.abort();
        return new Response(
          JSON.stringify({ drugResults: [], refreshedSessionToken: "tok-2" }),
          { status: 200 },
        );
      }) as typeof fetch,
      onChunkSuccess: vi.fn(),
    });

    expect(seenChunkSizes).toEqual([3]);
    expect(outcome).toEqual({ status: "aborted" });
  });
});

describe("ContextualInteractionCard rendering (collapsed default & expanded detail)", () => {
  it("renders Food/Disease interaction cards collapsed by default and reveals clinical details & links when expanded", () => {
    const sampleFoodItem: ContextualFlattenedItem = {
      itemKey: "warfarin::food::alkohol",
      kind: "entry",
      interactionType: "food",
      drugNorm: "warfarin",
      drugDisplay: "Warfarin",
      sourceBrands: ["Simarc-2"],
      targetLabelId: "Alkohol",
      category: "alcohol",
      severity: "major",
      verificationStatus: "verified",
      summaryId: "Alkohol meningkatkan risiko perdarahan pada terapi warfarin.",
      mechanismId: "Modulasi aktivitas enzim CYP2C9 hepatik.",
      clinicalEffectId: "Peningkatan INR dan risiko perdarahan saluran cerna.",
      managementId:
        "Hindari konsumsi alkohol berlebihan dan pantau INR tiap 1–2 minggu.",
      monitoringParameters: ["INR", "Tanda perdarahan"],
      referenceLinks: [
        {
          title: "Warfarin Food Interactions — Drugs.com",
          url: "https://www.drugs.com/food-interactions/warfarin.html",
          resolvedUrl: "https://www.drugs.com/food-interactions/warfarin.html",
          domain: "drugs.com",
          isSpecificInteractionPage: true,
          verifiedFromGrounding: true,
        },
      ],
      primarySource: "Drugs.com",
      sourceTier: "drugs_com",
      fromCache: true,
      verifiedAt: "2026-12-26T00:00:00.000Z",
    };

    const collapsedHtml = renderToStaticMarkup(
      <ContextualInteractionCard item={sampleFoodItem} />,
    );
    expect(collapsedHtml).toContain('aria-expanded="false"');
    expect(collapsedHtml).toContain("Lihat detail");
    expect(collapsedHtml).toContain("Warfarin");
    expect(collapsedHtml).toContain("Alkohol");
    expect(collapsedHtml).toContain("border-l-4 border-l-clinical-danger");
    expect(collapsedHtml).toContain("· Tersimpan");
    expect(collapsedHtml).not.toContain("Ringkasan Klinis");
    expect(collapsedHtml).not.toContain(sampleFoodItem.summaryId!);

    const expandedHtml = renderToStaticMarkup(
      <ContextualInteractionCard item={sampleFoodItem} defaultExpanded />,
    );
    expect(expandedHtml).toContain('aria-expanded="true"');
    expect(expandedHtml).toContain("Ringkasan Klinis");
    expect(expandedHtml).toContain("Rekomendasi Manajemen Apoteker");
    expect(expandedHtml).toContain("border-l-brand-primary");
    expect(expandedHtml).toContain("Simarc-2");
    expect(expandedHtml).toContain(
      'href="https://www.drugs.com/food-interactions/warfarin.html"',
    );
    expect(expandedHtml).toContain('target="_blank"');
    expect(expandedHtml).toContain('rel="noopener noreferrer"');
  });

  it("renders unverified drug_status card without target separator, with retry CTA and zero fake links", () => {
    const unverifiedItem: ContextualFlattenedItem = {
      itemKey: "warfarin::disease::unverified",
      kind: "drug_status",
      interactionType: "disease",
      drugNorm: "warfarin",
      drugDisplay: "Warfarin",
      sourceBrands: ["Simarc-2"],
      targetLabelId: null,
      category: "disease",
      severity: "unknown",
      verificationStatus: "unverified",
      summaryId: null,
      mechanismId: null,
      clinicalEffectId: null,
      managementId: null,
      monitoringParameters: [],
      referenceLinks: [],
      primarySource: "Belum Terverifikasi",
      sourceTier: null,
      fromCache: false,
      verifiedAt: null,
    };

    const html = renderToStaticMarkup(
      <ContextualInteractionCard
        item={unverifiedItem}
        defaultExpanded
        onRetryUnverified={vi.fn()}
      />,
    );
    expect(html).toContain('data-verification-status="unverified"');
    expect(html).toContain("border-dashed");
    expect(html).toContain("Warfarin");
    expect(html).not.toContain("×");
    expect(html).toContain("Jangan Dianggap Aman");
    expect(html).toContain("Coba Verifikasi Ulang");
    expect(html).not.toContain("Tautan Referensi Primer");
    expect(html).not.toContain("<a ");
  });

  it("exposes 3-tab lazy contextual state and handlers from InteractionSessionProvider with deterministic SSR initial props", () => {
    function Probe() {
      const ctx = useInteractionSession();
      return (
        <div
          data-active-tab={ctx.activeResultTab}
          data-food-status={ctx.foodTabState.status}
          data-disease-status={ctx.diseaseTabState.status}
          data-has-select={String(typeof ctx.handleSelectResultTab === "function")}
          data-has-stop={String(typeof ctx.handleStopContextualBatch === "function")}
          data-has-retry-drug={String(
            typeof ctx.handleRetryUnverifiedContextualDrug === "function",
          )}
          data-has-retry-tab={String(
            typeof ctx.handleRetryContextualTab === "function",
          )}
          data-has-toggle-none={String(
            typeof ctx.setShowContextualNoneSection === "function",
          )}
        />
      );
    }

    const html = renderToStaticMarkup(
      <InteractionSessionProvider
        initialActiveResultTab="food"
        initialFoodTabState={{
          ...createInitialContextualTabState(),
          status: "ready",
        }}
      >
        <Probe />
      </InteractionSessionProvider>,
    );

    expect(html).toContain('data-active-tab="food"');
    expect(html).toContain('data-food-status="ready"');
    expect(html).toContain('data-disease-status="idle"');
    expect(html).toContain('data-has-select="true"');
    expect(html).toContain('data-has-stop="true"');
    expect(html).toContain('data-has-retry-drug="true"');
    expect(html).toContain('data-has-retry-tab="true"');
    expect(html).toContain('data-has-toggle-none="true"');
  });

  it("renders collapsed unverified, expanded unverified with isRetrying, secondary_clinical badge, omits leading middot when source is null, and suppresses links when unverified", () => {
    const unverifiedWithBogusLink: ContextualFlattenedItem = {
      itemKey: "warfarin::food::unverified",
      kind: "drug_status",
      interactionType: "food",
      drugNorm: "warfarin",
      drugDisplay: "Warfarin",
      sourceBrands: [],
      targetLabelId: null,
      category: "food",
      severity: "unknown",
      verificationStatus: "unverified",
      summaryId: null,
      mechanismId: null,
      clinicalEffectId: null,
      managementId: null,
      monitoringParameters: [],
      referenceLinks: [
        {
          title: "Should Not Render",
          url: "https://www.drugs.com/food-interactions/warfarin.html",
          domain: "drugs.com",
          isSpecificInteractionPage: true,
          verifiedFromGrounding: true,
        },
      ],
      primarySource: "",
      sourceTier: null,
      fromCache: true,
      verifiedAt: null,
    };

    const collapsedUnverified = renderToStaticMarkup(
      <ContextualInteractionCard item={unverifiedWithBogusLink} />,
    );
    expect(collapsedUnverified).toContain('aria-expanded="false"');
    expect(collapsedUnverified).toContain("border-dashed");
    expect(collapsedUnverified).not.toContain("Jangan Dianggap Aman");
    expect(collapsedUnverified).toContain(">Tersimpan<");
    expect(collapsedUnverified).not.toContain("· Tersimpan");

    const retryingUnverified = renderToStaticMarkup(
      <ContextualInteractionCard
        item={unverifiedWithBogusLink}
        defaultExpanded
        isRetrying
        onRetryUnverified={vi.fn()}
      />,
    );
    expect(retryingUnverified).toContain("Memverifikasi ulang...");
    expect(retryingUnverified).toContain("disabled");
    expect(retryingUnverified).not.toContain("<a ");
    expect(retryingUnverified).not.toContain("Tautan Referensi Primer");

    const secondaryItem: ContextualFlattenedItem = {
      ...unverifiedWithBogusLink,
      itemKey: "warfarin::disease::gagal-ginjal",
      kind: "entry",
      interactionType: "disease",
      targetLabelId: "Gagal Ginjal Kronis",
      category: "disease",
      severity: "moderate",
      verificationStatus: "verified",
      summaryId: "Perlu penyesuaian pemantauan INR pada gangguan ginjal.",
      primarySource: "FDA Label",
      sourceTier: "secondary_clinical",
      fromCache: true,
    };

    const secondaryHtml = renderToStaticMarkup(
      <ContextualInteractionCard item={secondaryItem} defaultExpanded />,
    );
    expect(secondaryHtml).toContain('data-source-tier="secondary_clinical"');
    expect(secondaryHtml).toContain("Sumber Klinis Sekunder");
    expect(secondaryHtml).toContain("FDA Label");
    expect(secondaryHtml).toContain("· Tersimpan");
  });

  it("serializes concurrent Tab 2 and Tab 3 initial loads so Tab 3 reuses Tab 2 refreshedSessionToken", async () => {
    const coordinator: ContextualSessionCoordinator = {
      activeSessionToken: "tok-initial-unconsumed",
      sessionEpoch: 1,
      inFlightInitialTokenPromise: null,
    };
    const requestedTokens: Array<{ type: string; token: string }> = [];
    let releaseFoodFetch!: () => void;
    const foodFetchStarted = new Promise<void>((resolve) => {
      releaseFoodFetch = resolve;
    });
    let resolveFoodResponse!: (res: Response) => void;

    const mockFetch: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as {
        type: string;
        sessionToken: string;
      };
      requestedTokens.push({ type: body.type, token: body.sessionToken });
      if (body.type === "food") {
        releaseFoodFetch();
        return new Promise<Response>((resolve) => {
          resolveFoodResponse = resolve;
        });
      }
      return new Response(
        JSON.stringify({
          type: "disease",
          drugResults: [],
          pendingDrugs: [],
          batchSize: 3,
          aiAccessUsed: true,
          quota: null,
          disclaimer: "disclaimer",
        }),
        { status: 200 },
      );
    };

    let foodState = createInitialContextualTabState();
    let diseaseState = createInitialContextualTabState();
    const foodController = new AbortController();
    const diseaseController = new AbortController();

    const foodPromise = executeContextualTabLoad({
      type: "food",
      result: sampleFullResponse,
      coordinator,
      getState: () => foodState,
      updateState: (updater) => {
        foodState = updater(foodState);
      },
      controller: foodController,
      isControllerCurrent: () => true,
      clearController: vi.fn(),
      maskedByokKey: null,
      fetchFn: mockFetch,
      buildHeaders: () => ({ "Content-Type": "application/json" }),
      onQuotaSync: vi.fn(),
      onQuotaExceeded: vi.fn(),
      onUnauthorized: vi.fn(),
    });

    await foodFetchStarted;

    const diseasePromise = executeContextualTabLoad({
      type: "disease",
      result: sampleFullResponse,
      coordinator,
      getState: () => diseaseState,
      updateState: (updater) => {
        diseaseState = updater(diseaseState);
      },
      controller: diseaseController,
      isControllerCurrent: () => true,
      clearController: vi.fn(),
      maskedByokKey: null,
      fetchFn: mockFetch,
      buildHeaders: () => ({ "Content-Type": "application/json" }),
      onQuotaSync: vi.fn(),
      onQuotaExceeded: vi.fn(),
      onUnauthorized: vi.fn(),
    });

    // Disease must wait for Food's initial response before dispatching fetch
    expect(requestedTokens).toEqual([
      { type: "food", token: "tok-initial-unconsumed" },
    ]);

    resolveFoodResponse(
      new Response(
        JSON.stringify({
          type: "food",
          drugResults: [],
          pendingDrugs: [],
          batchSize: 3,
          aiAccessUsed: true,
          quota: null,
          refreshedSessionToken: "tok-refreshed-consumed",
          disclaimer: "disclaimer",
        }),
        { status: 200 },
      ),
    );

    await Promise.all([foodPromise, diseasePromise]);

    expect(requestedTokens).toEqual([
      { type: "food", token: "tok-initial-unconsumed" },
      { type: "disease", token: "tok-refreshed-consumed" },
    ]);
    expect(coordinator.activeSessionToken).toBe("tok-refreshed-consumed");
    expect(foodState.status).toBe("ready");
    expect(diseaseState.status).toBe("ready");
  });

  it("blocks stale single-drug retry from polluting a new session epoch token, quota, or drugResults", async () => {
    const coordinator: ContextualSessionCoordinator = {
      activeSessionToken: "tok-session-1",
      sessionEpoch: 1,
      inFlightInitialTokenPromise: null,
    };
    const onQuotaSync = vi.fn();
    let resolveStaleRetry!: (res: Response) => void;
    let passedSignal: AbortSignal | undefined;

    let state: ContextualTabSessionState = {
      ...createInitialContextualTabState(),
      status: "ready",
      drugResults: [
        {
          drugNorm: "captopril",
          drugDisplay: "Captopril",
          drugUsan: "Captopril",
          interactionType: "food",
          overallStatus: "unknown",
          verificationStatus: "unverified",
          entries: [],
          sourceBrands: ["Tensicap"],
          referenceLinks: [],
          primarySource: "Belum Terverifikasi",
          sourceTier: null,
          fromCache: false,
          verifiedAt: null,
        },
      ],
    };

    const retryController = new AbortController();
    const retryPromise = executeContextualSingleDrugRetry({
      type: "food",
      drugNorm: "captopril",
      result: sampleFullResponse,
      coordinator,
      getState: () => state,
      updateState: (updater) => {
        state = updater(state);
      },
      controller: retryController,
      isControllerCurrent: () => true,
      clearController: vi.fn(),
      maskedByokKey: null,
      fetchFn: (async (_url, init) => {
        passedSignal = init?.signal ?? undefined;
        return new Promise<Response>((resolve) => {
          resolveStaleRetry = resolve;
        });
      }) as typeof fetch,
      buildHeaders: () => ({ "Content-Type": "application/json" }),
      onQuotaSync,
      onQuotaExceeded: vi.fn(),
      onUnauthorized: vi.fn(),
    });

    expect(passedSignal).toBe(retryController.signal);
    expect(state.retryingDrugNorm).toBe("captopril");

    // Simulate user starting a new session while retry is still in flight
    coordinator.sessionEpoch = 2;
    coordinator.activeSessionToken = "tok-session-2";
    state = createInitialContextualTabState();

    resolveStaleRetry(
      new Response(
        JSON.stringify({
          type: "food",
          drugResults: [
            {
              drugNorm: "captopril",
              drugDisplay: "Captopril",
              drugUsan: "Captopril",
              interactionType: "food",
              overallStatus: "none",
              verificationStatus: "verified",
              entries: [],
              sourceBrands: [],
              referenceLinks: [],
              primarySource: "Drugs.com",
              sourceTier: "drugs_com",
              fromCache: false,
              verifiedAt: "2026-12-26T00:00:00.000Z",
            },
          ],
          pendingDrugs: [],
          batchSize: 3,
          aiAccessUsed: true,
          quota: mockUsageMap.interaction_check,
          refreshedSessionToken: "tok-stale-from-session-1",
          disclaimer: "disclaimer",
        }),
        { status: 200 },
      ),
    );

    await retryPromise;

    expect(coordinator.activeSessionToken).toBe("tok-session-2");
    expect(state.drugResults).toHaveLength(0);
    expect(state.retryingDrugNorm).toBeNull();
    expect(onQuotaSync).not.toHaveBeenCalled();
  });

  it("resumes remaining pendingDrugs on mid-batch retry without wiping completed drugResults", async () => {
    const coordinator: ContextualSessionCoordinator = {
      activeSessionToken: "tok-mid-batch",
      sessionEpoch: 1,
      inFlightInitialTokenPromise: null,
    };

    const existingOutcome: ContextualDrugOutcome = {
      drugNorm: "acetaminophen",
      drugDisplay: "Paracetamol",
      drugUsan: "Acetaminophen",
      interactionType: "food",
      overallStatus: "none",
      verificationStatus: "verified",
      entries: [],
      sourceBrands: ["Sanmol"],
      referenceLinks: [],
      primarySource: "Drugs.com",
      sourceTier: "drugs_com",
      fromCache: true,
      verifiedAt: "2026-12-26T00:00:00.000Z",
    };

    const pendingDrug = {
      drugNorm: "captopril",
      displayName: "Captopril",
      usanName: "Captopril",
      searchTerms: ["Captopril"],
      sourceBrands: ["Tensicap"],
    };

    let state: ContextualTabSessionState = {
      ...createInitialContextualTabState(),
      status: "ready",
      drugResults: [existingOutcome],
      pendingDrugs: [pendingDrug],
      batchWasStopped: true,
      retryingDrugNorm: "captopril",
      accessNotice: { type: "error", message: "Terputus" },
    };

    const requestBodies: Array<{ batchMode: string; drugs: Array<{ drugNorm: string }> }> = [];

    await executeContextualTabLoad({
      type: "food",
      result: sampleFullResponse,
      coordinator,
      getState: () => state,
      updateState: (updater) => {
        state = updater(state);
      },
      controller: new AbortController(),
      isControllerCurrent: () => true,
      clearController: vi.fn(),
      maskedByokKey: null,
      resumeFromPartial: true,
      fetchFn: (async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as {
          batchMode: string;
          drugs: Array<{ drugNorm: string }>;
        };
        requestBodies.push(body);
        return new Response(
          JSON.stringify({
            type: "food",
            drugResults: [
              {
                ...existingOutcome,
                drugNorm: "captopril",
                drugDisplay: "Captopril",
                drugUsan: "Captopril",
                sourceBrands: ["Tensicap"],
              },
            ],
            pendingDrugs: [],
            batchSize: 3,
            aiAccessUsed: true,
            quota: null,
            disclaimer: "disclaimer",
          }),
          { status: 200 },
        );
      }) as typeof fetch,
      buildHeaders: () => ({ "Content-Type": "application/json" }),
      onQuotaSync: vi.fn(),
      onQuotaExceeded: vi.fn(),
      onUnauthorized: vi.fn(),
    });

    expect(requestBodies).toHaveLength(1);
    expect(requestBodies[0].batchMode).toBe("full");
    expect(requestBodies[0].drugs.map((d) => d.drugNorm)).toEqual(["captopril"]);
    expect(state.status).toBe("ready");
    expect(state.pendingDrugs).toHaveLength(0);
    expect(state.batchWasStopped).toBe(false);
    expect(state.retryingDrugNorm).toBeNull();
    expect(state.drugResults.map((d) => d.drugNorm)).toEqual([
      "acetaminophen",
      "captopril",
    ]);
  });

  it("derives per-tab isByokRestored matching Tab 1 + !byokModalOpen semantics and surfaces explicit session-expired error when token is missing", () => {
    expect(
      computeContextualByokRestored({
        accessNotice: {
          type: "byok_required",
          isInvalidKey: false,
          message: "Perlu BYOK",
        },
        hasByokKey: true,
        maskedByokKey: "AIza••••••9xQ2",
        byokModalOpen: false,
        byokMaskedAtError: null,
      }),
    ).toBe(true);

    expect(
      computeContextualByokRestored({
        accessNotice: {
          type: "byok_required",
          isInvalidKey: false,
          message: "Perlu BYOK",
        },
        hasByokKey: true,
        maskedByokKey: "AIza••••••9xQ2",
        byokModalOpen: true,
        byokMaskedAtError: null,
      }),
    ).toBe(false);

    expect(
      computeContextualByokRestored({
        accessNotice: {
          type: "byok_required",
          isInvalidKey: true,
          message: "Key invalid",
        },
        hasByokKey: true,
        maskedByokKey: "AIza••••••OLD1",
        byokModalOpen: false,
        byokMaskedAtError: "AIza••••••OLD1",
      }),
    ).toBe(false);

    expect(
      computeContextualByokRestored({
        accessNotice: {
          type: "byok_required",
          isInvalidKey: true,
          message: "Key invalid",
        },
        hasByokKey: true,
        maskedByokKey: "AIza••••••NEW2",
        byokModalOpen: false,
        byokMaskedAtError: "AIza••••••OLD1",
      }),
    ).toBe(true);

    function ByokProbe() {
      const ctx = useInteractionSession();
      return (
        <div
          data-food-byok-restored={String(ctx.isFoodByokRestored)}
          data-disease-byok-restored={String(ctx.isDiseaseByokRestored)}
        />
      );
    }

    const html = renderToStaticMarkup(
      <InteractionSessionProvider
        initialFoodTabState={{
          ...createInitialContextualTabState(),
          status: "error",
          accessNotice: {
            type: "byok_required",
            isInvalidKey: false,
            message: "Perlu BYOK",
          },
        }}
      >
        <ByokProbe />
      </InteractionSessionProvider>,
    );
    expect(html).toContain('data-food-byok-restored="true"');
    expect(html).toContain('data-disease-byok-restored="false"');
  });

  it("surfaces explicit session-expired error and clears retryingDrugNorm when contextual tab loads without a session token", async () => {
    const coordinator: ContextualSessionCoordinator = {
      activeSessionToken: null,
      sessionEpoch: 1,
      inFlightInitialTokenPromise: null,
    };
    let state: ContextualTabSessionState = {
      ...createInitialContextualTabState(),
      retryingDrugNorm: "captopril",
    };

    await executeContextualTabLoad({
      type: "disease",
      result: sampleFullResponse,
      coordinator,
      getState: () => state,
      updateState: (updater) => {
        state = updater(state);
      },
      controller: new AbortController(),
      isControllerCurrent: () => true,
      clearController: vi.fn(),
      maskedByokKey: null,
      fetchFn: vi.fn() as unknown as typeof fetch,
      buildHeaders: () => ({ "Content-Type": "application/json" }),
      onQuotaSync: vi.fn(),
      onQuotaExceeded: vi.fn(),
      onUnauthorized: vi.fn(),
    });

    expect(state.status).toBe("error");
    expect(state.retryingDrugNorm).toBeNull();
    expect(state.accessNotice?.type).toBe("error");
    if (state.accessNotice?.type === "error") {
      expect(state.accessNotice.message).toContain(
        "Sesi pemeriksaan sudah berakhir",
      );
    }
  });
});

describe("3-Tab InteractionResultsView (Obat–Obat, Obat–Makanan, Obat–Penyakit)", () => {
  it("renders 3 tabs, unified ClinicalLoadingCard during Food tab load, and collapsed severity-sorted Disease cards", () => {
    const defaultHtml = renderToStaticMarkup(
      <InteractionCheckerWorkspace initialResult={sampleFullResponse} />,
    );
    expect(defaultHtml).toContain("Obat–Obat");
    expect(defaultHtml).toContain("Obat–Makanan");
    expect(defaultHtml).toContain("Obat–Penyakit");

    const loadingFoodHtml = renderToStaticMarkup(
      <InteractionCheckerWorkspace
        initialResult={sampleFullResponse}
        initialActiveResultTab="food"
        initialFoodTabState={{
          status: "loading",
          drugResults: [],
          pendingDrugs: [],
          batchProgress: null,
          batchWasStopped: false,
          accessNotice: null,
          byokMaskedAtError: null,
          retryingDrugNorm: null,
          showNoneSection: false,
        }}
      />,
    );
    expect(loadingFoodHtml).toContain("Memeriksa interaksi obat–makanan");
    expect(loadingFoodHtml).toContain("clinical-indeterminate-bar");
    expect(loadingFoodHtml).not.toContain("Salin Ringkasan Interaksi");

    const readyDiseaseHtml = renderToStaticMarkup(
      <InteractionCheckerWorkspace
        initialResult={sampleFullResponse}
        initialActiveResultTab="disease"
        initialDiseaseTabState={{
          status: "ready",
          drugResults: [
            {
              drugNorm: "ibuprofen",
              drugDisplay: "Ibuprofen",
              drugUsan: "Ibuprofen",
              interactionType: "disease",
              overallStatus: "has_interactions",
              verificationStatus: "verified",
              entries: [
                {
                  entryKey: "ibuprofen::disease::retensi-cairan",
                  targetLabelId: "Retensi Cairan",
                  category: "disease",
                  severity: "moderate",
                  summaryId: "NSAID dapat menurunkan ekskresi natrium.",
                  mechanismId: null,
                  clinicalEffectId: null,
                  managementId: "Pantau tekanan darah dan tanda edema.",
                  monitoringParameters: [],
                },
                {
                  entryKey: "ibuprofen::disease::tukak-lambung",
                  targetLabelId: "Tukak Lambung",
                  category: "disease",
                  severity: "major",
                  summaryId: "Risiko perdarahan lambung.",
                  mechanismId: null,
                  clinicalEffectId: null,
                  managementId: "Hindari pada tukak lambung aktif.",
                  monitoringParameters: [],
                },
              ],
              sourceBrands: [],
              referenceLinks: [],
              primarySource: "Drugs.com",
              sourceTier: "drugs_com",
              fromCache: true,
              verifiedAt: "2026-12-26T00:00:00.000Z",
            },
            {
              drugNorm: "paracetamol",
              drugDisplay: "Paracetamol",
              drugUsan: "Acetaminophen",
              interactionType: "disease",
              overallStatus: "none",
              verificationStatus: "verified",
              entries: [],
              sourceBrands: [],
              referenceLinks: [],
              primarySource: "Drugs.com",
              sourceTier: "drugs_com",
              fromCache: true,
              verifiedAt: "2026-12-26T00:00:00.000Z",
            },
          ],
          pendingDrugs: [],
          batchProgress: null,
          batchWasStopped: false,
          accessNotice: null,
          byokMaskedAtError: null,
          retryingDrugNorm: null,
          showNoneSection: false,
        }}
      />,
    );
    expect(readyDiseaseHtml).toContain("Ibuprofen");
    expect(readyDiseaseHtml).toContain("Tukak Lambung");
    expect(readyDiseaseHtml).toContain("Retensi Cairan");
    const majorIdx = readyDiseaseHtml.indexOf(
      'data-contextual-item="ibuprofen::disease::tukak-lambung"',
    );
    const moderateIdx = readyDiseaseHtml.indexOf(
      'data-contextual-item="ibuprofen::disease::retensi-cairan"',
    );
    expect(majorIdx).toBeGreaterThan(-1);
    expect(moderateIdx).toBeGreaterThan(-1);
    expect(majorIdx).toBeLessThan(moderateIdx);
    expect(readyDiseaseHtml).toMatch(
      /data-contextual-item="ibuprofen::disease::tukak-lambung"[^>]*>.*?<button[^>]*aria-expanded="false"/,
    );
    expect(readyDiseaseHtml).toMatch(
      /data-contextual-item="ibuprofen::disease::retensi-cairan"[^>]*>.*?<button[^>]*aria-expanded="false"/,
    );
    expect(readyDiseaseHtml).not.toContain('aria-expanded="true"');
    expect(readyDiseaseHtml).toContain("Tidak Ditemukan Interaksi Penyakit");
    expect(readyDiseaseHtml).not.toContain("cache instan");

    const expandedNoneDiseaseHtml = renderToStaticMarkup(
      <InteractionCheckerWorkspace
        initialResult={sampleFullResponse}
        initialActiveResultTab="disease"
        initialDiseaseTabState={{
          ...createInitialContextualTabState(),
          status: "ready",
          showNoneSection: true,
          drugResults: [
            {
              drugNorm: "paracetamol",
              drugDisplay: "Paracetamol",
              drugUsan: "Acetaminophen",
              interactionType: "disease",
              overallStatus: "none",
              verificationStatus: "verified",
              entries: [],
              sourceBrands: ["Sanmol"],
              referenceLinks: [],
              primarySource: "Drugs.com",
              sourceTier: "drugs_com",
              fromCache: true,
              verifiedAt: "2026-12-26T00:00:00.000Z",
            },
          ],
        }}
      />,
    );
    expect(expandedNoneDiseaseHtml).toContain("Paracetamol");
    expect(expandedNoneDiseaseHtml).toContain("Sanmol");
    expect(expandedNoneDiseaseHtml).toContain("Drugs.com");
    expect(expandedNoneDiseaseHtml).toContain("Tersimpan");
    expect(expandedNoneDiseaseHtml).not.toContain("cache instan");
  });

  it("handles stopped contextual tabs, batching, error retry, BYOK gate/restored banners, and max 1 primary CTA", () => {
    const batchingFoodHtml = renderToStaticMarkup(
      <InteractionCheckerWorkspace
        initialResult={sampleFullResponse}
        initialActiveResultTab="food"
        initialFoodTabState={{
          ...createInitialContextualTabState(),
          status: "batching",
          batchProgress: { completed: 1, total: 3 },
          pendingDrugs: [
            {
              drugNorm: "ibuprofen",
              displayName: "Ibuprofen",
              usanName: "Ibuprofen",
              searchTerms: ["Ibuprofen"],
              sourceBrands: [],
            },
          ],
        }}
      />,
    );
    expect(batchingFoodHtml).toContain("Hentikan");
    expect(batchingFoodHtml).not.toContain("Salin Ringkasan Interaksi");

    const stoppedWithPendingHtml = renderToStaticMarkup(
      <InteractionCheckerWorkspace
        initialResult={sampleFullResponse}
        initialActiveResultTab="food"
        initialFoodTabState={{
          ...createInitialContextualTabState(),
          status: "ready",
          batchWasStopped: true,
          drugResults: [
            {
              drugNorm: "paracetamol",
              drugDisplay: "Paracetamol",
              drugUsan: "Acetaminophen",
              interactionType: "food",
              overallStatus: "none",
              verificationStatus: "verified",
              entries: [],
              sourceBrands: [],
              referenceLinks: [],
              primarySource: "Drugs.com",
              sourceTier: "drugs_com",
              fromCache: true,
              verifiedAt: "2026-12-26T00:00:00.000Z",
            },
          ],
          pendingDrugs: [
            {
              drugNorm: "ibuprofen",
              displayName: "Ibuprofen",
              usanName: "Ibuprofen",
              searchTerms: ["Ibuprofen"],
              sourceBrands: [],
            },
          ],
        }}
      />,
    );
    expect(stoppedWithPendingHtml).toContain("dihentikan sebelum selesai");
    expect(stoppedWithPendingHtml).toContain("Lanjutkan pemeriksaan");
    expect(stoppedWithPendingHtml).not.toContain(
      "Tidak Ditemukan Interaksi Obat–Makanan Bermakna",
    );

    const stoppedEmptyHtml = renderToStaticMarkup(
      <InteractionCheckerWorkspace
        initialResult={sampleFullResponse}
        initialActiveResultTab="disease"
        initialDiseaseTabState={{
          ...createInitialContextualTabState(),
          status: "ready",
          batchWasStopped: true,
          drugResults: [],
          pendingDrugs: [],
        }}
      />,
    );
    expect(stoppedEmptyHtml).toContain("dihentikan sebelum selesai");
    expect(stoppedEmptyHtml).toContain("Coba lagi");

    const errorFoodHtml = renderToStaticMarkup(
      <InteractionCheckerWorkspace
        initialResult={sampleFullResponse}
        initialActiveResultTab="food"
        initialFoodTabState={{
          ...createInitialContextualTabState(),
          status: "error",
          accessNotice: {
            type: "error",
            message: "Koneksi terputus saat memeriksa interaksi obat–makanan.",
          },
        }}
      />,
    );
    expect(errorFoodHtml).toContain(
      "Koneksi terputus saat memeriksa interaksi obat–makanan.",
    );
    expect(errorFoodHtml).toContain("Coba muat ulang");

    const failedBatchEmptyHtml = renderToStaticMarkup(
      <InteractionCheckerWorkspace
        initialResult={sampleFullResponse}
        initialActiveResultTab="food"
        initialFoodTabState={{
          ...createInitialContextualTabState(),
          status: "error",
          batchWasStopped: true,
          drugResults: [],
          pendingDrugs: [],
          accessNotice: {
            type: "error",
            message: "Koneksi terputus saat melanjutkan verifikasi interaksi obat–makanan.",
          },
        }}
      />,
    );
    expect(failedBatchEmptyHtml).not.toContain("dihentikan sebelum selesai");
    expect(failedBatchEmptyHtml).toMatch(
      /<div role="alert"[^>]*><div[^>]*>.*?Koneksi terputus saat melanjutkan verifikasi interaksi obat–makanan\..*?<\/div><button[^>]*>.*?Coba muat ulang.*?<\/button><\/div>/,
    );

    const failedBatchPartialHtml = renderToStaticMarkup(
      <InteractionCheckerWorkspace
        initialResult={sampleFullResponse}
        initialActiveResultTab="food"
        initialFoodTabState={{
          ...createInitialContextualTabState(),
          status: "ready",
          batchWasStopped: true,
          drugResults: [
            {
              drugNorm: "paracetamol",
              drugDisplay: "Paracetamol",
              drugUsan: "Acetaminophen",
              interactionType: "food",
              overallStatus: "none",
              verificationStatus: "verified",
              entries: [],
              sourceBrands: [],
              referenceLinks: [],
              primarySource: "Drugs.com",
              sourceTier: "drugs_com",
              fromCache: true,
              verifiedAt: "2026-12-26T00:00:00.000Z",
            },
          ],
          pendingDrugs: [
            {
              drugNorm: "ibuprofen",
              displayName: "Ibuprofen",
              usanName: "Ibuprofen",
              searchTerms: ["Ibuprofen"],
              sourceBrands: [],
            },
          ],
          accessNotice: {
            type: "error",
            message: "Koneksi terputus saat melanjutkan verifikasi interaksi obat–makanan.",
          },
        }}
      />,
    );
    expect(failedBatchPartialHtml).not.toContain("dihentikan sebelum selesai");
    expect(failedBatchPartialHtml).toMatch(
      /<div role="alert"[^>]*><div[^>]*>.*?Koneksi terputus saat melanjutkan verifikasi interaksi obat–makanan\..*?<\/div><button[^>]*>.*?Lanjutkan pemeriksaan.*?<\/button><\/div>/,
    );
    expect(failedBatchPartialHtml).toMatch(
      /Masih ada\s*<span[^>]*>1<\/span>\s*zat aktif yang belum selesai diperiksa\./,
    );

    const byokRestoredFoodHtml = renderToStaticMarkup(
      <InteractionCheckerWorkspace
        initialResult={sampleFullResponse}
        initialActiveResultTab="food"
        initialAccessNotice={{
          type: "byok_required",
          isInvalidKey: false,
          message: "Perlu BYOK tab 1.",
        }}
        initialFoodTabState={{
          ...createInitialContextualTabState(),
          status: "error",
          accessNotice: {
            type: "byok_required",
            isInvalidKey: false,
            message: "Perlu BYOK tab makanan.",
          },
        }}
      />,
    );
    expect(byokRestoredFoodHtml).toContain(
      "Kunci API pribadi tersimpan di browser Anda.",
    );
    expect(byokRestoredFoodHtml).toContain("Periksa interaksi");
    expect(
      (byokRestoredFoodHtml.match(/data-variant="default"/g) ?? []).length,
    ).toBe(1);

    mockHasByokKey = false;
    try {
      const byokGateDiseaseHtml = renderToStaticMarkup(
        <InteractionCheckerWorkspace
          initialResult={sampleFullResponse}
          initialActiveResultTab="disease"
          initialAccessNotice={{
            type: "byok_required",
            isInvalidKey: false,
            message: "Perlu BYOK tab 1.",
          }}
          initialDiseaseTabState={{
            ...createInitialContextualTabState(),
            status: "error",
            accessNotice: {
              type: "byok_required",
              isInvalidKey: false,
              message: "Perlu BYOK tab penyakit.",
            },
          }}
        />,
      );
      expect(byokGateDiseaseHtml).toContain("Perlu BYOK tab penyakit.");
      expect(byokGateDiseaseHtml).toContain("Atur API Key (BYOK)");
      expect(
        (byokGateDiseaseHtml.match(/data-variant="default"/g) ?? []).length,
      ).toBe(1);
    } finally {
      mockHasByokKey = true;
    }
  });

  it("includes incomplete-screening warning in SOAP clipboard for partial Food/Disease pending counts", () => {
    const partialSoap = formatInteractionSummaryForClipboard([], sampleFullResponse, {
      foodResults: [],
      foodPendingCount: 2,
      diseaseResults: [
        {
          drugNorm: "paracetamol",
          drugDisplay: "Paracetamol",
          drugUsan: "Acetaminophen",
          interactionType: "disease",
          overallStatus: "none",
          verificationStatus: "verified",
          entries: [],
          sourceBrands: [],
          referenceLinks: [],
          primarySource: "Drugs.com",
          sourceTier: "drugs_com",
          fromCache: true,
          verifiedAt: "2026-12-26T00:00:00.000Z",
        },
      ],
      diseasePendingCount: 1,
    });

    expect(partialSoap).toContain("INTERAKSI OBAT–MAKANAN:");
    expect(partialSoap).toContain(
      "PERHATIAN: Pemeriksaan belum selesai (2 zat aktif belum diverifikasi).",
    );
    expect(partialSoap).toContain("INTERAKSI OBAT–PENYAKIT:");
    expect(partialSoap).toContain(
      "PERHATIAN: Pemeriksaan belum selesai (1 zat aktif belum diverifikasi).",
    );
  });

  it("uses contextual title in ProgressiveBatchStatusCard, slices searchTerms to 12, and keeps mobile touch targets on BYOK-restored CTA", () => {
    const batchingFoodHtml = renderToStaticMarkup(
      <InteractionCheckerWorkspace
        initialResult={sampleFullResponse}
        initialActiveResultTab="food"
        initialFoodTabState={{
          ...createInitialContextualTabState(),
          status: "batching",
          batchProgress: { completed: 1, total: 3 },
          pendingDrugs: [
            {
              drugNorm: "ibuprofen",
              displayName: "Ibuprofen",
              usanName: "Ibuprofen",
              searchTerms: ["Ibuprofen"],
              sourceBrands: [],
            },
          ],
        }}
      />,
    );
    expect(batchingFoodHtml).toContain("Memeriksa interaksi obat–makanan");

    const compactDiseaseBatchHtml = renderToStaticMarkup(
      <ProgressiveBatchStatusCard
        completed={2}
        total={5}
        hasVisibleResults
        title="Memeriksa interaksi obat–penyakit"
        onStop={vi.fn()}
      />,
    );
    expect(compactDiseaseBatchHtml).toContain("Memeriksa interaksi obat–penyakit");
    expect(compactDiseaseBatchHtml).toContain(
      'aria-label="Memeriksa interaksi obat–penyakit"',
    );

    const manyTermsResult: InteractionCheckResponse = {
      ...sampleFullResponse,
      resolvedIngredients: [
        {
          ...sampleFullResponse.resolvedIngredients[0],
          searchTerms: Array.from({ length: 16 }, (_, idx) => `term-${idx + 1}`),
        },
      ],
    };
    const pending = buildPendingContextualDrugs(manyTermsResult);
    expect(pending[0].searchTerms).toHaveLength(12);
    expect(pending[0].searchTerms[11]).toBe("term-12");

    const byokRestoredFoodHtml = renderToStaticMarkup(
      <InteractionCheckerWorkspace
        initialResult={sampleFullResponse}
        initialActiveResultTab="food"
        initialFoodTabState={{
          ...createInitialContextualTabState(),
          status: "error",
          accessNotice: {
            type: "byok_required",
            isInvalidKey: false,
            message: "Perlu BYOK tab makanan.",
          },
        }}
      />,
    );
    expect(byokRestoredFoodHtml).toContain("min-h-11 shrink-0 gap-2 px-4 text-xs font-medium md:min-h-9");
  });
});
