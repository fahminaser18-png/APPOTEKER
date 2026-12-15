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
  Info,
  KeyRound,
  Layers,
  Loader2,
  Pill,
  ShieldAlert,
  ShieldCheck,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { ConfirmationDrugList } from "@/components/clinical/ConfirmationDrugList";
import { DuplicationAlertCard } from "@/components/clinical/DuplicationAlertCard";
import {
  MAX_INTERACTION_DRUGS,
  MIN_INTERACTION_DRUGS,
  QUICK_INTERACTION_PRESETS,
  addInteractionBuilderItem,
  addInteractionBuilderItemsBulk,
  formatInteractionSummaryForClipboard,
  mapInteractionApiError,
  mergeBatchResultsIntoInteractionResponse,
  mergeRetriedPairIntoResult,
  removeInteractionBuilderItem,
  toBuilderItemFromExtractedDrug,
  toInteractionCheckPayload,
  type InteractionApiErrorPayload,
  type InteractionBuilderItem,
  type MappedInteractionApiError,
  type QuickInteractionPreset,
} from "@/components/clinical/interaction-helpers";
import { InteractionCard } from "@/components/clinical/InteractionCard";
import { InteractionDrugPicker } from "@/components/clinical/InteractionDrugPicker";
import { PrescriptionDropzone } from "@/components/clinical/PrescriptionDropzone";
import { useAccount } from "@/components/providers/account-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  QUOTA_RESET_AT_LABEL,
  type DailyFeatureQuotaSnapshot,
} from "@/lib/auth/features";
import { buildAiRequestHeaders } from "@/lib/client/byok-storage";
import {
  extractImageFileFromClipboardData,
  preparePrescriptionImageForUpload,
  validateClientPrescriptionFile,
} from "@/lib/client/prescription-image";
import {
  isRecognizedLocalDrugName,
  splitAndNormalizeDrugName,
} from "@/lib/clinical/drug-name-aliases";
import {
  sortInteractionResults,
  type InteractionCheckResponse,
  type InteractionPairOutcome,
  type PendingInteractionPair,
} from "@/lib/clinical/interaction-engine";
import type { ExtractedPrescriptionDrug } from "@/lib/services/prescription-ocr";
import { cn } from "@/lib/utils";

const SCREENING_LOADING_STAGES = [
  "Memeriksa data interaksi tersimpan dan memverifikasi referensi Drugs.com...",
  "Mengevaluasi mekanisme, dampak klinis, serta rekomendasi manajemen apoteker...",
  "Menyelesaikan verifikasi referensi klinis pasangan obat baru...",
] as const;

const OCR_GENERIC_ERROR_MESSAGE =
  "Gagal membaca daftar obat dari screenshot resep. Coba ambil gambar lebih jelas atau tambahkan obat secara manual.";

/**
 * Memetakan respons gagal dari layanan OCR screenshot resep sambil menjaga
 * pesan klinis khusus OCR pada status 400/413/500 tanpa tertukar teks cek interaksi.
 */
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

/**
 * Menentukan apakah banner aman hijau ("Tidak Ditemukan Interaksi Klinis Bermakna")
 * boleh ditampilkan. Harus selalu ditahan selama batch progresif berjalan, dihentikan
 * sebelum selesai, atau masih terdapat pasangan yang belum diverifikasi.
 */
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

/**
 * Menjalankan loop sequential POST `/api/interactions/check/batch` per chunk (maks. 4)
 * dengan dukungan `AbortController` agar tombol Hentikan menjaga hasil parsial secara bersih.
 */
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

export interface ProgressiveBatchStatusCardProps {
  completed: number;
  total: number;
  onStop: () => void;
}

export function ProgressiveBatchStatusCard({
  completed,
  total,
  onStop,
}: ProgressiveBatchStatusCardProps) {
  const safeTotal = Math.max(1, total);
  const clampedCompleted = Math.min(Math.max(0, completed), safeTotal);
  const percent = Math.round((clampedCompleted / safeTotal) * 100);

  return (
    <section
      role="status"
      aria-live="polite"
      aria-label="Progres verifikasi pasangan interaksi obat bertahap"
      className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4 md:p-5"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-2.5">
          <Loader2
            className="mt-0.5 size-4 shrink-0 animate-spin text-brand-primary motion-reduce:animate-none"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <div className="flex flex-col gap-0.5">
            <p className="text-sm font-medium text-foreground">
              <span className="font-mono font-semibold tabular-nums text-foreground">
                {clampedCompleted}/{safeTotal}
              </span>{" "}
              pasangan baru diverifikasi
            </p>
            <p className="text-xs leading-relaxed text-muted-foreground">
              Peringatan duplikasi zat aktif dan interaksi dari cache instan
              sudah ditampilkan di bawah sembari verifikasi berjalan.
            </p>
          </div>
        </div>

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onStop}
          className="min-h-11 shrink-0 gap-1.5 px-3 text-xs font-medium md:min-h-9"
        >
          <Square className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
          <span>Hentikan</span>
        </Button>
      </div>

      <div
        role="progressbar"
        aria-label="Progres verifikasi pasangan obat"
        aria-valuemin={0}
        aria-valuemax={safeTotal}
        aria-valuenow={clampedCompleted}
        className="h-2 w-full overflow-hidden rounded-full bg-muted"
      >
        <div
          className="h-full rounded-full bg-brand-primary transition-[width] duration-300 motion-reduce:transition-none"
          style={{ width: `${percent}%` }}
        />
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
          <p className="text-xs text-muted-foreground">{actionHint}</p>
        </div>
      </div>

      <Button
        type="button"
        variant={ctaVariant}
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
  const pendingCount = result.pendingPairs?.length ?? 0;
  const analyzedPairs = Math.max(0, stats.totalPairsChecked - pendingCount);
  const verifiedNewPairs = Math.max(0, stats.cacheMisses - pendingCount);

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
              {pendingCount > 0
                ? `${verifiedNewPairs}/${stats.cacheMisses}`
                : stats.cacheMisses}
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
  initialStagedOcrItems?: ExtractedPrescriptionDrug[] | null;
  initialBatchProgress?: { completed: number; total: number } | null;
  initialBatchWasStopped?: boolean;
  initialAccessNotice?: MappedInteractionApiError | null;
}

export function InteractionCheckerWorkspace({
  initialItems = [],
  initialResult = null,
  initialStagedOcrItems = null,
  initialBatchProgress = null,
  initialBatchWasStopped = false,
  initialAccessNotice = null,
}: InteractionCheckerWorkspaceProps = {}) {
  const router = useRouter();
  const {
    user,
    hasByokKey,
    maskedByokKey,
    byokModalOpen,
    getFeatureQuota,
    updateFeatureQuota,
    refreshAccount,
    openByokModal,
  } = useAccount();

  const [items, setItems] =
    React.useState<InteractionBuilderItem[]>(initialItems);
  const [builderFeedback, setBuilderFeedback] = React.useState<{
    tone: "info" | "warning";
    message: string;
  } | null>(null);
  const [isChecking, setIsChecking] = React.useState(false);
  const [loadingStageIndex, setLoadingStageIndex] = React.useState(0);
  const [result, setResult] = React.useState<InteractionCheckResponse | null>(
    initialResult,
  );
  const [hasUnsyncedListChange, setHasUnsyncedListChange] =
    React.useState(false);
  const [accessNotice, setAccessNotice] =
    React.useState<MappedInteractionApiError | null>(initialAccessNotice);
  const [byokMaskedAtError, setByokMaskedAtError] = React.useState<
    string | null
  >(null);
  const [byokNoticeSource, setByokNoticeSource] = React.useState<
    "interaction" | "ocr" | null
  >(null);
  const [retryingPairKey, setRetryingPairKey] = React.useState<string | null>(
    null,
  );
  const [showNoneSection, setShowNoneSection] = React.useState(false);
  const [copiedSummary, setCopiedSummary] = React.useState(false);

  // State OCR Screenshot Resep (WAJIB HITL via ConfirmationDrugList)
  const [isExtractingOcr, setIsExtractingOcr] = React.useState(false);
  const isExtractingOcrRef = React.useRef(false);
  const [ocrError, setOcrError] = React.useState<string | null>(null);
  const [stagedOcrItems, setStagedOcrItems] = React.useState<
    ExtractedPrescriptionDrug[] | null
  >(initialStagedOcrItems);
  const [ocrSessionId, setOcrSessionId] = React.useState(0);

  // State Progressive Batching & Tombol Hentikan
  const [isBatching, setIsBatching] = React.useState(
    Boolean(initialBatchProgress),
  );
  const [batchProgress, setBatchProgress] = React.useState<{
    completed: number;
    total: number;
  } | null>(initialBatchProgress);
  const [batchWasStopped, setBatchWasStopped] = React.useState(
    initialBatchWasStopped,
  );
  const batchAbortControllerRef = React.useRef<AbortController | null>(null);

  // Deteksi murni saat pengguna baru saja menyimpan/memperbarui kunci BYOK setelah terkena gatekeeper
  const isByokRestored =
    accessNotice?.type === "byok_required" &&
    hasByokKey &&
    (!accessNotice.isInvalidKey || maskedByokKey !== byokMaskedAtError);

  const effectiveOcrError =
    byokNoticeSource === "ocr" && isByokRestored ? null : ocrError;

  const abortActiveBatch = React.useCallback(() => {
    const activeController = batchAbortControllerRef.current;
    batchAbortControllerRef.current = null;
    activeController?.abort();
  }, []);

  React.useEffect(() => {
    return () => {
      const activeController = batchAbortControllerRef.current;
      batchAbortControllerRef.current = null;
      activeController?.abort();
    };
  }, []);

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
      const next = addInteractionBuilderItem(items, candidate);
      if (!next.ok) {
        setBuilderFeedback({ tone: "warning", message: next.message });
        return;
      }
      setItems(next.items);
      setBuilderFeedback(null);
      if (result) {
        setHasUnsyncedListChange(true);
      }
    },
    [items, result],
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

  const handleStopBatch = React.useCallback(() => {
    if (!isBatching) return;
    // Biarkan ref tetap terikat hingga loop berakhir agar catch/finally mengenali
    // penghentian oleh pengguna dan tetap mempertahankan hasil parsial yang sudah masuk.
    batchAbortControllerRef.current?.abort();
    setIsBatching(false);
    setBatchProgress(null);
    setBatchWasStopped(true);
  }, [isBatching]);

  const handleClearList = React.useCallback(() => {
    abortActiveBatch();
    setItems([]);
    setBuilderFeedback(null);
    setResult(null);
    setAccessNotice(null);
    setByokMaskedAtError(null);
    setByokNoticeSource(null);
    setHasUnsyncedListChange(false);
    setShowNoneSection(false);
    setIsBatching(false);
    setBatchProgress(null);
    setBatchWasStopped(false);
    setStagedOcrItems(null);
    setOcrError(null);
  }, [abortActiveBatch]);

  const handleApplyPreset = React.useCallback(
    (preset: QuickInteractionPreset) => {
      abortActiveBatch();
      setItems([...preset.items]);
      setBuilderFeedback(null);
      setAccessNotice(null);
      setByokMaskedAtError(null);
      setByokNoticeSource(null);
      setResult(null);
      setHasUnsyncedListChange(false);
      setShowNoneSection(false);
      setIsBatching(false);
      setBatchProgress(null);
      setBatchWasStopped(false);
      setStagedOcrItems(null);
      setOcrError(null);
    },
    [abortActiveBatch],
  );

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

  const handlePrescriptionImageFile = React.useCallback(
    async (rawFile: File) => {
      if (
        isExtractingOcrRef.current ||
        isExtractingOcr ||
        isChecking ||
        isBatching
      ) {
        return;
      }

      const validation = validateClientPrescriptionFile(rawFile);
      if (!validation.ok) {
        setOcrError(validation.error);
        return;
      }

      isExtractingOcrRef.current = true;
      setIsExtractingOcr(true);
      setOcrError(null);
      setBuilderFeedback(null);
      if (byokNoticeSource === "ocr") {
        setAccessNotice(null);
        setByokMaskedAtError(null);
        setByokNoticeSource(null);
      }

      try {
        const preparedFile = await preparePrescriptionImageForUpload(rawFile);
        const formData = new FormData();
        formData.append("image", preparedFile);

        const response = await fetch("/api/ai/prescription-ocr", {
          method: "POST",
          headers: buildAiRequestHeaders(),
          body: formData,
          cache: "no-store",
        });

        const payload = (await response.json().catch(() => ({}))) as
          | {
              isPrescription?: boolean;
              items?: ExtractedPrescriptionDrug[];
              aiAccessUsed?: boolean;
              quota?: DailyFeatureQuotaSnapshot | null;
            }
          | InteractionApiErrorPayload;

        if (!response.ok) {
          const mapped = mapPrescriptionOcrApiError(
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
            setOcrError(mapped.message);
            return;
          }

          if (mapped.type === "byok_required") {
            setByokMaskedAtError(maskedByokKey);
            setByokNoticeSource("ocr");
            setAccessNotice(mapped);
            setOcrError(mapped.message);
            return;
          }

          setOcrError(mapped.message);
          return;
        }

        const ocrData = payload as {
          isPrescription?: boolean;
          items?: ExtractedPrescriptionDrug[];
          aiAccessUsed?: boolean;
          quota?: DailyFeatureQuotaSnapshot | null;
        };

        if (ocrData.quota) {
          updateFeatureQuota(ocrData.quota);
        } else if (ocrData.aiAccessUsed) {
          void refreshAccount();
        }

        const extractedItems = Array.isArray(ocrData.items)
          ? ocrData.items
          : [];
        if (!ocrData.isPrescription || extractedItems.length === 0) {
          setStagedOcrItems(null);
          setOcrError(
            "Tidak ditemukan daftar nama obat yang terbaca jelas pada gambar tersebut. Gunakan screenshot e-resep yang fokus pada daftar obat atau tambahkan secara manual.",
          );
          return;
        }

        // WAJIB HITL (AGENTS.md §4.6): hentikan di panel konfirmasi, jangan jalankan interaksi otomatis.
        setOcrSessionId((prev) => prev + 1);
        setStagedOcrItems(extractedItems);
        setOcrError(null);
      } catch {
        setOcrError(
          "Koneksi terputus saat membaca screenshot resep. Periksa jaringan internet Anda lalu coba kembali.",
        );
      } finally {
        isExtractingOcrRef.current = false;
        setIsExtractingOcr(false);
      }
    },
    [
      byokNoticeSource,
      handleUnauthorized,
      isBatching,
      isChecking,
      isExtractingOcr,
      maskedByokKey,
      refreshAccount,
      updateFeatureQuota,
    ],
  );

  // Listener Ctrl+V Global untuk menempel screenshot resep langsung dari clipboard
  React.useEffect(() => {
    function onWindowPaste(event: ClipboardEvent) {
      if (
        byokModalOpen ||
        isExtractingOcrRef.current ||
        isExtractingOcr ||
        isChecking ||
        isBatching
      ) {
        return;
      }

      const imageFile = extractImageFileFromClipboardData(event.clipboardData);
      if (!imageFile) {
        return;
      }

      event.preventDefault();
      void handlePrescriptionImageFile(imageFile);
    }

    window.addEventListener("paste", onWindowPaste);
    return () => {
      window.removeEventListener("paste", onWindowPaste);
    };
  }, [
    byokModalOpen,
    handlePrescriptionImageFile,
    isBatching,
    isChecking,
    isExtractingOcr,
  ]);

  const handleConfirmOcrList = React.useCallback(
    (confirmed: ExtractedPrescriptionDrug[], mode: "append" | "replace") => {
      const mapped = confirmed
        .map(toBuilderItemFromExtractedDrug)
        .filter((item): item is InteractionBuilderItem => item !== null);

      const bulk = addInteractionBuilderItemsBulk(items, mapped, mode);
      setItems(bulk.items);
      setStagedOcrItems(null);
      setOcrError(null);
      if (result) {
        setHasUnsyncedListChange(true);
      }

      if (mode === "replace") {
        const capNote =
          bulk.truncatedByCapCount > 0
            ? ` (${bulk.truncatedByCapCount} melebihi batas ${MAX_INTERACTION_DRUGS} obat dilewati.)`
            : "";
        setBuilderFeedback({
          tone: bulk.addedCount > 0 ? "info" : "warning",
          message:
            bulk.addedCount > 0
              ? `Daftar obat diganti dengan ${bulk.addedCount} obat dari screenshot. Tekan Periksa Interaksi untuk memulai.${capNote}`
              : "Tidak ada nama obat valid dari hasil bacaan yang dapat dimasukkan.",
        });
        return;
      }

      if (bulk.addedCount > 0) {
        const notes: string[] = [];
        if (bulk.skippedDuplicateCount > 0) {
          notes.push(`${bulk.skippedDuplicateCount} duplikat dilewati`);
        }
        if (bulk.truncatedByCapCount > 0) {
          notes.push(
            `${bulk.truncatedByCapCount} melebihi batas ${MAX_INTERACTION_DRUGS} obat`,
          );
        }
        const suffix = notes.length > 0 ? ` (${notes.join(", ")}.)` : "";
        setBuilderFeedback({
          tone: "info",
          message: `${bulk.addedCount} obat dari screenshot ditambahkan ke daftar. Tekan Periksa Interaksi untuk memulai.${suffix}`,
        });
      } else if (
        bulk.truncatedByCapCount > 0 &&
        bulk.skippedDuplicateCount === 0
      ) {
        setBuilderFeedback({
          tone: "warning",
          message: `Daftar sudah mencapai batas maksimal ${MAX_INTERACTION_DRUGS} obat.`,
        });
      } else {
        setBuilderFeedback({
          tone: "warning",
          message: "Semua obat dari screenshot sudah ada di dalam daftar.",
        });
      }
    },
    [items, result],
  );

  const handleConfirmOcrAppend = React.useCallback(
    (confirmed: ExtractedPrescriptionDrug[]) => {
      handleConfirmOcrList(confirmed, "append");
    },
    [handleConfirmOcrList],
  );

  const handleConfirmOcrReplace = React.useCallback(
    (confirmed: ExtractedPrescriptionDrug[]) => {
      handleConfirmOcrList(confirmed, "replace");
    },
    [handleConfirmOcrList],
  );

  const handleCancelOcr = React.useCallback(() => {
    setStagedOcrItems(null);
  }, []);

  const handleRunCheck = React.useCallback(async () => {
    if (
      items.length < MIN_INTERACTION_DRUGS ||
      items.length > MAX_INTERACTION_DRUGS ||
      isChecking ||
      isBatching ||
      isExtractingOcr
    ) {
      return;
    }

    abortActiveBatch();
    setLoadingStageIndex(0);
    setIsChecking(true);
    setIsBatching(false);
    setBatchProgress(null);
    setBatchWasStopped(false);
    setBuilderFeedback(null);
    setAccessNotice(null);
    setByokMaskedAtError(null);
    setByokNoticeSource(null);
    setCopiedSummary(false);

    try {
      const response = await fetch("/api/interactions/check", {
        method: "POST",
        headers: buildAiRequestHeaders({
          "Content-Type": "application/json",
        }),
        body: JSON.stringify({
          ...toInteractionCheckPayload(items),
          batchMode: "progressive",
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
          setByokNoticeSource("interaction");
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
      // Kuota Cek Interaksi dipotong 1x di endpoint awal, bukan per chunk batch
      syncQuotaAfterAiUse(sortedResponse);

      const pendingPairs = sortedResponse.pendingPairs ?? [];
      const continuationToken = sortedResponse.continuationToken ?? null;

      if (pendingPairs.length > 0 && continuationToken) {
        const controller = new AbortController();
        batchAbortControllerRef.current = controller;

        // Keluar dari skeleton agar duplikasi & hasil cache instan langsung terlihat
        setIsChecking(false);
        setLoadingStageIndex(0);
        setIsBatching(true);
        setBatchProgress({ completed: 0, total: pendingPairs.length });

        const loopOutcome = await runProgressiveInteractionBatchLoop({
          pendingPairs,
          continuationToken,
          batchSize: sortedResponse.batchSize,
          signal: controller.signal,
          onChunkSuccess: (outcomes, completed, total) => {
            if (batchAbortControllerRef.current !== controller) return;
            setResult((prev) =>
              prev
                ? mergeBatchResultsIntoInteractionResponse(prev, outcomes)
                : prev,
            );
            setBatchProgress({ completed, total });
          },
        });

        if (batchAbortControllerRef.current !== controller) {
          return;
        }

        batchAbortControllerRef.current = null;
        setIsBatching(false);
        setBatchProgress(null);

        if (loopOutcome.status === "completed") {
          setBatchWasStopped(false);
        } else if (loopOutcome.status === "aborted") {
          setBatchWasStopped(true);
        } else if (loopOutcome.status === "auth_required") {
          handleUnauthorized();
        } else if (loopOutcome.status === "error") {
          if (loopOutcome.mappedError.type === "byok_required") {
            setByokMaskedAtError(maskedByokKey);
            setByokNoticeSource("interaction");
          }
          setAccessNotice(loopOutcome.mappedError);
          setBatchWasStopped(true);
        } else if (loopOutcome.status === "network_error") {
          setAccessNotice({
            type: "error",
            message:
              "Koneksi terputus saat melanjutkan verifikasi pasangan obat. Hasil yang sudah terverifikasi tetap ditampilkan.",
          });
          setBatchWasStopped(true);
        }
      }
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
    abortActiveBatch,
    handleUnauthorized,
    isBatching,
    isChecking,
    isExtractingOcr,
    items,
    maskedByokKey,
    refreshAccount,
    syncQuotaAfterAiUse,
    updateFeatureQuota,
  ]);

  const handleRetryUnverifiedPair = React.useCallback(
    async (target: InteractionPairOutcome) => {
      if (retryingPairKey !== null || isChecking || isBatching) return;

      setRetryingPairKey(target.pairKey);
      setAccessNotice(null);
      setByokMaskedAtError(null);
      setByokNoticeSource(null);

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
            setByokNoticeSource("interaction");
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
      isBatching,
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
    !isChecking &&
    !isBatching &&
    !isExtractingOcr;

  // Pastikan maksimal 1 tombol Primary (--brand-primary) dalam satu viewport (DESIGN.md §6.5)
  const hasByokPrimaryNotice =
    accessNotice?.type === "byok_required" && !isByokRestored;
  const hasOtherPrimaryCta = hasByokPrimaryNotice || stagedOcrItems !== null;
  const showAllClearBanner = shouldShowAllClearInteractionBanner({
    isBatching,
    batchWasStopped,
    result,
    notableCount: notableInteractions.length,
    noneCount: noneInteractions.length,
  });

  return (
    <div className="flex w-full flex-1 flex-col gap-5">
      {/* Header Ruang Kerja Ringkas */}
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex flex-col gap-1">
          <h1 className="text-balance text-2xl font-semibold tracking-tight text-foreground md:text-3xl">
            Cek Interaksi Obat
          </h1>
          <p className="max-w-[68ch] text-pretty text-sm leading-relaxed text-muted-foreground md:text-[15px]">
            Susun daftar obat pasien (termasuk resep polifarmasi) untuk
            mendeteksi duplikasi zat aktif serta interaksi mayor, moderat, dan
            minor berbasis referensi klinis terverifikasi.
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
        {/* PANEL KIRI — Penyusun Daftar Obat Polifarmasi & Screenshot Resep */}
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
                {items.length} obat
              </span>
            </div>

            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={items.length === 0 || isChecking || isExtractingOcr}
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

          <PrescriptionDropzone
            disabled={isChecking || isBatching}
            isExtracting={isExtractingOcr}
            onFileSelected={(file) => void handlePrescriptionImageFile(file)}
            errorMessage={effectiveOcrError}
          />

          <InteractionDrugPicker
            disabled={
              items.length >= MAX_INTERACTION_DRUGS ||
              isChecking ||
              isBatching ||
              isExtractingOcr
            }
            disabledPlaceholder={
              items.length >= MAX_INTERACTION_DRUGS
                ? `Batas maksimal ${MAX_INTERACTION_DRUGS} obat tercapai`
                : isExtractingOcr
                  ? "Membaca daftar obat dari screenshot..."
                  : "Menunggu pemeriksaan interaksi selesai..."
            }
            existingKeys={existingKeys}
            onSelectItem={handleAddItem}
            onUnauthorized={handleUnauthorized}
          />

          {stagedOcrItems !== null ? (
            <ConfirmationDrugList
              key={ocrSessionId}
              items={stagedOcrItems}
              existingDrugCount={items.length}
              onConfirmAppend={handleConfirmOcrAppend}
              onConfirmReplace={handleConfirmOcrReplace}
              onCancel={handleCancelOcr}
            />
          ) : null}

          {builderFeedback ? (
            <p
              role="status"
              aria-live="polite"
              className={cn(
                "flex items-start gap-1.5 rounded-lg border px-3 py-2 text-xs leading-relaxed",
                builderFeedback.tone === "info"
                  ? "border-clinical-info-border bg-clinical-info-bg text-clinical-info-foreground"
                  : "border-clinical-warning-border bg-clinical-warning-bg text-clinical-warning-foreground",
              )}
            >
              {builderFeedback.tone === "info" ? (
                <Info
                  className="mt-0.5 size-3.5 shrink-0"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              ) : (
                <AlertCircle
                  className="mt-0.5 size-3.5 shrink-0"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              )}
              <span>{builderFeedback.message}</span>
            </p>
          ) : null}

          {/* Daftar Obat Terpilih */}
          {items.length > 0 ? (
            <ul
              aria-label="Daftar obat terpilih untuk cek interaksi"
              className="flex max-h-[420px] flex-col gap-2 overflow-y-auto pr-1"
            >
              {items.map((item, idx) => (
                <SelectedDrugRow
                  key={item.key}
                  item={item}
                  index={idx}
                  disabled={isChecking || isBatching || isExtractingOcr}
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
                obat lewat screenshot resep (Ctrl+V), pencarian katalog, atau
                pilih contoh cepat di panel sebelah.
              </p>
            </div>
          )}

          {/* Aksi Utama — Maksimal 1 Tombol Primary per Viewport */}
          <div className="flex flex-col gap-2 border-t border-border pt-3.5">
            <Button
              type="button"
              variant={hasOtherPrimaryCta ? "outline" : "default"}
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
              ) : isBatching ? (
                <>
                  <Loader2
                    className="size-4 animate-spin motion-reduce:animate-none"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <span>Melanjutkan Verifikasi...</span>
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
            ) : hasUnsyncedListChange && !isChecking && !isBatching ? (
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
                {byokNoticeSource === "ocr" ? (
                  <>
                    Kunci API pribadi tersimpan di browser Anda. Tempel atau
                    unggah ulang screenshot resep untuk membaca daftar obat.
                  </>
                ) : (
                  <>
                    Kunci API pribadi tersimpan di browser Anda. Daftar obat
                    tetap utuh — tekan <strong>Periksa Interaksi</strong> untuk
                    melanjutkan skrining.
                  </>
                )}
              </span>
            </div>
          ) : null}

          {/* Gatekeeper BYOK / Kuota Harian / Error */}
          {accessNotice?.type === "byok_required" && !isByokRestored ? (
            <InteractionByokGateNotice
              message={accessNotice.message}
              isInvalidKey={accessNotice.isInvalidKey}
              actionHint={
                byokNoticeSource === "ocr"
                  ? "Daftar obat yang sudah Anda susun tetap tersimpan. Setelah kunci aktif, tempel atau unggah ulang screenshot resep Anda."
                  : undefined
              }
              ctaVariant={stagedOcrItems !== null ? "outline" : "default"}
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
                    Susun atau Tempel Screenshot Resep
                  </p>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    Tempel screenshot e-resep dengan Ctrl+V, unggah gambar,
                    atau cari merek lokal, zat aktif generik, dan obat manual.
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

              {/* Status Progres Batch Polifarmasi + Tombol Hentikan */}
              {isBatching && batchProgress ? (
                <ProgressiveBatchStatusCard
                  completed={batchProgress.completed}
                  total={batchProgress.total}
                  onStop={handleStopBatch}
                />
              ) : null}

              {/* Catatan Netral Bila Batch Dihentikan Sebelum Selesai */}
              {!isBatching &&
              batchWasStopped &&
              (result.pendingPairs?.length ?? 0) > 0 ? (
                <section
                  role="status"
                  aria-live="polite"
                  className="flex items-start gap-2.5 rounded-xl border border-border bg-muted/40 px-4 py-3 text-xs leading-relaxed text-muted-foreground"
                >
                  <Info
                    className="mt-0.5 size-4 shrink-0 text-foreground"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <span>
                    Pemeriksaan bertahap dihentikan sebelum selesai. Sisa{" "}
                    <span className="font-mono font-semibold tabular-nums text-foreground">
                      {result.pendingPairs?.length}
                    </span>{" "}
                    pasangan yang belum dicek tidak ditampilkan. Pasangan yang
                    sudah selesai telah tersimpan di cache — tekan{" "}
                    <strong className="font-medium text-foreground">
                      Periksa Interaksi
                    </strong>{" "}
                    lagi kapan saja untuk melanjutkan.
                  </span>
                </section>
              ) : null}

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

              {/* Status Aman Ringkas bila seluruh pasangan sudah selesai dan 0 Duplikasi & 0 Signifikan/Unverified */}
              {showAllClearBanner ? (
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
