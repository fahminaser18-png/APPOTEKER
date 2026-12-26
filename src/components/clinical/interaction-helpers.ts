import {
  formatStrength,
  isSafeHttpUrl,
} from "@/components/clinical/clinical-helpers";
import type {
  AiFeatureKey,
  DailyFeatureQuotaSnapshot,
} from "@/lib/auth/features";
import {
  flattenAndSortContextualOutcomes,
  type ContextualDrugOutcome,
} from "@/lib/clinical/contextual-interactions";
import {
  MAX_INTERACTION_ITEMS_SERVER_SAFETY_CAP,
  computeInteractionStats,
  sortInteractionResults,
  type InteractionCheckItemInput,
  type InteractionCheckRequestInput,
  type InteractionCheckResponse,
  type InteractionPairOutcome,
} from "@/lib/clinical/interaction-engine";
import { normalizeWhitespace } from "@/lib/drugs/normalize";
import type {
  BrandSearchItem,
  GenericSearchItem,
} from "@/lib/services/drug-search";
import type {
  InteractionReferenceLink,
  InteractionSeverity,
} from "@/lib/services/interaction-lazy-cache";
import type { ExtractedPrescriptionDrug } from "@/lib/services/prescription-ocr";

export const MIN_INTERACTION_DRUGS = 2;
export const MAX_INTERACTION_DRUGS = MAX_INTERACTION_ITEMS_SERVER_SAFETY_CAP;

export interface InteractionBrandIngredientChip {
  id: string;
  innName: string;
  strengthText: string | null;
}

export type InteractionBuilderItem =
  | {
      key: string;
      kind: "brand";
      productId: string;
      label: string;
      manufacturer: string | null;
      dosageForm: string | null;
      ingredients: InteractionBrandIngredientChip[];
    }
  | {
      key: string;
      kind: "generic";
      ingredientId: string;
      label: string;
      usanName: string | null;
      drugClass: string | null;
    }
  | {
      key: string;
      kind: "manual";
      name: string;
      label: string;
    };

export interface QuickInteractionPreset {
  id: string;
  label: string;
  description: string;
  items: InteractionBuilderItem[];
}

export const QUICK_INTERACTION_PRESETS: readonly QuickInteractionPreset[] = [
  {
    id: "cotrimoxazole-captopril",
    label: "Cotrimoxazole + Captopril",
    description: "Kombinasi antibiotik dengan penghambat ACE (risiko hiperkalemia)",
    items: [
      {
        key: "manual:cotrimoxazole",
        kind: "manual",
        name: "Cotrimoxazole",
        label: "Cotrimoxazole",
      },
      {
        key: "manual:captopril",
        kind: "manual",
        name: "Captopril",
        label: "Captopril",
      },
    ],
  },
  {
    id: "paracetamol-warfarin",
    label: "Paracetamol + Warfarin",
    description: "Analgesik umum dengan antikoagulan oral (pemantauan INR)",
    items: [
      {
        key: "manual:paracetamol",
        kind: "manual",
        name: "Paracetamol",
        label: "Paracetamol",
      },
      {
        key: "manual:warfarin",
        kind: "manual",
        name: "Warfarin",
        label: "Warfarin",
      },
    ],
  },
  {
    id: "simvastatin-clarithromycin",
    label: "Simvastatin + Clarithromycin",
    description: "Statin dengan antibiotik makrolida (risiko miopati)",
    items: [
      {
        key: "manual:simvastatin",
        kind: "manual",
        name: "Simvastatin",
        label: "Simvastatin",
      },
      {
        key: "manual:clarithromycin",
        kind: "manual",
        name: "Clarithromycin",
        label: "Clarithromycin",
      },
    ],
  },
] as const;

export function buildBrandBuilderItem(
  item: BrandSearchItem,
): InteractionBuilderItem {
  return {
    key: `brand:${item.id}`,
    kind: "brand",
    productId: item.id,
    label: item.brand_name,
    manufacturer: item.manufacturer,
    dosageForm: item.dosage_form,
    ingredients: item.ingredients.map((ing) => ({
      id: ing.id,
      innName: ing.inn_name,
      strengthText: formatStrength(ing.strength_value, ing.strength_unit),
    })),
  };
}

export function buildGenericBuilderItem(
  item: GenericSearchItem,
): InteractionBuilderItem {
  return {
    key: `generic:${item.id}`,
    kind: "generic",
    ingredientId: item.id,
    label: item.inn_name,
    usanName: item.usan_name,
    drugClass: item.drug_class,
  };
}

export function buildManualBuilderItem(
  rawName: string,
): InteractionBuilderItem | null {
  const cleaned = normalizeWhitespace(rawName);
  if (cleaned.length < 2 || cleaned.length > 160) {
    return null;
  }
  return {
    key: `manual:${cleaned.toLowerCase()}`,
    kind: "manual",
    name: cleaned,
    label: cleaned,
  };
}

export type AddBuilderItemResult =
  | { ok: true; items: InteractionBuilderItem[] }
  | {
      ok: false;
      reason: "limit_reached" | "duplicate_entry";
      message: string;
    };

/**
 * Menambahkan obat ke daftar skrining hingga batas keamanan klinis (2-30 obat).
 * Mencegah entri identik ganda, tetapi tetap mengizinkan 2 merek lokal berbeda
 * yang memiliki zat aktif sama agar deteksi duplikasi zat aktif dapat bekerja.
 */
export function addInteractionBuilderItem(
  current: readonly InteractionBuilderItem[],
  candidate: InteractionBuilderItem,
): AddBuilderItemResult {
  if (current.some((existing) => existing.key === candidate.key)) {
    return {
      ok: false,
      reason: "duplicate_entry",
      message: `"${candidate.label}" sudah ada di dalam daftar obat.`,
    };
  }

  if (current.length >= MAX_INTERACTION_DRUGS) {
    return {
      ok: false,
      reason: "limit_reached",
      message: `Maksimal ${MAX_INTERACTION_DRUGS} obat dapat diperiksa dalam satu sesi skrining.`,
    };
  }

  return {
    ok: true,
    items: [...current, candidate],
  };
}

/**
 * Mengonversi satu kandidat obat hasil bacaan gambar resep menjadi item builder
 * daftar obat skrining dengan tetap mempertahankan relasi merek/generik bila cocok.
 */
export function toBuilderItemFromExtractedDrug(
  drug: ExtractedPrescriptionDrug,
): InteractionBuilderItem | null {
  const cleanedName = normalizeWhitespace(drug.suggestedName);
  if (cleanedName.length < 2) return null;

  if (drug.matchedKind === "brand" && drug.productId) {
    return {
      key: `brand:${drug.productId}`,
      kind: "brand",
      productId: drug.productId,
      label: cleanedName,
      manufacturer: drug.brandManufacturer,
      dosageForm: drug.dosageForm,
      ingredients: drug.brandIngredients,
    };
  }

  if (drug.matchedKind === "generic" && drug.ingredientId) {
    return {
      key: `generic:${drug.ingredientId}`,
      kind: "generic",
      ingredientId: drug.ingredientId,
      label: cleanedName,
      usanName: drug.usanName,
      drugClass: drug.drugClass,
    };
  }

  return buildManualBuilderItem(cleanedName);
}

/**
 * Menambahkan atau mengganti daftar obat secara massal sambil mencegah entri identik
 * ganda dan mematuhi batas keamanan maksimal 30 obat per sesi.
 */
export function addInteractionBuilderItemsBulk(
  current: readonly InteractionBuilderItem[],
  candidates: readonly InteractionBuilderItem[],
  mode: "append" | "replace" = "append",
): {
  items: InteractionBuilderItem[];
  addedCount: number;
  skippedDuplicateCount: number;
  truncatedByCapCount: number;
} {
  const next = mode === "replace" ? [] : [...current];
  const existing = new Set(next.map((item) => item.key));
  let addedCount = 0;
  let skippedDuplicateCount = 0;
  let truncatedByCapCount = 0;

  for (const candidate of candidates) {
    if (existing.has(candidate.key)) {
      skippedDuplicateCount += 1;
      continue;
    }
    if (next.length >= MAX_INTERACTION_DRUGS) {
      truncatedByCapCount += 1;
      continue;
    }
    existing.add(candidate.key);
    next.push(candidate);
    addedCount += 1;
  }

  return {
    items: next,
    addedCount,
    skippedDuplicateCount,
    truncatedByCapCount,
  };
}

export function removeInteractionBuilderItem(
  current: readonly InteractionBuilderItem[],
  key: string,
): InteractionBuilderItem[] {
  return current.filter((item) => item.key !== key);
}

export function toInteractionCheckPayload(
  items: readonly InteractionBuilderItem[],
): InteractionCheckRequestInput {
  const mapped: InteractionCheckItemInput[] = items.map((item) => {
    if (item.kind === "brand") {
      return { productId: item.productId };
    }
    if (item.kind === "generic") {
      return { ingredientId: item.ingredientId };
    }
    return { name: item.name };
  });

  return { items: mapped };
}

export interface DisplayReferenceLink extends InteractionReferenceLink {
  href: string;
  isDrugsCom: boolean;
}

function isDrugsComDomainOrUrl(domain: string, href: string): boolean {
  const cleanDomain = domain.trim().toLowerCase();
  if (cleanDomain === "drugs.com" || cleanDomain.endsWith(".drugs.com")) {
    return true;
  }
  try {
    const host = new URL(href).hostname.toLowerCase();
    return host === "drugs.com" || host.endsWith(".drugs.com");
  } catch {
    return false;
  }
}

/**
 * Memfilter tautan referensi agar hanya menyertakan URL http(s) valid,
 * mengutamakan `resolvedUrl ?? url`, dan menempatkan tautan `Drugs.com`
 * (terutama halaman interaksi spesifik) di posisi paling atas.
 */
export function sortReferenceLinksForDisplay(
  links: readonly InteractionReferenceLink[] | null | undefined,
): DisplayReferenceLink[] {
  if (!Array.isArray(links) || links.length === 0) {
    return [];
  }

  const valid: DisplayReferenceLink[] = [];
  for (const link of links) {
    const preferredUrl = isSafeHttpUrl(link.resolvedUrl)
      ? link.resolvedUrl.trim()
      : isSafeHttpUrl(link.url)
        ? link.url.trim()
        : null;

    if (!preferredUrl) {
      continue;
    }

    valid.push({
      ...link,
      href: preferredUrl,
      isDrugsCom: isDrugsComDomainOrUrl(link.domain, preferredUrl),
    });
  }

  valid.sort((a, b) => {
    const aSpecificDrugs = a.isDrugsCom && a.isSpecificInteractionPage ? 0 : 1;
    const bSpecificDrugs = b.isDrugsCom && b.isSpecificInteractionPage ? 0 : 1;
    if (aSpecificDrugs !== bSpecificDrugs) {
      return aSpecificDrugs - bSpecificDrugs;
    }

    if (a.isDrugsCom !== b.isDrugsCom) {
      return a.isDrugsCom ? -1 : 1;
    }

    return 0;
  });

  const seen = new Set<string>();
  const deduped: DisplayReferenceLink[] = [];
  for (const entry of valid) {
    const key = entry.href.replace(/\/+$/, "").toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(entry);
  }

  return deduped;
}

/**
 * Menyaring daftar tautan agar kartu tetap fokus pada referensi interaksi inti:
 * - Bila tersedia halaman interaksi spesifik Drugs.com (`isSpecificInteractionPage: true`),
 *   buang seluruh monografi umum / package insert Drugs.com lain (maks. 2 tautan).
 * - Untuk sumber sekunder (US FDA / PubMed), tampilkan maksimal 3 tautan paling relevan.
 */
export function selectFocusedDisplayReferenceLinks(
  links: readonly InteractionReferenceLink[] | null | undefined,
): DisplayReferenceLink[] {
  const sorted = sortReferenceLinksForDisplay(links);
  if (sorted.length === 0) return [];

  const hasSpecificDrugsCom = sorted.some(
    (link) => link.isDrugsCom && link.isSpecificInteractionPage,
  );

  if (hasSpecificDrugsCom) {
    const focused = sorted.filter(
      (link) => !link.isDrugsCom || link.isSpecificInteractionPage,
    );
    return focused.slice(0, 2);
  }

  return sorted.slice(0, 3);
}

export interface SeverityDisplayMeta {
  badgeLabel: string;
  headingLabel: string;
  tone: "danger" | "warning" | "info" | "safe" | "neutral";
  badgeClassName: string;
  cardBorderClassName: string;
  isAlwaysExpanded: boolean;
}

export function getSeverityDisplayMeta(
  severity: InteractionSeverity,
  verificationStatus: "verified" | "unverified",
): SeverityDisplayMeta {
  if (verificationStatus === "unverified") {
    return {
      badgeLabel: "Belum Terverifikasi",
      headingLabel: "Belum Terverifikasi",
      tone: "warning",
      badgeClassName:
        "border-dashed border-clinical-warning-border bg-clinical-warning-bg text-clinical-warning-foreground",
      cardBorderClassName:
        "border-dashed border-clinical-warning-border border-l-4 border-l-clinical-warning bg-card",
      isAlwaysExpanded: false,
    };
  }

  switch (severity) {
    case "major":
      return {
        badgeLabel: "Major",
        headingLabel: "Interaksi Major",
        tone: "danger",
        badgeClassName:
          "border-clinical-danger-border bg-clinical-danger-bg text-clinical-danger-foreground",
        cardBorderClassName:
          "border-clinical-danger-border border-l-4 border-l-clinical-danger bg-card",
        isAlwaysExpanded: false,
      };
    case "moderate":
      return {
        badgeLabel: "Moderate",
        headingLabel: "Interaksi Moderate",
        tone: "warning",
        badgeClassName:
          "border-clinical-warning-border bg-clinical-warning-bg text-clinical-warning-foreground",
        cardBorderClassName:
          "border-clinical-warning-border border-l-4 border-l-clinical-warning bg-card",
        isAlwaysExpanded: false,
      };
    case "minor":
      return {
        badgeLabel: "Minor",
        headingLabel: "Interaksi Minor",
        tone: "info",
        badgeClassName:
          "border-clinical-info-border bg-clinical-info-bg text-clinical-info-foreground",
        cardBorderClassName:
          "border-clinical-info-border border-l-4 border-l-clinical-info bg-card",
        isAlwaysExpanded: false,
      };
    case "none":
      return {
        badgeLabel: "Tidak Ditemukan Interaksi",
        headingLabel: "Tidak Ditemukan Interaksi",
        tone: "safe",
        badgeClassName:
          "border-clinical-safe-border bg-clinical-safe-bg text-clinical-safe-foreground",
        cardBorderClassName: "border-clinical-safe-border/70 bg-card",
        isAlwaysExpanded: false,
      };
    case "unknown":
    default:
      return {
        badgeLabel: "Bukti Terbatas",
        headingLabel: "Bukti Klinis Terbatas",
        tone: "neutral",
        badgeClassName: "border-border bg-muted text-foreground",
        cardBorderClassName:
          "border-border border-l-4 border-l-muted-foreground/40 bg-card",
        isAlwaysExpanded: false,
      };
  }
}

export function getInteractionSourceLabel(
  interaction: Pick<InteractionPairOutcome, "sourceTier" | "primarySource">,
): {
  label: string;
  isDrugsCom: boolean;
  isSecondary: boolean;
} | null {
  if (interaction.sourceTier === "drugs_com") {
    return {
      label: "Drugs.com",
      isDrugsCom: true,
      isSecondary: false,
    };
  }

  if (interaction.sourceTier === "secondary_clinical") {
    return {
      label: interaction.primarySource?.trim() || "Referensi Klinis",
      isDrugsCom: false,
      isSecondary: true,
    };
  }

  return null;
}

/**
 * Menggabungkan hasil verifikasi ulang satu pasangan `unverified` ke dalam
 * state hasil skrining utama sambil menjaga tag asal merek dan menghitung ulang metrik.
 */
export function mergeRetriedPairIntoResult(
  current: InteractionCheckResponse,
  retried: InteractionCheckResponse,
  targetPairKey: string,
): InteractionCheckResponse {
  const replacement =
    retried.interactions.find((item) => item.pairKey === targetPairKey) ??
    retried.interactions[0];

  if (!replacement) {
    return current;
  }

  const mergedInteractions = sortInteractionResults(
    current.interactions.map((existing) => {
      if (existing.pairKey !== targetPairKey) {
        return existing;
      }
      return {
        ...replacement,
        drugASourceBrands:
          existing.drugASourceBrands.length > 0
            ? existing.drugASourceBrands
            : replacement.drugASourceBrands,
        drugBSourceBrands:
          existing.drugBSourceBrands.length > 0
            ? existing.drugBSourceBrands
            : replacement.drugBSourceBrands,
      };
    }),
  );

  let majorCount = 0;
  let moderateCount = 0;
  let minorCount = 0;
  let noneCount = 0;
  let unknownCount = 0;
  let unverifiedCount = 0;
  let drugsComGroundedCount = 0;
  let secondaryGroundedCount = 0;
  let cacheHits = 0;
  let cacheMisses = 0;

  for (const item of mergedInteractions) {
    if (item.fromCache) {
      cacheHits += 1;
    } else {
      cacheMisses += 1;
    }

    if (item.verificationStatus === "unverified") {
      unverifiedCount += 1;
      continue;
    }

    if (item.sourceTier === "drugs_com") {
      drugsComGroundedCount += 1;
    } else if (item.sourceTier === "secondary_clinical") {
      secondaryGroundedCount += 1;
    }

    switch (item.severity) {
      case "major":
        majorCount += 1;
        break;
      case "moderate":
        moderateCount += 1;
        break;
      case "minor":
        minorCount += 1;
        break;
      case "none":
        noneCount += 1;
        break;
      case "unknown":
        unknownCount += 1;
        break;
    }
  }

  return {
    ...current,
    interactions: mergedInteractions,
    stats: {
      ...current.stats,
      majorCount,
      moderateCount,
      minorCount,
      noneCount,
      unknownCount,
      unverifiedCount,
      cacheHits,
      cacheMisses,
      drugsComGroundedCount,
      secondaryGroundedCount,
    },
    aiAccessUsed: current.aiAccessUsed || retried.aiAccessUsed,
    quota: retried.quota ?? current.quota,
  };
}

/**
 * Menggabungkan hasil verifikasi kontekstual (makanan/penyakit) per zat aktif tanpa
 * menduplikasi `drugNorm`, serta mempertahankan tag merek asal bila respons baru kosong.
 */
export function mergeContextualDrugOutcomes(
  current: readonly ContextualDrugOutcome[],
  incoming: readonly ContextualDrugOutcome[],
): ContextualDrugOutcome[] {
  const byNorm = new Map<string, ContextualDrugOutcome>();
  for (const item of current) {
    byNorm.set(item.drugNorm, item);
  }
  for (const nextItem of incoming) {
    const existing = byNorm.get(nextItem.drugNorm);
    byNorm.set(nextItem.drugNorm, {
      ...nextItem,
      sourceBrands:
        nextItem.sourceBrands.length > 0
          ? nextItem.sourceBrands
          : (existing?.sourceBrands ?? []),
    });
  }
  return Array.from(byNorm.values());
}

/**
 * Menggabungkan satu batch hasil pemeriksaan interaksi progresif ke dalam state hasil utama,
 * menyortir ulang tingkat keparahan (Major di atas), mengurangi daftar pending, dan menghitung ulang statistik.
 */
export function mergeBatchResultsIntoInteractionResponse(
  current: InteractionCheckResponse,
  batchOutcomes: readonly InteractionPairOutcome[],
): InteractionCheckResponse {
  const byKey = new Map<string, InteractionPairOutcome>();
  for (const existing of current.interactions) {
    byKey.set(existing.pairKey, existing);
  }
  for (const incoming of batchOutcomes) {
    byKey.set(incoming.pairKey, incoming);
  }

  const mergedInteractions = sortInteractionResults(Array.from(byKey.values()));
  const completedKeys = new Set(byKey.keys());
  const remainingPending = (current.pendingPairs ?? []).filter(
    (pair) => !completedKeys.has(pair.pairKey),
  );

  return {
    ...current,
    interactions: mergedInteractions,
    pendingPairs: remainingPending,
    stats: computeInteractionStats({
      totalInputItems: current.stats.totalInputItems,
      totalActiveIngredients: current.stats.totalActiveIngredients,
      totalPairsChecked: current.stats.totalPairsChecked,
      duplicationCount: current.duplications.length,
      interactions: mergedInteractions,
      cacheHits: current.stats.cacheHits,
      cacheMisses: current.stats.cacheMisses,
    }),
  };
}

export interface InteractionApiErrorPayload {
  code?: string;
  action?: string;
  featureKey?: AiFeatureKey | string;
  error?: string;
  limit?: number;
  resetAt?: string;
  quota?: DailyFeatureQuotaSnapshot | null;
}

export type MappedInteractionApiError =
  | { type: "auth_required" }
  | {
      type: "byok_required";
      isInvalidKey: boolean;
      message: string;
    }
  | {
      type: "quota_exceeded";
      limit: number;
      resetAt: string;
      quota: DailyFeatureQuotaSnapshot | null;
      message: string;
    }
  | {
      type: "error";
      message: string;
    };

/**
 * Memetakan respons gagal dari layanan skrining dan pembacaan screenshot resep
 * ke pesan Bahasa Indonesia klinis yang bersih tanpa membocorkan kode teknis.
 */
export function mapInteractionApiError(
  status: number,
  payload: InteractionApiErrorPayload,
): MappedInteractionApiError {
  if (status === 401 || payload.code === "AUTH_REQUIRED") {
    return { type: "auth_required" };
  }

  const featureKey = payload.featureKey ?? payload.quota?.featureKey;

  if (payload.code === "BYOK_REQUIRED") {
    return {
      type: "byok_required",
      isInvalidKey: false,
      message:
        featureKey === "scan_resep"
          ? "Pembacaan screenshot resep memerlukan Gemini API Key pribadi (BYOK) di browser Anda pada Akun Free."
          : "Pasangan obat baru ini belum tersimpan pada data klinis cepat. Pada Akun Free, verifikasi referensi klinis memerlukan Gemini API Key pribadi (BYOK) di browser Anda.",
    };
  }

  if (payload.code === "INVALID_BYOK_KEY") {
    return {
      type: "byok_required",
      isInvalidKey: true,
      message:
        "Kunci API Gemini pribadi Anda tidak valid atau ditolak oleh layanan Google. Perbarui kunci melalui Pengaturan API Key (BYOK), lalu ulangi pemeriksaan.",
    };
  }

  if (
    status === 429 ||
    payload.code === "DAILY_FEATURE_QUOTA_EXCEEDED"
  ) {
    const limit = payload.limit ?? payload.quota?.limit ?? 3;
    const resetAt = payload.resetAt ?? payload.quota?.resetAt ?? "00:00 WIB";
    const quotaMessage =
      featureKey === "scan_resep"
        ? `Kuota harian pembacaan screenshot resep (${limit}/${limit}) hari ini sudah habis dan akan direset otomatis pukul ${resetAt}. Anda tetap dapat menyusun daftar obat secara manual tanpa memotong kuota.`
        : `Kuota pencarian pasangan baru (${limit}/${limit}) fitur Cek Interaksi hari ini sudah habis dan akan direset otomatis pukul ${resetAt}. Pasangan obat yang sudah tersimpan tetap dapat diperiksa tanpa memotong kuota.`;

    return {
      type: "quota_exceeded",
      limit,
      resetAt,
      quota: payload.quota ?? null,
      message: quotaMessage,
    };
  }

  if (payload.code === "SERVER_AI_UNAVAILABLE") {
    return {
      type: "byok_required",
      isInvalidKey: false,
      message:
        "Layanan verifikasi referensi sementara sedang sibuk. Anda dapat melanjutkan segera dengan mengatur Gemini API Key pribadi (BYOK).",
    };
  }

  if (payload.code === "INVALID_IMAGE") {
    return {
      type: "error",
      message:
        "Format gambar screenshot resep tidak didukung atau file rusak. Gunakan gambar berformat PNG, JPG, atau WebP.",
    };
  }

  if (payload.code === "IMAGE_TOO_LARGE" || status === 413) {
    return {
      type: "error",
      message:
        "Ukuran gambar melebihi batas 5 MB. Perkecil atau potong area daftar obat pada screenshot lalu coba kembali.",
    };
  }

  if (payload.code === "INVALID_BATCH_TOKEN") {
    return {
      type: "error",
      message:
        "Sesi pemeriksaan bertahap sudah berakhir atau tidak berlaku lagi. Tekan tombol Periksa Interaksi kembali untuk memulai sesi baru.",
    };
  }

  if (status === 400) {
    return {
      type: "error",
      message: `Daftar obat yang dipilih belum valid. Pastikan minimal ${MIN_INTERACTION_DRUGS} obat dan maksimal ${MAX_INTERACTION_DRUGS} obat telah terisi dengan benar.`,
    };
  }

  return {
    type: "error",
    message:
      "Pemeriksaan interaksi obat sementara belum dapat diselesaikan. Periksa koneksi jaringan lalu coba kembali.",
  };
}

function formatBuilderItemLine(item: InteractionBuilderItem, index: number): string {
  if (item.kind === "brand") {
    const ingText =
      item.ingredients.length > 0
        ? item.ingredients
            .map((ing) =>
              ing.strengthText
                ? `${ing.innName} (${ing.strengthText})`
                : ing.innName,
            )
            .join(" + ")
        : null;
    const metaParts = [item.dosageForm, item.manufacturer].filter(Boolean);
    const metaSuffix = metaParts.length > 0 ? ` — ${metaParts.join(", ")}` : "";
    return `${index + 1}. [Merek] ${item.label}${metaSuffix}${ingText ? ` | Zat aktif: ${ingText}` : ""}`;
  }

  if (item.kind === "generic") {
    const usanSuffix =
      item.usanName && item.usanName.toLowerCase() !== item.label.toLowerCase()
        ? ` (USAN: ${item.usanName})`
        : "";
    return `${index + 1}. [Generik] ${item.label}${usanSuffix}`;
  }

  return `${index + 1}. [Manual] ${item.label}`;
}

function formatPairWithBrands(interaction: InteractionPairOutcome): string {
  const partA =
    interaction.drugASourceBrands.length > 0
      ? `${interaction.drugADisplay} [${interaction.drugASourceBrands.join(", ")}]`
      : interaction.drugADisplay;
  const partB =
    interaction.drugBSourceBrands.length > 0
      ? `${interaction.drugBDisplay} [${interaction.drugBSourceBrands.join(", ")}]`
      : interaction.drugBDisplay;
  return `${partA} + ${partB}`;
}

function formatContextualDrugLabel(
  drugDisplay: string,
  sourceBrands: readonly string[],
): string {
  return sourceBrands.length > 0
    ? `${drugDisplay} [${sourceBrands.join(", ")}]`
    : drugDisplay;
}

function formatContextualClipboardSection(
  heading: string,
  outcomes: readonly ContextualDrugOutcome[] | undefined,
  pendingCount = 0,
): string[] {
  const safeOutcomes = outcomes ?? [];
  const { notableItems, noneDrugs } =
    flattenAndSortContextualOutcomes(safeOutcomes);
  if (
    notableItems.length === 0 &&
    noneDrugs.length === 0 &&
    pendingCount <= 0
  ) {
    return [];
  }

  const sectionLines: string[] = ["", heading];
  if (pendingCount > 0) {
    sectionLines.push(
      `PERHATIAN: Pemeriksaan belum selesai (${pendingCount} zat aktif belum diverifikasi).`,
    );
  }

  for (const item of notableItems) {
    const severityMeta = getSeverityDisplayMeta(
      item.severity,
      item.verificationStatus,
    );
    const drugLabel = formatContextualDrugLabel(
      item.drugDisplay,
      item.sourceBrands,
    );
    const targetSuffix = item.targetLabelId ? ` × ${item.targetLabelId}` : "";

    sectionLines.push(
      `- [${severityMeta.badgeLabel.toUpperCase()}] ${drugLabel}${targetSuffix}`,
    );
    if (item.summaryId) {
      sectionLines.push(`  Ringkasan: ${item.summaryId}`);
    }
    if (item.mechanismId) {
      sectionLines.push(`  Mekanisme: ${item.mechanismId}`);
    }
    if (item.clinicalEffectId) {
      sectionLines.push(`  Dampak Klinis: ${item.clinicalEffectId}`);
    }
    if (item.managementId) {
      sectionLines.push(`  Manajemen Apoteker: ${item.managementId}`);
    }
    if (item.monitoringParameters.length > 0) {
      sectionLines.push(
        `  Parameter Monitoring: ${item.monitoringParameters.join(", ")}`,
      );
    }

    const sourceInfo = getInteractionSourceLabel({
      sourceTier: item.sourceTier,
      primarySource: item.primarySource,
    });
    if (sourceInfo) {
      const tierNote = sourceInfo.isSecondary
        ? " (Sumber Klinis Sekunder)"
        : "";
      sectionLines.push(`  Sumber Referensi: ${sourceInfo.label}${tierNote}`);
    }

    const sortedLinks = sortReferenceLinksForDisplay(item.referenceLinks);
    if (sortedLinks.length > 0) {
      sectionLines.push(`  Tautan Utama: ${sortedLinks[0].href}`);
    }
  }

  if (noneDrugs.length > 0) {
    const labels = noneDrugs.map((d) =>
      formatContextualDrugLabel(d.drugDisplay, d.sourceBrands),
    );
    sectionLines.push(
      `Obat tanpa interaksi bermakna (${noneDrugs.length}): ${labels.join(", ")}`,
    );
  }

  return sectionLines;
}

/**
 * Menyusun ringkasan interaksi obat dalam format teks klinis terstruktur
 * untuk catatan SOAP apoteker atau komunikasi kepada dokter.
 */
export function formatInteractionSummaryForClipboard(
  items: readonly InteractionBuilderItem[],
  result: InteractionCheckResponse,
  contextual?: {
    foodResults?: readonly ContextualDrugOutcome[];
    diseaseResults?: readonly ContextualDrugOutcome[];
    foodPendingCount?: number;
    diseasePendingCount?: number;
  },
): string {
  const lines: string[] = [];

  lines.push("RINGKASAN SKRINING INTERAKSI OBAT — APPOTEKER");
  lines.push("============================================");
  if ((result.pendingPairs?.length ?? 0) > 0) {
    lines.push(
      `PERHATIAN: Pemeriksaan belum selesai (${result.pendingPairs!.length} pasangan obat belum diverifikasi).`,
    );
  }
  lines.push("");

  lines.push("DAFTAR OBAT DIPERIKSA:");
  if (items.length > 0) {
    items.forEach((item, idx) => {
      lines.push(formatBuilderItemLine(item, idx));
    });
  } else {
    result.resolvedIngredients.forEach((ing, idx) => {
      lines.push(`${idx + 1}. ${ing.displayName}`);
    });
  }

  lines.push("");
  lines.push(
    `RINGKASAN TEMUAN: Major (${result.stats.majorCount}) | Moderate (${result.stats.moderateCount}) | Minor (${result.stats.minorCount}) | Duplikasi (${result.stats.duplicationCount}) | Belum Terverifikasi (${result.stats.unverifiedCount})`,
  );

  if (result.duplications.length > 0) {
    lines.push("");
    lines.push("PERINGATAN DUPLIKASI ZAT AKTIF (RISIKO OVERDOSIS):");
    for (const dup of result.duplications) {
      const originList =
        dup.sourceBrands.length > 0
          ? dup.sourceBrands.join(", ")
          : dup.sourceItems.map((src) => src.label).join(", ");
      lines.push(`- ${dup.ingredientDisplay} (Sumber: ${originList})`);
      lines.push(`  Catatan: ${dup.messageId}`);
    }
  }

  const notableInteractions = result.interactions.filter(
    (item) =>
      item.verificationStatus === "unverified" || item.severity !== "none",
  );
  const noneInteractions = result.interactions.filter(
    (item) =>
      item.verificationStatus === "verified" && item.severity === "none",
  );

  if (notableInteractions.length > 0) {
    lines.push("");
    lines.push("DETAIL INTERAKSI KLINIS:");
    for (const interaction of notableInteractions) {
      const severityMeta = getSeverityDisplayMeta(
        interaction.severity,
        interaction.verificationStatus,
      );
      const sourceInfo = getInteractionSourceLabel(interaction);
      const sortedLinks = sortReferenceLinksForDisplay(
        interaction.referenceLinks,
      );

      lines.push(
        `- [${severityMeta.badgeLabel.toUpperCase()}] ${formatPairWithBrands(interaction)}`,
      );
      if (interaction.summaryId) {
        lines.push(`  Ringkasan: ${interaction.summaryId}`);
      }
      if (interaction.mechanismId) {
        lines.push(`  Mekanisme: ${interaction.mechanismId}`);
      }
      if (interaction.clinicalEffectId) {
        lines.push(`  Dampak Klinis: ${interaction.clinicalEffectId}`);
      }
      if (interaction.managementId) {
        lines.push(`  Manajemen Apoteker: ${interaction.managementId}`);
      }
      if (interaction.monitoringParameters.length > 0) {
        lines.push(
          `  Parameter Monitoring: ${interaction.monitoringParameters.join(", ")}`,
        );
      }
      if (sourceInfo) {
        const tierNote = sourceInfo.isSecondary
          ? " (Sumber Klinis Sekunder)"
          : "";
        lines.push(`  Sumber Referensi: ${sourceInfo.label}${tierNote}`);
      }
      if (sortedLinks.length > 0) {
        lines.push(`  Tautan Utama: ${sortedLinks[0].href}`);
      }
    }
  }

  if (noneInteractions.length > 0) {
    lines.push("");
    lines.push(
      `PASANGAN TANPA INTERAKSI BERMAKNA (${noneInteractions.length}):`,
    );
    for (const interaction of noneInteractions) {
      lines.push(`- ${formatPairWithBrands(interaction)}`);
    }
  }

  lines.push(
    ...formatContextualClipboardSection(
      "INTERAKSI OBAT–MAKANAN:",
      contextual?.foodResults,
      contextual?.foodPendingCount,
    ),
  );
  lines.push(
    ...formatContextualClipboardSection(
      "INTERAKSI OBAT–PENYAKIT:",
      contextual?.diseaseResults,
      contextual?.diseasePendingCount,
    ),
  );

  lines.push("");
  lines.push(`Catatan: ${result.disclaimer}`);

  return lines.join("\n");
}
