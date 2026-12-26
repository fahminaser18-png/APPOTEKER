"use client";

import * as React from "react";
import {
  Check,
  Clock,
  Copy,
  KeyRound,
  Loader2,
  Square,
  X,
} from "lucide-react";
import {
  ClinicalCardSkeleton,
  ClinicalLoadingCard,
} from "@/components/clinical/ClinicalLoadingState";
import {
  mapInteractionApiError,
  type InteractionApiErrorPayload,
  type InteractionBuilderItem,
  type MappedInteractionApiError,
} from "@/components/clinical/interaction-helpers";
import { Button } from "@/components/ui/button";
import { buildAiRequestHeaders } from "@/lib/client/byok-storage";
import {
  CONTEXTUAL_BATCH_SIZE,
  type ContextualDrugOutcome,
  type ContextualInteractionType,
  type PendingContextualDrug,
} from "@/lib/clinical/contextual-interactions";
import {
  isRecognizedLocalDrugName,
  splitAndNormalizeDrugName,
} from "@/lib/clinical/drug-name-aliases";
import type {
  InteractionCheckResponse,
  InteractionPairOutcome,
  PendingInteractionPair,
} from "@/lib/clinical/interaction-engine";
import { cn } from "@/lib/utils";

export const SCREENING_LOADING_STAGES = [
  "Memindai komposisi zat aktif...",
  "Meninjau referensi interaksi klinis...",
  "Menyiapkan hasil skrining interaksi...",
] as const;

export const OCR_GENERIC_ERROR_MESSAGE =
  "Gagal membaca daftar obat dari screenshot resep. Coba ambil gambar lebih jelas atau tambahkan obat secara manual.";

export function mapPrescriptionOcrApiError(
  status: number,
  payload: InteractionApiErrorPayload,
): MappedInteractionApiError {
  const mapped = mapInteractionApiError(status, {
    ...payload,
    featureKey: payload.featureKey ?? "scan_resep",
  });

  if (
    mapped.type === "auth_required" ||
    mapped.type === "byok_required" ||
    mapped.type === "quota_exceeded"
  ) {
    return mapped;
  }

  if (
    payload.code === "INVALID_IMAGE" ||
    payload.code === "IMAGE_TOO_LARGE" ||
    status === 413
  ) {
    return mapped;
  }

  return {
    type: "error",
    message: OCR_GENERIC_ERROR_MESSAGE,
  };
}

export function shouldShowAllClearInteractionBanner(params: {
  isBatching: boolean;
  batchWasStopped: boolean;
  result: InteractionCheckResponse | null;
  notableCount: number;
  noneCount: number;
}): boolean {
  if (!params.result || params.isBatching || params.batchWasStopped) {
    return false;
  }
  if ((params.result.pendingPairs?.length ?? 0) > 0) {
    return false;
  }
  return (
    params.result.duplications.length === 0 &&
    params.notableCount === 0 &&
    params.noneCount > 0
  );
}

export type ProgressiveBatchLoopOutcome =
  | { status: "completed" }
  | { status: "aborted" }
  | { status: "auth_required" }
  | { status: "error"; mappedError: MappedInteractionApiError }
  | { status: "network_error" };

function isAbortException(error: unknown, signal: AbortSignal): boolean {
  if (signal.aborted) return true;
  if (error instanceof DOMException && error.name === "AbortError") {
    return true;
  }
  if (error instanceof Error && error.name === "AbortError") {
    return true;
  }
  return false;
}

export async function runProgressiveInteractionBatchLoop(params: {
  pendingPairs: readonly PendingInteractionPair[];
  continuationToken: string;
  batchSize?: number;
  signal: AbortSignal;
  fetchFn?: typeof fetch;
  buildHeaders?: () => HeadersInit;
  onChunkSuccess: (
    outcomes: InteractionPairOutcome[],
    completed: number,
    total: number,
  ) => void;
}): Promise<ProgressiveBatchLoopOutcome> {
  const total = params.pendingPairs.length;
  const chunkSize = Math.max(1, params.batchSize ?? 4);
  const doFetch = params.fetchFn ?? fetch;
  const getHeaders =
    params.buildHeaders ??
    (() => buildAiRequestHeaders({ "Content-Type": "application/json" }));

  let completedCount = 0;

  try {
    for (let i = 0; i < total; i += chunkSize) {
      if (params.signal.aborted) {
        return { status: "aborted" };
      }

      const chunk = params.pendingPairs.slice(i, i + chunkSize);
      const batchRes = await doFetch("/api/interactions/check/batch", {
        method: "POST",
        headers: getHeaders(),
        body: JSON.stringify({
          continuationToken: params.continuationToken,
          pairs: chunk,
        }),
        signal: params.signal,
        cache: "no-store",
      });

      if (!batchRes.ok) {
        const errPayload = (await batchRes
          .json()
          .catch(() => ({}))) as InteractionApiErrorPayload;
        const mappedError = mapInteractionApiError(batchRes.status, errPayload);
        if (mappedError.type === "auth_required") {
          return { status: "auth_required" };
        }
        return { status: "error", mappedError };
      }

      const batchData = (await batchRes.json().catch(() => ({}))) as {
        interactions?: InteractionPairOutcome[];
      };
      if (params.signal.aborted) {
        return { status: "aborted" };
      }

      const outcomes = Array.isArray(batchData.interactions)
        ? batchData.interactions
        : [];

      completedCount = Math.min(completedCount + chunk.length, total);
      params.onChunkSuccess(outcomes, completedCount, total);
    }

    if (params.signal.aborted) {
      return { status: "aborted" };
    }

    return { status: "completed" };
  } catch (error: unknown) {
    if (isAbortException(error, params.signal)) {
      return { status: "aborted" };
    }
    return { status: "network_error" };
  }
}

export async function runProgressiveContextualBatchLoop(params: {
  type: ContextualInteractionType;
  pendingDrugs: readonly PendingContextualDrug[];
  sessionToken: string;
  batchSize?: number;
  signal: AbortSignal;
  fetchFn?: typeof fetch;
  buildHeaders?: () => HeadersInit;
  onChunkSuccess: (
    outcomes: ContextualDrugOutcome[],
    completed: number,
    total: number,
    refreshedSessionToken?: string | null,
  ) => void;
}): Promise<ProgressiveBatchLoopOutcome> {
  const total = params.pendingDrugs.length;
  const chunkSize = Math.max(1, params.batchSize ?? CONTEXTUAL_BATCH_SIZE);
  const doFetch = params.fetchFn ?? fetch;
  const getHeaders =
    params.buildHeaders ??
    (() => buildAiRequestHeaders({ "Content-Type": "application/json" }));

  let completedCount = 0;
  let activeToken = params.sessionToken;

  try {
    for (let i = 0; i < total; i += chunkSize) {
      if (params.signal.aborted) {
        return { status: "aborted" };
      }

      const chunk = params.pendingDrugs.slice(i, i + chunkSize);
      const res = await doFetch("/api/interactions/contextual", {
        method: "POST",
        headers: getHeaders(),
        body: JSON.stringify({
          type: params.type,
          sessionToken: activeToken,
          drugs: chunk,
          batchMode: "full",
        }),
        signal: params.signal,
        cache: "no-store",
      });

      if (!res.ok) {
        const errPayload = (await res
          .json()
          .catch(() => ({}))) as InteractionApiErrorPayload;
        const mappedError = mapInteractionApiError(res.status, errPayload);
        if (mappedError.type === "auth_required") {
          return { status: "auth_required" };
        }
        return { status: "error", mappedError };
      }

      const data = (await res.json().catch(() => ({}))) as {
        drugResults?: ContextualDrugOutcome[];
        refreshedSessionToken?: string | null;
      };
      if (params.signal.aborted) {
        return { status: "aborted" };
      }

      if (data.refreshedSessionToken) {
        activeToken = data.refreshedSessionToken;
      }

      const outcomes = Array.isArray(data.drugResults) ? data.drugResults : [];
      completedCount = Math.min(completedCount + chunk.length, total);
      params.onChunkSuccess(
        outcomes,
        completedCount,
        total,
        data.refreshedSessionToken ?? null,
      );
    }

    return params.signal.aborted ? { status: "aborted" } : { status: "completed" };
  } catch (error: unknown) {
    if (isAbortException(error, params.signal)) {
      return { status: "aborted" };
    }
    return { status: "network_error" };
  }
}

export interface ProgressiveBatchStatusCardProps {
  completed: number;
  total: number;
  onStop: () => void;
  hasVisibleResults?: boolean;
  stageText?: string;
}

export function ProgressiveBatchStatusCard({
  completed,
  total,
  onStop,
  hasVisibleResults = false,
  stageText = SCREENING_LOADING_STAGES[1],
}: ProgressiveBatchStatusCardProps) {
  const safeTotal = Math.max(1, total);
  const clampedCompleted = Math.min(Math.max(0, completed), safeTotal);
  const ratio = clampedCompleted / safeTotal;

  if (!hasVisibleResults) {
    return (
      <div className="flex flex-col gap-4" aria-busy="true">
        <ClinicalLoadingCard
          title="Memeriksa interaksi obat"
          subtitle={stageText}
          ariaLabel="Sedang memeriksa interaksi obat"
          progress={{ completed: clampedCompleted, total: safeTotal }}
          action={
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onStop}
              className="min-h-11 gap-2 px-4 text-xs font-medium text-text-secondary hover:text-foreground md:min-h-9"
            >
              <Square className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
              <span>Hentikan</span>
            </Button>
          }
        />
        <ClinicalCardSkeleton variant="interaction-list" count={2} />
      </div>
    );
  }

  return (
    <section
      role="status"
      aria-live="polite"
      aria-label="Memeriksa interaksi obat"
      className="flex flex-col gap-3 rounded-xl border border-border bg-card p-5 shadow-[0_1px_2px_rgba(0,0,0,0.04)] dark:shadow-none"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <Loader2
            className="size-4 shrink-0 animate-spin text-brand-primary motion-reduce:animate-none"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <div className="flex flex-wrap items-baseline gap-2">
            <p className="text-sm font-medium text-foreground">
              Memeriksa interaksi obat
            </p>
            {safeTotal > 1 ? (
              <span className="font-mono text-xs font-medium tabular-nums text-muted-foreground">
                {clampedCompleted}/{safeTotal}
              </span>
            ) : null}
          </div>
        </div>

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onStop}
          className="min-h-11 shrink-0 gap-2 px-3 text-xs font-medium md:min-h-9"
        >
          <Square className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
          <span>Hentikan</span>
        </Button>
      </div>

      {/* GPU-composited scaleX progress bar (zero layout width animation) */}
      <div
        role="progressbar"
        aria-label="Progres pemeriksaan interaksi obat"
        aria-valuemin={0}
        aria-valuemax={safeTotal}
        aria-valuenow={clampedCompleted}
        className="relative h-1.5 w-full overflow-hidden rounded-full bg-muted"
      >
        {clampedCompleted > 0 ? (
          <div
            className="h-full w-full origin-left rounded-full bg-brand-primary transition-transform duration-300 ease-unslop motion-reduce:transition-none"
            style={{ transform: `scaleX(${ratio})` }}
          />
        ) : (
          <div className="clinical-indeterminate-bar h-full w-[38%] rounded-full bg-brand-primary" />
        )}
      </div>
    </section>
  );
}

export interface InteractionByokGateNoticeProps {
  message: string;
  isInvalidKey?: boolean;
  actionHint?: string;
  ctaVariant?: "default" | "outline";
  onOpenByokModal: () => void;
}

export function InteractionByokGateNotice({
  message,
  isInvalidKey = false,
  actionHint = "Daftar obat yang sudah Anda susun tetap tersimpan. Setelah kunci aktif, tekan kembali tombol Periksa Interaksi.",
  ctaVariant = "default",
  onOpenByokModal,
}: InteractionByokGateNoticeProps) {
  return (
    <section
      role="alert"
      data-notice-type="byok_required"
      aria-label="Pengaturan Gemini API Key pribadi diperlukan"
      className="flex flex-col gap-4 rounded-xl border border-clinical-warning-border border-l-2 border-l-clinical-warning bg-clinical-warning-bg p-5 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="flex items-start gap-3">
        <KeyRound
          className="mt-0.5 size-4 shrink-0 text-clinical-warning-foreground"
          strokeWidth={1.5}
          aria-hidden="true"
        />
        <div className="flex flex-col gap-1">
          <p className="text-sm font-medium text-clinical-warning-foreground">
            {isInvalidKey
              ? "Kunci API Gemini (BYOK) perlu diperbarui"
              : "Kunci API Gemini (BYOK) diperlukan untuk pasangan baru"}
          </p>
          <p className="max-w-[68ch] text-xs leading-relaxed text-foreground sm:text-sm">
            {message}
          </p>
          <p className="text-xs text-text-secondary">{actionHint}</p>
        </div>
      </div>

      <Button
        type="button"
        variant={ctaVariant}
        onClick={onOpenByokModal}
        className="h-10 shrink-0 gap-2 px-4"
      >
        <KeyRound className="size-4" strokeWidth={1.5} aria-hidden="true" />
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
      className="flex items-start gap-3 rounded-xl border border-clinical-warning-border border-l-2 border-l-clinical-warning bg-clinical-warning-bg p-5"
    >
      <Clock
        className="mt-0.5 size-4 shrink-0 text-clinical-warning-foreground"
        strokeWidth={1.5}
        aria-hidden="true"
      />
      <div className="flex flex-col gap-1">
        <p className="text-sm font-medium text-clinical-warning-foreground">
          Kuota pencarian baru hari ini tercapai (
          <span className="font-mono tabular-nums">
            {limit}/{limit}
          </span>
          )
        </p>
        <p className="max-w-[68ch] text-xs leading-relaxed text-foreground sm:text-sm">
          Kuota pencarian pasangan baru (
          <span className="font-mono font-medium tabular-nums">
            {limit}/{limit}
          </span>
          ) untuk fitur Cek Interaksi hari ini sudah habis dan akan direset
          otomatis pukul{" "}
          <span className="font-mono font-medium tabular-nums">{resetAt}</span>.
          Pasangan obat yang sudah tersimpan di data klinis tetap dapat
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

/**
 * Moment 2 — Interaction Triage Strip.
 * Calibrated horizontal severity proportion bar + hairline-divided tabular counts
 * where zero counts stay quiet and active findings carry restrained clinical color.
 */
export function InteractionMetricBar({
  result,
  copiedSummary,
  onCopySummary,
}: InteractionMetricBarProps) {
  const { stats } = result;
  const pendingCount = result.pendingPairs?.length ?? 0;
  const analyzedPairs = Math.max(0, stats.totalPairsChecked - pendingCount);
  const verifiedNewPairs = Math.max(0, stats.cacheMisses - pendingCount);

  const metricTiles = [
    {
      id: "major",
      label: "Major",
      value: stats.majorCount,
      barClass: "bg-clinical-danger",
      dotClass: "bg-clinical-danger",
      activeTextClass: "text-clinical-danger-foreground",
    },
    {
      id: "moderate",
      label: "Moderate",
      value: stats.moderateCount,
      barClass: "bg-clinical-warning",
      dotClass: "bg-clinical-warning",
      activeTextClass: "text-clinical-warning-foreground",
    },
    {
      id: "minor",
      label: "Minor",
      value: stats.minorCount,
      barClass: "bg-clinical-info",
      dotClass: "bg-clinical-info",
      activeTextClass: "text-clinical-info-foreground",
    },
    {
      id: "duplications",
      label: "Duplikasi",
      value: stats.duplicationCount,
      barClass: "bg-clinical-danger",
      dotClass: "bg-clinical-danger",
      activeTextClass: "text-clinical-danger-foreground",
    },
    {
      id: "unverified",
      label: "Belum Terverifikasi",
      value: stats.unverifiedCount,
      barClass: "bg-clinical-warning/70",
      dotClass: "bg-clinical-warning",
      activeTextClass: "text-clinical-warning-foreground",
    },
  ] as const;

  const totalFindings = metricTiles.reduce((sum, t) => sum + t.value, 0);

  return (
    <section
      aria-label="Ringkasan metrik skrining interaksi"
      className="flex flex-col overflow-hidden rounded-xl border border-border bg-card shadow-[0_1px_2px_rgba(0,0,0,0.04)] dark:shadow-none"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 md:px-6">
        <div className="flex flex-col gap-1">
          <h2
            id="hasil-skrining-heading"
            className="text-sm font-medium text-foreground"
          >
            Ringkasan hasil skrining
          </h2>
          <p className="text-xs text-text-secondary">
            <span className="font-mono font-medium tabular-nums text-foreground">
              {stats.totalActiveIngredients}
            </span>{" "}
            zat aktif dianalisis dalam{" "}
            <span className="font-mono font-medium tabular-nums text-foreground">
              {pendingCount > 0
                ? `${analyzedPairs}/${stats.totalPairsChecked}`
                : stats.totalPairsChecked}
            </span>{" "}
            pasangan unik
          </p>
        </div>

        <Button
          type="button"
          variant="outline"
          onClick={onCopySummary}
          className="min-h-11 gap-2 px-4 text-xs font-medium md:min-h-9"
        >
          {copiedSummary ? (
            <>
              <Check
                className="size-4 text-clinical-safe-foreground"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <span>Ringkasan tersalin</span>
            </>
          ) : (
            <>
              <Copy className="size-4" strokeWidth={1.5} aria-hidden="true" />
              <span>Salin Ringkasan Interaksi</span>
            </>
          )}
        </Button>
      </div>

      {/* Calibrated Severity Proportion Strip */}
      <div className="px-5 pb-4 md:px-6">
        <div
          aria-hidden="true"
          className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted"
        >
          {totalFindings > 0 ? (
            metricTiles
              .filter((tile) => tile.value > 0)
              .map((tile) => (
                <div
                  key={tile.id}
                  style={{ width: `${(tile.value / totalFindings) * 100}%` }}
                  className={cn("h-full", tile.barClass)}
                />
              ))
          ) : (
            <div className="h-full w-full bg-clinical-safe/40" />
          )}
        </div>
      </div>

      {/* Hairline-Divided 5-Column Tabular Triage Ledger */}
      <dl className="grid grid-cols-2 divide-y divide-border border-t border-border sm:grid-cols-5 sm:divide-x sm:divide-y-0">
        {metricTiles.map((tile) => (
          <div
            key={tile.id}
            data-metric={tile.id}
            className="flex flex-col justify-between gap-2 px-5 py-4"
          >
            <dt className="inline-flex items-center gap-2 text-xs text-text-secondary">
              <span
                aria-hidden="true"
                className={cn(
                  "size-1.5 shrink-0 rounded-full",
                  tile.value > 0 ? tile.dotClass : "bg-muted-foreground/30",
                )}
              />
              <span className="truncate">{tile.label}</span>
            </dt>
            <dd
              className={cn(
                "font-mono text-[28px] leading-none font-medium tabular-nums",
                tile.value > 0 ? tile.activeTextClass : "text-muted-foreground",
              )}
            >
              {tile.value}
            </dd>
          </div>
        ))}
      </dl>

      {/* Quiet Cache & Source Footer */}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 border-t border-border bg-muted/30 px-5 py-3 text-xs text-text-secondary md:px-6">
        <span>
          <span className="font-mono font-medium tabular-nums text-foreground">
            {stats.cacheHits}
          </span>{" "}
          pasangan dari cache instan
        </span>

        <span>
          <span className="font-mono font-medium tabular-nums text-foreground">
            {pendingCount > 0
              ? `${verifiedNewPairs}/${stats.cacheMisses}`
              : stats.cacheMisses}
          </span>{" "}
          pasangan baru diverifikasi
        </span>

        {stats.drugsComGroundedCount > 0 ? (
          <span>
            Drugs.com{" "}
            <span className="font-mono font-medium tabular-nums text-foreground">
              {stats.drugsComGroundedCount}
            </span>
          </span>
        ) : null}

        {stats.secondaryGroundedCount > 0 ? (
          <span>
            Sumber sekunder{" "}
            <span className="font-mono font-medium tabular-nums text-foreground">
              {stats.secondaryGroundedCount}
            </span>
          </span>
        ) : null}
      </div>
    </section>
  );
}

export function ScreeningLoadingSkeleton({
  stageText,
  drugCount,
}: {
  stageText: string;
  drugCount: number;
}) {
  void drugCount;
  return (
    <div
      className="flex flex-col gap-4"
      aria-busy="true"
      aria-label="Sedang memeriksa interaksi obat"
    >
      <ClinicalLoadingCard
        title="Memeriksa interaksi obat"
        subtitle={stageText}
        ariaLabel="Sedang memeriksa interaksi obat"
      />
      <ClinicalCardSkeleton variant="interaction-list" count={2} />
    </div>
  );
}

export function SelectedDrugRow({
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
    () =>
      item.kind === "manual" ? isRecognizedLocalDrugName(item.name) : false,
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
    <li className="flex items-start justify-between gap-3 rounded-lg border border-border bg-muted/30 px-3 py-3 transition-colors duration-150 ease-unslop hover:border-border-strong hover:bg-card">
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="font-mono tabular-nums text-muted-foreground">
            {index + 1}.
          </span>

          <span
            className={cn(
              "font-mono text-xs",
              item.kind === "generic"
                ? "text-brand-primary"
                : "text-muted-foreground",
            )}
          >
            {item.kind === "brand"
              ? "Merek"
              : item.kind === "generic"
                ? "Generik"
                : "Manual"}
          </span>

          {combinationCount > 1 ? (
            <span className="text-xs text-text-secondary">
              · Kombinasi{" "}
              <span className="font-mono tabular-nums text-foreground">
                {combinationCount}
              </span>{" "}
              zat aktif
            </span>
          ) : null}
        </div>

        <div className="min-w-0">
          <p className="truncate text-sm font-medium text-foreground">
            {item.label}
          </p>

          {item.kind === "brand" && (item.dosageForm || item.manufacturer) ? (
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
              Dikenali sebagai{" "}
              <span className="font-medium text-foreground">
                {manualCanonicalHint}
              </span>
            </p>
          ) : null}
        </div>

        {item.kind === "brand" && item.ingredients.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5">
            {item.ingredients.map((ing) => (
              <span
                key={`${item.key}-${ing.id}`}
                className="inline-flex items-center gap-1 rounded border border-border bg-card px-2 py-0.5 text-xs text-foreground"
              >
                <span>{ing.innName}</span>
                {ing.strengthText ? (
                  <span className="font-mono tabular-nums text-muted-foreground">
                    {ing.strengthText}
                  </span>
                ) : null}
              </span>
            ))}
          </div>
        ) : isCombinationManual ? (
          <div className="flex flex-wrap items-center gap-1.5">
            {manualIngredients.map((ing) => (
              <span
                key={`${item.key}-${ing.norm}`}
                className="inline-flex items-center rounded border border-border bg-card px-2 py-0.5 text-xs text-foreground"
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
        className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors duration-150 ease-unslop outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 disabled:pointer-events-none disabled:opacity-50 md:min-h-8 md:min-w-8"
      >
        <X className="size-4" strokeWidth={1.5} aria-hidden="true" />
      </button>
    </li>
  );
}
