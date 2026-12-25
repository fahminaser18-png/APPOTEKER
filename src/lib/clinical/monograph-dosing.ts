import { z } from "zod";

export const CURRENT_MONOGRAPH_SCHEMA_VERSION = 2;

export const MONOGRAPH_SECTION_KEYS = [
  "indications",
  "adult_dosing",
  "pediatric_dosing",
  "renal_hepatic_adjustment",
  "adverse_effects",
  "pregnancy_tga",
  "pregnancy_fda",
  "lactation",
] as const;

export type MonographSectionKey = (typeof MONOGRAPH_SECTION_KEYS)[number];

export const DOSING_SOURCE_TIERS = [
  "curated_local",
  "openfda_dailymed",
  "drugs_com",
  "smpc_uk_ema",
  "unavailable",
] as const;

export type DosingSourceTier = (typeof DOSING_SOURCE_TIERS)[number];

export const CITATION_TIERS = [
  "curated_local",
  "openfda_dailymed",
  "drugs_com",
  "smpc_uk_ema",
  "lactmed",
  "tga",
] as const;

export type CitationTier = (typeof CITATION_TIERS)[number];

export const DOSING_COMPLETENESS_VALUES = [
  "complete",
  "partial",
  "unavailable",
] as const;

export type DosingCompleteness = (typeof DOSING_COMPLETENESS_VALUES)[number];

export const dosingRegimenEntrySchema = z.object({
  indication: z.string().min(1),
  route: z.string().nullable().optional().default(null),
  dose: z.string().min(1),
  interval: z.string().nullable().optional().default(null),
  maxDose: z.string().nullable().optional().default(null),
  notes: z.string().nullable().optional().default(null),
});

export type DosingRegimenEntry = z.infer<typeof dosingRegimenEntrySchema>;

export const structuredDosingProfileSchema = z.object({
  sourceTier: z.enum(DOSING_SOURCE_TIERS),
  completeness: z.enum(DOSING_COMPLETENESS_VALUES).default("complete"),
  adultRegimens: z.array(dosingRegimenEntrySchema).default([]),
  pediatricRegimens: z.array(dosingRegimenEntrySchema).default([]),
  renalHepaticSummary: z.string().nullable().optional().default(null),
  isCuratedVerified: z.boolean().default(false),
  verifiedBy: z.string().nullable().optional().default(null),
  verifiedAt: z.string().nullable().optional().default(null),
  rejectedOpenFdaCombo: z.boolean().optional().default(false),
});

export type StructuredDosingProfile = z.infer<typeof structuredDosingProfileSchema>;

export interface SectionCitation {
  source: string;
  sectionLabel: string;
  url: string;
  tier: CitationTier;
  quoteSnippet?: string | null;
  verifiedAt?: string | null;
}

export type SectionCitationsMap = Partial<
  Record<MonographSectionKey, SectionCitation[]>
>;

export interface RegisteredEvidenceSource {
  id: string;
  source: string;
  sectionLabel: string;
  url: string;
  tier: CitationTier;
  quoteSnippet?: string | null;
  verifiedAt?: string | null;
}

const VALID_SECTION_KEY_SET = new Set<string>(MONOGRAPH_SECTION_KEYS);
const VALID_CITATION_TIER_SET = new Set<string>(CITATION_TIERS);

export function isVerifiedHttpUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function needsMonographSchemaUpgrade(ingredient: {
  clinical_synced_at: string | null;
  monograph_schema_version?: number | null;
}): boolean {
  if (!ingredient.clinical_synced_at) return false;
  const version =
    typeof ingredient.monograph_schema_version === "number" &&
    Number.isFinite(ingredient.monograph_schema_version)
      ? ingredient.monograph_schema_version
      : 1;
  return version < CURRENT_MONOGRAPH_SCHEMA_VERSION;
}

export function formatDosingSourceLabel(tier: DosingSourceTier): string {
  switch (tier) {
    case "curated_local":
      return "Terverifikasi Apoteker";
    case "openfda_dailymed":
      return "US FDA / DailyMed";
    case "drugs_com":
      return "Drugs.com Dosage";
    case "smpc_uk_ema":
      return "SmPC UK/EMA";
    case "unavailable":
    default:
      return "Referensi tidak tersedia";
  }
}

export function verifySectionCitations(
  rawEvidenceIdsBySection: Partial<Record<MonographSectionKey, string[]>> | null | undefined,
  registry: Record<string, RegisteredEvidenceSource>,
): SectionCitationsMap {
  if (!rawEvidenceIdsBySection) return {};

  const result: SectionCitationsMap = {};
  for (const key of MONOGRAPH_SECTION_KEYS) {
    const ids = rawEvidenceIdsBySection[key];
    if (!Array.isArray(ids) || ids.length === 0) continue;

    const deduped: SectionCitation[] = [];
    const seen = new Set<string>();

    for (const rawId of ids) {
      if (typeof rawId !== "string") continue;
      const entry = registry[rawId.trim()];
      if (!entry || !isVerifiedHttpUrl(entry.url)) continue;

      const dedupeKey = `${entry.url.replace(/\/+$/, "").toLowerCase()}|${entry.sectionLabel.toLowerCase()}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      deduped.push({
        source: entry.source,
        sectionLabel: entry.sectionLabel,
        url: entry.url.trim(),
        tier: entry.tier,
        ...(entry.quoteSnippet ? { quoteSnippet: entry.quoteSnippet.slice(0, 220) } : {}),
        ...(entry.verifiedAt ? { verifiedAt: entry.verifiedAt } : {}),
      });
    }

    if (deduped.length > 0) {
      result[key] = deduped;
    }
  }

  return result;
}

export function normalizeSectionCitationsMap(raw: unknown): SectionCitationsMap {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }

  const record = raw as Record<string, unknown>;
  const normalized: SectionCitationsMap = {};

  for (const [key, value] of Object.entries(record)) {
    if (!VALID_SECTION_KEY_SET.has(key) || !Array.isArray(value)) continue;

    const cleanItems: SectionCitation[] = [];
    const seen = new Set<string>();

    for (const item of value) {
      if (!item || typeof item !== "object") continue;
      const entry = item as Record<string, unknown>;
      const source = typeof entry.source === "string" ? entry.source.trim() : "";
      const sectionLabel =
        typeof entry.sectionLabel === "string" ? entry.sectionLabel.trim() : "";
      const url = typeof entry.url === "string" ? entry.url.trim() : "";
      const rawTier = typeof entry.tier === "string" ? entry.tier.trim() : "";

      if (!source || !sectionLabel || !isVerifiedHttpUrl(url)) continue;
      const tier: CitationTier = VALID_CITATION_TIER_SET.has(rawTier)
        ? (rawTier as CitationTier)
        : "openfda_dailymed";

      const dedupeKey = `${url.replace(/\/+$/, "").toLowerCase()}|${sectionLabel.toLowerCase()}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      cleanItems.push({
        source,
        sectionLabel,
        url,
        tier,
        ...(typeof entry.quoteSnippet === "string" && entry.quoteSnippet.trim()
          ? { quoteSnippet: entry.quoteSnippet.trim().slice(0, 220) }
          : {}),
        ...(typeof entry.verifiedAt === "string" && entry.verifiedAt.trim()
          ? { verifiedAt: entry.verifiedAt.trim() }
          : {}),
      });
    }

    if (cleanItems.length > 0) {
      normalized[key as MonographSectionKey] = cleanItems;
    }
  }

  return normalized;
}

export function parseStructuredDosingProfile(
  raw: unknown,
): StructuredDosingProfile | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const parsed = structuredDosingProfileSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}
