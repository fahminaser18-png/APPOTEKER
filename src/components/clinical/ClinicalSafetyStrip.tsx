import { AlertTriangle, ShieldAlert } from "lucide-react";
import {
  TGA_UNAVAILABLE_LABEL,
  formatStrength,
  getFdaPregnancyBadgeDisplay,
  getLactationBadgeDisplay,
  getTgaRiskTone,
  normalizeOfficialTgaCategory,
  type ClinicalRiskTone,
  type FdaPregnancySummary,
} from "@/components/clinical/clinical-helpers";
import { cn } from "@/lib/utils";

export interface ClinicalSafetyStripProps {
  tgaCategory?: string | null;
  fdaPregnancy?: FdaPregnancySummary | null;
  lactationLevel?: string | null;
  dosageForm?: string | null;
  strengthValue?: number | null;
  strengthUnit?: string | null;
  strengthText?: string | null;
  verifiedSources?: string[];
  verifiedLabel?: string | null;
  needsReview?: boolean;
  compact?: boolean;
  className?: string;
}

const TONE_CLASS_MAP: Record<ClinicalRiskTone, string> = {
  safe: "border-clinical-safe-border bg-clinical-safe-bg text-clinical-safe-foreground",
  warning:
    "border-clinical-warning-border bg-clinical-warning-bg text-clinical-warning-foreground",
  danger:
    "border-clinical-danger-border bg-clinical-danger-bg text-clinical-danger-foreground",
  info: "border-clinical-info-border bg-clinical-info-bg text-clinical-info-foreground",
  neutral: "border-border bg-muted text-muted-foreground",
};

const DOT_CLASS_MAP: Record<ClinicalRiskTone, string> = {
  safe: "bg-clinical-safe",
  warning: "bg-clinical-warning",
  danger: "bg-clinical-danger",
  info: "bg-clinical-info",
  neutral: "bg-muted-foreground/50",
};

function SafetyMarker({ tone }: { tone: ClinicalRiskTone }) {
  if (tone === "danger") {
    return (
      <ShieldAlert className="size-3.5 shrink-0" strokeWidth={1.5} aria-hidden="true" />
    );
  }
  if (tone === "warning") {
    return (
      <AlertTriangle className="size-3.5 shrink-0" strokeWidth={1.5} aria-hidden="true" />
    );
  }
  return (
    <span
      aria-hidden="true"
      className={cn("size-1.5 shrink-0 rounded-full", DOT_CLASS_MAP[tone])}
    />
  );
}

/**
 * Moment 1 — Pharmacopoeial Drug Safety Ledger.
 * Calibrated structured cells (rounded-md, hairline borders, quiet dots for calm/safe states,
 * icons strictly reserved for warning/danger signals so critical risks stand out immediately).
 */
export function ClinicalSafetyStrip({
  tgaCategory,
  fdaPregnancy,
  lactationLevel,
  dosageForm,
  strengthValue,
  strengthUnit,
  strengthText,
  verifiedSources,
  verifiedLabel,
  needsReview = false,
  compact = false,
  className,
}: ClinicalSafetyStripProps) {
  const normalizedTga = normalizeOfficialTgaCategory(tgaCategory);
  const tgaTone = getTgaRiskTone(normalizedTga);
  const fdaDisplay = getFdaPregnancyBadgeDisplay(fdaPregnancy);

  const lactationDisplay = getLactationBadgeDisplay(lactationLevel);
  const lactationTone = lactationDisplay.tone;

  const resolvedStrength =
    strengthText?.trim() || formatStrength(strengthValue, strengthUnit);
  const cleanDosageForm = dosageForm?.trim() || null;
  const hasFormOrStrength = Boolean(cleanDosageForm || resolvedStrength);

  const cleanSources = (verifiedSources ?? [])
    .map((s) => s.trim())
    .filter((s) => {
      if (!s) return false;
      const lower = s.toLowerCase();
      return !lower.includes("rxnav") && !lower.includes("rxnorm");
    });

  const resolvedVerifiedText =
    verifiedLabel?.trim() ||
    (cleanSources.length > 0
      ? `Terverifikasi: ${cleanSources.slice(0, 3).join(" · ")}`
      : null);

  const showTga = true;
  const showFda =
    !compact ||
    Boolean(
      fdaPregnancy &&
        (fdaDisplay.status !== "unavailable" || fdaPregnancy.isSynced),
    );
  const showLactation = !compact || lactationDisplay.status !== "unavailable";
  const showVerified =
    needsReview || Boolean(resolvedVerifiedText) || !compact;

  const cellBase =
    "inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs leading-none font-normal";

  return (
    <div
      role="list"
      aria-label="Ringkasan keamanan klinis obat"
      className={cn("flex flex-wrap items-center gap-2", className)}
    >
      {/* 1. TGA Hamil */}
      {showTga ? (
        <span
          role="listitem"
          data-tga-status={normalizedTga ? "available" : "unavailable"}
          className={cn(cellBase, TONE_CLASS_MAP[tgaTone])}
        >
          <SafetyMarker tone={tgaTone} />
          <span className="opacity-85">TGA Hamil:</span>
          {normalizedTga ? (
            <span className="font-mono font-medium tabular-nums">
              {normalizedTga}
            </span>
          ) : (
            <span>{TGA_UNAVAILABLE_LABEL}</span>
          )}
        </span>
      ) : null}

      {/* 2. US FDA Hamil */}
      {showFda ? (
        <span
          role="listitem"
          data-fda-status={fdaDisplay.status}
          className={cn(cellBase, TONE_CLASS_MAP[fdaDisplay.tone])}
        >
          <SafetyMarker tone={fdaDisplay.tone} />
          <span className="opacity-85">FDA Hamil:</span>
          {fdaDisplay.isMonoCode ? (
            <span className="font-mono font-semibold tabular-nums">
              {fdaDisplay.valueText}
            </span>
          ) : (
            <span>{fdaDisplay.valueText}</span>
          )}
        </span>
      ) : null}

      {/* 3. Menyusui */}
      {showLactation ? (
        <span
          role="listitem"
          data-lactation-status={lactationDisplay.status}
          className={cn(cellBase, TONE_CLASS_MAP[lactationTone])}
        >
          <SafetyMarker tone={lactationTone} />
          <span className="opacity-85">Menyusui:</span>
          {lactationDisplay.status === "unavailable" ? (
            <span>{lactationDisplay.valueText}</span>
          ) : (
            <span className="font-medium">{lactationDisplay.valueText}</span>
          )}
        </span>
      ) : null}

      {/* 4. Sediaan & Kekuatan */}
      {hasFormOrStrength ? (
        <span
          role="listitem"
          className={cn(
            cellBase,
            "border-border bg-card text-text-secondary",
          )}
        >
          {cleanDosageForm ? <span>{cleanDosageForm}</span> : null}
          {cleanDosageForm && resolvedStrength ? (
            <span aria-hidden="true" className="text-muted-foreground">
              ·
            </span>
          ) : null}
          {resolvedStrength ? (
            <span className="font-mono font-medium tabular-nums text-foreground">
              {resolvedStrength}
            </span>
          ) : null}
        </span>
      ) : null}

      {/* 5. Sumber Terverifikasi / Perlu Verifikasi */}
      {showVerified ? (
        needsReview ? (
          <span
            role="listitem"
            className={cn(cellBase, TONE_CLASS_MAP.warning)}
          >
            <AlertTriangle
              className="size-3.5 shrink-0"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <span className="font-medium">Perlu verifikasi</span>
          </span>
        ) : resolvedVerifiedText ? (
          <span
            role="listitem"
            className={cn(
              cellBase,
              "border-border bg-transparent text-muted-foreground",
            )}
          >
            <span>{resolvedVerifiedText}</span>
          </span>
        ) : (
          <span
            role="listitem"
            className={cn(
              cellBase,
              "border-border bg-transparent text-muted-foreground",
            )}
          >
            <span>Sumber terverifikasi</span>
          </span>
        )
      ) : null}
    </div>
  );
}
