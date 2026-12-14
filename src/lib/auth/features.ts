export const AI_FEATURE_KEYS = [
  "drug_info",
  "interaction_check",
  "scan_resep",
  "drp_pcne",
  "lit_review",
  "smart_calculator",
] as const;

export type AiFeatureKey = (typeof AI_FEATURE_KEYS)[number];

export const FREE_DAILY_FEATURE_LIMIT = 3;
export const QUOTA_RESET_AT_LABEL = "00:00 WIB";

export const AI_FEATURE_LABELS: Readonly<Record<AiFeatureKey, string>> = {
  drug_info: "Info Obat",
  interaction_check: "Cek Interaksi",
  scan_resep: "Scan Resep",
  drp_pcne: "Cek DRP",
  lit_review: "Literature Review",
  smart_calculator: "Kalkulator Dosis",
} as const;

export interface DailyFeatureQuotaSnapshot {
  featureKey: AiFeatureKey;
  used: number;
  remaining: number;
  limit: number;
  resetAt: string;
  resetDate: string | null;
}

export function resolveFeatureKeyFromPathname(pathname: string): AiFeatureKey {
  if (pathname.startsWith("/interaksi")) return "interaction_check";
  if (pathname.startsWith("/scan-resep")) return "scan_resep";
  if (pathname.startsWith("/drp")) return "drp_pcne";
  if (pathname.startsWith("/lit-review")) return "lit_review";
  if (pathname.startsWith("/kalkulator")) return "smart_calculator";
  return "drug_info";
}

export function createEmptyDailyUsageMap(
  limit: number = FREE_DAILY_FEATURE_LIMIT,
  resetDate: string | null = null,
): Record<AiFeatureKey, DailyFeatureQuotaSnapshot> {
  return {
    drug_info: {
      featureKey: "drug_info",
      used: 0,
      remaining: limit,
      limit,
      resetAt: QUOTA_RESET_AT_LABEL,
      resetDate,
    },
    interaction_check: {
      featureKey: "interaction_check",
      used: 0,
      remaining: limit,
      limit,
      resetAt: QUOTA_RESET_AT_LABEL,
      resetDate,
    },
    scan_resep: {
      featureKey: "scan_resep",
      used: 0,
      remaining: limit,
      limit,
      resetAt: QUOTA_RESET_AT_LABEL,
      resetDate,
    },
    drp_pcne: {
      featureKey: "drp_pcne",
      used: 0,
      remaining: limit,
      limit,
      resetAt: QUOTA_RESET_AT_LABEL,
      resetDate,
    },
    lit_review: {
      featureKey: "lit_review",
      used: 0,
      remaining: limit,
      limit,
      resetAt: QUOTA_RESET_AT_LABEL,
      resetDate,
    },
    smart_calculator: {
      featureKey: "smart_calculator",
      used: 0,
      remaining: limit,
      limit,
      resetAt: QUOTA_RESET_AT_LABEL,
      resetDate,
    },
  };
}
