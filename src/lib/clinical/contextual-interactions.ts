import { z } from "zod";
import type { DailyFeatureQuotaSnapshot } from "@/lib/auth/features";
import { normalizeWhitespace } from "@/lib/drugs/normalize";
import {
  INTERACTION_SEVERITIES,
  type InteractionReferenceLink,
  type InteractionSeverity,
  type InteractionSourceTier,
} from "@/lib/services/interaction-lazy-cache";

export const CONTEXTUAL_INTERACTION_TYPES = ["food", "disease"] as const;
export type ContextualInteractionType = (typeof CONTEXTUAL_INTERACTION_TYPES)[number];

export const CONTEXTUAL_INTERACTION_CATEGORIES = [
  "food",
  "beverage",
  "alcohol",
  "supplement",
  "disease",
] as const;
export type ContextualInteractionCategory =
  (typeof CONTEXTUAL_INTERACTION_CATEGORIES)[number];

export const CONTEXTUAL_OVERALL_STATUSES = [
  "has_interactions",
  "none",
  "unknown",
] as const;
export type ContextualOverallStatus = (typeof CONTEXTUAL_OVERALL_STATUSES)[number];

export const CONTEXTUAL_BATCH_SIZE = 3;

export const contextualInteractionEntrySchema = z.object({
  entryKey: z.string().min(3).max(240).optional(),
  targetLabelId: z
    .string()
    .transform((v) => normalizeWhitespace(v))
    .pipe(z.string().min(2).max(160)),
  category: z.enum(CONTEXTUAL_INTERACTION_CATEGORIES),
  severity: z.enum(INTERACTION_SEVERITIES),
  summaryId: z
    .string()
    .transform((v) => normalizeWhitespace(v))
    .pipe(z.string().min(4).max(1200)),
  mechanismId: z
    .string()
    .transform((v) => normalizeWhitespace(v))
    .pipe(z.string().min(1).max(1000))
    .nullable()
    .optional()
    .transform((v) => v ?? null),
  clinicalEffectId: z
    .string()
    .transform((v) => normalizeWhitespace(v))
    .pipe(z.string().min(1).max(1000))
    .nullable()
    .optional()
    .transform((v) => v ?? null),
  managementId: z
    .string()
    .transform((v) => normalizeWhitespace(v))
    .pipe(z.string().min(4).max(1200)),
  monitoringParameters: z
    .array(
      z
        .string()
        .transform((v) => normalizeWhitespace(v))
        .pipe(z.string().min(1).max(120)),
    )
    .max(8)
    .default([]),
});

export interface ContextualInteractionEntry {
  entryKey: string;
  targetLabelId: string;
  category: ContextualInteractionCategory;
  severity: InteractionSeverity;
  summaryId: string;
  mechanismId: string | null;
  clinicalEffectId: string | null;
  managementId: string;
  monitoringParameters: string[];
}

export const pendingContextualDrugSchema = z.object({
  drugNorm: z
    .string()
    .transform((v) => normalizeWhitespace(v).toLowerCase())
    .pipe(z.string().min(2).max(160)),
  displayName: z
    .string()
    .transform((v) => normalizeWhitespace(v))
    .pipe(z.string().min(2).max(160)),
  usanName: z
    .string()
    .transform((v) => normalizeWhitespace(v))
    .pipe(z.string().min(2).max(160)),
  searchTerms: z.array(z.string().min(1).max(160)).min(1).max(12),
  sourceBrands: z.array(z.string().max(160)).max(30).default([]),
});

export type PendingContextualDrug = z.infer<typeof pendingContextualDrugSchema>;

export interface ContextualDrugOutcome {
  drugNorm: string;
  drugDisplay: string;
  drugUsan: string;
  interactionType: ContextualInteractionType;
  overallStatus: ContextualOverallStatus;
  verificationStatus: "verified" | "unverified";
  entries: ContextualInteractionEntry[];
  sourceBrands: string[];
  referenceLinks: InteractionReferenceLink[];
  primarySource: string;
  sourceTier: InteractionSourceTier | null;
  fromCache: boolean;
  verifiedAt: string | null;
}

export interface ContextualInteractionResponse {
  type: ContextualInteractionType;
  drugResults: ContextualDrugOutcome[];
  pendingDrugs: PendingContextualDrug[];
  batchSize: number;
  aiAccessUsed: boolean;
  quota: DailyFeatureQuotaSnapshot | null;
  refreshedSessionToken?: string | null;
  disclaimer: string;
}

export interface ContextualFlattenedItem {
  itemKey: string;
  kind: "entry" | "drug_status";
  interactionType: ContextualInteractionType;
  drugNorm: string;
  drugDisplay: string;
  sourceBrands: string[];
  targetLabelId: string | null;
  category: ContextualInteractionCategory | null;
  severity: InteractionSeverity;
  verificationStatus: "verified" | "unverified";
  summaryId: string | null;
  mechanismId: string | null;
  clinicalEffectId: string | null;
  managementId: string | null;
  monitoringParameters: string[];
  referenceLinks: InteractionReferenceLink[];
  primarySource: string;
  sourceTier: InteractionSourceTier | null;
  fromCache: boolean;
  verifiedAt: string | null;
}

function toTargetSlug(raw: string): string {
  return raw
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

/**
 * Membangkitkan kunci entri kanonik yang deterministik per zat aktif, tipe kontekstual, dan target.
 */
export function buildContextualEntryKey(
  drugNorm: string,
  type: ContextualInteractionType,
  targetLabel: string,
): string {
  const slug = toTargetSlug(targetLabel) || "item";
  return `${drugNorm.trim().toLowerCase()}::${type}::${slug}`;
}

/**
 * Memvalidasi, menormalisasi kategori, serta melakukan deduplikasi entri dan parameter pemantauan.
 */
export function normalizeContextualEntries(
  drugNorm: string,
  type: ContextualInteractionType,
  raw: unknown,
): ContextualInteractionEntry[] {
  if (!Array.isArray(raw)) return [];
  const normKey = drugNorm.trim().toLowerCase();
  const seenKeys = new Set<string>();
  const out: ContextualInteractionEntry[] = [];

  for (const item of raw) {
    const parsed = contextualInteractionEntrySchema.safeParse(item);
    if (!parsed.success) continue;

    const data = parsed.data;
    const category: ContextualInteractionCategory =
      type === "disease"
        ? "disease"
        : data.category === "disease"
          ? "food"
          : data.category;
    const entryKey = buildContextualEntryKey(normKey, type, data.targetLabelId);
    if (seenKeys.has(entryKey)) continue;
    seenKeys.add(entryKey);

    const seenParams = new Set<string>();
    const monitoringParameters: string[] = [];
    for (const param of data.monitoringParameters) {
      const pKey = param.toLowerCase();
      if (seenParams.has(pKey)) continue;
      seenParams.add(pKey);
      monitoringParameters.push(param);
    }

    out.push({
      entryKey,
      targetLabelId: data.targetLabelId,
      category,
      severity: data.severity,
      summaryId: data.summaryId,
      mechanismId: data.mechanismId,
      clinicalEffectId: data.clinicalEffectId,
      managementId: data.managementId,
      monitoringParameters,
    });
  }

  return out;
}

function getFlattenedRank(item: ContextualFlattenedItem): number {
  if (item.verificationStatus === "unverified") {
    return 3;
  }
  const rankMap: Record<InteractionSeverity, number> = {
    major: 0,
    moderate: 1,
    minor: 2,
    unknown: 4,
    none: 5,
  };
  return rankMap[item.severity];
}

/**
 * Mengubah daftar hasil per obat menjadi daftar kartu pipih terurut ketat:
 * Major -> Moderate -> Minor -> Unverified -> Unknown, serta memisahkan obat berstatus `none`.
 */
export function flattenAndSortContextualOutcomes(
  outcomes: readonly ContextualDrugOutcome[],
): {
  notableItems: ContextualFlattenedItem[];
  noneDrugs: ContextualDrugOutcome[];
} {
  const notableItems: ContextualFlattenedItem[] = [];
  const noneDrugs: ContextualDrugOutcome[] = [];

  for (const outcome of outcomes) {
    if (outcome.verificationStatus === "unverified") {
      notableItems.push({
        itemKey: `${outcome.drugNorm}::${outcome.interactionType}::unverified`,
        kind: "drug_status",
        interactionType: outcome.interactionType,
        drugNorm: outcome.drugNorm,
        drugDisplay: outcome.drugDisplay,
        sourceBrands: outcome.sourceBrands,
        targetLabelId: null,
        category: outcome.interactionType === "disease" ? "disease" : "food",
        severity: "unknown",
        verificationStatus: "unverified",
        summaryId: null,
        mechanismId: null,
        clinicalEffectId: null,
        managementId: null,
        monitoringParameters: [],
        referenceLinks: [],
        primarySource: outcome.primarySource,
        sourceTier: null,
        fromCache: false,
        verifiedAt: null,
      });
      continue;
    }

    const activeEntries = outcome.entries.filter((entry) => entry.severity !== "none");
    if (outcome.overallStatus === "has_interactions" && activeEntries.length > 0) {
      for (const entry of activeEntries) {
        notableItems.push({
          itemKey: entry.entryKey,
          kind: "entry",
          interactionType: outcome.interactionType,
          drugNorm: outcome.drugNorm,
          drugDisplay: outcome.drugDisplay,
          sourceBrands: outcome.sourceBrands,
          targetLabelId: entry.targetLabelId,
          category: entry.category,
          severity: entry.severity,
          verificationStatus: "verified",
          summaryId: entry.summaryId,
          mechanismId: entry.mechanismId,
          clinicalEffectId: entry.clinicalEffectId,
          managementId: entry.managementId,
          monitoringParameters: entry.monitoringParameters,
          referenceLinks: outcome.referenceLinks,
          primarySource: outcome.primarySource,
          sourceTier: outcome.sourceTier,
          fromCache: outcome.fromCache,
          verifiedAt: outcome.verifiedAt,
        });
      }
      continue;
    }

    if (outcome.overallStatus === "none") {
      noneDrugs.push(outcome);
      continue;
    }

    notableItems.push({
      itemKey: `${outcome.drugNorm}::${outcome.interactionType}::unknown`,
      kind: "drug_status",
      interactionType: outcome.interactionType,
      drugNorm: outcome.drugNorm,
      drugDisplay: outcome.drugDisplay,
      sourceBrands: outcome.sourceBrands,
      targetLabelId: null,
      category: outcome.interactionType === "disease" ? "disease" : "food",
      severity: "unknown",
      verificationStatus: "verified",
      summaryId:
        outcome.interactionType === "food"
          ? `Referensi klinis yang tersedia tidak menyediakan data interaksi obat–makanan langsung untuk ${outcome.drugDisplay}.`
          : `Referensi klinis yang tersedia tidak menyediakan data interaksi obat–penyakit terstruktur untuk ${outcome.drugDisplay}.`,
      mechanismId: null,
      clinicalEffectId: null,
      managementId:
        "Tetap tinjau kondisi klinis pasien, fungsi organ, serta aturan minum pada monografi resmi obat.",
      monitoringParameters: [],
      referenceLinks: outcome.referenceLinks,
      primarySource: outcome.primarySource,
      sourceTier: outcome.sourceTier,
      fromCache: outcome.fromCache,
      verifiedAt: outcome.verifiedAt,
    });
  }

  notableItems.sort((a, b) => {
    const rankDiff = getFlattenedRank(a) - getFlattenedRank(b);
    if (rankDiff !== 0) return rankDiff;
    return a.itemKey.localeCompare(b.itemKey);
  });

  noneDrugs.sort((a, b) => a.drugDisplay.localeCompare(b.drugDisplay));

  return { notableItems, noneDrugs };
}
