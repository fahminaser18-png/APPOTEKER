"use client";

import * as React from "react";
import {
  Check,
  Clock,
  Copy,
  Database,
  FlaskConical,
  KeyRound,
  Layers,
  Loader2,
  Pill,
  ShieldCheck,
  Square,
  X,
} from "lucide-react";
import {
  mapInteractionApiError,
  type InteractionApiErrorPayload,
  type InteractionBuilderItem,
  type MappedInteractionApiError,
} from "@/components/clinical/interaction-helpers";
import { Button } from "@/components/ui/button";
import { buildAiRequestHeaders } from "@/lib/client/byok-storage";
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
  "Memeriksa data interaksi tersimpan dan memverifikasi referensi Drugs.com...",
  "Mengevaluasi mekanisme, dampak klinis, serta rekomendasi manajemen apoteker...",
  "Menyelesaikan verifikasi referensi klinis pasangan obat baru...",
] as const;

export const OCR_GENERIC_ERROR_MESSAGE =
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
      dotClass: "bg-clinical-danger",
      activeClass:
        "border-clinical-danger-border bg-clinical-danger-bg text-clinical-danger-foreground",
    },
    {
      id: "moderate",
      label: "Moderate",
      value: stats.moderateCount,
      dotClass: "bg-clinical-warning",
      activeClass:
        "border-clinical-warning-border bg-clinical-warning-bg text-clinical-warning-foreground",
    },
    {
      id: "minor",
      label: "Minor",
      value: stats.minorCount,
      dotClass: "bg-clinical-info",
      activeClass:
        "border-clinical-info-border bg-clinical-info-bg text-clinical-info-foreground",
    },
    {
      id: "duplications",
      label: "Duplikasi",
      value: stats.duplicationCount,
      dotClass: "bg-clinical-danger",
      activeClass:
        "border-clinical-danger-border bg-clinical-danger-bg text-clinical-danger-foreground",
    },
    {
      id: "unverified",
      label: "Belum Terverifikasi",
      value: stats.unverifiedCount,
      dotClass: "bg-clinical-warning",
      activeClass:
        "border-dashed border-clinical-warning-border bg-clinical-warning-bg text-clinical-warning-foreground",
    },
  ] as const;

  return (
    <section
      aria-label="Ringkasan metrik skrining interaksi"
      className="flex flex-col overflow-hidden rounded-xl border border-border bg-card"
    >
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-border bg-muted/25 px-4 py-3 md:px-5">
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
          className="min-h-11 gap-2 bg-card px-3.5 text-xs font-medium md:min-h-9"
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
      <dl className="grid grid-cols-2 gap-2.5 p-4 sm:grid-cols-5 md:p-5">
        {metricTiles.map((tile) => (
          <div
            key={tile.id}
            data-metric={tile.id}
            className={cn(
              "flex flex-col justify-between gap-2 rounded-lg border px-3 py-2.5",
              tile.value > 0
                ? tile.activeClass
                : "border-border bg-muted/35 text-muted-foreground",
            )}
          >
            <dt className="inline-flex items-center gap-1.5 text-[11px] font-medium leading-tight">
              <span
                aria-hidden="true"
                className={cn(
                  "size-1.5 shrink-0 rounded-full",
                  tile.value > 0 ? tile.dotClass : "bg-muted-foreground/40",
                )}
              />
              <span className="truncate">{tile.label}</span>
            </dt>
            <dd
              className={cn(
                "font-mono text-2xl font-semibold leading-none tabular-nums",
                tile.value === 0 && "text-foreground/70",
              )}
            >
              {tile.value}
            </dd>
          </div>
        ))}
      </dl>

      {/* Bar Transparansi Efisiensi Cache & Sumber */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-border bg-muted/20 px-4 py-2.5 text-xs text-muted-foreground md:px-5">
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

export function ScreeningLoadingSkeleton({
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
    <li className="flex items-start justify-between gap-2.5 rounded-xl border border-border bg-background/70 px-3 py-2.5 transition-colors duration-150 hover:border-brand-primary/40 hover:bg-card">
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
