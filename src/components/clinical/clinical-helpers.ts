import type { DrugProductSourceType } from "@/lib/drugs/normalize";

export type ClinicalRiskTone = "safe" | "warning" | "danger" | "info" | "neutral";

const TGA_SAFE_CATEGORIES = new Set(["A", "B1", "B2", "B3"]);
const TGA_WARNING_CATEGORIES = new Set(["C"]);
const TGA_DANGER_CATEGORIES = new Set(["D", "X"]);

/**
 * Memetakan kode kategori kehamilan TGA ke level warna risiko klinis (DESIGN.md §1B).
 * - A, B1, B2, B3 -> safe (hijau)
 * - C             -> warning (amber)
 * - D, X          -> danger (merah)
 * - Lainnya/null  -> neutral
 */
export function getTgaRiskTone(category: string | null | undefined): ClinicalRiskTone {
  if (!category) return "neutral";
  const normalized = category.trim().toUpperCase();
  if (TGA_SAFE_CATEGORIES.has(normalized)) return "safe";
  if (TGA_WARNING_CATEGORIES.has(normalized)) return "warning";
  if (TGA_DANGER_CATEGORIES.has(normalized)) return "danger";
  return "neutral";
}

/**
 * Memetakan status keamanan menyusui LactMed ke level warna risiko klinis (DESIGN.md §1B).
 * - Aman                  -> safe (hijau)
 * - Waspada / Data Terbatas -> warning (amber)
 * - Hindari               -> danger (merah)
 * - Lainnya/null          -> neutral
 */
export function getLactationRiskTone(level: string | null | undefined): ClinicalRiskTone {
  if (!level) return "neutral";
  const normalized = level.trim().toLowerCase();
  if (normalized === "aman" || normalized === "compatible" || normalized === "safe") {
    return "safe";
  }
  if (
    normalized === "waspada" ||
    normalized === "data terbatas" ||
    normalized === "caution" ||
    normalized === "limited"
  ) {
    return "warning";
  }
  if (
    normalized === "hindari" ||
    normalized === "avoid" ||
    normalized === "contraindicated" ||
    normalized === "kontraindikasi"
  ) {
    return "danger";
  }
  return "neutral";
}

export function extractPregnancyCategory(
  profile: Record<string, unknown> | null | undefined,
): string | null {
  if (!profile) return null;
  const raw = profile.category;
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().toUpperCase();
  return cleaned.length > 0 ? cleaned : null;
}

export function extractLactationLevel(
  profile: Record<string, unknown> | null | undefined,
): string | null {
  if (!profile) return null;
  const raw = profile.safety_level;
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim();
  return cleaned.length > 0 ? cleaned : null;
}

export function formatStrength(
  value: number | null | undefined,
  unit: string | null | undefined,
): string | null {
  const cleanUnit = typeof unit === "string" ? unit.trim() : "";
  if (typeof value === "number" && Number.isFinite(value)) {
    const formattedNumber = Number.isInteger(value)
      ? String(value)
      : String(Number(value.toFixed(4)));
    return cleanUnit ? `${formattedNumber} ${cleanUnit}` : formattedNumber;
  }
  return cleanUnit || null;
}

export interface CatalogSourceMeta {
  prefix: string;
  year: string | null;
  fullLabel: string;
}

/**
 * Label status asal katalog non-tautan untuk transparansi Mode Merek (DESIGN.md §5.6).
 */
export function getCatalogSourceMeta(
  sourceType: DrugProductSourceType,
): CatalogSourceMeta {
  switch (sourceType) {
    case "indeks_obat_2021":
      return {
        prefix: "Indeks Obat",
        year: "2021",
        fullLabel: "Indeks Obat (2021)",
      };
    case "openfda_global":
      return {
        prefix: "openFDA Global",
        year: null,
        fullLabel: "openFDA Global",
      };
    case "admin_verified":
      return {
        prefix: "Terverifikasi Admin",
        year: null,
        fullLabel: "Terverifikasi Admin",
      };
  }
}

export function isSafeHttpUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}
