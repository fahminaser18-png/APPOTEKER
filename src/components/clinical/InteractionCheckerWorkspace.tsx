"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeftRight,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  Copy,
  Database,
  FlaskConical,
  KeyRound,
  Layers,
  Loader2,
  Pill,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import { DuplicationAlertCard } from "@/components/clinical/DuplicationAlertCard";
import {
  MAX_INTERACTION_DRUGS,
  MIN_INTERACTION_DRUGS,
  QUICK_INTERACTION_PRESETS,
  addInteractionBuilderItem,
  formatInteractionSummaryForClipboard,
  mapInteractionApiError,
  mergeRetriedPairIntoResult,
  removeInteractionBuilderItem,
  toInteractionCheckPayload,
  type InteractionApiErrorPayload,
  type InteractionBuilderItem,
  type MappedInteractionApiError,
  type QuickInteractionPreset,
} from "@/components/clinical/interaction-helpers";
import { InteractionCard } from "@/components/clinical/InteractionCard";
import { InteractionDrugPicker } from "@/components/clinical/InteractionDrugPicker";
import { useAccount } from "@/components/providers/account-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { QUOTA_RESET_AT_LABEL } from "@/lib/auth/features";
import { buildAiRequestHeaders } from "@/lib/client/byok-storage";
import {
  isRecognizedLocalDrugName,
  splitAndNormalizeDrugName,
} from "@/lib/clinical/drug-name-aliases";
import {
  sortInteractionResults,
  type InteractionCheckResponse,
  type InteractionPairOutcome,
} from "@/lib/clinical/interaction-engine";
import { cn } from "@/lib/utils";

const SCREENING_LOADING_STAGES = [
  "Memeriksa data interaksi tersimpan dan memverifikasi referensi Drugs.com...",
  "Mengevaluasi mekanisme, dampak klinis, serta rekomendasi manajemen apoteker...",
  "Menyelesaikan verifikasi referensi klinis pasangan obat baru...",
] as const;

export interface InteractionByokGateNoticeProps {
  message: string;
  isInvalidKey?: boolean;
  onOpenByokModal: () => void;
}

export function InteractionByokGateNotice({
  message,
  isInvalidKey = false,
  onOpenByokModal,
}: InteractionByokGateNoticeProps) {
  return (
    <section
      role="alert"
      data-notice-type="byok_required"
      aria-label="Pengaturan Gemini API Key pribadi diperlukan"
      className="flex flex-col gap-4 rounded-xl border border-clinical-warning-border border-l-4 border-l-clinical-warning bg-clinical-warning-bg p-4 sm:flex-row sm:items-center sm:justify-between md:p-5"
    >
      <div className="flex items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-clinical-warning-border bg-card text-clinical-warning-foreground">
          <KeyRound className="size-5" strokeWidth={1.75} aria-hidden="true" />
        </span>
        <div className="flex flex-col gap-1">
          <p className="text-sm font-semibold text-clinical-warning-foreground">
            {isInvalidKey
              ? "Kunci API Gemini (BYOK) Perlu Diperbarui"
              : "Kunci API Gemini (BYOK) Diperlukan untuk Pasangan Baru"}
          </p>
          <p className="max-w-[68ch] text-xs leading-relaxed text-foreground sm:text-sm">
            {message}
          </p>
          <p className="text-xs text-muted-foreground">
            Daftar obat yang sudah Anda susun tetap tersimpan. Setelah kunci
            aktif, tekan kembali tombol Periksa Interaksi.
          </p>
        </div>
      </div>

      <Button
        type="button"
        onClick={onOpenByokModal}
        className="h-11 shrink-0 gap-2 px-4 sm:h-10"
      >
        <KeyRound className="size-4" strokeWidth={1.75} aria-hidden="true" />
        <span>Atur API Key (BYOK)</span>
      </Button>
    </section>
  );
}

export interface InteractionQuotaExceededNoticeProps {
  limit: number;
  resetAt: string;
}

export function InteractionQuotaExceededNotice({
  limit,
  resetAt,
}: InteractionQuotaExceededNoticeProps) {
  return (
    <section
      role="alert"
      data-notice-type="quota_exceeded"
      aria-label="Kuota harian fitur Cek Interaksi tercapai"
      className="flex items-start gap-3 rounded-xl border border-clinical-warning-border border-l-4 border-l-clinical-warning bg-clinical-warning-bg p-4 md:p-5"
    >
      <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-clinical-warning-border bg-card text-clinical-warning-foreground">
        <Clock className="size-5" strokeWidth={1.75} aria-hidden="true" />
      </span>
      <div className="flex flex-col gap-1.5">
        <p className="text-sm font-semibold text-clinical-warning-foreground">
          Kuota Pencarian Baru Hari Ini Tercapai (
          <span className="font-mono tabular-nums">
            {limit}/{limit}
          </span>
          )
        </p>
        <p className="max-w-[68ch] text-xs leading-relaxed text-foreground sm:text-sm">
          Kuota pencarian pasangan baru (
          <span className="font-mono font-semibold tabular-nums">
            {limit}/{limit}
          </span>
          ) untuk fitur Cek Interaksi hari ini sudah habis dan akan direset
          otomatis pukul{" "}
          <span className="font-mono font-semibold tabular-nums">
            {resetAt}
          </span>
          . Pasangan obat yang sudah tersimpan di data klinis tetap dapat
          diperiksa tanpa memotong kuota harian.
        </p>
      </div>
    </section>
  );
}

export interface InteractionMetricBarProps {
  result: InteractionCheckResponse;
  copiedSummary: boolean;
  onCopySummary: () => void;
}

export function InteractionMetricBar({
  result,
  copiedSummary,
  onCopySummary,
}: InteractionMetricBarProps) {
  const { stats } = result;

  const metricTiles = [
    {
      id: "major",
      label: "Major",
      value: stats.majorCount,
      activeClass:
        "border-clinical-danger-border bg-clinical-danger-bg text-clinical-danger-foreground",
    },
    {
      id: "moderate",
      label: "Moderate",
      value: stats.moderateCount,
      activeClass:
        "border-clinical-warning-border bg-clinical-warning-bg text-clinical-warning-foreground",
    },
    {
      id: "minor",
      label: "Minor",
      value: stats.minorCount,
      activeClass:
        "border-clinical-info-border bg-clinical-info-bg text-clinical-info-foreground",
    },
    {
      id: "duplications",
      label: "Duplikasi",
      value: stats.duplicationCount,
      activeClass:
        "border-clinical-danger-border bg-clinical-danger-bg text-clinical-danger-foreground",
    },
    {
      id: "unverified",
      label: "Belum Terverifikasi",
      value: stats.unverifiedCount,
      activeClass:
        "border-dashed border-clinical-warning-border bg-clinical-warning-bg text-clinical-warning-foreground",
    },
  ] as const;

  return (
    <section
      aria-label="Ringkasan metrik skrining interaksi"
      className="flex flex-col gap-3.5 rounded-xl border border-border bg-card p-4 md:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-col gap-0.5">
          <h2
            id="hasil-skrining-heading"
            className="text-sm font-semibold uppercase tracking-wider text-muted-foreground"
          >
            Ringkasan Hasil Skrining
          </h2>
          <p className="text-xs text-muted-foreground">
            <span className="font-mono font-semibold tabular-nums text-foreground">
              {stats.totalActiveIngredients}
            </span>{" "}
            zat aktif dianalisis dalam{" "}
            <span className="font-mono font-semibold tabular-nums text-foreground">
              {stats.totalPairsChecked}
            </span>{" "}
            pasangan unik
          </p>
        </div>

        <Button
          type="button"
          variant="outline"
          onClick={onCopySummary}
          className="min-h-11 gap-2 px-3.5 text-xs font-medium md:min-h-9"
        >
          {copiedSummary ? (
            <>
              <Check
                className="size-4 text-clinical-safe-foreground"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span>Ringkasan Tersalin</span>
            </>
          ) : (
            <>
              <Copy className="size-4" strokeWidth={1.75} aria-hidden="true" />
              <span>Salin Ringkasan Interaksi</span>
            </>
          )}
        </Button>
      </div>

      {/* 5 Metrik Keparahan & Duplikasi */}
      <dl className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
        {metricTiles.map((tile) => (
          <div
            key={tile.id}
            data-metric={tile.id}
            className={cn(
              "flex flex-col justify-between gap-1 rounded-lg border px-3 py-2.5",
              tile.value > 0
                ? tile.activeClass
                : "border-border bg-muted/40 text-muted-foreground",
            )}
          >
            <dt className="text-[11px] font-medium leading-tight">
              {tile.label}
            </dt>
            <dd
              className={cn(
                "font-mono text-xl font-semibold leading-none tabular-nums",
                tile.value === 0 && "text-foreground/70",
              )}
            >
              {tile.value}
            </dd>
          </div>
        ))}
      </dl>

      {/* Bar Transparansi Efisiensi Cache & Sumber */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-border pt-2.5 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <Database
            className="size-3.5 shrink-0 text-brand-primary"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span>
            <span className="font-mono font-semibold tabular-nums text-foreground">
              {stats.cacheHits}
            </span>{" "}
            pasangan dari cache instan
          </span>
        </span>

        <span className="inline-flex items-center gap-1.5">
          <ShieldCheck
            className="size-3.5 shrink-0 text-clinical-info-foreground"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span>
            <span className="font-mono font-semibold tabular-nums text-foreground">
              {stats.cacheMisses}
            </span>{" "}
            pasangan baru diverifikasi
          </span>
        </span>

        {stats.drugsComGroundedCount > 0 ? (
          <span>
            Drugs.com:{" "}
            <span className="font-mono font-semibold tabular-nums text-foreground">
              {stats.drugsComGroundedCount}
            </span>
          </span>
        ) : null}

        {stats.secondaryGroundedCount > 0 ? (
          <span>
            Sumber Sekunder:{" "}
            <span className="font-mono font-semibold tabular-nums text-foreground">
              {stats.secondaryGroundedCount}
            </span>
          </span>
        ) : null}
      </div>
    </section>
  );
}

function ScreeningLoadingSkeleton({
  stageText,
  drugCount,
}: {
  stageText: string;
  drugCount: number;
}) {
  return (
    <div
      className="flex flex-col gap-4"
      aria-busy="true"
      aria-label="Sedang memeriksa interaksi obat"
    >
      <div
        role="status"
        aria-live="polite"
        className="flex items-start gap-3 rounded-xl border border-border bg-card p-4 md:p-5"
      >
        <Loader2
          className="mt-0.5 size-5 shrink-0 animate-spin text-brand-primary motion-reduce:animate-none"
          strokeWidth={1.75}
          aria-hidden="true"
        />
        <div className="flex flex-col gap-1">
          <p className="text-sm font-medium text-foreground">{stageText}</p>
          <p className="max-w-[68ch] text-xs leading-relaxed text-muted-foreground">
            Memeriksa{" "}
            <span className="font-mono font-semibold tabular-nums text-foreground">
              {drugCount}
            </span>{" "}
            obat terpilih. Pasangan yang sudah tersimpan muncul instan,
            sedangkan verifikasi pasangan baru dari referensi Drugs.com
            memerlukan beberapa detik.
          </p>
        </div>
      </div>

      {/* Skeleton Metric Bar */}
      <div
        aria-hidden="true"
        className="grid grid-cols-2 gap-2.5 rounded-xl border border-border bg-card p-4 sm:grid-cols-5 md:p-5"
      >
        {[0, 1, 2, 3, 4].map((slot) => (
          <div
            key={slot}
            className="flex flex-col gap-2 rounded-lg border border-border bg-muted/40 p-3"
          >
            <div className="h-3 w-14 rounded bg-muted" />
            <div className="h-6 w-8 rounded bg-muted" />
          </div>
        ))}
      </div>

      {/* Skeleton Interaction Cards */}
      {[0, 1].map((cardSlot) => (
        <div
          key={cardSlot}
          aria-hidden="true"
          className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4 md:p-5"
        >
          <div className="flex items-center gap-2">
            <div className="h-5 w-20 rounded-full bg-muted" />
            <div className="h-5 w-24 rounded-full bg-muted" />
          </div>
          <div className="h-5 w-64 max-w-full rounded bg-muted" />
          <div className="h-4 w-full max-w-[52ch] rounded bg-muted" />
          <div className="grid grid-cols-1 gap-3 pt-1 xl:grid-cols-2">
            <div className="h-20 rounded-lg border border-border bg-muted/40" />
            <div className="h-20 rounded-lg border border-border bg-muted/40" />
          </div>
        </div>
      ))}
    </div>
  );
}

function SelectedDrugRow({
  item,
  index,
  disabled,
  onRemove,
}: {
  item: InteractionBuilderItem;
  index: number;
  disabled: boolean;
  onRemove: (key: string) => void;
}) {
  const manualIngredients = React.useMemo(
    () => (item.kind === "manual" ? splitAndNormalizeDrugName(item.name) : []),
    [item],
  );
  const isManualRecognized = React.useMemo(
    () => (item.kind === "manual" ? isRecognizedLocalDrugName(item.name) : false),
    [item],
  );

  const isCombinationBrand =
    item.kind === "brand" && item.ingredients.length > 1;
  const isCombinationManual =
    item.kind === "manual" && manualIngredients.length > 1;
  const combinationCount = isCombinationBrand
    ? item.ingredients.length
    : isCombinationManual
      ? manualIngredients.length
      : 0;

  const manualCanonicalHint =
    item.kind === "manual" &&
    isManualRecognized &&
    manualIngredients.length === 1 &&
    manualIngredients[0].displayName.toLowerCase() !==
      item.label.trim().toLowerCase()
      ? manualIngredients[0].displayName
      : null;

  return (
    <li className="flex items-start justify-between gap-2.5 rounded-xl border border-border bg-background/70 px-3 py-2.5">
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-mono text-[11px] font-semibold tabular-nums text-muted-foreground">
            {index + 1}.
          </span>

          {item.kind === "brand" ? (
            <span className="inline-flex items-center gap-1 rounded-md border border-clinical-info-border bg-clinical-info-bg px-1.5 py-0.5 text-[10px] font-medium text-clinical-info-foreground">
              <Pill className="size-3" strokeWidth={1.75} aria-hidden="true" />
              <span>Merek</span>
            </span>
          ) : item.kind === "generic" ? (
            <span className="inline-flex items-center gap-1 rounded-md border border-brand-primary/30 bg-brand-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-brand-primary">
              <FlaskConical
                className="size-3"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span>Generik</span>
            </span>
          ) : (
            <span className="inline-flex items-center rounded-md border border-border bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
              Manual
            </span>
          )}

          {combinationCount > 1 ? (
            <span className="inline-flex items-center gap-1 rounded-md border border-border bg-muted px-1.5 py-0.5 text-[10px] font-medium text-foreground">
              <Layers className="size-3" strokeWidth={1.75} aria-hidden="true" />
              <span>
                Kombinasi{" "}
                <span className="font-mono tabular-nums">
                  {combinationCount}
                </span>{" "}
                zat aktif
              </span>
            </span>
          ) : null}
        </div>

        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-foreground">
            {item.label}
          </p>

          {item.kind === "brand" &&
          (item.dosageForm || item.manufacturer) ? (
            <p className="truncate text-xs text-muted-foreground">
              {[item.dosageForm, item.manufacturer].filter(Boolean).join(" · ")}
            </p>
          ) : null}

          {item.kind === "generic" &&
          item.usanName &&
          item.usanName.toLowerCase() !== item.label.toLowerCase() ? (
            <p className="truncate text-xs text-muted-foreground">
              USAN: {item.usanName}
            </p>
          ) : null}

          {manualCanonicalHint ? (
            <p className="truncate text-xs text-muted-foreground">
              Dikenali sebagai:{" "}
              <span className="font-medium text-foreground">
                {manualCanonicalHint}
              </span>
            </p>
          ) : null}
        </div>

        {item.kind === "brand" && item.ingredients.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1 pt-0.5">
            {item.ingredients.map((ing) => (
              <span
                key={`${item.key}-${ing.id}`}
                className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2 py-0.5 text-[11px] text-foreground"
              >
                <span>{ing.innName}</span>
                {ing.strengthText ? (
                  <span className="font-mono text-[10px] font-medium tabular-nums text-muted-foreground">
                    {ing.strengthText}
                  </span>
                ) : null}
              </span>
            ))}
          </div>
        ) : isCombinationManual ? (
          <div className="flex flex-wrap items-center gap-1 pt-0.5">
            {manualIngredients.map((ing) => (
              <span
                key={`${item.key}-${ing.norm}`}
                className="inline-flex items-center rounded-md border border-border bg-card px-2 py-0.5 text-[11px] text-foreground"
              >
                {ing.displayName}
              </span>
            ))}
          </div>
        ) : null}
      </div>

      <button
        type="button"
        disabled={disabled}
        onClick={() => onRemove(item.key)}
        aria-label={`Hapus ${item.label} dari daftar obat`}
        title={`Hapus ${item.label}`}
        className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg border border-transparent text-muted-foreground transition-colors outline-none hover:border-border hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
      >
        <X className="size-4" strokeWidth={1.75} aria-hidden="true" />
      </button>
    </li>
  );
}

export interface InteractionCheckerWorkspaceProps {
  initialItems?: InteractionBuilderItem[];
  initialResult?: InteractionCheckResponse | null;
}

export function InteractionCheckerWorkspace({
  initialItems = [],
  initialResult = null,
}: InteractionCheckerWorkspaceProps = {}) {
  const router = useRouter();
  const {
    user,
    hasByokKey,
    maskedByokKey,
    getFeatureQuota,
    updateFeatureQuota,
    refreshAccount,
    openByokModal,
  } = useAccount();

  const [items, setItems] =
    React.useState<InteractionBuilderItem[]>(initialItems);
  const [builderFeedback, setBuilderFeedback] = React.useState<string | null>(
    null,
  );
  const [isChecking, setIsChecking] = React.useState(false);
  const [loadingStageIndex, setLoadingStageIndex] = React.useState(0);
  const [result, setResult] = React.useState<InteractionCheckResponse | null>(
    initialResult,
  );
  const [hasUnsyncedListChange, setHasUnsyncedListChange] =
    React.useState(false);
  const [accessNotice, setAccessNotice] =
    React.useState<MappedInteractionApiError | null>(null);
  const [byokMaskedAtError, setByokMaskedAtError] = React.useState<
    string | null
  >(null);
  const [retryingPairKey, setRetryingPairKey] = React.useState<string | null>(
    null,
  );
  const [showNoneSection, setShowNoneSection] = React.useState(false);
  const [copiedSummary, setCopiedSummary] = React.useState(false);

  // Deteksi murni saat pengguna baru saja menyimpan/memperbarui kunci BYOK setelah terkena gatekeeper
  const isByokRestored =
    accessNotice?.type === "byok_required" &&
    hasByokKey &&
    (!accessNotice.isInvalidKey || maskedByokKey !== byokMaskedAtError);

  // Rotasi pesan status progresif selama verifikasi berlangsung
  React.useEffect(() => {
    if (!isChecking) {
      return;
    }

    const interval = setInterval(() => {
      setLoadingStageIndex(
        (prev) => (prev + 1) % SCREENING_LOADING_STAGES.length,
      );
    }, 3200);

    return () => clearInterval(interval);
  }, [isChecking]);

  const existingKeys = React.useMemo(
    () => new Set(items.map((item) => item.key)),
    [items],
  );

  const interactionQuota = getFeatureQuota("interaction_check");
  const isAdmin = user?.role === "admin";
  const isPro = Boolean(user?.isProActive && !isAdmin);
  const isFree = Boolean(user && !isAdmin && !isPro);

  const handleUnauthorized = React.useCallback(() => {
    router.push("/login?next=%2Finteraksi");
  }, [router]);

  const handleAddItem = React.useCallback(
    (candidate: InteractionBuilderItem) => {
      setItems((prev) => {
        const next = addInteractionBuilderItem(prev, candidate);
        if (!next.ok) {
          setBuilderFeedback(next.message);
          return prev;
        }
        setBuilderFeedback(null);
        if (result) {
          setHasUnsyncedListChange(true);
        }
        return next.items;
      });
    },
    [result],
  );

  const handleRemoveItem = React.useCallback(
    (key: string) => {
      setItems((prev) => removeInteractionBuilderItem(prev, key));
      setBuilderFeedback(null);
      if (result) {
        setHasUnsyncedListChange(true);
      }
    },
    [result],
  );

  const handleClearList = React.useCallback(() => {
    setItems([]);
    setBuilderFeedback(null);
    setResult(null);
    setAccessNotice(null);
    setByokMaskedAtError(null);
    setHasUnsyncedListChange(false);
    setShowNoneSection(false);
  }, []);

  const handleApplyPreset = React.useCallback((preset: QuickInteractionPreset) => {
    setItems([...preset.items]);
    setBuilderFeedback(null);
    setAccessNotice(null);
    setByokMaskedAtError(null);
    setResult(null);
    setHasUnsyncedListChange(false);
    setShowNoneSection(false);
  }, []);

  const syncQuotaAfterAiUse = React.useCallback(
    (payload: Pick<InteractionCheckResponse, "aiAccessUsed" | "quota">) => {
      if (!payload.aiAccessUsed) return;
      if (payload.quota) {
        updateFeatureQuota(payload.quota);
      } else {
        void refreshAccount();
      }
    },
    [refreshAccount, updateFeatureQuota],
  );

  const handleRunCheck = React.useCallback(async () => {
    if (
      items.length < MIN_INTERACTION_DRUGS ||
      items.length > MAX_INTERACTION_DRUGS ||
      isChecking
    ) {
      return;
    }

    setLoadingStageIndex(0);
    setIsChecking(true);
    setBuilderFeedback(null);
    setAccessNotice(null);
    setByokMaskedAtError(null);
    setCopiedSummary(false);

    try {
      const response = await fetch("/api/interactions/check", {
        method: "POST",
        headers: buildAiRequestHeaders({
          "Content-Type": "application/json",
        }),
        body: JSON.stringify(toInteractionCheckPayload(items)),
        cache: "no-store",
      });

      const payload = (await response.json().catch(() => ({}))) as
        | InteractionCheckResponse
        | InteractionApiErrorPayload;

      if (!response.ok) {
        const mapped = mapInteractionApiError(
          response.status,
          payload as InteractionApiErrorPayload,
        );

        if (mapped.type === "auth_required") {
          handleUnauthorized();
          return;
        }

        if (mapped.type === "quota_exceeded") {
          if (mapped.quota) {
            updateFeatureQuota(mapped.quota);
          } else {
            void refreshAccount();
          }
        }

        if (mapped.type === "byok_required") {
          setByokMaskedAtError(maskedByokKey);
        }

        setAccessNotice(mapped);
        return;
      }

      const data = payload as InteractionCheckResponse;
      const sortedResponse: InteractionCheckResponse = {
        ...data,
        interactions: sortInteractionResults(data.interactions),
      };

      setResult(sortedResponse);
      setHasUnsyncedListChange(false);
      setShowNoneSection(false);
      syncQuotaAfterAiUse(sortedResponse);
    } catch {
      setAccessNotice({
        type: "error",
        message:
          "Koneksi terputus saat memeriksa interaksi obat. Periksa jaringan internet Anda lalu coba kembali.",
      });
    } finally {
      setIsChecking(false);
      setLoadingStageIndex(0);
    }
  }, [
    handleUnauthorized,
    isChecking,
    items,
    maskedByokKey,
    refreshAccount,
    syncQuotaAfterAiUse,
    updateFeatureQuota,
  ]);

  const handleRetryUnverifiedPair = React.useCallback(
    async (target: InteractionPairOutcome) => {
      if (retryingPairKey !== null || isChecking) return;

      setRetryingPairKey(target.pairKey);
      setAccessNotice(null);
      setByokMaskedAtError(null);

      try {
        const response = await fetch("/api/interactions/check", {
          method: "POST",
          headers: buildAiRequestHeaders({
            "Content-Type": "application/json",
          }),
          body: JSON.stringify({
            items: [
              { name: target.drugADisplay },
              { name: target.drugBDisplay },
            ],
          }),
          cache: "no-store",
        });

        const payload = (await response.json().catch(() => ({}))) as
          | InteractionCheckResponse
          | InteractionApiErrorPayload;

        if (!response.ok) {
          const mapped = mapInteractionApiError(
            response.status,
            payload as InteractionApiErrorPayload,
          );
          if (mapped.type === "auth_required") {
            handleUnauthorized();
            return;
          }
          if (mapped.type === "quota_exceeded") {
            if (mapped.quota) {
              updateFeatureQuota(mapped.quota);
            } else {
              void refreshAccount();
            }
          }
          if (mapped.type === "byok_required") {
            setByokMaskedAtError(maskedByokKey);
          }
          setAccessNotice(mapped);
          return;
        }

        const retryData = payload as InteractionCheckResponse;
        setResult((prev) =>
          prev
            ? mergeRetriedPairIntoResult(prev, retryData, target.pairKey)
            : retryData,
        );
        syncQuotaAfterAiUse(retryData);
      } catch {
        setAccessNotice({
          type: "error",
          message:
            "Koneksi terganggu saat memverifikasi ulang pasangan obat. Silakan coba kembali.",
        });
      } finally {
        setRetryingPairKey(null);
      }
    },
    [
      handleUnauthorized,
      isChecking,
      maskedByokKey,
      refreshAccount,
      retryingPairKey,
      syncQuotaAfterAiUse,
      updateFeatureQuota,
    ],
  );

  const handleCopySummary = React.useCallback(async () => {
    if (!result) return;
    const formatted = formatInteractionSummaryForClipboard(items, result);

    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(formatted);
      } else if (typeof document !== "undefined") {
        const textarea = document.createElement("textarea");
        textarea.value = formatted;
        textarea.setAttribute("readonly", "true");
        textarea.style.position = "fixed";
        textarea.style.opacity = "0";
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand("copy");
        document.body.removeChild(textarea);
      }
      setCopiedSummary(true);
      setTimeout(() => setCopiedSummary(false), 2500);
    } catch {
      setCopiedSummary(false);
    }
  }, [items, result]);

  const sortedInteractions = React.useMemo(
    () => (result ? sortInteractionResults(result.interactions) : []),
    [result],
  );

  const notableInteractions = React.useMemo(
    () =>
      sortedInteractions.filter(
        (item) =>
          item.verificationStatus === "unverified" || item.severity !== "none",
      ),
    [sortedInteractions],
  );

  const noneInteractions = React.useMemo(
    () =>
      sortedInteractions.filter(
        (item) =>
          item.verificationStatus === "verified" && item.severity === "none",
      ),
    [sortedInteractions],
  );

  const canCheck =
    items.length >= MIN_INTERACTION_DRUGS &&
    items.length <= MAX_INTERACTION_DRUGS &&
    !isChecking;

  // Pastikan maksimal 1 tombol Primary (--brand-primary) dalam satu viewport (DESIGN.md §6.5)
  const hasByokPrimaryNotice =
    accessNotice?.type === "byok_required" && !isByokRestored;

  return (
    <div className="flex w-full flex-1 flex-col gap-5">
      {/* Header Ruang Kerja Ringkas */}
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex flex-col gap-1">
          <h1 className="text-balance text-2xl font-semibold tracking-tight text-foreground md:text-3xl">
            Cek Interaksi Obat
          </h1>
          <p className="max-w-[68ch] text-pretty text-sm leading-relaxed text-muted-foreground md:text-[15px]">
            Susun daftar 2 hingga 6 obat untuk mendeteksi duplikasi zat aktif
            serta interaksi mayor, moderat, dan minor berbasis referensi klinis
            terverifikasi.
          </p>
        </div>

        {/* Indikator Kuota Harian Cek Interaksi pada Header Desktop */}
        {isFree ? (
          <div
            role="status"
            aria-label={`Sisa kuota Cek Interaksi ${interactionQuota.remaining} dari ${interactionQuota.limit} hari ini`}
            className={cn(
              "inline-flex w-fit shrink-0 items-center gap-2 rounded-lg border px-3 py-1.5 text-xs",
              interactionQuota.remaining === 0
                ? "border-clinical-warning-border bg-clinical-warning-bg text-clinical-warning-foreground"
                : "border-border bg-card text-muted-foreground",
            )}
          >
            <span className="font-medium">Kuota Cek Interaksi</span>
            <span className="font-mono font-semibold tabular-nums text-foreground">
              {interactionQuota.remaining}/{interactionQuota.limit} hari ini
            </span>
          </div>
        ) : isPro ? (
          <Badge
            variant="outline"
            className="h-7 w-fit shrink-0 rounded-lg border-brand-primary/30 bg-brand-primary/10 px-2.5 text-xs text-brand-primary"
          >
            Pro Aktif · Tanpa Batas Harian
          </Badge>
        ) : isAdmin ? (
          <Badge
            variant="info"
            className="h-7 w-fit shrink-0 rounded-lg px-2.5 text-xs"
          >
            Akses Admin
          </Badge>
        ) : null}
      </header>

      {/* Full-Width Split-Pane di Desktop, Susunan Vertikal di Mobile */}
      <div className="grid w-full grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(350px,40%)_minmax(0,1fr)] xl:grid-cols-[minmax(380px,38%)_minmax(0,1fr)]">
        {/* PANEL KIRI — Penyusun Daftar Obat (2-6 Obat) */}
        <section
          aria-labelledby="daftar-obat-heading"
          className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4 md:p-5 lg:sticky lg:top-6"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h2
                id="daftar-obat-heading"
                className="text-sm font-semibold uppercase tracking-wider text-muted-foreground"
              >
                Daftar Obat
              </h2>
              <span
                data-drug-count={items.length}
                className="rounded-md border border-border bg-muted px-2 py-0.5 font-mono text-xs font-semibold tabular-nums text-foreground"
              >
                {items.length}/{MAX_INTERACTION_DRUGS} obat
              </span>
            </div>

            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={items.length === 0 || isChecking}
              onClick={handleClearList}
              className="min-h-11 gap-1.5 px-2.5 text-xs text-muted-foreground hover:text-foreground md:min-h-8"
            >
              <Trash2
                className="size-3.5"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span>Bersihkan Daftar</span>
            </Button>
          </div>

          <InteractionDrugPicker
            disabled={items.length >= MAX_INTERACTION_DRUGS || isChecking}
            existingKeys={existingKeys}
            onSelectItem={handleAddItem}
            onUnauthorized={handleUnauthorized}
          />

          {builderFeedback ? (
            <p
              role="status"
              aria-live="polite"
              className="flex items-center gap-1.5 rounded-lg border border-clinical-warning-border bg-clinical-warning-bg px-3 py-2 text-xs text-clinical-warning-foreground"
            >
              <AlertCircle
                className="size-3.5 shrink-0"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span>{builderFeedback}</span>
            </p>
          ) : null}

          {/* Daftar Obat Terpilih */}
          {items.length > 0 ? (
            <ul
              aria-label="Daftar obat terpilih untuk cek interaksi"
              className="flex flex-col gap-2"
            >
              {items.map((item, idx) => (
                <SelectedDrugRow
                  key={item.key}
                  item={item}
                  index={idx}
                  disabled={isChecking}
                  onRemove={handleRemoveItem}
                />
              ))}
            </ul>
          ) : (
            <div className="rounded-xl border border-dashed border-border bg-muted/30 px-4 py-5 text-center">
              <p className="text-sm font-medium text-foreground">
                Belum ada obat dipilih
              </p>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                Tambahkan minimal{" "}
                <span className="font-mono font-semibold tabular-nums text-foreground">
                  {MIN_INTERACTION_DRUGS}
                </span>{" "}
                obat merek lokal, generik, atau manual, atau pilih contoh cepat
                di panel sebelah.
              </p>
            </div>
          )}

          {/* Aksi Utama — 1 Tombol Primary */}
          <div className="flex flex-col gap-2 border-t border-border pt-3.5">
            <Button
              type="button"
              variant={hasByokPrimaryNotice ? "outline" : "default"}
              disabled={!canCheck}
              onClick={() => void handleRunCheck()}
              className="h-11 w-full gap-2 px-4 text-sm font-semibold"
            >
              {isChecking ? (
                <>
                  <Loader2
                    className="size-4 animate-spin motion-reduce:animate-none"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <span>Memeriksa Interaksi...</span>
                </>
              ) : (
                <>
                  <ArrowLeftRight
                    className="size-4"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <span>Periksa Interaksi</span>
                </>
              )}
            </Button>

            {items.length === 1 ? (
              <p className="text-center text-xs text-muted-foreground">
                Tambahkan minimal{" "}
                <span className="font-mono font-semibold tabular-nums text-foreground">
                  1
                </span>{" "}
                obat lagi untuk mengaktifkan pemeriksaan.
              </p>
            ) : hasUnsyncedListChange && !isChecking ? (
              <p className="text-center text-xs text-clinical-warning-foreground">
                Daftar obat berubah — tekan Periksa Interaksi untuk memperbarui
                hasil.
              </p>
            ) : isFree && interactionQuota.remaining === 0 ? (
              <p className="text-center text-xs text-muted-foreground">
                Reset kuota baru pukul{" "}
                <span className="font-mono tabular-nums text-foreground">
                  {QUOTA_RESET_AT_LABEL}
                </span>
                . Pasangan tersimpan tetap bisa dicek langsung.
              </p>
            ) : null}
          </div>
        </section>

        {/* PANEL KANAN — Hasil Skrining Interaksi Klinis */}
        <div className="flex min-w-0 flex-col gap-4">
          {/* Pemberitahuan Kunci BYOK Siap Dipakai Kembali */}
          {isByokRestored ? (
            <div
              role="status"
              aria-live="polite"
              className="flex items-start gap-2.5 rounded-xl border border-clinical-safe-border bg-clinical-safe-bg px-4 py-3 text-xs leading-relaxed text-clinical-safe-foreground sm:text-sm"
            >
              <CheckCircle2
                className="mt-0.5 size-4 shrink-0"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span>
                Kunci API pribadi tersimpan di browser Anda. Daftar obat tetap
                utuh — tekan <strong>Periksa Interaksi</strong> untuk
                melanjutkan skrining.
              </span>
            </div>
          ) : null}

          {/* Gatekeeper BYOK / Kuota Harian / Error */}
          {accessNotice?.type === "byok_required" && !isByokRestored ? (
            <InteractionByokGateNotice
              message={accessNotice.message}
              isInvalidKey={accessNotice.isInvalidKey}
              onOpenByokModal={() => openByokModal(accessNotice.message)}
            />
          ) : null}

          {accessNotice?.type === "quota_exceeded" ? (
            <InteractionQuotaExceededNotice
              limit={accessNotice.limit}
              resetAt={accessNotice.resetAt}
            />
          ) : null}

          {accessNotice?.type === "error" ? (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-xl border border-clinical-danger-border bg-clinical-danger-bg px-4 py-3.5 text-sm text-clinical-danger-foreground"
            >
              <ShieldAlert
                className="mt-0.5 size-4 shrink-0"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span>{accessNotice.message}</span>
            </div>
          ) : null}

          {/* State Loading dengan Skeleton & Status Progresif */}
          {isChecking ? (
            <ScreeningLoadingSkeleton
              stageText={SCREENING_LOADING_STAGES[loadingStageIndex]}
              drugCount={items.length}
            />
          ) : null}

          {/* State Awal (Empty State + Panduan & Contoh Cepat Preset) */}
          {!isChecking && !result ? (
            <section
              aria-labelledby="panduan-skrining-heading"
              className="flex flex-col gap-5 rounded-xl border border-border bg-card p-5 md:p-6"
            >
              <div className="flex flex-col gap-1.5">
                <h2
                  id="panduan-skrining-heading"
                  className="text-base font-semibold tracking-tight text-foreground md:text-lg"
                >
                  Panduan Skrining Interaksi Klinis
                </h2>
                <p className="max-w-[68ch] text-sm leading-relaxed text-muted-foreground">
                  Setiap merek dagang kombinasi otomatis dipecah menjadi zat
                  aktif penyusunnya sehingga duplikasi terapi dan interaksi
                  lintas zat aktif dapat terdeteksi dalam satu pemeriksaan.
                </p>
              </div>

              <ol className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <li className="flex flex-col gap-1.5 rounded-lg border border-border bg-muted/35 p-3.5">
                  <span className="inline-flex size-6 items-center justify-center rounded-md border border-border bg-card font-mono text-xs font-semibold tabular-nums text-brand-primary">
                    1
                  </span>
                  <p className="text-xs font-semibold text-foreground">
                    Susun 2–6 Obat
                  </p>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    Cari merek lokal, zat aktif generik, atau ketik manual nama
                    obat yang sedang digunakan pasien.
                  </p>
                </li>
                <li className="flex flex-col gap-1.5 rounded-lg border border-border bg-muted/35 p-3.5">
                  <span className="inline-flex size-6 items-center justify-center rounded-md border border-border bg-card font-mono text-xs font-semibold tabular-nums text-brand-primary">
                    2
                  </span>
                  <p className="text-xs font-semibold text-foreground">
                    Deteksi Duplikasi &amp; Interaksi
                  </p>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    Sistem memprioritaskan peringatan duplikasi zat aktif serta
                    klasifikasi keparahan Major, Moderate, dan Minor.
                  </p>
                </li>
                <li className="flex flex-col gap-1.5 rounded-lg border border-border bg-muted/35 p-3.5">
                  <span className="inline-flex size-6 items-center justify-center rounded-md border border-border bg-card font-mono text-xs font-semibold tabular-nums text-brand-primary">
                    3
                  </span>
                  <p className="text-xs font-semibold text-foreground">
                    Tinjau Referensi &amp; Salin SOAP
                  </p>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    Buka rujukan Drugs.com dalam 1 klik dan salin ringkasan
                    manajemen untuk catatan klinis atau dokter.
                  </p>
                </li>
              </ol>

              {/* Contoh Cepat (Preset Klik-untuk-Mengisi) */}
              <div className="flex flex-col gap-2.5 border-t border-border pt-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Contoh Cepat — Klik untuk Mengisi Daftar
                  </h3>
                  <span className="text-xs text-muted-foreground">
                    Langsung isi panel obat di sebelah kiri
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
                  {QUICK_INTERACTION_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => handleApplyPreset(preset)}
                      className="group flex min-h-11 flex-col items-start justify-between gap-1 rounded-xl border border-border bg-background/70 p-3.5 text-left transition-colors outline-none hover:border-brand-primary/50 hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <span className="text-sm font-semibold text-foreground group-hover:text-brand-primary">
                        {preset.label}
                      </span>
                      <span className="text-xs leading-relaxed text-muted-foreground">
                        {preset.description}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            </section>
          ) : null}

          {/* Hasil Skrining Interaksi */}
          {!isChecking && result ? (
            <div className="flex flex-col gap-4">
              {/* Bar Ringkasan Metrik + Transparansi Cache + Salin Ringkasan */}
              <InteractionMetricBar
                result={result}
                copiedSummary={copiedSummary}
                onCopySummary={() => void handleCopySummary()}
              />

              {/* Pemberitahuan Item yang Tidak Dapat Dikenali (jika ada) */}
              {result.unresolvedItems.length > 0 ? (
                <section
                  role="status"
                  aria-label="Obat yang belum dapat dipetakan"
                  className="flex flex-col gap-1.5 rounded-xl border border-clinical-warning-border bg-clinical-warning-bg p-4 text-xs text-clinical-warning-foreground"
                >
                  <div className="flex items-center gap-2 font-semibold">
                    <AlertTriangle
                      className="size-4 shrink-0"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                    <span>
                      Sebagian obat tidak dapat dipetakan menjadi zat aktif
                    </span>
                  </div>
                  <ul className="list-disc space-y-1 pl-5 text-foreground">
                    {result.unresolvedItems.map((unresolved) => (
                      <li key={unresolved.inputIndex}>{unresolved.reason}</li>
                    ))}
                  </ul>
                </section>
              ) : null}

              {/* Paling Atas: Kartu Peringatan Duplikasi Zat Aktif */}
              {result.duplications.length > 0 ? (
                <section
                  aria-labelledby="duplikasi-heading"
                  className="flex flex-col gap-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <h2
                      id="duplikasi-heading"
                      className="text-sm font-semibold uppercase tracking-wider text-clinical-danger-foreground"
                    >
                      Peringatan Duplikasi Zat Aktif
                    </h2>
                    <span className="font-mono text-xs font-semibold tabular-nums text-clinical-danger-foreground">
                      {result.duplications.length} temuan
                    </span>
                  </div>
                  {result.duplications.map((dup) => (
                    <DuplicationAlertCard
                      key={dup.ingredientNorm}
                      duplication={dup}
                    />
                  ))}
                </section>
              ) : null}

              {/* Status Aman Ringkas bila 0 Duplikasi dan 0 Interaksi Signifikan/Unverified */}
              {result.duplications.length === 0 &&
              notableInteractions.length === 0 &&
              noneInteractions.length > 0 ? (
                <section
                  role="status"
                  className="flex items-start gap-3 rounded-xl border border-clinical-safe-border bg-clinical-safe-bg p-4 md:p-5"
                >
                  <CheckCircle2
                    className="mt-0.5 size-5 shrink-0 text-clinical-safe-foreground"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <div className="flex flex-col gap-1">
                    <h2 className="text-sm font-semibold text-clinical-safe-foreground">
                      Tidak Ditemukan Interaksi Klinis Bermakna
                    </h2>
                    <p className="max-w-[68ch] text-xs leading-relaxed text-foreground sm:text-sm">
                      Seluruh{" "}
                      <span className="font-mono font-semibold tabular-nums">
                        {noneInteractions.length}
                      </span>{" "}
                      pasangan zat aktif yang diperiksa tidak menunjukkan
                      interaksi bermakna maupun duplikasi terapi pada referensi
                      klinis. Tetap sesuaikan penilaian dengan kondisi organ dan
                      riwayat pasien.
                    </p>
                  </div>
                </section>
              ) : null}

              {/* Daftar Interaksi Terdeteksi & Belum Terverifikasi (Major -> Moderate -> Minor -> Unverified -> Unknown) */}
              {notableInteractions.length > 0 ? (
                <section
                  aria-labelledby="interaksi-terdeteksi-heading"
                  className="flex flex-col gap-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <h2
                      id="interaksi-terdeteksi-heading"
                      className="text-sm font-semibold uppercase tracking-wider text-muted-foreground"
                    >
                      Interaksi &amp; Verifikasi Klinis
                    </h2>
                    <span className="font-mono text-xs font-medium tabular-nums text-muted-foreground">
                      {notableInteractions.length} pasangan
                    </span>
                  </div>

                  <div className="flex flex-col gap-3">
                    {notableInteractions.map((interaction) => (
                      <InteractionCard
                        key={interaction.pairKey}
                        interaction={interaction}
                        defaultExpanded={
                          interaction.severity === "major" ||
                          interaction.verificationStatus === "unverified" ||
                          (interaction.severity === "moderate" &&
                            notableInteractions.length <= 2)
                        }
                        onRetryUnverified={(item) =>
                          void handleRetryUnverifiedPair(item)
                        }
                        isRetrying={retryingPairKey === interaction.pairKey}
                      />
                    ))}
                  </div>
                </section>
              ) : null}

              {/* Seksi Collapsible di Bawah: Pasangan Tanpa Interaksi Bermakna */}
              {noneInteractions.length > 0 ? (
                <section
                  aria-labelledby="tanpa-interaksi-heading"
                  className="rounded-xl border border-border bg-card"
                >
                  <button
                    type="button"
                    onClick={() => setShowNoneSection((prev) => !prev)}
                    aria-expanded={showNoneSection}
                    className="flex min-h-11 w-full items-center justify-between gap-3 rounded-xl px-4 py-3 text-left transition-colors outline-none hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring md:px-5"
                  >
                    <span className="flex items-center gap-2">
                      <CheckCircle2
                        className="size-4 shrink-0 text-clinical-safe-foreground"
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                      <span
                        id="tanpa-interaksi-heading"
                        className="text-sm font-medium text-foreground"
                      >
                        Tidak Ditemukan Interaksi
                      </span>
                      <span className="rounded-full border border-clinical-safe-border bg-clinical-safe-bg px-2 py-0.5 font-mono text-xs font-semibold tabular-nums text-clinical-safe-foreground">
                        {noneInteractions.length}
                      </span>
                    </span>

                    <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
                      <span>{showNoneSection ? "Tutup" : "Tampilkan"}</span>
                      <ChevronDown
                        className={cn(
                          "size-4 transition-transform duration-150",
                          showNoneSection && "rotate-180",
                        )}
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                    </span>
                  </button>

                  {showNoneSection ? (
                    <div className="flex flex-col gap-2.5 border-t border-border p-4 md:p-5">
                      {noneInteractions.map((interaction) => (
                        <InteractionCard
                          key={interaction.pairKey}
                          interaction={interaction}
                          defaultExpanded={false}
                        />
                      ))}
                    </div>
                  ) : null}
                </section>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
