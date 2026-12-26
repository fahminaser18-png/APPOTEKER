import { describe, expect, it } from "vitest";
import {
  buildContextualEntryKey,
  flattenAndSortContextualOutcomes,
  normalizeContextualEntries,
  type ContextualDrugOutcome,
} from "@/lib/clinical/contextual-interactions";

describe("contextual-interactions domain model & deterministic sorting", () => {
  it("builds stable canonical entryKey slugs and deduplicates normalized entries", () => {
    expect(
      buildContextualEntryKey("warfarin", "food", "Makanan Tinggi Vitamin K (Sayuran Hijau)"),
    ).toBe("warfarin::food::makanan-tinggi-vitamin-k-sayuran-hijau");

    const normalized = normalizeContextualEntries("warfarin", "food", [
      {
        targetLabelId: "  Alkohol  ",
        category: "alcohol",
        severity: "major",
        summaryId: "Konsumsi alkohol dapat mengubah metabolisme warfarin.",
        mechanismId: "Induksi atau inhibisi CYP2C9.",
        clinicalEffectId: "Peningkatan risiko perdarahan atau fluktuasi INR.",
        managementId: "Hindari konsumsi alkohol berlebihan dan pantau INR.",
        monitoringParameters: ["INR", "inr", "Tanda perdarahan"],
      },
      {
        // Duplicate target should be deduplicated by entryKey
        targetLabelId: "Alkohol",
        category: "alcohol",
        severity: "moderate",
        summaryId: "Duplikat.",
        mechanismId: null,
        clinicalEffectId: null,
        managementId: "Duplikat.",
        monitoringParameters: [],
      },
      {
        // Invalid entry missing managementId should be ignored cleanly
        targetLabelId: "",
        category: "food",
        severity: "minor",
      },
    ]);

    expect(normalized).toHaveLength(1);
    expect(normalized[0]).toMatchObject({
      entryKey: "warfarin::food::alkohol",
      targetLabelId: "Alkohol",
      category: "alcohol",
      severity: "major",
      monitoringParameters: ["INR", "Tanda perdarahan"],
    });
  });

  it("flattens multi-drug outcomes and sorts strictly Major -> Moderate -> Minor -> Unverified -> Unknown while separating None drugs", () => {
    const outcomes: ContextualDrugOutcome[] = [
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
      {
        drugNorm: "cinnarizine",
        drugDisplay: "Cinnarizine",
        drugUsan: "Cinnarizine",
        interactionType: "disease",
        overallStatus: "unknown",
        verificationStatus: "verified",
        entries: [],
        sourceBrands: [],
        referenceLinks: [],
        primarySource: "US FDA / DailyMed",
        sourceTier: "secondary_clinical",
        fromCache: false,
        verifiedAt: "2026-12-26T00:00:00.000Z",
      },
      {
        drugNorm: "captopril",
        drugDisplay: "Captopril",
        drugUsan: "Captopril",
        interactionType: "disease",
        overallStatus: "unknown",
        verificationStatus: "unverified",
        entries: [],
        sourceBrands: [],
        referenceLinks: [],
        primarySource: "Belum Terverifikasi",
        sourceTier: null,
        fromCache: false,
        verifiedAt: null,
      },
      {
        drugNorm: "ibuprofen",
        drugDisplay: "Ibuprofen",
        drugUsan: "Ibuprofen",
        interactionType: "disease",
        overallStatus: "has_interactions",
        verificationStatus: "verified",
        entries: [
          {
            entryKey: "ibuprofen::disease::hipertensi",
            targetLabelId: "Hipertensi",
            category: "disease",
            severity: "moderate",
            summaryId: "NSAID dapat menaikkan tekanan darah.",
            mechanismId: "Retensi natrium dan inhibisi prostaglandin ginjal.",
            clinicalEffectId: "Penurunan efektivitas antihipertensi.",
            managementId: "Pantau tekanan darah secara berkala.",
            monitoringParameters: ["Tekanan darah"],
          },
          {
            entryKey: "ibuprofen::disease::tukak-lambung",
            targetLabelId: "Tukak Lambung & Perdarahan GI",
            category: "disease",
            severity: "major",
            summaryId: "Risiko tinggi perdarahan saluran cerna.",
            mechanismId: "Inhibisi COX-1 mukosa lambung.",
            clinicalEffectId: "Perdarahan atau perforasi lambung.",
            managementId: "Hindari penggunaan pada tukak lambung aktif.",
            monitoringParameters: ["Hb", "Tanda melena"],
          },
        ],
        sourceBrands: ["Proris"],
        referenceLinks: [
          {
            title: "Ibuprofen Disease Interactions — Drugs.com",
            url: "https://www.drugs.com/disease-interactions/ibuprofen.html",
            domain: "drugs.com",
            isSpecificInteractionPage: true,
            verifiedFromGrounding: true,
          },
        ],
        primarySource: "Drugs.com",
        sourceTier: "drugs_com",
        fromCache: true,
        verifiedAt: "2026-12-26T00:00:00.000Z",
      },
    ];

    const { notableItems, noneDrugs } = flattenAndSortContextualOutcomes(outcomes);

    expect(noneDrugs.map((d) => d.drugNorm)).toEqual(["paracetamol"]);
    expect(notableItems.map((i) => i.itemKey)).toEqual([
      "ibuprofen::disease::tukak-lambung",
      "ibuprofen::disease::hipertensi",
      "captopril::disease::unverified",
      "cinnarizine::disease::unknown",
    ]);
  });
});
