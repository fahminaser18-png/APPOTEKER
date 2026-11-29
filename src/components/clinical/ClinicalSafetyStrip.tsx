import {
  AlertTriangle,
  BadgeCheck,
  CheckCircle2,
  Info,
  Pill,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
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
  /** Kategori kehamilan TGA (mis. "A", "B1", "B2", "B3", "C", "D", "X") */
  tgaCategory?: string | null;
  /** Profil kehamilan US FDA (legacy_letter A/B/C/D/X, pllr, atau unavailable) */
  fdaPregnancy?: FdaPregnancySummary | null;
  /** Ringkasan keamanan menyusui LactMed (mis. "Aman", "Waspada", "Hindari", "Data Terbatas") */
  lactationLevel?: string | null;
  /** Bentuk sediaan obat (mis. "Tablet", "Sirup", "Kapsul") */
  dosageForm?: string | null;
  /** Nilai angka kekuatan sediaan (mis. 500) */
  strengthValue?: number | null;
  /** Satuan kekuatan sediaan (mis. "mg", "mg/5 mL") */
  strengthUnit?: string | null;
  /** Teks kekuatan sediaan siap pakai (menggantikan strengthValue + strengthUnit bila diisi) */
  strengthText?: string | null;
  /** Daftar nama referensi terverifikasi (mis. ["openFDA", "LactMed", "TGA"]) */
  verifiedSources?: string[];
  /** Label kustom status sumber terverifikasi */
  verifiedLabel?: string | null;
  /** Menandai bila hasil ringkasan klinis perlu verifikasi ulang apoteker */
  needsReview?: boolean;
  /** Sembunyikan pill yang datanya kosong (berguna untuk ringkasan kartu pencarian) */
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

function RiskIcon({ tone }: { tone: ClinicalRiskTone }) {
  switch (tone) {
    case "safe":
      return (
        <ShieldCheck
          className="size-3.5 shrink-0"
          strokeWidth={1.75}
          aria-hidden="true"
        />
      );
    case "warning":
      return (
        <AlertTriangle
          className="size-3.5 shrink-0"
          strokeWidth={1.75}
          aria-hidden="true"
        />
      );
    case "danger":
      return (
        <ShieldAlert
          className="size-3.5 shrink-0"
          strokeWidth={1.75}
          aria-hidden="true"
        />
      );
    case "info":
      return (
        <BadgeCheck
          className="size-3.5 shrink-0"
          strokeWidth={1.75}
          aria-hidden="true"
        />
      );
    default:
      return (
        <Info
          className="size-3.5 shrink-0"
          strokeWidth={1.75}
          aria-hidden="true"
        />
      );
  }
}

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

  // Kategori TGA WAJIB selalu tampil (termasuk state netral "Data tidak tersedia" saat null)
  const showTga = true;
  // US FDA selalu tampil pada halaman detail (!compact), dan pada kartu pencarian bila sudah tersinkronisasi
  const showFda =
    !compact ||
    Boolean(
      fdaPregnancy &&
        (fdaDisplay.status !== "unavailable" || fdaPregnancy.isSynced),
    );
  // Menyusui selalu tampil pada halaman detail (!compact), dan pada kartu pencarian bila status tersedia
  const showLactation = !compact || lactationDisplay.status !== "unavailable";
  const showVerified =
    needsReview || Boolean(resolvedVerifiedText) || !compact;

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
          className={cn(
            "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs leading-none font-medium",
            TONE_CLASS_MAP[tgaTone],
          )}
        >
          <RiskIcon tone={tgaTone} />
          <span>TGA Hamil:</span>
          {normalizedTga ? (
            <span className="font-mono font-semibold tabular-nums">
              {normalizedTga}
            </span>
          ) : (
            <span>{TGA_UNAVAILABLE_LABEL}</span>
          )}
        </span>
      ) : null}

      {/* 2. US FDA Hamil (Legacy Letter A/B/C/D/X, PLLR, atau Data tidak tersedia) */}
      {showFda ? (
        <span
          role="listitem"
          data-fda-status={fdaDisplay.status}
          className={cn(
            "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs leading-none font-medium",
            TONE_CLASS_MAP[fdaDisplay.tone],
          )}
        >
          <RiskIcon tone={fdaDisplay.tone} />
          <span>FDA Hamil:</span>
          {fdaDisplay.isMonoCode ? (
            <span className="font-mono font-semibold tabular-nums">
              {fdaDisplay.valueText}
            </span>
          ) : (
            <span>{fdaDisplay.valueText}</span>
          )}
        </span>
      ) : null}

      {/* 3. Menyusui (NCBI LactMed / fallback openFDA) */}
      {showLactation ? (
        <span
          role="listitem"
          data-lactation-status={lactationDisplay.status}
          className={cn(
            "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs leading-none font-medium",
            TONE_CLASS_MAP[lactationTone],
          )}
        >
          {lactationTone === "safe" ? (
            <CheckCircle2
              className="size-3.5 shrink-0"
              strokeWidth={1.75}
              aria-hidden="true"
            />
          ) : lactationTone === "info" ? (
            <Info
              className="size-3.5 shrink-0"
              strokeWidth={1.75}
              aria-hidden="true"
            />
          ) : (
            <RiskIcon tone={lactationTone} />
          )}
          <span>Menyusui:</span>
          {lactationDisplay.status === "unavailable" ? (
            <span>{lactationDisplay.valueText}</span>
          ) : (
            <span className="font-semibold">{lactationDisplay.valueText}</span>
          )}
        </span>
      ) : null}

      {/* 3. Sediaan & Kekuatan */}
      {hasFormOrStrength ? (
        <span
          role="listitem"
          className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted px-2.5 py-1 text-xs leading-none font-medium text-foreground"
        >
          <Pill
            className="size-3.5 shrink-0 text-muted-foreground"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          {cleanDosageForm ? <span>{cleanDosageForm}</span> : null}
          {cleanDosageForm && resolvedStrength ? (
            <span aria-hidden="true" className="text-muted-foreground">
              ·
            </span>
          ) : null}
          {resolvedStrength ? (
            <span className="font-mono font-semibold tabular-nums">
              {resolvedStrength}
            </span>
          ) : null}
        </span>
      ) : null}

      {/* 4. Sumber Terverifikasi / Perlu Verifikasi */}
      {showVerified ? (
        needsReview ? (
          <span
            role="listitem"
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs leading-none font-medium",
              TONE_CLASS_MAP.warning,
            )}
          >
            <AlertTriangle
              className="size-3.5 shrink-0"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <span>Perlu Verifikasi</span>
          </span>
        ) : resolvedVerifiedText ? (
          <span
            role="listitem"
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs leading-none font-medium",
              TONE_CLASS_MAP.info,
            )}
          >
            <BadgeCheck
              className="size-3.5 shrink-0"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <span>{resolvedVerifiedText}</span>
          </span>
        ) : (
          <span
            role="listitem"
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs leading-none font-medium",
              TONE_CLASS_MAP.info,
            )}
          >
            <BadgeCheck
              className="size-3.5 shrink-0"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <span>Sumber Terverifikasi</span>
          </span>
        )
      ) : null}
    </div>
  );
}
