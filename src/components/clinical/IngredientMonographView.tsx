"use client";

import * as React from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Clock,
  KeyRound,
  Loader2,
  RefreshCw,
} from "lucide-react";
import {
  ClinicalNumericText,
  ClinicalSafetyStrip,
  FDA_UNAVAILABLE_LABEL,
  LACTATION_UNAVAILABLE_LABEL,
  SourceCitationList,
  TGA_UNAVAILABLE_LABEL,
  extractLactationLevel,
  extractPregnancyCategory,
  formatClinicalSyncDate,
  getFdaPregnancyBadgeDisplay,
  getLactationBadgeDisplay,
  getTgaRiskTone,
  isSafeHttpUrl,
  parseAdverseEffectsProfile,
  parseFdaPregnancyDetails,
  parseLactationProfileDetails,
  parsePregnancyProfileDetails,
  type ClinicalRiskTone,
} from "@/components/clinical";
import { MonographAccordionCard } from "@/components/clinical/MonographAccordionCard";
import { SectionCitationFooter } from "@/components/clinical/SourceCitationBadge";
import { useAccount } from "@/components/providers/account-provider";
import { Button } from "@/components/ui/button";
import { MISSING_REFERENCE_FALLBACK } from "@/lib/ai/schemas";
import type { DailyFeatureQuotaSnapshot } from "@/lib/auth/features";
import { buildAiRequestHeaders } from "@/lib/client/byok-storage";
import {
  formatDosingSourceLabel,
  needsMonographSchemaUpgrade,
  normalizeSectionCitationsMap,
  parseStructuredDosingProfile,
  type CitationTier,
  type DosingRegimenEntry,
  type MonographSectionKey,
  type SectionCitation,
  type StructuredDosingProfile,
} from "@/lib/clinical/monograph-dosing";
import {
  getRouteLabelId,
  isLocalOrMinimalSystemicRoute,
  isSpecificRouteGroup,
  normalizeRouteGroup,
  type RouteGroup,
} from "@/lib/clinical/route-taxonomy";
import type { SourceCitation } from "@/lib/drugs/normalize";
import type {
  ActiveIngredientRecord,
  GenericDiscoveryResult,
} from "@/lib/services/drug-lazy-cache";
import { cn } from "@/lib/utils";

const LAZY_CACHE_STAGES = [
  "Memverifikasi identitas zat aktif pada referensi klinis...",
  "Memeriksa referensi openFDA & LactMed...",
  "Menyusun ringkasan dosis dan keamanan klinis...",
] as const;

const ALL_MONOGRAPH_CARD_KEYS = [
  "indications",
  "adult_dosing",
  "pediatric_dosing",
  "renal_hepatic_adjustment",
  "adverse_effects",
  "pregnancy",
  "lactation",
  "citations",
] as const;

type MonographCardKey = (typeof ALL_MONOGRAPH_CARD_KEYS)[number];

const TONE_BADGE_CLASS: Record<ClinicalRiskTone, string> = {
  safe: "border-clinical-safe-border bg-clinical-safe-bg text-clinical-safe-foreground",
  warning:
    "border-clinical-warning-border bg-clinical-warning-bg text-clinical-warning-foreground",
  danger:
    "border-clinical-danger-border bg-clinical-danger-bg text-clinical-danger-foreground",
  info: "border-clinical-info-border bg-clinical-info-bg text-clinical-info-foreground",
  neutral: "border-border bg-muted text-muted-foreground",
};

function isMissingReferenceText(value: string | null | undefined): boolean {
  if (!value) return true;
  const cleaned = value.trim();
  return (
    cleaned.length === 0 ||
    cleaned.toLowerCase() === MISSING_REFERENCE_FALLBACK.toLowerCase()
  );
}

function isInternalNonClinicalSource(source: string | undefined): boolean {
  if (!source) return false;
  const lower = source.toLowerCase();
  return lower.includes("rxnav") || lower.includes("rxnorm");
}

function dedupeSectionCitations(items: SectionCitation[]): SectionCitation[] {
  const result: SectionCitation[] = [];
  const seen = new Set<string>();

  for (const item of items) {
    if (!item || !item.source.trim() || isInternalNonClinicalSource(item.source)) {
      continue;
    }
    if (!isSafeHttpUrl(item.url)) continue;

    const cleanUrl = item.url.trim();
    const cleanLabel = item.sectionLabel.trim();
    const key = `${cleanUrl.replace(/\/+$/, "").toLowerCase()}|${cleanLabel.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);

    result.push({
      ...item,
      source: item.source.trim(),
      sectionLabel: cleanLabel,
      url: cleanUrl,
    });
  }

  return result;
}

function toLegacySectionCitations(
  sources: SourceCitation[],
  sectionLabel: string,
  tier: CitationTier,
): SectionCitation[] {
  const result: SectionCitation[] = [];
  for (const citation of sources) {
    if (!isSafeHttpUrl(citation.url)) continue;
    result.push({
      source: citation.source.trim(),
      sectionLabel,
      url: citation.url.trim(),
      tier,
    });
  }
  return result;
}

/**
 * Resolves per-card verified citations from schema v2 `section_citations`,
 * with deterministic fallback to legacy v1 `source_citations` & profile URLs
 * so v1 cached monographs remain verifiable before or when auto-upgrade is skipped.
 */
export function resolveMonographSectionCitations(
  ingredient: ActiveIngredientRecord,
): Record<MonographSectionKey, SectionCitation[]> {
  const v2Map = normalizeSectionCitationsMap(ingredient.section_citations);
  const pregnancyDetails = parsePregnancyProfileDetails(
    ingredient.pregnancy_profile,
  );
  const lactationDetails = parseLactationProfileDetails(
    ingredient.lactation_profile,
  );

  const safeLegacySources = (ingredient.source_citations ?? []).filter(
    (c) =>
      Boolean(c?.source?.trim()) &&
      !isInternalNonClinicalSource(c.source) &&
      isSafeHttpUrl(c.url),
  );

  const openFdaSources = safeLegacySources.filter((c) => {
    const lower = c.source.toLowerCase();
    return (
      lower.includes("openfda") ||
      lower.includes("dailymed") ||
      lower.includes("fda")
    );
  });
  const drugsComSources = safeLegacySources.filter((c) =>
    c.source.toLowerCase().includes("drugs.com"),
  );
  const smpcSources = safeLegacySources.filter((c) => {
    const lower = c.source.toLowerCase();
    return (
      lower.includes("smpc") ||
      lower.includes("emc") ||
      lower.includes("ema") ||
      lower.includes("mhra") ||
      lower.includes("electronic medicines compendium")
    );
  });
  const tgaSources = safeLegacySources.filter((c) =>
    c.source.toLowerCase().includes("tga"),
  );
  const lactMedSources = safeLegacySources.filter((c) =>
    c.source.toLowerCase().includes("lactmed"),
  );

  const pickOrFallback = (
    key: MonographSectionKey,
    buildFallback: () => SectionCitation[],
  ): SectionCitation[] => {
    const fromV2 = dedupeSectionCitations(v2Map[key] ?? []);
    if (fromV2.length > 0) {
      return fromV2;
    }
    return dedupeSectionCitations(buildFallback());
  };

  const buildDosingFallback = (
    drugsComLabel: string,
    smpcLabel: string,
    openFdaLabel: string,
  ): SectionCitation[] => [
    ...toLegacySectionCitations(drugsComSources, drugsComLabel, "drugs_com"),
    ...toLegacySectionCitations(smpcSources, smpcLabel, "smpc_uk_ema"),
    ...toLegacySectionCitations(openFdaSources, openFdaLabel, "openfda_dailymed"),
  ];

  const buildPregnancyFdaFallback = (): SectionCitation[] => {
    const primaryOpenFda = openFdaSources[0];
    const resolvedUrl =
      pregnancyDetails.fda.sourceUrl ?? primaryOpenFda?.url ?? null;
    if (isSafeHttpUrl(resolvedUrl)) {
      return [
        {
          source: primaryOpenFda?.source ?? "openFDA",
          sectionLabel:
            pregnancyDetails.fda.format === "pllr"
              ? "Pregnancy (PLLR)"
              : "Pregnancy",
          url: resolvedUrl.trim(),
          tier: "openfda_dailymed",
        },
      ];
    }
    return toLegacySectionCitations(
      openFdaSources,
      "Pregnancy",
      "openfda_dailymed",
    );
  };

  const buildLactationFallback = (): SectionCitation[] => {
    const items: SectionCitation[] = [];
    const primaryLactMed = lactMedSources[0];
    const primaryOpenFda = openFdaSources[0];

    const resolvedLactMedUrl =
      lactationDetails.lactMedUrl ?? primaryLactMed?.url ?? null;
    const shouldShowLactMed =
      lactationDetails.sourceType === "lactmed" ||
      Boolean(
        lactationDetails.accessionId ||
          lactationDetails.lactMedUrl ||
          primaryLactMed,
      );

    if (shouldShowLactMed && isSafeHttpUrl(resolvedLactMedUrl)) {
      items.push({
        source: "NCBI LactMed",
        sectionLabel:
          lactationDetails.accessionId ??
          primaryLactMed?.note ??
          "LactMed Record",
        url: resolvedLactMedUrl.trim(),
        tier: "lactmed",
      });
    }

    const resolvedOpenFdaUrl =
      lactationDetails.openFdaUrl ?? primaryOpenFda?.url ?? null;
    const shouldShowOpenFda =
      lactationDetails.sourceType === "openfda" ||
      (items.length === 0 && Boolean(resolvedOpenFdaUrl));

    if (shouldShowOpenFda && isSafeHttpUrl(resolvedOpenFdaUrl)) {
      items.push({
        source: primaryOpenFda?.source ?? "openFDA",
        sectionLabel: "Lactation / Nursing Mothers",
        url: resolvedOpenFdaUrl.trim(),
        tier: "openfda_dailymed",
      });
    }

    return items;
  };

  return {
    indications: pickOrFallback("indications", () =>
      openFdaSources.length > 0
        ? toLegacySectionCitations(
            openFdaSources,
            "Indications & Usage",
            "openfda_dailymed",
          )
        : toLegacySectionCitations(
            smpcSources,
            "Therapeutic Indications",
            "smpc_uk_ema",
          ),
    ),
    adult_dosing: pickOrFallback("adult_dosing", () =>
      buildDosingFallback(
        "Adult Dosage",
        "Posology",
        "Dosage & Administration",
      ),
    ),
    pediatric_dosing: pickOrFallback("pediatric_dosing", () =>
      buildDosingFallback(
        "Pediatric Dosage",
        "Paediatric Posology",
        "Pediatric Use",
      ),
    ),
    renal_hepatic_adjustment: pickOrFallback("renal_hepatic_adjustment", () =>
      buildDosingFallback(
        "Dose Adjustments",
        "Special Populations",
        "Specific Populations",
      ),
    ),
    adverse_effects: pickOrFallback("adverse_effects", () => [
      ...toLegacySectionCitations(
        openFdaSources,
        "Adverse Reactions",
        "openfda_dailymed",
      ),
      ...toLegacySectionCitations(
        smpcSources,
        "Undesirable Effects",
        "smpc_uk_ema",
      ),
    ]),
    pregnancy_tga: pickOrFallback("pregnancy_tga", () =>
      toLegacySectionCitations(
        tgaSources,
        "Prescribing Medicines in Pregnancy",
        "tga",
      ),
    ),
    pregnancy_fda: pickOrFallback("pregnancy_fda", buildPregnancyFdaFallback),
    lactation: pickOrFallback("lactation", buildLactationFallback),
  };
}

function MonographLoadingSkeleton({
  stageIndex,
  drugName,
}: {
  stageIndex: number;
  drugName: string;
}) {
  const safeIndex = Math.min(stageIndex, LAZY_CACHE_STAGES.length - 1);
  const statusText = LAZY_CACHE_STAGES[safeIndex];

  return (
    <div
      className="flex flex-col gap-4"
      aria-busy="true"
      aria-label={`Memuat profil klinis ${drugName}`}
    >
      <div
        role="status"
        aria-live="polite"
        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-5 py-4 text-sm text-foreground"
      >
        <div className="flex items-center gap-3">
          <Loader2
            className="size-4 shrink-0 animate-spin text-brand-primary motion-reduce:animate-none"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <span className="font-medium text-foreground">{statusText}</span>
        </div>
        <span className="font-mono text-xs tabular-nums text-muted-foreground">
          Tahap {safeIndex + 1}/{LAZY_CACHE_STAGES.length}
        </span>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2" aria-hidden="true">
        {[
          "Indikasi klinis",
          "Dosis dewasa",
          "Dosis anak (pediatrik)",
          "Penyesuaian ginjal & hati",
        ].map((title) => (
          <div
            key={title}
            className="flex flex-col gap-3 rounded-xl border border-border bg-card p-5 md:p-6"
          >
            <span className="text-sm font-medium text-muted-foreground">
              {title}
            </span>
            <div className="flex flex-col gap-2">
              <div className="h-4 w-11/12 rounded bg-muted" />
              <div className="h-4 w-4/5 rounded bg-muted" />
              <div className="h-4 w-2/3 rounded bg-muted" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function pickStricterTone(
  a: ClinicalRiskTone,
  b: ClinicalRiskTone,
): ClinicalRiskTone {
  const rank: Record<ClinicalRiskTone, number> = {
    neutral: 0,
    info: 1,
    safe: 2,
    warning: 3,
    danger: 4,
  };
  return rank[b] > rank[a] ? b : a;
}

function resolveDosingCardSourceLabel(
  dosingProfile: StructuredDosingProfile | null,
  sectionCitations?: SectionCitation[],
): string | null {
  const uniqueTiers = Array.from(
    new Set(
      (sectionCitations ?? [])
        .map((item) => item.tier)
        .filter((tier): tier is SectionCitation["tier"] => Boolean(tier)),
    ),
  );

  if (uniqueTiers.length === 1) {
    const onlyTier = uniqueTiers[0]!;
    if (
      onlyTier === "curated_local" ||
      onlyTier === "openfda_dailymed" ||
      onlyTier === "drugs_com" ||
      onlyTier === "smpc_uk_ema"
    ) {
      return formatDosingSourceLabel(onlyTier);
    }
  }

  if (dosingProfile && dosingProfile.sourceTier !== "unavailable") {
    return formatDosingSourceLabel(dosingProfile.sourceTier);
  }

  const firstSource = sectionCitations?.[0]?.source?.trim();
  return firstSource || null;
}

function StructuredDosingBody({
  regimens,
  fallbackText,
  dosingProfile,
  sectionCitations,
  ariaLabel,
}: {
  regimens: DosingRegimenEntry[];
  fallbackText: string | null | undefined;
  dosingProfile: StructuredDosingProfile | null;
  sectionCitations?: SectionCitation[];
  ariaLabel?: string;
}) {
  const hasRegimens = regimens.length > 0;
  const hasFallbackText = !isMissingReferenceText(fallbackText);
  const resolvedSourceLabel = resolveDosingCardSourceLabel(
    dosingProfile,
    sectionCitations,
  );
  const showSourceMeta =
    Boolean(resolvedSourceLabel) && (hasRegimens || hasFallbackText);
  const showPartialWarning =
    dosingProfile?.completeness === "partial" &&
    (hasRegimens || hasFallbackText);
  const showScrollHint = regimens.length > 3;

  return (
    <div className="flex flex-col gap-4">
      {showSourceMeta && resolvedSourceLabel ? (
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={cn(
              "inline-flex items-center rounded-md border px-2 py-1 text-xs leading-none font-medium",
              dosingProfile?.isCuratedVerified
                ? TONE_BADGE_CLASS.safe
                : "border-border bg-muted/60 text-text-secondary",
            )}
          >
            {resolvedSourceLabel}
          </span>
          {dosingProfile?.verifiedBy ? (
            <span className="text-xs text-muted-foreground">
              Diverifikasi oleh {dosingProfile.verifiedBy}
            </span>
          ) : null}
        </div>
      ) : null}

      {showPartialWarning ? (
        <div
          role="note"
          className="flex items-start gap-2.5 rounded-lg border border-clinical-warning-border border-l-2 border-l-clinical-warning bg-clinical-warning-bg px-3.5 py-2.5 text-xs leading-relaxed text-foreground"
        >
          <AlertTriangle
            className="mt-0.5 size-4 shrink-0 text-clinical-warning-foreground"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <p className="max-w-[68ch]">
            Data dosis pada ringkasan ini bersifat parsial. Verifikasi kembali
            rentang dosis lengkap melalui tautan sumber terverifikasi di bagian
            bawah kartu.
          </p>
        </div>
      ) : null}

      {hasRegimens ? (
        <div className="flex flex-col gap-2">
          {showScrollHint ? (
            <p className="text-xs text-muted-foreground">
              Menampilkan seluruh{" "}
              <span className="font-mono tabular-nums">{regimens.length}</span>{" "}
              indikasi — gulir ke bawah di dalam kartu untuk melihat semuanya.
            </p>
          ) : null}
          <ul
            tabIndex={showScrollHint ? 0 : undefined}
            aria-label={ariaLabel}
            className="max-h-[26rem] divide-y divide-border overflow-y-auto overscroll-contain rounded-lg border border-border bg-card focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
          >
            {regimens.map((regimen, index) => (
              <li
                key={`${regimen.indication}-${index}`}
                className="flex flex-col gap-2 px-4 py-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-medium text-foreground">
                    {regimen.indication}
                  </span>
                  {regimen.route ? (
                    <span className="rounded border border-border bg-muted/60 px-2 py-0.5 text-xs text-text-secondary">
                      {regimen.route}
                    </span>
                  ) : null}
                </div>

                <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div className="flex flex-col gap-0.5">
                    <dt className="text-xs text-muted-foreground">
                      Dosis &amp; interval
                    </dt>
                    <dd className="font-mono text-sm font-medium tabular-nums text-foreground">
                      {regimen.interval
                        ? `${regimen.dose} · ${regimen.interval}`
                        : regimen.dose}
                    </dd>
                  </div>

                  {regimen.maxDose ? (
                    <div className="flex flex-col gap-0.5">
                      <dt className="text-xs text-muted-foreground">
                        Dosis maksimal
                      </dt>
                      <dd className="font-mono text-sm font-medium tabular-nums text-foreground">
                        {regimen.maxDose}
                      </dd>
                    </div>
                  ) : null}
                </dl>

                {regimen.notes ? (
                  <p className="max-w-[68ch] text-xs leading-relaxed text-text-secondary">
                    <ClinicalNumericText text={regimen.notes} />
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : hasFallbackText ? (
        <p className="max-h-[26rem] max-w-[68ch] overflow-y-auto overscroll-contain whitespace-pre-line pr-1 text-sm leading-relaxed text-foreground">
          <ClinicalNumericText text={fallbackText!} />
        </p>
      ) : (
        <p className="max-w-[68ch] text-sm leading-relaxed text-muted-foreground">
          {MISSING_REFERENCE_FALLBACK}
        </p>
      )}
    </div>
  );
}

function PregnancySafetyCard({
  idPrefix,
  pregnancyProfile,
  tgaCitations,
  fdaCitations,
  routeGroup = "unspecified",
  routeLabelId,
  isOpen,
  onToggle,
}: {
  idPrefix: string;
  pregnancyProfile: Record<string, unknown> | null;
  tgaCitations: SectionCitation[];
  fdaCitations: SectionCitation[];
  routeGroup?: RouteGroup;
  routeLabelId?: string;
  isOpen: boolean;
  onToggle: () => void;
}) {
  const details = parsePregnancyProfileDetails(pregnancyProfile);
  const tgaTone = getTgaRiskTone(details.category);
  const fdaDisplay = getFdaPregnancyBadgeDisplay(details.fda);
  const cardAccentTone = pickStricterTone(tgaTone, fdaDisplay.tone);
  const showTgaRouteContextNote =
    Boolean(details.category) && isLocalOrMinimalSystemicRoute(routeGroup);
  const resolvedRouteLabelId =
    routeLabelId?.trim() || getRouteLabelId(routeGroup);

  const fdaSummaryText = details.fda.riskSummaryId ?? details.openFdaSummary;
  const tgaStatusShort = details.category ?? "Tidak tersedia";
  const fdaStatusShort =
    fdaDisplay.status === "unavailable"
      ? "Tidak tersedia"
      : fdaDisplay.valueText;

  return (
    <MonographAccordionCard
      id={`kehamilan-${idPrefix}`}
      title="Keamanan kehamilan (TGA Australia & US FDA)"
      isOpen={isOpen}
      onToggle={onToggle}
      statusLabel={`TGA: ${tgaStatusShort} · FDA: ${fdaStatusShort}`}
      statusTone={cardAccentTone}
      accentTone={
        cardAccentTone === "danger" || cardAccentTone === "warning"
          ? cardAccentTone
          : undefined
      }
      bodyClassName="p-0 md:p-0"
    >
      {/* Hairline-divided 2-column ledger: TGA Australia | US FDA */}
      <div className="grid grid-cols-1 divide-y divide-border lg:grid-cols-2 lg:divide-x lg:divide-y-0">
        {/* Column 1: TGA Australia */}
        <div className="flex flex-col justify-between">
          <div className="flex flex-col gap-3 p-5 md:p-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-medium text-foreground">
                TGA Australia
              </h3>
              <span
                data-tga-status={details.category ? "available" : "unavailable"}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs leading-none font-medium",
                  TONE_BADGE_CLASS[tgaTone],
                )}
              >
                <span>TGA Hamil:</span>
                {details.category ? (
                  <span className="font-mono tabular-nums">
                    {details.category}
                  </span>
                ) : (
                  <span>{TGA_UNAVAILABLE_LABEL}</span>
                )}
              </span>
            </div>

            {details.category ? (
              details.safetyStatement ? (
                <p className="max-w-[68ch] whitespace-pre-line text-sm leading-relaxed text-foreground">
                  <ClinicalNumericText text={details.safetyStatement} />
                </p>
              ) : (
                <p className="max-w-[68ch] text-sm leading-relaxed text-text-secondary">
                  Tercatat pada basis data resmi TGA Australia sebagai Kategori{" "}
                  <span className="font-mono font-medium tabular-nums text-foreground">
                    {details.category}
                  </span>{" "}
                  tanpa pernyataan peringatan tambahan khusus.
                </p>
              )
            ) : (
              <p className="max-w-[68ch] text-sm leading-relaxed text-text-secondary">
                {TGA_UNAVAILABLE_LABEL} pada basis data resmi kategori kehamilan
                TGA Australia untuk zat aktif ini.
              </p>
            )}

            {showTgaRouteContextNote ? (
              <p className="border-l-2 border-l-brand-primary pl-3 text-xs leading-relaxed text-text-secondary">
                <span className="font-medium text-foreground">
                  Catatan konteks rute ({resolvedRouteLabelId}):
                </span>{" "}
                Kategori kehamilan TGA umumnya ditetapkan berdasarkan paparan
                zat aktif secara umum/sistemik. Evaluasi absorpsi sistemik
                sediaan {resolvedRouteLabelId.toLowerCase()} pada ringkasan US
                FDA di samping.
              </p>
            ) : null}

            {details.entries.length > 1 ? (
              <div className="flex flex-col gap-2 border-t border-border pt-3">
                <p className="text-xs font-medium text-muted-foreground">
                  Rincian kategori berdasarkan rute atau sediaan
                </p>
                <ul className="divide-y divide-border">
                  {details.entries.map((entry, idx) => {
                    const entryTone = getTgaRiskTone(entry.category);
                    return (
                      <li
                        key={`${entry.tgaName}-${entry.category}-${idx}`}
                        className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs"
                      >
                        <span className="text-foreground">{entry.tgaName}</span>
                        <span
                          className={cn(
                            "rounded border px-2 py-0.5 font-mono text-xs font-medium tabular-nums",
                            TONE_BADGE_CLASS[entryTone],
                          )}
                        >
                          TGA {entry.category}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}
          </div>

          <SectionCitationFooter citations={tgaCitations} />
        </div>

        {/* Column 2: US FDA */}
        <div className="flex flex-col justify-between">
          <div className="flex flex-col gap-3 p-5 md:p-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-medium text-foreground">US FDA</h3>
              <span
                data-fda-status={fdaDisplay.status}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs leading-none font-medium",
                  TONE_BADGE_CLASS[fdaDisplay.tone],
                )}
              >
                <span>FDA Hamil:</span>
                {fdaDisplay.isMonoCode ? (
                  <span className="font-mono tabular-nums">
                    {fdaDisplay.valueText}
                  </span>
                ) : (
                  <span>{fdaDisplay.valueText}</span>
                )}
              </span>
            </div>

            {fdaDisplay.status === "pllr" ? (
              <p className="border-l-2 border-l-border-strong pl-3 text-xs leading-relaxed text-text-secondary">
                Sejak{" "}
                <span className="font-mono font-medium tabular-nums text-foreground">
                  2015
                </span>
                , US FDA mengganti kategori huruf (A/B/C/D/X) dengan ringkasan
                risiko klinis berformat{" "}
                <span className="font-mono font-medium text-foreground">
                  PLLR
                </span>{" "}
                (Pregnancy and Lactation Labeling Rule).
              </p>
            ) : null}

            {fdaDisplay.status === "unavailable" ? (
              <p className="max-w-[68ch] text-sm leading-relaxed text-text-secondary">
                {FDA_UNAVAILABLE_LABEL} pada label resmi US FDA untuk zat aktif
                ini.
              </p>
            ) : fdaSummaryText ? (
              <p className="max-w-[68ch] whitespace-pre-line text-sm leading-relaxed text-foreground">
                <ClinicalNumericText text={fdaSummaryText} />
              </p>
            ) : details.fda.rawText ? (
              <p className="max-w-[68ch] whitespace-pre-line text-sm leading-relaxed text-foreground">
                <ClinicalNumericText text={details.fda.rawText} />
              </p>
            ) : (
              <p className="max-w-[68ch] text-sm leading-relaxed text-text-secondary">
                Tercatat pada label resmi US FDA sebagai Kategori{" "}
                <span className="font-mono font-medium tabular-nums text-foreground">
                  {fdaDisplay.valueText}
                </span>
                .
              </p>
            )}
          </div>

          <SectionCitationFooter citations={fdaCitations} />
        </div>
      </div>
    </MonographAccordionCard>
  );
}

function LactationSafetyCard({
  idPrefix,
  lactationProfile,
  citations,
  isOpen,
  onToggle,
}: {
  idPrefix: string;
  lactationProfile: Record<string, unknown> | null;
  citations: SectionCitation[];
  isOpen: boolean;
  onToggle: () => void;
}) {
  const details = parseLactationProfileDetails(lactationProfile);
  const badge = getLactationBadgeDisplay(details.safetyLevel ?? details.status);
  const tone = badge.tone;

  const statusValueText =
    details.status === "unavailable"
      ? LACTATION_UNAVAILABLE_LABEL
      : badge.valueText;

  const bodyText =
    details.summary && !isMissingReferenceText(details.summary)
      ? details.summary
      : details.rawText && !isMissingReferenceText(details.rawText)
        ? details.rawText
        : null;

  return (
    <MonographAccordionCard
      id={`menyusui-${idPrefix}`}
      title="Keamanan Menyusui"
      isOpen={isOpen}
      onToggle={onToggle}
      statusLabel={`Menyusui: ${statusValueText}`}
      statusTone={tone}
      accentTone={tone === "danger" || tone === "warning" ? tone : undefined}
      citations={citations}
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <span
            data-lactation-status={details.status}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs leading-none font-medium",
              TONE_BADGE_CLASS[tone],
            )}
          >
            <span>Menyusui:</span>
            <span>{statusValueText}</span>
          </span>
        </div>

        {details.sourceType === "openfda" ? (
          <p className="border-l-2 border-l-border-strong pl-3 text-xs leading-relaxed text-text-secondary">
            Ringkasan menyusui ini bersumber dari label resmi US FDA (openFDA)
            karena teks klinis NCBI LactMed tidak tersedia untuk zat aktif ini.
          </p>
        ) : null}

        {details.status === "unavailable" || !bodyText ? (
          <p className="max-w-[68ch] text-sm leading-relaxed text-text-secondary">
            {LACTATION_UNAVAILABLE_LABEL} pada referensi NCBI LactMed maupun
            label resmi openFDA untuk zat aktif ini.
          </p>
        ) : (
          <p className="max-w-[68ch] whitespace-pre-line text-sm leading-relaxed text-foreground">
            <ClinicalNumericText text={bodyText} />
          </p>
        )}

        {details.infantMonitoring ? (
          <div className="rounded-lg border border-clinical-warning-border border-l-2 border-l-clinical-warning bg-clinical-warning-bg p-4">
            <p className="mb-1 text-xs font-medium text-clinical-warning-foreground">
              Pemantauan pada bayi menyusu
            </p>
            <p className="max-w-[68ch] text-sm leading-relaxed text-foreground">
              <ClinicalNumericText text={details.infantMonitoring} />
            </p>
          </div>
        ) : null}
      </div>
    </MonographAccordionCard>
  );
}

function buildDosingStatusPill(
  regimens: DosingRegimenEntry[],
  fallbackText: string | null | undefined,
  dosingProfile: StructuredDosingProfile | null,
  sectionCitations?: SectionCitation[],
): { label: string; tone: ClinicalRiskTone } {
  const sourceLabel = resolveDosingCardSourceLabel(
    dosingProfile,
    sectionCitations,
  );

  if (regimens.length > 0) {
    const label = sourceLabel
      ? `${regimens.length} indikasi · ${sourceLabel}`
      : `${regimens.length} indikasi`;
    const tone: ClinicalRiskTone =
      dosingProfile?.completeness === "partial"
        ? "warning"
        : dosingProfile?.isCuratedVerified
          ? "safe"
          : "neutral";
    return { label, tone };
  }

  if (!isMissingReferenceText(fallbackText)) {
    const label = sourceLabel ? `Tersedia · ${sourceLabel}` : "Tersedia";
    const tone: ClinicalRiskTone =
      dosingProfile?.completeness === "partial" ? "warning" : "neutral";
    return { label, tone };
  }

  return { label: "Tidak tersedia", tone: "neutral" };
}

export interface RenalHepaticStatusClassification {
  label: "Tidak tersedia" | "Tidak perlu penyesuaian" | "Perlu perhatian";
  tone: ClinicalRiskTone;
  accentTone?: "warning";
}

const NO_ADJUSTMENT_PATTERN =
  /\btidak\s+(?:di)?perlukan\s+penyesuaian\b|\btidak\s+perlu\s+penyesuaian\b|\bno\s+(?:dosage\s+|dose\s+)?adjustment\s+(?:is\s+)?(?:required|needed|necessary)\b/i;

const ADJUSTMENT_CAUTION_QUALIFIER_PATTERN =
  /(?:\b(?:hindari|kurangi|turunkan|kontraindikasi|hati-hati|waspada|batasi|sesuaikan|perpanjang|maks(?:imal|imum)?|crcl|egfr|gfr|child[-\s]?pugh|berat|sedang|ringan|gagal|dialisis|hemodialisis|namun|tetapi|kecuali|pantau|monitoring|avoid|reduce|contraindicat\w*|caution|adjust\w*|limit|severe|moderate|mild|failure|dialysis|however|except|monitor\w*)\b|[<>≤≥%])/i;

/**
 * Fail-safe classifier for the collapsed "Penyesuaian ginjal & hati" header pill.
 * Only reports "Tidak perlu penyesuaian" when the text states no adjustment is needed
 * AND contains zero dose-reduction, threshold, severity, or caution qualifiers.
 */
export function classifyRenalHepaticStatus(
  text: string | null | undefined,
): RenalHepaticStatusClassification {
  if (isMissingReferenceText(text)) {
    return { label: "Tidak tersedia", tone: "neutral" };
  }

  const normalized = text!.trim();
  const statesNoAdjustment = NO_ADJUSTMENT_PATTERN.test(normalized);
  const hasCautionQualifier =
    ADJUSTMENT_CAUTION_QUALIFIER_PATTERN.test(normalized);

  if (statesNoAdjustment && !hasCautionQualifier) {
    return { label: "Tidak perlu penyesuaian", tone: "neutral" };
  }

  return { label: "Perlu perhatian", tone: "warning", accentTone: "warning" };
}

/**
 * Computes a stable prop-scoped key for monograph UI state (auto-upgrade, manual
 * refresh, notices) so route resolution returning a new row ID or specific route
 * never drops synced overrides or discards in-flight notices.
 */
export function resolveMonographScopeKey(
  ingredient: Pick<ActiveIngredientRecord, "id" | "route_group">,
  preferredRouteGroup?: RouteGroup,
): string {
  const baseRouteGroup: RouteGroup = isSpecificRouteGroup(
    ingredient.route_group,
  )
    ? normalizeRouteGroup(ingredient.route_group)
    : normalizeRouteGroup(preferredRouteGroup);
  return `${ingredient.id}:${baseRouteGroup}`;
}

export interface IngredientMonographViewProps {
  ingredient: ActiveIngredientRecord;
  onIngredientSynced?: (updated: ActiveIngredientRecord) => void;
  showGenericMonographLink?: boolean;
  strengthText?: string | null;
  dosageForm?: string | null;
  preferredRouteGroup?: RouteGroup;
  showSafetyStrip?: boolean;
  supplementarySection?: React.ReactNode;
}

export function IngredientMonographView({
  ingredient,
  onIngredientSynced,
  showGenericMonographLink = false,
  strengthText,
  dosageForm,
  preferredRouteGroup,
  showSafetyStrip = false,
  supplementarySection,
}: IngredientMonographViewProps) {
  const [syncedById, setSyncedById] = React.useState<
    Record<string, ActiveIngredientRecord>
  >({});
  const [stageState, setStageState] = React.useState<{
    key: string;
    index: number;
  }>({ key: "", index: 0 });
  const { openByokModal, updateFeatureQuota, refreshAccount } = useAccount();
  const [errorState, setErrorState] = React.useState<{
    key: string;
    kind: "byok_required" | "quota_exceeded" | "generic";
    message: string;
    limit?: number;
    resetAt?: string;
  } | null>(null);
  const [retryCounter, setRetryCounter] = React.useState(0);

  // Accordion collapse state (default empty -> all collapsed)
  const [openSections, setOpenSections] = React.useState<
    Record<string, boolean>
  >({});

  // Non-blocking v1 -> v2 auto-upgrade and manual refresh state (scoped per prop ingredient)
  const [upgradingScopeKey, setUpgradingScopeKey] = React.useState<
    string | null
  >(null);
  const [manualRefreshingScopeKey, setManualRefreshingScopeKey] =
    React.useState<string | null>(null);
  const [refreshNotice, setRefreshNotice] = React.useState<{
    key: string;
    kind: "byok_required" | "quota_exceeded" | "generic" | "info";
    message: string;
  } | null>(null);
  const upgradedAttemptRef = React.useRef<Set<string>>(new Set());
  const manualRefreshAbortRef = React.useRef<AbortController | null>(null);
  const isMountedRef = React.useRef(true);

  React.useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      manualRefreshAbortRef.current?.abort();
      manualRefreshAbortRef.current = null;
    };
  }, []);

  const current = syncedById[ingredient.id] ?? ingredient;
  const effectiveRouteGroup: RouteGroup = isSpecificRouteGroup(
    current.route_group,
  )
    ? normalizeRouteGroup(current.route_group)
    : normalizeRouteGroup(preferredRouteGroup);
  const effectiveRouteLabelId = isSpecificRouteGroup(current.route_group)
    ? current.route_label_id?.trim() || getRouteLabelId(effectiveRouteGroup)
    : isSpecificRouteGroup(effectiveRouteGroup)
      ? getRouteLabelId(effectiveRouteGroup)
      : current.route_label_id?.trim() || getRouteLabelId("unspecified");
  const upgradeScopeKey = resolveMonographScopeKey(
    ingredient,
    preferredRouteGroup,
  );
  const attemptKey = `${upgradeScopeKey}:${retryCounter}`;
  const hasSyncedProfile = current.clinical_synced_at !== null;
  const needsSchemaUpgrade =
    hasSyncedProfile && needsMonographSchemaUpgrade(current);
  const isAutoUpgrading = upgradingScopeKey === upgradeScopeKey;
  const isManualRefreshing = manualRefreshingScopeKey === upgradeScopeKey;
  const activeError =
    errorState && errorState.key === attemptKey ? errorState : null;
  const syncError = activeError?.message ?? null;
  const activeRefreshNotice =
    refreshNotice && refreshNotice.key === upgradeScopeKey
      ? refreshNotice
      : null;
  const stageIndex = stageState.key === attemptKey ? stageState.index : 0;
  const isSyncing = !hasSyncedProfile && syncError === null;

  const onSyncedRef = React.useRef(onIngredientSynced);
  React.useEffect(() => {
    onSyncedRef.current = onIngredientSynced;
  }, [onIngredientSynced]);

  // Initial lazy-cache fetch when ingredient has never been synced
  React.useEffect(() => {
    if (hasSyncedProfile) {
      return;
    }

    const controller = new AbortController();
    let isActive = true;

    const timerStage2 = window.setTimeout(() => {
      if (isActive) {
        setStageState({ key: attemptKey, index: 1 });
      }
    }, 1_400);

    const timerStage3 = window.setTimeout(() => {
      if (isActive) {
        setStageState({ key: attemptKey, index: 2 });
      }
    }, 3_500);

    async function runLazyCache() {
      try {
        const response = await fetch("/api/drugs/discover", {
          method: "POST",
          headers: buildAiRequestHeaders({
            "Content-Type": "application/json",
          }),
          body: JSON.stringify({
            mode: "generic",
            q: current.inn_name,
            ...(isSpecificRouteGroup(effectiveRouteGroup)
              ? { route: effectiveRouteGroup }
              : {}),
          }),
          signal: controller.signal,
        });

        const payload = (await response.json().catch(() => ({}))) as
          | (GenericDiscoveryResult & {
              quota?: DailyFeatureQuotaSnapshot | null;
            })
          | {
              code?: string;
              error?: string;
              retryAfterSeconds?: number;
              limit?: number;
              resetAt?: string;
              quota?: DailyFeatureQuotaSnapshot | null;
            };

        if (!isActive) return;

        if (response.ok && "found" in payload && payload.found) {
          if (payload.quota) {
            updateFeatureQuota(payload.quota);
          } else if (
            payload.source === "discovered" ||
            payload.source === "upgraded"
          ) {
            void refreshAccount();
          }
          setSyncedById((prev) => ({
            ...prev,
            [ingredient.id]: payload.ingredient,
          }));
          setErrorState(null);
          onSyncedRef.current?.(payload.ingredient);
          return;
        }

        const errorCode = "code" in payload ? payload.code : undefined;

        if (
          errorCode === "BYOK_REQUIRED" ||
          errorCode === "INVALID_BYOK_KEY"
        ) {
          setErrorState({
            key: attemptKey,
            kind: "byok_required",
            message:
              ("error" in payload && payload.error) ||
              "Akun Free memerlukan Gemini API Key pribadi (BYOK) untuk menarik profil klinis lengkap dari referensi openFDA & LactMed.",
          });
          return;
        }

        if (errorCode === "DAILY_FEATURE_QUOTA_EXCEEDED") {
          const limit =
            "limit" in payload && typeof payload.limit === "number"
              ? payload.limit
              : 3;
          const resetAt =
            "resetAt" in payload && typeof payload.resetAt === "string"
              ? payload.resetAt
              : "00:00 WIB";
          if ("quota" in payload && payload.quota) {
            updateFeatureQuota(payload.quota);
          } else {
            void refreshAccount();
          }
          setErrorState({
            key: attemptKey,
            kind: "quota_exceeded",
            limit,
            resetAt,
            message:
              ("error" in payload && payload.error) ||
              `Kuota harian ${limit}/${limit} untuk fitur Info Obat hari ini telah terpakai dan akan direset otomatis pukul ${resetAt}.`,
          });
          return;
        }

        if (response.status === 429) {
          const waitSec =
            "retryAfterSeconds" in payload && payload.retryAfterSeconds
              ? ` Coba kembali dalam ${payload.retryAfterSeconds} detik.`
              : " Silakan coba kembali sebentar lagi.";
          setErrorState({
            key: attemptKey,
            kind: "generic",
            message: `Permintaan pembaruan referensi klinis sedang padat.${waitSec}`,
          });
          return;
        }

        if (response.status === 503) {
          setErrorState({
            key: attemptKey,
            kind: "generic",
            message:
              "Profil klinis zat aktif ini sedang disiapkan permintaan lain. Tekan tombol muat ulang beberapa detik lagi.",
          });
          return;
        }

        setErrorState({
          key: attemptKey,
          kind: "generic",
          message:
            "error" in payload && payload.error
              ? payload.error
              : "Profil klinis lengkap belum dapat diambil dari referensi openFDA & LactMed saat ini.",
        });
      } catch (error: unknown) {
        if (
          !isActive ||
          (error instanceof DOMException && error.name === "AbortError")
        ) {
          return;
        }
        setErrorState({
          key: attemptKey,
          kind: "generic",
          message:
            "Koneksi terputus saat mengambil referensi openFDA & LactMed. Periksa jaringan lalu coba kembali.",
        });
      }
    }

    void runLazyCache();

    return () => {
      isActive = false;
      controller.abort();
      window.clearTimeout(timerStage2);
      window.clearTimeout(timerStage3);
    };
  }, [
    hasSyncedProfile,
    attemptKey,
    ingredient.id,
    current.inn_name,
    effectiveRouteGroup,
    refreshAccount,
    updateFeatureQuota,
  ]);

  // Non-blocking auto lazy re-sync when a cached v1 monograph needs schema v2 upgrade
  React.useEffect(() => {
    if (!needsSchemaUpgrade) {
      return;
    }
    const attemptedSet = upgradedAttemptRef.current;
    if (attemptedSet.has(upgradeScopeKey)) {
      return;
    }

    const controller = new AbortController();
    let isActive = true;
    let completed = false;
    attemptedSet.add(upgradeScopeKey);

    async function runSchemaUpgrade() {
      setUpgradingScopeKey(upgradeScopeKey);
      try {
        const response = await fetch("/api/drugs/discover", {
          method: "POST",
          headers: buildAiRequestHeaders({
            "Content-Type": "application/json",
          }),
          body: JSON.stringify({
            mode: "generic",
            q: current.inn_name,
            ...(isSpecificRouteGroup(effectiveRouteGroup)
              ? { route: effectiveRouteGroup }
              : {}),
            upgradeIfOutdated: true,
          }),
          signal: controller.signal,
        });

        const payload = (await response.json().catch(() => ({}))) as
          | (GenericDiscoveryResult & {
              quota?: DailyFeatureQuotaSnapshot | null;
            })
          | {
              code?: string;
              error?: string;
              quota?: DailyFeatureQuotaSnapshot | null;
            };

        completed = true;
        if (!isActive) return;

        if (response.ok && "found" in payload && payload.found) {
          if (payload.quota) {
            updateFeatureQuota(payload.quota);
          } else if (payload.source === "upgraded") {
            void refreshAccount();
          }

          if (payload.upgradeSkippedReason === "byok_required") {
            setRefreshNotice({
              key: upgradeScopeKey,
              kind: "byok_required",
              message:
                "Monografi tersimpan tetap ditampilkan. Tambahkan Gemini API Key (BYOK) untuk memperbarui struktur dosis dan tautan sitasi tiap bagian.",
            });
            return;
          }

          if (payload.upgradeSkippedReason === "quota_exceeded") {
            setRefreshNotice({
              key: upgradeScopeKey,
              kind: "quota_exceeded",
              message:
                "Monografi tersimpan tetap ditampilkan. Pembaruan otomatis struktur dosis ditunda karena kuota harian fitur Info Obat hari ini telah tercapai.",
            });
            return;
          }

          const upgradedVersion =
            payload.ingredient.monograph_schema_version ?? 1;
          if (payload.source === "upgraded" || upgradedVersion >= 2) {
            setSyncedById((prev) => ({
              ...prev,
              [ingredient.id]: payload.ingredient,
            }));
            setRefreshNotice(null);
            onSyncedRef.current?.(payload.ingredient);
          }
          return;
        }

        const errorCode = "code" in payload ? payload.code : undefined;
        if (
          errorCode === "BYOK_REQUIRED" ||
          errorCode === "INVALID_BYOK_KEY"
        ) {
          setRefreshNotice({
            key: upgradeScopeKey,
            kind: "byok_required",
            message:
              ("error" in payload && payload.error) ||
              "Monografi tersimpan tetap ditampilkan. Perbarui Gemini API Key (BYOK) untuk memperbarui referensi klinis.",
          });
        }
      } catch (error: unknown) {
        if (error instanceof DOMException && error.name === "AbortError") {
          return;
        }
        completed = true;
        if (!isActive) return;
        console.warn(
          "[IngredientMonographView] Auto-upgrade dilewati karena gangguan jaringan sementara:",
          error instanceof Error ? error.message : String(error),
        );
      } finally {
        if (isMountedRef.current) {
          setUpgradingScopeKey((prev) =>
            prev === upgradeScopeKey ? null : prev,
          );
        }
      }
    }

    void runSchemaUpgrade();

    return () => {
      isActive = false;
      controller.abort();
      if (!completed) {
        attemptedSet.delete(upgradeScopeKey);
      }
    };
  }, [
    needsSchemaUpgrade,
    upgradeScopeKey,
    ingredient.id,
    current.inn_name,
    effectiveRouteGroup,
    refreshAccount,
    updateFeatureQuota,
  ]);

  async function handleManualRefresh() {
    if (isManualRefreshing || isAutoUpgrading) return;

    manualRefreshAbortRef.current?.abort();
    const controller = new AbortController();
    manualRefreshAbortRef.current = controller;

    const targetIngredientId = ingredient.id;
    const targetScopeKey = upgradeScopeKey;
    const targetInnName = current.inn_name;
    const targetRouteGroup = effectiveRouteGroup;

    setManualRefreshingScopeKey(targetScopeKey);
    setRefreshNotice((prev) => (prev?.key === targetScopeKey ? null : prev));

    try {
      const response = await fetch("/api/drugs/discover", {
        method: "POST",
        headers: buildAiRequestHeaders({
          "Content-Type": "application/json",
        }),
        body: JSON.stringify({
          mode: "generic",
          q: targetInnName,
          ...(isSpecificRouteGroup(targetRouteGroup)
            ? { route: targetRouteGroup }
            : {}),
          forceRefresh: true,
        }),
        signal: controller.signal,
      });

      const payload = (await response.json().catch(() => ({}))) as
        | (GenericDiscoveryResult & {
            quota?: DailyFeatureQuotaSnapshot | null;
          })
        | {
            code?: string;
            error?: string;
            retryAfterSeconds?: number;
            limit?: number;
            resetAt?: string;
            quota?: DailyFeatureQuotaSnapshot | null;
          };

      if (!isMountedRef.current || controller.signal.aborted) {
        return;
      }

      if (response.ok && "found" in payload && payload.found) {
        if (payload.quota) {
          updateFeatureQuota(payload.quota);
        } else {
          void refreshAccount();
        }
        setSyncedById((prev) => ({
          ...prev,
          [targetIngredientId]: payload.ingredient,
        }));
        onSyncedRef.current?.(payload.ingredient);
        setRefreshNotice({
          key: targetScopeKey,
          kind: "info",
          message: "Referensi klinis dan tautan sitasi berhasil diperbarui.",
        });
        return;
      }

      const errorCode = "code" in payload ? payload.code : undefined;

      if (errorCode === "BYOK_REQUIRED" || errorCode === "INVALID_BYOK_KEY") {
        setRefreshNotice({
          key: targetScopeKey,
          kind: "byok_required",
          message:
            ("error" in payload && payload.error) ||
            "Tambahkan Gemini API Key pribadi (BYOK) untuk memperbarui referensi klinis.",
        });
        return;
      }

      if (errorCode === "DAILY_FEATURE_QUOTA_EXCEEDED") {
        const limit =
          "limit" in payload && typeof payload.limit === "number"
            ? payload.limit
            : 3;
        const resetAt =
          "resetAt" in payload && typeof payload.resetAt === "string"
            ? payload.resetAt
            : "00:00 WIB";
        if ("quota" in payload && payload.quota) {
          updateFeatureQuota(payload.quota);
        } else {
          void refreshAccount();
        }
        setRefreshNotice({
          key: targetScopeKey,
          kind: "quota_exceeded",
          message:
            ("error" in payload && payload.error) ||
            `Kuota harian ${limit}/${limit} untuk fitur Info Obat hari ini telah terpakai dan akan direset pukul ${resetAt}.`,
        });
        return;
      }

      if (response.status === 429) {
        const waitSec =
          "retryAfterSeconds" in payload && payload.retryAfterSeconds
            ? ` Coba kembali dalam ${payload.retryAfterSeconds} detik.`
            : " Silakan coba kembali sebentar lagi.";
        setRefreshNotice({
          key: targetScopeKey,
          kind: "generic",
          message: `Permintaan pembaruan referensi sedang padat.${waitSec}`,
        });
        return;
      }

      setRefreshNotice({
        key: targetScopeKey,
        kind: "generic",
        message:
          ("error" in payload && payload.error) ||
          "Pembaruan referensi klinis belum berhasil. Data tersimpan tetap ditampilkan.",
      });
    } catch (error: unknown) {
      if (
        !isMountedRef.current ||
        controller.signal.aborted ||
        (error instanceof DOMException && error.name === "AbortError")
      ) {
        return;
      }
      console.warn(
        "[IngredientMonographView] Gagal memperbarui referensi secara manual:",
        error instanceof Error ? error.message : String(error),
      );
      setRefreshNotice({
        key: targetScopeKey,
        kind: "generic",
        message:
          "Koneksi terputus saat memperbarui referensi klinis. Periksa jaringan lalu coba kembali.",
      });
    } finally {
      if (manualRefreshAbortRef.current === controller) {
        manualRefreshAbortRef.current = null;
      }
      if (isMountedRef.current) {
        setManualRefreshingScopeKey((prev) =>
          prev === targetScopeKey ? null : prev,
        );
      }
    }
  }

  const sectionStateKey = (cardKey: MonographCardKey) =>
    `${ingredient.id}:${cardKey}`;
  const isSectionOpen = (cardKey: MonographCardKey) =>
    Boolean(openSections[sectionStateKey(cardKey)]);
  const openSectionCount = ALL_MONOGRAPH_CARD_KEYS.filter((cardKey) =>
    Boolean(openSections[sectionStateKey(cardKey)]),
  ).length;
  const areAllSectionsOpen = openSectionCount === ALL_MONOGRAPH_CARD_KEYS.length;

  function handleToggleSection(cardKey: MonographCardKey) {
    const key = sectionStateKey(cardKey);
    setOpenSections((prev) => ({
      ...prev,
      [key]: !prev[key],
    }));
  }

  function handleToggleAllSections() {
    const nextOpen = !areAllSectionsOpen;
    setOpenSections((prev) => {
      const next = { ...prev };
      for (const cardKey of ALL_MONOGRAPH_CARD_KEYS) {
        next[sectionStateKey(cardKey)] = nextOpen;
      }
      return next;
    });
  }

  const tgaCategory = extractPregnancyCategory(current.pregnancy_profile);
  const fdaPregnancy = parseFdaPregnancyDetails(current.pregnancy_profile);
  const lactationLevel = extractLactationLevel(current.lactation_profile);
  const adverse = parseAdverseEffectsProfile(current.adverse_effects);
  const syncDateLabel = formatClinicalSyncDate(current.clinical_synced_at);
  const dosingProfile = parseStructuredDosingProfile(current.dosing_profile);
  const resolvedCitations = resolveMonographSectionCitations(current);

  const hasAdverseData =
    adverse.common.length > 0 ||
    adverse.serious.length > 0 ||
    !isMissingReferenceText(adverse.summary);

  const adultRegimens = dosingProfile?.adultRegimens ?? [];
  const pediatricRegimens = dosingProfile?.pediatricRegimens ?? [];
  const renalText = !isMissingReferenceText(current.renal_hepatic_adjustment)
    ? current.renal_hepatic_adjustment
    : (dosingProfile?.renalHepaticSummary ?? null);

  const indicationsMissing = isMissingReferenceText(current.indications);
  const indicationsStatus = indicationsMissing ? "Tidak tersedia" : "Tersedia";

  const adultDosingStatus = buildDosingStatusPill(
    adultRegimens,
    current.adult_dosing,
    dosingProfile,
    resolvedCitations.adult_dosing,
  );
  const pediatricDosingStatus = buildDosingStatusPill(
    pediatricRegimens,
    current.pediatric_dosing,
    dosingProfile,
    resolvedCitations.pediatric_dosing,
  );

  const renalMissing = isMissingReferenceText(renalText);
  const renalStatus = classifyRenalHepaticStatus(renalText);
  const renalStatusLabel = renalStatus.label;
  const renalStatusTone = renalStatus.tone;
  const renalAccentTone = renalStatus.accentTone;

  const adverseStatusLabel = !hasAdverseData
    ? "Tidak tersedia"
    : adverse.common.length > 0 || adverse.serious.length > 0
      ? `${adverse.common.length} umum · ${adverse.serious.length} serius`
      : "Ringkasan tersedia";
  const adverseStatusTone: ClinicalRiskTone =
    adverse.serious.length > 0 ? "danger" : "neutral";

  const visibleSourceCitationCount = current.source_citations.filter(
    (c) => !isInternalNonClinicalSource(c.source),
  ).length;
  const citationsStatusLabel =
    visibleSourceCitationCount > 0
      ? `${visibleSourceCitationCount} sumber`
      : "Belum tersedia";

  const isRefreshBusy = isManualRefreshing || isAutoUpgrading;

  return (
    <div className="flex w-full flex-col gap-5">
      {/* Ingredient Sub-Header (for combination tabs) — always visible */}
      {showSafetyStrip ? (
        <div className="flex flex-col gap-4 rounded-xl border border-border bg-card p-5 shadow-[0_1px_2px_rgba(0,0,0,0.04)] md:p-6 dark:shadow-none">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-medium text-foreground">
                  {current.inn_name}
                </h2>
                {isSpecificRouteGroup(effectiveRouteGroup) ? (
                  <span className="rounded-md border border-border bg-muted px-2 py-0.5 text-xs font-medium text-text-secondary">
                    {effectiveRouteLabelId}
                  </span>
                ) : null}
                {strengthText ? (
                  <span className="font-mono text-xs font-medium tabular-nums text-text-secondary">
                    {strengthText}
                  </span>
                ) : null}
              </div>

              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                {current.usan_name &&
                current.usan_name.toLowerCase() !==
                  current.inn_name.toLowerCase() ? (
                  <span>USAN: {current.usan_name}</span>
                ) : null}
                {current.drug_class ? <span>{current.drug_class}</span> : null}
                {current.atc_code ? (
                  <span className="font-mono tabular-nums">
                    ATC {current.atc_code}
                  </span>
                ) : null}
              </div>
            </div>

            {showGenericMonographLink ? (
              <Link
                href={`/obat/generik/${current.slug}`}
                className="inline-flex h-9 shrink-0 items-center gap-2 rounded-lg border border-border-strong bg-card px-3 text-xs font-medium text-foreground transition-colors duration-150 ease-unslop hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none dark:border-border dark:bg-muted"
              >
                <span>Buka monografi generik</span>
                <ArrowRight
                  className="size-4 text-muted-foreground"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
              </Link>
            ) : null}
          </div>

          <ClinicalSafetyStrip
            tgaCategory={tgaCategory}
            fdaPregnancy={fdaPregnancy}
            lactationLevel={lactationLevel}
            dosageForm={dosageForm}
            strengthText={strengthText}
            needsReview={current.needs_review}
            verifiedSources={current.source_citations.map((c) => c.source)}
          />
        </div>
      ) : null}

      {/* Numeric Guardrail Notice — always visible outside any hidden panel */}
      {hasSyncedProfile && current.needs_review ? (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-xl border border-clinical-warning-border border-l-2 border-l-clinical-warning bg-clinical-warning-bg px-4 py-3 text-sm text-foreground"
        >
          <AlertTriangle
            className="mt-0.5 size-4 shrink-0 text-clinical-warning-foreground"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <div className="flex flex-col gap-1">
            <p className="font-medium text-clinical-warning-foreground">
              Perlu verifikasi angka dosis oleh apoteker
            </p>
            <p className="max-w-[68ch] text-xs leading-relaxed text-foreground">
              Sebagian angka dosis pada ringkasan ini ditandai untuk diperiksa
              kembali terhadap dokumen referensi primer (openFDA / LactMed) pada
              tautan sitasi tiap bagian di bawah.
            </p>
          </div>
        </div>
      ) : null}

      {supplementarySection}

      {/* State 1: Syncing */}
      {!hasSyncedProfile && isSyncing ? (
        <>
          <MonographLoadingSkeleton
            stageIndex={stageIndex}
            drugName={current.inn_name}
          />
          {current.pregnancy_profile ? (
            <PregnancySafetyCard
              idPrefix={current.id}
              pregnancyProfile={current.pregnancy_profile}
              tgaCitations={resolvedCitations.pregnancy_tga}
              fdaCitations={resolvedCitations.pregnancy_fda}
              routeGroup={effectiveRouteGroup}
              routeLabelId={effectiveRouteLabelId}
              isOpen={isSectionOpen("pregnancy")}
              onToggle={() => handleToggleSection("pregnancy")}
            />
          ) : null}
        </>
      ) : null}

      {/* State 2: Failed / BYOK / Quota */}
      {!hasSyncedProfile && !isSyncing ? (
        <div className="flex flex-col gap-4">
          <div
            role="alert"
            className="flex flex-col gap-3 rounded-xl border border-clinical-warning-border border-l-2 border-l-clinical-warning bg-clinical-warning-bg p-4 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="flex items-start gap-3">
              {activeError?.kind === "byok_required" ? (
                <KeyRound
                  className="mt-0.5 size-4 shrink-0 text-clinical-warning-foreground"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
              ) : activeError?.kind === "quota_exceeded" ? (
                <Clock
                  className="mt-0.5 size-4 shrink-0 text-clinical-warning-foreground"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
              ) : (
                <AlertTriangle
                  className="mt-0.5 size-4 shrink-0 text-clinical-warning-foreground"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
              )}
              <div className="flex flex-col gap-1">
                <p className="text-sm font-medium text-clinical-warning-foreground">
                  {activeError?.kind === "byok_required"
                    ? "Kunci API Gemini (BYOK) diperlukan"
                    : activeError?.kind === "quota_exceeded"
                      ? `Kuota harian fitur tercapai (${activeError.limit ?? 3}/${activeError.limit ?? 3})`
                      : "Profil klinis lengkap belum termuat"}
                </p>
                {activeError?.kind === "quota_exceeded" ? (
                  <p className="max-w-[68ch] text-xs leading-relaxed text-foreground">
                    Kuota{" "}
                    <span className="font-mono font-medium tabular-nums">
                      {activeError.limit ?? 3}/{activeError.limit ?? 3}
                    </span>{" "}
                    untuk fitur Info Obat hari ini telah terpakai dan akan
                    direset otomatis pukul{" "}
                    <span className="font-mono font-medium tabular-nums">
                      {activeError.resetAt ?? "00:00 WIB"}
                    </span>
                    . Data keamanan kehamilan yang sudah tersimpan tetap dapat
                    Anda lihat di bawah.
                  </p>
                ) : (
                  <p className="max-w-[68ch] text-xs leading-relaxed text-foreground">
                    {syncError ??
                      "Profil dosis dan efek samping zat aktif ini belum tersinkronisasi dari referensi openFDA & LactMed."}
                  </p>
                )}
              </div>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {activeError?.kind === "byok_required" ? (
                <Button
                  type="button"
                  onClick={() => openByokModal(activeError.message)}
                  className="h-9 gap-2 px-4"
                >
                  <KeyRound
                    className="size-4"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                  <span>Atur API key (BYOK)</span>
                </Button>
              ) : null}

              {activeError?.kind !== "quota_exceeded" ? (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setRetryCounter((n) => n + 1)}
                  className="h-9 gap-2 px-4"
                >
                  <RefreshCw
                    className="size-4"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                  <span>Muat ulang referensi</span>
                </Button>
              ) : null}
            </div>
          </div>

          <PregnancySafetyCard
            idPrefix={current.id}
            pregnancyProfile={current.pregnancy_profile}
            tgaCitations={resolvedCitations.pregnancy_tga}
            fdaCitations={resolvedCitations.pregnancy_fda}
            routeGroup={effectiveRouteGroup}
            routeLabelId={effectiveRouteLabelId}
            isOpen={isSectionOpen("pregnancy")}
            onToggle={() => handleToggleSection("pregnancy")}
          />
        </div>
      ) : null}

      {/* State 3: Synced Full Monograph — Equal 50/50 Paired Grid + Collapsible Cards */}
      {hasSyncedProfile ? (
        <>
          {/* Monograph Control Strip */}
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                <span>
                  <span className="font-mono font-medium tabular-nums text-foreground">
                    {ALL_MONOGRAPH_CARD_KEYS.length}
                  </span>{" "}
                  bagian monografi
                  {openSectionCount > 0 ? (
                    <>
                      {" · "}
                      <span className="font-mono font-medium tabular-nums text-foreground">
                        {openSectionCount}
                      </span>{" "}
                      terbuka
                    </>
                  ) : null}
                </span>

                {isAutoUpgrading ? (
                  <span
                    role="status"
                    aria-live="polite"
                    className="inline-flex items-center gap-1.5 text-xs text-text-secondary"
                  >
                    <Loader2
                      className="size-3.5 shrink-0 animate-spin text-brand-primary motion-reduce:animate-none"
                      strokeWidth={1.5}
                      aria-hidden="true"
                    />
                    <span>Memperbarui struktur dosis &amp; sitasi...</span>
                  </span>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={isRefreshBusy}
                  onClick={() => void handleManualRefresh()}
                  className="h-8 gap-1.5 px-3 text-xs"
                >
                  {isManualRefreshing ? (
                    <Loader2
                      className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
                      strokeWidth={1.5}
                      aria-hidden="true"
                    />
                  ) : (
                    <RefreshCw
                      className="size-3.5 shrink-0 text-muted-foreground"
                      strokeWidth={1.5}
                      aria-hidden="true"
                    />
                  )}
                  <span>
                    {isManualRefreshing
                      ? "Memperbarui..."
                      : "Perbarui referensi"}
                  </span>
                </Button>

                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleToggleAllSections}
                  className="h-8 gap-1.5 px-3 text-xs"
                >
                  {areAllSectionsOpen ? (
                    <ChevronsDownUp
                      className="size-3.5 shrink-0 text-muted-foreground"
                      strokeWidth={1.5}
                      aria-hidden="true"
                    />
                  ) : (
                    <ChevronsUpDown
                      className="size-3.5 shrink-0 text-muted-foreground"
                      strokeWidth={1.5}
                      aria-hidden="true"
                    />
                  )}
                  <span>{areAllSectionsOpen ? "Tutup semua" : "Buka semua"}</span>
                </Button>
              </div>
            </div>

            {activeRefreshNotice ? (
              <div
                role={activeRefreshNotice.kind === "info" ? "status" : "alert"}
                className={cn(
                  "flex flex-col gap-3 rounded-xl border px-4 py-3 text-xs sm:flex-row sm:items-center sm:justify-between",
                  activeRefreshNotice.kind === "info"
                    ? "border-border bg-muted/40 text-text-secondary"
                    : "border-clinical-warning-border border-l-2 border-l-clinical-warning bg-clinical-warning-bg text-foreground",
                )}
              >
                <div className="flex items-start gap-2.5">
                  {activeRefreshNotice.kind === "byok_required" ? (
                    <KeyRound
                      className="mt-0.5 size-4 shrink-0 text-clinical-warning-foreground"
                      strokeWidth={1.5}
                      aria-hidden="true"
                    />
                  ) : activeRefreshNotice.kind === "quota_exceeded" ? (
                    <Clock
                      className="mt-0.5 size-4 shrink-0 text-clinical-warning-foreground"
                      strokeWidth={1.5}
                      aria-hidden="true"
                    />
                  ) : activeRefreshNotice.kind === "generic" ? (
                    <AlertTriangle
                      className="mt-0.5 size-4 shrink-0 text-clinical-warning-foreground"
                      strokeWidth={1.5}
                      aria-hidden="true"
                    />
                  ) : null}
                  <p className="max-w-[68ch] leading-relaxed">
                    {activeRefreshNotice.message}
                  </p>
                </div>

                {activeRefreshNotice.kind === "byok_required" ? (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => openByokModal(activeRefreshNotice.message)}
                    className="h-8 shrink-0 gap-1.5 px-3 text-xs"
                  >
                    <KeyRound
                      className="size-3.5"
                      strokeWidth={1.5}
                      aria-hidden="true"
                    />
                    <span>Atur API key (BYOK)</span>
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>

          {/* Top 4 Paired Cards — Equal 50/50 Grid */}
          <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
            <MonographAccordionCard
              id={`indikasi-${current.id}`}
              title="Indikasi klinis"
              isOpen={isSectionOpen("indications")}
              onToggle={() => handleToggleSection("indications")}
              statusLabel={indicationsStatus}
              statusTone="neutral"
              citations={resolvedCitations.indications}
            >
              {indicationsMissing ? (
                <p className="max-w-[68ch] text-sm leading-relaxed text-muted-foreground">
                  {MISSING_REFERENCE_FALLBACK}
                </p>
              ) : (
                <p className="max-w-[68ch] whitespace-pre-line text-sm leading-relaxed text-foreground">
                  <ClinicalNumericText text={current.indications!} />
                </p>
              )}
            </MonographAccordionCard>

            <MonographAccordionCard
              id={`dosis-dewasa-${current.id}`}
              title="Dosis dewasa"
              isOpen={isSectionOpen("adult_dosing")}
              onToggle={() => handleToggleSection("adult_dosing")}
              statusLabel={adultDosingStatus.label}
              statusTone={adultDosingStatus.tone}
              accentTone={
                adultDosingStatus.tone === "warning" ? "warning" : undefined
              }
              citations={resolvedCitations.adult_dosing}
            >
              <StructuredDosingBody
                regimens={adultRegimens}
                fallbackText={current.adult_dosing}
                dosingProfile={dosingProfile}
                sectionCitations={resolvedCitations.adult_dosing}
                ariaLabel="Daftar regimen dosis dewasa"
              />
            </MonographAccordionCard>

            <MonographAccordionCard
              id={`dosis-anak-${current.id}`}
              title="Dosis anak (pediatrik)"
              isOpen={isSectionOpen("pediatric_dosing")}
              onToggle={() => handleToggleSection("pediatric_dosing")}
              statusLabel={pediatricDosingStatus.label}
              statusTone={pediatricDosingStatus.tone}
              accentTone={
                pediatricDosingStatus.tone === "warning" ? "warning" : undefined
              }
              citations={resolvedCitations.pediatric_dosing}
            >
              <StructuredDosingBody
                regimens={pediatricRegimens}
                fallbackText={current.pediatric_dosing}
                dosingProfile={dosingProfile}
                sectionCitations={resolvedCitations.pediatric_dosing}
                ariaLabel="Daftar regimen dosis anak (pediatrik)"
              />
            </MonographAccordionCard>

            <MonographAccordionCard
              id={`penyesuaian-ginjal-hati-${current.id}`}
              title="Penyesuaian ginjal & hati"
              isOpen={isSectionOpen("renal_hepatic_adjustment")}
              onToggle={() => handleToggleSection("renal_hepatic_adjustment")}
              statusLabel={renalStatusLabel}
              statusTone={renalStatusTone}
              accentTone={renalAccentTone}
              citations={resolvedCitations.renal_hepatic_adjustment}
            >
              {renalMissing ? (
                <p className="max-w-[68ch] text-sm leading-relaxed text-muted-foreground">
                  {MISSING_REFERENCE_FALLBACK}
                </p>
              ) : (
                <p className="max-w-[68ch] whitespace-pre-line text-sm leading-relaxed text-foreground">
                  <ClinicalNumericText text={renalText!} />
                </p>
              )}
            </MonographAccordionCard>
          </div>

          {/* Full-Width Card 1: Adverse Effects */}
          <MonographAccordionCard
            id={`efek-samping-${current.id}`}
            title="Efek samping umum & serius"
            isOpen={isSectionOpen("adverse_effects")}
            onToggle={() => handleToggleSection("adverse_effects")}
            statusLabel={adverseStatusLabel}
            statusTone={adverseStatusTone}
            accentTone={adverse.serious.length > 0 ? "danger" : undefined}
            citations={resolvedCitations.adverse_effects}
          >
            {!hasAdverseData ? (
              <p className="max-w-[68ch] text-sm leading-relaxed text-muted-foreground">
                {MISSING_REFERENCE_FALLBACK}
              </p>
            ) : (
              <div className="flex flex-col gap-4">
                {adverse.summary && !isMissingReferenceText(adverse.summary) ? (
                  <p className="max-w-[68ch] text-sm leading-relaxed text-foreground">
                    <ClinicalNumericText text={adverse.summary} />
                  </p>
                ) : null}

                {adverse.common.length > 0 || adverse.serious.length > 0 ? (
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    <div className="flex flex-col gap-3 rounded-lg border border-border bg-muted/40 p-4">
                      <h3 className="text-xs font-medium text-text-secondary">
                        Efek samping umum
                      </h3>
                      {adverse.common.length > 0 ? (
                        <ul className="flex flex-wrap gap-2">
                          {adverse.common.map((item, idx) => (
                            <li
                              key={`${item}-${idx}`}
                              className="rounded border border-border bg-card px-2 py-1 text-xs text-foreground"
                            >
                              {item}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="text-xs text-muted-foreground">
                          Tidak dirinci secara terpisah pada referensi
                        </p>
                      )}
                    </div>

                    <div
                      className={cn(
                        "flex flex-col gap-3 rounded-lg border p-4",
                        adverse.serious.length > 0
                          ? "border-clinical-danger-border border-l-2 border-l-clinical-danger bg-clinical-danger-bg"
                          : "border-border bg-muted/40",
                      )}
                    >
                      <h3
                        className={cn(
                          "text-xs font-medium",
                          adverse.serious.length > 0
                            ? "text-clinical-danger-foreground"
                            : "text-text-secondary",
                        )}
                      >
                        Efek samping serius &amp; peringatan
                      </h3>
                      {adverse.serious.length > 0 ? (
                        <ul className="flex flex-col gap-2 text-xs leading-relaxed text-foreground">
                          {adverse.serious.map((item, idx) => (
                            <li
                              key={`${item}-${idx}`}
                              className="flex items-start gap-2"
                            >
                              <span
                                aria-hidden="true"
                                className="mt-1.5 size-1.5 shrink-0 rounded-full bg-clinical-danger"
                              />
                              <span>
                                <ClinicalNumericText text={item} />
                              </span>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="text-xs text-muted-foreground">
                          Tidak ada peringatan reaksi serius khusus pada
                          ringkasan referensi
                        </p>
                      )}
                    </div>
                  </div>
                ) : null}
              </div>
            )}
          </MonographAccordionCard>

          {/* Full-Width Card 2: Pregnancy Safety (TGA Australia & US FDA) */}
          <PregnancySafetyCard
            idPrefix={current.id}
            pregnancyProfile={current.pregnancy_profile}
            tgaCitations={resolvedCitations.pregnancy_tga}
            fdaCitations={resolvedCitations.pregnancy_fda}
            routeGroup={effectiveRouteGroup}
            routeLabelId={effectiveRouteLabelId}
            isOpen={isSectionOpen("pregnancy")}
            onToggle={() => handleToggleSection("pregnancy")}
          />

          {/* Bottom 2 Paired Cards — Equal 50/50 Grid */}
          <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
            <LactationSafetyCard
              idPrefix={current.id}
              lactationProfile={current.lactation_profile}
              citations={resolvedCitations.lactation}
              isOpen={isSectionOpen("lactation")}
              onToggle={() => handleToggleSection("lactation")}
            />

            <MonographAccordionCard
              id={`sitasi-${current.id}`}
              title="Referensi & sitasi klinis"
              isOpen={isSectionOpen("citations")}
              onToggle={() => handleToggleSection("citations")}
              statusLabel={citationsStatusLabel}
              statusTone="neutral"
              footer={
                syncDateLabel ? (
                  <div className="flex items-center gap-2 border-t border-border bg-muted/25 px-5 py-3 text-xs text-muted-foreground md:px-6">
                    <Clock
                      className="size-4 shrink-0"
                      strokeWidth={1.5}
                      aria-hidden="true"
                    />
                    <span>
                      Diperbarui{" "}
                      <span className="font-mono tabular-nums text-foreground">
                        {syncDateLabel}
                      </span>
                    </span>
                  </div>
                ) : undefined
              }
            >
              {visibleSourceCitationCount > 0 ? (
                <SourceCitationList citations={current.source_citations} />
              ) : (
                <p className="text-xs text-muted-foreground">
                  Tautan referensi primer tampil setelah sinkronisasi monografi
                  selesai
                </p>
              )}
            </MonographAccordionCard>
          </div>
        </>
      ) : null}

      {/* Unsynced Citations */}
      {!hasSyncedProfile ? (
        <MonographAccordionCard
          id={`sitasi-${current.id}`}
          title="Referensi & sitasi klinis"
          isOpen={isSectionOpen("citations")}
          onToggle={() => handleToggleSection("citations")}
          statusLabel={citationsStatusLabel}
          statusTone="neutral"
        >
          {visibleSourceCitationCount > 0 ? (
            <SourceCitationList citations={current.source_citations} />
          ) : (
            <p className="text-xs text-muted-foreground">
              Tautan referensi primer tampil setelah sinkronisasi monografi
              selesai
            </p>
          )}
        </MonographAccordionCard>
      ) : null}
    </div>
  );
}
