"use client";

import * as React from "react";
import Link from "next/link";
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Baby,
  BookOpenCheck,
  CheckCircle2,
  ClipboardList,
  Clock,
  FlaskConical,
  HeartHandshake,
  Info,
  KeyRound,
  Loader2,
  Pill,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import {
  ClinicalNumericText,
  ClinicalSafetyStrip,
  FDA_UNAVAILABLE_LABEL,
  LACTATION_UNAVAILABLE_LABEL,
  SourceCitationBadge,
  SourceCitationList,
  TGA_UNAVAILABLE_LABEL,
  extractLactationLevel,
  extractPregnancyCategory,
  formatClinicalSyncDate,
  getFdaPregnancyBadgeDisplay,
  getLactationBadgeDisplay,
  getTgaRiskTone,
  parseAdverseEffectsProfile,
  parseFdaPregnancyDetails,
  parseLactationProfileDetails,
  parsePregnancyProfileDetails,
  type ClinicalRiskTone,
} from "@/components/clinical";
import { useAccount } from "@/components/providers/account-provider";
import { Button } from "@/components/ui/button";
import { MISSING_REFERENCE_FALLBACK } from "@/lib/ai/schemas";
import type { DailyFeatureQuotaSnapshot } from "@/lib/auth/features";
import { buildAiRequestHeaders } from "@/lib/client/byok-storage";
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
  "Memverifikasi identitas zat aktif pada referensi RxNorm...",
  "Memeriksa referensi openFDA & LactMed...",
  "Menyusun ringkasan dosis dan keamanan klinis...",
] as const;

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
        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-clinical-info-border bg-clinical-info-bg px-4 py-3 text-sm text-foreground"
      >
        <div className="flex items-center gap-2.5">
          <Loader2
            className="size-4 shrink-0 animate-spin text-brand-primary motion-reduce:animate-none"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span className="font-medium text-foreground">{statusText}</span>
        </div>
        <span className="rounded-md border border-clinical-info-border bg-card px-2 py-0.5 font-mono text-xs font-medium tabular-nums text-clinical-info-foreground">
          Tahap {safeIndex + 1}/{LAZY_CACHE_STAGES.length}
        </span>
      </div>

      {/* Skeleton kartu monografi 2 kolom sesuai bentuk kartu asli (tanpa animate-pulse) */}
      <div className="grid grid-cols-1 gap-3 md:gap-4 lg:grid-cols-2" aria-hidden="true">
        {[
          "Indikasi Klinis",
          "Dosis Dewasa",
          "Dosis Anak (Pediatrik)",
          "Penyesuaian Ginjal & Hati",
        ].map((title) => (
          <div
            key={title}
            className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4 md:p-5"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                {title}
              </span>
              <div className="h-3.5 w-16 rounded bg-muted" />
            </div>
            <div className="flex flex-col gap-2">
              <div className="h-4 w-11/12 rounded bg-muted" />
              <div className="h-4 w-4/5 rounded bg-muted" />
              <div className="h-4 w-2/3 rounded bg-muted" />
            </div>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-3 md:gap-4 lg:grid-cols-2" aria-hidden="true">
        {["Efek Samping Umum & Serius", "Keamanan Menyusui"].map(
          (title) => (
            <div
              key={title}
              className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4 md:p-5"
            >
              <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                {title}
              </span>
              <div className="flex flex-wrap gap-2">
                <div className="h-6 w-24 rounded-full bg-muted" />
                <div className="h-6 w-28 rounded-full bg-muted" />
                <div className="h-6 w-20 rounded-full bg-muted" />
              </div>
              <div className="h-4 w-5/6 rounded bg-muted" />
            </div>
          ),
        )}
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

function PregnancySafetyCard({
  idPrefix,
  pregnancyProfile,
  sourceCitations = [],
  routeGroup = "unspecified",
  routeLabelId,
}: {
  idPrefix: string;
  pregnancyProfile: Record<string, unknown> | null;
  sourceCitations?: SourceCitation[];
  routeGroup?: RouteGroup;
  routeLabelId?: string;
}) {
  const details = parsePregnancyProfileDetails(pregnancyProfile);
  const tgaTone = getTgaRiskTone(details.category);
  const fdaDisplay = getFdaPregnancyBadgeDisplay(details.fda);
  const cardAccentTone = pickStricterTone(tgaTone, fdaDisplay.tone);
  const headingId = `kehamilan-${idPrefix}`;
  const showTgaRouteContextNote =
    Boolean(details.category) && isLocalOrMinimalSystemicRoute(routeGroup);
  const resolvedRouteLabelId =
    routeLabelId?.trim() || getRouteLabelId(routeGroup);

  const tgaCitation = sourceCitations.find((c) =>
    c.source.toLowerCase().includes("tga"),
  );
  const openFdaCitation = sourceCitations.find((c) =>
    c.source.toLowerCase().includes("openfda"),
  );
  const resolvedFdaUrl = details.fda.sourceUrl ?? openFdaCitation?.url ?? null;
  const fdaSummaryText = details.fda.riskSummaryId ?? details.openFdaSummary;

  const HeaderIcon =
    cardAccentTone === "danger"
      ? ShieldAlert
      : cardAccentTone === "warning"
        ? AlertTriangle
        : cardAccentTone === "safe"
          ? ShieldCheck
          : Info;

  return (
    <section
      aria-labelledby={headingId}
      className={cn(
        "flex flex-col overflow-hidden rounded-xl border border-border bg-card",
        cardAccentTone === "danger" && "border-l-4 border-l-clinical-danger",
        cardAccentTone === "warning" && "border-l-4 border-l-clinical-warning",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/25 px-4 py-3 md:px-5">
        <h2
          id={headingId}
          className="inline-flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-muted-foreground"
        >
          <HeaderIcon
            className="size-4 shrink-0 text-brand-primary"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span>Keamanan Kehamilan (TGA Australia &amp; US FDA)</span>
        </h2>
      </div>

      {/* 2 Sub-Bagian Sejajar di Desktop: TGA Australia | US FDA */}
      <div className="grid grid-cols-1 gap-3.5 p-4 md:p-5 lg:grid-cols-2">
        {/* Sub-bagian 1: TGA Australia */}
        <div
          className={cn(
            "flex flex-col justify-between gap-3 rounded-lg border border-border bg-muted/30 p-3.5 md:p-4",
            tgaTone === "danger" && "border-l-4 border-l-clinical-danger",
            tgaTone === "warning" && "border-l-4 border-l-clinical-warning",
          )}
        >
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-foreground">
                TGA Australia
              </h3>
              <span
                data-tga-status={details.category ? "available" : "unavailable"}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs leading-none font-semibold",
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
                <p className="max-w-[68ch] text-sm leading-relaxed text-muted-foreground">
                  Tercatat pada basis data resmi TGA Australia sebagai Kategori{" "}
                  <span className="font-mono font-semibold tabular-nums text-foreground">
                    {details.category}
                  </span>{" "}
                  tanpa pernyataan peringatan tambahan khusus.
                </p>
              )
            ) : (
              <p className="max-w-[68ch] text-sm leading-relaxed text-muted-foreground">
                {TGA_UNAVAILABLE_LABEL} pada basis data resmi kategori kehamilan
                TGA Australia untuk zat aktif ini.
              </p>
            )}

            {showTgaRouteContextNote ? (
              <p className="rounded-md border border-clinical-info-border bg-clinical-info-bg px-3 py-2 text-xs leading-relaxed text-clinical-info-foreground">
                <span className="font-semibold">
                  Catatan konteks rute ({resolvedRouteLabelId}):
                </span>{" "}
                Kategori kehamilan TGA umumnya ditetapkan berdasarkan paparan
                zat aktif secara umum/sistemik. Evaluasi absorpsi sistemik
                sediaan {resolvedRouteLabelId.toLowerCase()} pada ringkasan US
                FDA di samping.
              </p>
            ) : null}

            {details.entries.length > 1 ? (
              <div className="flex flex-col gap-2 border-t border-border pt-2.5">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Rincian Kategori Berdasarkan Rute / Sediaan
                </p>
                <ul className="flex flex-col gap-1.5">
                  {details.entries.map((entry, idx) => {
                    const entryTone = getTgaRiskTone(entry.category);
                    return (
                      <li
                        key={`${entry.tgaName}-${entry.category}-${idx}`}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-card px-2.5 py-1.5 text-xs"
                      >
                        <span className="font-medium text-foreground">
                          {entry.tgaName}
                        </span>
                        <span
                          className={cn(
                            "rounded-full border px-2 py-0.5 font-mono text-xs font-semibold tabular-nums",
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

          {tgaCitation ? (
            <div className="flex items-center pt-1">
              <SourceCitationBadge
                source={tgaCitation.source}
                url={tgaCitation.url}
                note={tgaCitation.note}
              />
            </div>
          ) : null}
        </div>

        {/* Sub-bagian 2: US FDA */}
        <div
          className={cn(
            "flex flex-col justify-between gap-3 rounded-lg border border-border bg-muted/30 p-3.5 md:p-4",
            fdaDisplay.tone === "danger" && "border-l-4 border-l-clinical-danger",
            fdaDisplay.tone === "warning" &&
              "border-l-4 border-l-clinical-warning",
          )}
        >
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-foreground">
                US FDA
              </h3>
              <span
                data-fda-status={fdaDisplay.status}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs leading-none font-semibold",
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
              <p className="rounded-md border border-clinical-info-border bg-clinical-info-bg px-3 py-2 text-xs leading-relaxed text-clinical-info-foreground">
                Sejak <span className="font-mono font-semibold tabular-nums">2015</span>,
                US FDA mengganti kategori huruf (A/B/C/D/X) dengan ringkasan
                risiko klinis berformat{" "}
                <span className="font-mono font-semibold">PLLR</span>{" "}
                (Pregnancy and Lactation Labeling Rule).
              </p>
            ) : null}

            {fdaDisplay.status === "unavailable" ? (
              <p className="max-w-[68ch] text-sm leading-relaxed text-muted-foreground">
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
              <p className="max-w-[68ch] text-sm leading-relaxed text-muted-foreground">
                Tercatat pada label resmi US FDA sebagai Kategori{" "}
                <span className="font-mono font-semibold tabular-nums text-foreground">
                  {fdaDisplay.valueText}
                </span>
                .
              </p>
            )}
          </div>

          {resolvedFdaUrl || openFdaCitation ? (
            <div className="flex items-center pt-1">
              <SourceCitationBadge
                source={openFdaCitation?.source ?? "openFDA"}
                url={resolvedFdaUrl}
                note={openFdaCitation?.note ?? "US FDA Drug Label"}
              />
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}

function LactationSafetyCard({
  idPrefix,
  lactationProfile,
  sourceCitations = [],
}: {
  idPrefix: string;
  lactationProfile: Record<string, unknown> | null;
  sourceCitations?: SourceCitation[];
}) {
  const details = parseLactationProfileDetails(lactationProfile);
  const badge = getLactationBadgeDisplay(details.safetyLevel ?? details.status);
  const tone = badge.tone;
  const headingId = `menyusui-${idPrefix}`;

  const lactMedCitation = sourceCitations.find((c) =>
    c.source.toLowerCase().includes("lactmed"),
  );
  const openFdaCitation = sourceCitations.find((c) =>
    c.source.toLowerCase().includes("openfda"),
  );

  const resolvedLactMedUrl = details.lactMedUrl ?? lactMedCitation?.url ?? null;
  const resolvedOpenFdaUrl = details.openFdaUrl ?? openFdaCitation?.url ?? null;

  const showOpenFdaBadge = details.sourceType === "openfda";
  const showLactMedBadge =
    details.sourceType === "lactmed" ||
    Boolean(details.accessionId || details.lactMedUrl || lactMedCitation);

  const StatusIcon =
    tone === "safe"
      ? CheckCircle2
      : tone === "danger"
        ? ShieldAlert
        : tone === "warning"
          ? AlertTriangle
          : Info;

  const bodyText =
    details.summary && !isMissingReferenceText(details.summary)
      ? details.summary
      : details.rawText && !isMissingReferenceText(details.rawText)
        ? details.rawText
        : null;

  return (
    <section
      aria-labelledby={headingId}
      className={cn(
        "flex flex-col justify-between overflow-hidden rounded-xl border border-border bg-card",
        tone === "danger" && "border-l-4 border-l-clinical-danger",
        tone === "warning" && "border-l-4 border-l-clinical-warning",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/25 px-4 py-3 md:px-5">
        <h2
          id={headingId}
          className="inline-flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-muted-foreground"
        >
          <HeartHandshake
            className="size-4 shrink-0 text-brand-primary"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span>Keamanan Menyusui</span>
        </h2>

        <span
          data-lactation-status={details.status}
          className={cn(
            "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs leading-none font-semibold",
            TONE_BADGE_CLASS[tone],
          )}
        >
          <StatusIcon
            className="size-3.5 shrink-0"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span>Menyusui:</span>
          <span>
            {details.status === "unavailable"
              ? LACTATION_UNAVAILABLE_LABEL
              : badge.valueText}
          </span>
        </span>
      </div>

      <div className="flex flex-1 flex-col gap-3.5 p-4 md:p-5">
        {details.sourceType === "openfda" ? (
          <p className="rounded-md border border-clinical-info-border bg-clinical-info-bg px-3 py-2 text-xs leading-relaxed text-clinical-info-foreground">
            Ringkasan menyusui ini bersumber dari label resmi US FDA (openFDA)
            karena teks klinis NCBI LactMed tidak tersedia untuk zat aktif ini.
          </p>
        ) : null}

        {details.status === "unavailable" || !bodyText ? (
          <p className="max-w-[68ch] text-sm leading-relaxed text-muted-foreground">
            {LACTATION_UNAVAILABLE_LABEL} pada referensi NCBI LactMed maupun
            label resmi openFDA untuk zat aktif ini.
          </p>
        ) : (
          <p className="max-w-[68ch] whitespace-pre-line text-sm leading-relaxed text-foreground md:text-[15px]">
            <ClinicalNumericText text={bodyText} />
          </p>
        )}

        {details.infantMonitoring ? (
          <div className="rounded-lg border border-clinical-warning-border bg-clinical-warning-bg p-3">
            <p className="mb-1 text-xs font-semibold uppercase tracking-wider text-clinical-warning-foreground">
              Pemantauan pada Bayi Menyusu
            </p>
            <p className="max-w-[68ch] text-sm leading-relaxed text-foreground">
              <ClinicalNumericText text={details.infantMonitoring} />
            </p>
          </div>
        ) : null}
      </div>

      {showOpenFdaBadge || showLactMedBadge ? (
        <div className="flex flex-wrap items-center gap-2 border-t border-border bg-muted/20 px-4 py-3 md:px-5">
          {showLactMedBadge ? (
            <SourceCitationBadge
              source="NCBI LactMed"
              url={resolvedLactMedUrl}
              note={details.accessionId ?? lactMedCitation?.note ?? null}
            />
          ) : null}
          {showOpenFdaBadge ? (
            <SourceCitationBadge
              source={openFdaCitation?.source ?? "openFDA"}
              url={resolvedOpenFdaUrl}
              note={openFdaCitation?.note ?? "US FDA Drug Label"}
            />
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function ClinicalTextCard({
  id,
  title,
  icon: Icon,
  text,
  accentTone,
}: {
  id: string;
  title: string;
  icon: React.ComponentType<{
    className?: string;
    strokeWidth?: number;
    "aria-hidden"?: boolean;
  }>;
  text: string | null | undefined;
  accentTone?: "warning";
}) {
  const missing = isMissingReferenceText(text);

  return (
    <section
      aria-labelledby={id}
      className={cn(
        "flex flex-col overflow-hidden rounded-xl border border-border bg-card",
        accentTone === "warning" &&
          !missing &&
          "border-l-4 border-l-clinical-warning",
      )}
    >
      <div className="border-b border-border bg-muted/25 px-4 py-3 md:px-5">
        <h2
          id={id}
          className="inline-flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-muted-foreground"
        >
          <Icon
            className="size-4 shrink-0 text-brand-primary"
            strokeWidth={1.75}
            aria-hidden={true}
          />
          <span>{title}</span>
        </h2>
      </div>

      <div className="p-4 md:p-5">
        {missing ? (
          <p className="max-w-[68ch] text-sm leading-relaxed text-muted-foreground">
            {MISSING_REFERENCE_FALLBACK}
          </p>
        ) : (
          <p className="max-w-[68ch] whitespace-pre-line text-sm leading-relaxed text-foreground md:text-[15px]">
            <ClinicalNumericText text={text!} />
          </p>
        )}
      </div>
    </section>
  );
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
  const attemptKey = `${current.id}:${effectiveRouteGroup}:${retryCounter}`;
  const hasSyncedProfile = current.clinical_synced_at !== null;
  const activeError =
    errorState && errorState.key === attemptKey ? errorState : null;
  const syncError = activeError?.message ?? null;
  const stageIndex =
    stageState.key === attemptKey ? stageState.index : 0;
  const isSyncing = !hasSyncedProfile && syncError === null;

  const onSyncedRef = React.useRef(onIngredientSynced);
  React.useEffect(() => {
    onSyncedRef.current = onIngredientSynced;
  }, [onIngredientSynced]);

  // Pemicu Lazy Caching otomatis ketika clinical_synced_at masih null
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
          } else if (payload.source === "discovered") {
            void refreshAccount();
          }
          setSyncedById((prev) => ({
            ...prev,
            [current.id]: payload.ingredient,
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
    current.id,
    current.inn_name,
    effectiveRouteGroup,
    refreshAccount,
    updateFeatureQuota,
  ]);

  const tgaCategory = extractPregnancyCategory(current.pregnancy_profile);
  const fdaPregnancy = parseFdaPregnancyDetails(current.pregnancy_profile);
  const lactationLevel = extractLactationLevel(current.lactation_profile);
  const adverse = parseAdverseEffectsProfile(current.adverse_effects);
  const syncDateLabel = formatClinicalSyncDate(current.clinical_synced_at);
  const hasAdverseData =
    adverse.common.length > 0 ||
    adverse.serious.length > 0 ||
    !isMissingReferenceText(adverse.summary);

  return (
    <div className="flex w-full flex-col gap-4">
      {/* Header zat aktif per-tab (untuk obat kombinasi) */}
      {showSafetyStrip ? (
        <div className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4 md:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <FlaskConical
                  className="size-4 shrink-0 text-brand-primary"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <h2 className="text-lg font-semibold tracking-tight text-foreground">
                  {current.inn_name}
                </h2>
                {isSpecificRouteGroup(effectiveRouteGroup) ? (
                  <span className="inline-flex items-center rounded-md border border-brand-primary/30 bg-brand-primary/10 px-2 py-0.5 text-[11px] font-semibold text-brand-primary">
                    {effectiveRouteLabelId}
                  </span>
                ) : null}
                {strengthText ? (
                  <span className="rounded-md border border-border bg-muted px-2 py-0.5 font-mono text-xs font-semibold tabular-nums text-foreground">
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
                className="inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-lg border border-border bg-background px-3 text-xs font-semibold text-brand-primary transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                <span>Buka Monografi Generik</span>
                <ArrowRight
                  className="size-3.5"
                  strokeWidth={1.75}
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

      {/* Peringatan Numeric Guardrail (Perlu Verifikasi) */}
      {hasSyncedProfile && current.needs_review ? (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-clinical-warning-border border-l-4 border-l-clinical-warning bg-clinical-warning-bg px-4 py-3 text-sm text-foreground"
        >
          <AlertTriangle
            className="mt-0.5 size-4 shrink-0 text-clinical-warning-foreground"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <div className="flex flex-col gap-0.5">
            <p className="font-semibold text-clinical-warning-foreground">
              Perlu Verifikasi Angka Dosis oleh Apoteker
            </p>
            <p className="max-w-[68ch] text-xs leading-relaxed text-foreground">
              Sebagian angka dosis pada ringkasan ini ditandai untuk diperiksa
              kembali terhadap dokumen referensi primer (openFDA / LactMed) pada
              bagian sitasi di bawah.
            </p>
          </div>
        </div>
      ) : null}

      {/* Bagian Suplemen (mis. Sediaan & Kekuatan Lazim pada halaman Generik) */}
      {supplementarySection}

      {/* State 1: Sedang mengambil profil klinis via Lazy Caching */}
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
              sourceCitations={current.source_citations}
              routeGroup={effectiveRouteGroup}
              routeLabelId={effectiveRouteLabelId}
            />
          ) : null}
        </>
      ) : null}

      {/* State 2: Gagal / butuh BYOK / kuota harian habis -> tampilkan panduan + data TGA/FDA yang sudah ada */}
      {!hasSyncedProfile && !isSyncing ? (
        <div className="flex flex-col gap-4">
          <div
            role="alert"
            className="flex flex-col gap-3 rounded-xl border border-clinical-warning-border border-l-4 border-l-clinical-warning bg-clinical-warning-bg p-4 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="flex items-start gap-2.5">
              {activeError?.kind === "byok_required" ? (
                <KeyRound
                  className="mt-0.5 size-4 shrink-0 text-clinical-warning-foreground"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              ) : activeError?.kind === "quota_exceeded" ? (
                <Clock
                  className="mt-0.5 size-4 shrink-0 text-clinical-warning-foreground"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              ) : (
                <AlertTriangle
                  className="mt-0.5 size-4 shrink-0 text-clinical-warning-foreground"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              )}
              <div className="flex flex-col gap-1">
                <p className="text-sm font-semibold text-clinical-warning-foreground">
                  {activeError?.kind === "byok_required"
                    ? "Kunci API Gemini (BYOK) Diperlukan"
                    : activeError?.kind === "quota_exceeded"
                      ? `Kuota Harian Fitur Tercapai (${activeError.limit ?? 3}/${activeError.limit ?? 3})`
                      : "Profil klinis lengkap belum termuat"}
                </p>
                {activeError?.kind === "quota_exceeded" ? (
                  <p className="max-w-[68ch] text-xs leading-relaxed text-foreground">
                    Kuota{" "}
                    <span className="font-mono font-semibold tabular-nums">
                      {activeError.limit ?? 3}/{activeError.limit ?? 3}
                    </span>{" "}
                    untuk fitur Info Obat hari ini telah terpakai dan akan
                    direset otomatis pukul{" "}
                    <span className="font-mono font-semibold tabular-nums">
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
                  className="h-10 gap-2 px-4"
                >
                  <KeyRound
                    className="size-4"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <span>Atur API Key (BYOK)</span>
                </Button>
              ) : null}

              {activeError?.kind !== "quota_exceeded" ? (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setRetryCounter((n) => n + 1)}
                  className="h-10 gap-2 px-3.5"
                >
                  <RefreshCw
                    className="size-4"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <span>Muat Ulang Referensi</span>
                </Button>
              ) : null}
            </div>
          </div>

          <PregnancySafetyCard
            idPrefix={current.id}
            pregnancyProfile={current.pregnancy_profile}
            sourceCitations={current.source_citations}
            routeGroup={effectiveRouteGroup}
            routeLabelId={effectiveRouteLabelId}
          />
        </div>
      ) : null}

      {/* State 3: Profil klinis lengkap sudah tersedia */}
      {hasSyncedProfile ? (
        <>
          {/* Indikasi & Dosis (2 Kolom Desktop, 1 Kolom Mobile) */}
          <div className="grid grid-cols-1 gap-3 md:gap-4 lg:grid-cols-2">
            <ClinicalTextCard
              id={`indikasi-${current.id}`}
              title="Indikasi Klinis"
              icon={ClipboardList}
              text={current.indications}
            />
            <ClinicalTextCard
              id={`dosis-dewasa-${current.id}`}
              title="Dosis Dewasa"
              icon={Pill}
              text={current.adult_dosing}
            />
            <ClinicalTextCard
              id={`dosis-anak-${current.id}`}
              title="Dosis Anak (Pediatrik)"
              icon={Baby}
              text={current.pediatric_dosing}
            />
            <ClinicalTextCard
              id={`penyesuaian-ginjal-hati-${current.id}`}
              title="Penyesuaian Ginjal & Hati"
              icon={Activity}
              text={current.renal_hepatic_adjustment}
              accentTone="warning"
            />
          </div>

          {/* Efek Samping Umum & Serius */}
          <section
            aria-labelledby={`efek-samping-${current.id}`}
            className="flex flex-col overflow-hidden rounded-xl border border-border bg-card"
          >
            <div className="border-b border-border bg-muted/25 px-4 py-3 md:px-5">
              <h2
                id={`efek-samping-${current.id}`}
                className="inline-flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-muted-foreground"
              >
                <AlertCircle
                  className="size-4 shrink-0 text-brand-primary"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <span>Efek Samping Umum &amp; Serius</span>
              </h2>
            </div>

            <div className="p-4 md:p-5">
              {!hasAdverseData ? (
                <p className="max-w-[68ch] text-sm leading-relaxed text-muted-foreground">
                  {MISSING_REFERENCE_FALLBACK}
                </p>
              ) : (
                <div className="flex flex-col gap-3.5">
                  {adverse.summary && !isMissingReferenceText(adverse.summary) ? (
                    <p className="max-w-[68ch] text-sm leading-relaxed text-foreground md:text-[15px]">
                      <ClinicalNumericText text={adverse.summary} />
                    </p>
                  ) : null}

                  {adverse.common.length > 0 || adverse.serious.length > 0 ? (
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                      <div className="flex flex-col gap-2 rounded-lg border border-border bg-muted/40 p-3.5">
                        <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                          Efek Samping Umum
                        </h3>
                        {adverse.common.length > 0 ? (
                          <ul className="flex flex-wrap gap-1.5">
                            {adverse.common.map((item, idx) => (
                              <li
                                key={`${item}-${idx}`}
                                className="rounded-md border border-border bg-card px-2.5 py-1 text-xs font-medium text-foreground"
                              >
                                {item}
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="text-xs text-muted-foreground">
                            Tidak dirinci secara terpisah pada referensi.
                          </p>
                        )}
                      </div>

                      <div
                        className={cn(
                          "flex flex-col gap-2 rounded-lg border p-3.5",
                          adverse.serious.length > 0
                            ? "border-clinical-danger-border border-l-4 border-l-clinical-danger bg-clinical-danger-bg"
                            : "border-border bg-muted/40",
                        )}
                      >
                        <h3
                          className={cn(
                            "inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider",
                            adverse.serious.length > 0
                              ? "text-clinical-danger-foreground"
                              : "text-muted-foreground",
                          )}
                        >
                          <ShieldAlert
                            className="size-3.5 shrink-0"
                            strokeWidth={1.75}
                            aria-hidden="true"
                          />
                          <span>Efek Samping Serius &amp; Peringatan</span>
                        </h3>
                        {adverse.serious.length > 0 ? (
                          <ul className="flex flex-col gap-1.5 text-xs leading-relaxed text-foreground">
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
                            Tidak ada peringatan reaksi serius khusus yang
                            tercatat pada ringkasan referensi.
                          </p>
                        )}
                      </div>
                    </div>
                  ) : null}
                </div>
              )}
            </div>
          </section>

          {/* Keamanan Kehamilan (TGA Australia & US FDA — Full-Width 2 Sub-Bagian) */}
          <PregnancySafetyCard
            idPrefix={current.id}
            pregnancyProfile={current.pregnancy_profile}
            sourceCitations={current.source_citations}
            routeGroup={effectiveRouteGroup}
            routeLabelId={effectiveRouteLabelId}
          />

          {/* Menyusui (LactMed / openFDA Fallback) & Referensi Sitasi (2 Kolom Desktop) */}
          <div className="grid grid-cols-1 gap-3 md:gap-4 lg:grid-cols-2">
            <LactationSafetyCard
              idPrefix={current.id}
              lactationProfile={current.lactation_profile}
              sourceCitations={current.source_citations}
            />

            <section
              aria-labelledby={`sitasi-${current.id}`}
              className="flex flex-col justify-between overflow-hidden rounded-xl border border-border bg-card"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/25 px-4 py-3 md:px-5">
                <h2
                  id={`sitasi-${current.id}`}
                  className="inline-flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-muted-foreground"
                >
                  <BookOpenCheck
                    className="size-4 shrink-0 text-brand-primary"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <span>Referensi &amp; Sitasi Klinis</span>
                </h2>
              </div>

              <div className="flex-1 p-4 md:p-5">
                {current.source_citations.length > 0 ? (
                  <SourceCitationList citations={current.source_citations} />
                ) : (
                  <p className="text-xs text-muted-foreground">
                    Tautan referensi primer akan ditampilkan setelah sinkronisasi
                    monografi selesai.
                  </p>
                )}
              </div>

              {syncDateLabel ? (
                <div className="flex items-center gap-1.5 border-t border-border bg-muted/20 px-4 py-3 text-xs text-muted-foreground md:px-5">
                  <Clock
                    className="size-3.5 shrink-0"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <span>
                    Pembaruan referensi:{" "}
                    <span className="font-mono font-medium tabular-nums text-foreground">
                      {syncDateLabel}
                    </span>
                  </span>
                </div>
              ) : null}
            </section>
          </div>
        </>
      ) : null}

      {/* Referensi & Sitasi Klinis saat profil belum tersinkronisasi */}
      {!hasSyncedProfile ? (
        <section
          aria-labelledby={`sitasi-${current.id}`}
          className="flex flex-col overflow-hidden rounded-xl border border-border bg-card"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/25 px-4 py-3 md:px-5">
            <h2
              id={`sitasi-${current.id}`}
              className="inline-flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-muted-foreground"
            >
              <BookOpenCheck
                className="size-4 shrink-0 text-brand-primary"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span>Referensi &amp; Sitasi Klinis</span>
            </h2>
          </div>

          <div className="p-4 md:p-5">
            {current.source_citations.length > 0 ? (
              <SourceCitationList citations={current.source_citations} />
            ) : (
              <p className="text-xs text-muted-foreground">
                Tautan referensi primer akan ditampilkan setelah sinkronisasi
                monografi selesai.
              </p>
            )}
          </div>
        </section>
      ) : null}
    </div>
  );
}
