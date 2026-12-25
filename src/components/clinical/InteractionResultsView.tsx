"use client";

import Link from "next/link";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowLeftRight,
  CheckCircle2,
  ChevronDown,
  Info,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
import { DuplicationAlertCard } from "@/components/clinical/DuplicationAlertCard";
import { MIN_INTERACTION_DRUGS } from "@/components/clinical/interaction-helpers";
import { useInteractionSession } from "@/components/clinical/interaction-session-context";
import { InteractionCard } from "@/components/clinical/InteractionCard";
import {
  InteractionByokGateNotice,
  InteractionMetricBar,
  InteractionQuotaExceededNotice,
  ProgressiveBatchStatusCard,
  ScreeningLoadingSkeleton,
} from "@/components/clinical/InteractionSharedCards";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function InteractionResultsView() {
  const {
    items,
    isChecking,
    loadingStageText,
    result,
    hasUnsyncedListChange,
    accessNotice,
    isByokRestored,
    byokNoticeSource,
    retryingPairKey,
    showNoneSection,
    setShowNoneSection,
    copiedSummary,
    isBatching,
    batchProgress,
    batchWasStopped,
    notableInteractions,
    noneInteractions,
    canCheck,
    showAllClearBanner,
    openByokModal,
    handleRunCheck,
    handleStopBatch,
    handleRetryUnverifiedPair,
    handleCopySummary,
  } = useInteractionSession();

  const hasAnyActiveState =
    isChecking || isBatching || result !== null || accessNotice !== null;

  if (!hasAnyActiveState) {
    const hasEnoughDrugs = items.length >= MIN_INTERACTION_DRUGS;

    return (
      <section
        aria-labelledby="hasil-kosong-heading"
        className="flex flex-col items-start gap-4 rounded-xl border border-border bg-card p-6 shadow-[0_1px_2px_rgba(0,0,0,0.04)] dark:shadow-none"
      >
        <div className="flex items-start gap-3">
          <ArrowLeftRight
            className="mt-1 size-4 shrink-0 text-muted-foreground"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <div className="flex flex-col gap-1">
            <h1
              id="hasil-kosong-heading"
              className="text-lg font-medium text-foreground md:text-xl"
            >
              {hasEnoughDrugs
                ? "Daftar Obat Siap Diperiksa"
                : "Belum Ada Hasil Skrining Interaksi"}
            </h1>
            <p className="max-w-[68ch] text-sm leading-relaxed text-text-secondary">
              {hasEnoughDrugs ? (
                <>
                  Saat ini terdapat{" "}
                  <span className="font-mono font-medium tabular-nums text-foreground">
                    {items.length}
                  </span>{" "}
                  obat di daftar Anda. Tekan tombol di bawah untuk memulai
                  skrining interaksi obat.
                </>
              ) : (
                "Susun minimal 2 obat pada halaman Susun Obat terlebih dahulu untuk melihat analisis duplikasi zat aktif serta interaksi mayor, moderat, dan minor."
              )}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
          {hasEnoughDrugs ? (
            <>
              <Button
                type="button"
                disabled={!canCheck}
                onClick={() => void handleRunCheck()}
                className="h-10 gap-2 px-4"
              >
                <ArrowLeftRight
                  className="size-4"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
                <span>Periksa Interaksi Sekarang</span>
              </Button>
              <Button asChild variant="outline" className="h-10 gap-2 px-4">
                <Link href="/interaksi">
                  <ArrowLeft className="size-4" strokeWidth={1.5} aria-hidden="true" />
                  <span>Ubah Daftar Obat</span>
                </Link>
              </Button>
            </>
          ) : (
            <Button asChild className="h-10 gap-2 px-4">
              <Link href="/interaksi">
                <ArrowLeft className="size-4" strokeWidth={1.5} aria-hidden="true" />
                <span>Susun Daftar Obat</span>
              </Link>
            </Button>
          )}
        </div>
      </section>
    );
  }

  const showByokGate =
    accessNotice?.type === "byok_required" && !isByokRestored;
  const showByokRestoredAction =
    isByokRestored &&
    byokNoticeSource !== "ocr" &&
    items.length >= MIN_INTERACTION_DRUGS &&
    !isChecking &&
    !isBatching;
  const showRecheckButton =
    hasUnsyncedListChange &&
    !isChecking &&
    !isBatching &&
    items.length >= MIN_INTERACTION_DRUGS;

  const recheckButtonVariant =
    showByokGate || showByokRestoredAction ? "outline" : "default";

  return (
    <div className="flex w-full flex-1 flex-col gap-6">
      {/* Header & Single Clean Edit Action (duplicate link removed) */}
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex flex-col gap-2">
          <h1 className="text-balance text-[28px] leading-[1.15] font-medium text-foreground md:text-[32px]">
            Hasil skrining interaksi
          </h1>
          <p className="max-w-[68ch] text-pretty text-sm leading-relaxed text-text-secondary">
            Temuan diurutkan mulai dari duplikasi zat aktif, interaksi Major,
            Moderate, hingga Minor
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Button
            asChild
            variant="outline"
            className="min-h-11 gap-2 px-4 text-xs font-medium md:min-h-9"
          >
            <Link href="/interaksi">
              <ArrowLeft className="size-4" strokeWidth={1.5} aria-hidden="true" />
              <span>Ubah Daftar Obat</span>
            </Link>
          </Button>

          {showRecheckButton ? (
            <Button
              type="button"
              variant={recheckButtonVariant}
              disabled={!canCheck}
              onClick={() => void handleRunCheck()}
              className="min-h-11 gap-2 px-4 text-xs font-medium md:min-h-9"
            >
              <RefreshCw className="size-4" strokeWidth={1.5} aria-hidden="true" />
              <span>Periksa ulang</span>
            </Button>
          ) : null}
        </div>
      </header>

      {/* Checked Drug Strip */}
      {items.length > 0 ? (
        <section
          aria-label="Daftar obat yang sedang diperiksa"
          className="flex flex-wrap items-center gap-2 border-b border-border pb-4"
        >
          <span className="text-xs font-medium text-muted-foreground">
            Obat Diperiksa (
            <span className="font-mono tabular-nums text-foreground">
              {items.length}
            </span>
            )
          </span>
          <ul className="flex flex-wrap items-center gap-2">
            {items.map((item) => (
              <li
                key={item.key}
                className="inline-flex items-center rounded-md border border-border bg-card px-2 py-1 text-xs font-medium text-foreground"
              >
                {item.label}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* BYOK Restored */}
      {isByokRestored ? (
        <div
          role="status"
          aria-live="polite"
          className="flex flex-col gap-3 rounded-xl border border-clinical-safe-border bg-clinical-safe-bg px-4 py-3 text-xs leading-relaxed text-clinical-safe-foreground sm:flex-row sm:items-center sm:justify-between sm:text-sm"
        >
          <div className="flex items-start gap-3">
            <CheckCircle2
              className="mt-0.5 size-4 shrink-0"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <span>
              Kunci API pribadi tersimpan di browser Anda. Daftar obat tetap
              utuh — lanjutkan pemeriksaan interaksi sekarang.
            </span>
          </div>

          {showByokRestoredAction ? (
            <Button
              type="button"
              onClick={() => void handleRunCheck()}
              className="h-9 shrink-0 gap-2 px-4 text-xs font-medium"
            >
              <ArrowLeftRight
                className="size-4"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <span>Periksa Interaksi</span>
            </Button>
          ) : null}
        </div>
      ) : null}

      {/* Gatekeeper Notices */}
      {showByokGate && accessNotice?.type === "byok_required" ? (
        <InteractionByokGateNotice
          message={accessNotice.message}
          isInvalidKey={accessNotice.isInvalidKey}
          ctaVariant="default"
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
          className="flex items-start gap-3 rounded-xl border border-clinical-danger-border bg-clinical-danger-bg px-4 py-3 text-sm text-clinical-danger-foreground"
        >
          <ShieldAlert
            className="mt-0.5 size-4 shrink-0"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <span>{accessNotice.message}</span>
        </div>
      ) : null}

      {isChecking ? (
        <ScreeningLoadingSkeleton
          stageText={loadingStageText}
          drugCount={items.length}
        />
      ) : null}

      {!isChecking && result ? (
        <div className="flex flex-col gap-5">
          {/* Moment 2 — Interaction Triage Bar */}
          <InteractionMetricBar
            result={result}
            copiedSummary={copiedSummary}
            onCopySummary={() => void handleCopySummary()}
          />

          {isBatching && batchProgress ? (
            <ProgressiveBatchStatusCard
              completed={batchProgress.completed}
              total={batchProgress.total}
              onStop={handleStopBatch}
            />
          ) : null}

          {!isBatching &&
          batchWasStopped &&
          (result.pendingPairs?.length ?? 0) > 0 ? (
            <section
              role="status"
              aria-live="polite"
              className="flex items-start gap-3 rounded-xl border border-border bg-muted/50 px-4 py-3 text-xs leading-relaxed text-text-secondary"
            >
              <Info
                className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <span>
                Pemeriksaan bertahap dihentikan sebelum selesai. Sisa{" "}
                <span className="font-mono font-medium tabular-nums text-foreground">
                  {result.pendingPairs?.length}
                </span>{" "}
                pasangan yang belum dicek tidak ditampilkan. Pasangan yang sudah
                selesai tersimpan di cache — kembali ke daftar atau tekan{" "}
                <span className="font-medium text-foreground">
                  Periksa Interaksi
                </span>{" "}
                lagi kapan saja untuk melanjutkan.
              </span>
            </section>
          ) : null}

          {result.unresolvedItems.length > 0 ? (
            <section
              role="status"
              aria-label="Obat yang belum dapat dipetakan"
              className="flex flex-col gap-2 rounded-xl border border-clinical-warning-border border-l-2 border-l-clinical-warning bg-clinical-warning-bg p-4 text-xs text-clinical-warning-foreground"
            >
              <div className="flex items-center gap-2 font-medium">
                <AlertTriangle
                  className="size-4 shrink-0"
                  strokeWidth={1.5}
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

          {/* Active Ingredient Duplications */}
          {result.duplications.length > 0 ? (
            <section
              aria-labelledby="duplikasi-heading"
              className="flex flex-col gap-3"
            >
              <div className="flex items-baseline justify-between gap-2">
                <h2
                  id="duplikasi-heading"
                  className="text-sm font-medium text-clinical-danger-foreground"
                >
                  Peringatan duplikasi zat aktif
                </h2>
                <span className="font-mono text-xs tabular-nums text-clinical-danger-foreground">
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

          {/* All Clear Banner */}
          {showAllClearBanner ? (
            <section
              role="status"
              className="flex items-start gap-3 rounded-xl border border-clinical-safe-border border-l-2 border-l-clinical-safe bg-clinical-safe-bg p-5"
            >
              <CheckCircle2
                className="mt-0.5 size-4 shrink-0 text-clinical-safe-foreground"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <div className="flex flex-col gap-1">
                <h2 className="text-sm font-medium text-clinical-safe-foreground">
                  Tidak Ditemukan Interaksi Klinis Bermakna
                </h2>
                <p className="max-w-[68ch] text-xs leading-relaxed text-foreground sm:text-sm">
                  Seluruh{" "}
                  <span className="font-mono font-medium tabular-nums">
                    {noneInteractions.length}
                  </span>{" "}
                  pasangan zat aktif yang diperiksa tidak menunjukkan interaksi
                  bermakna maupun duplikasi terapi pada referensi klinis. Tetap
                  sesuaikan penilaian dengan kondisi organ dan riwayat pasien.
                </p>
              </div>
            </section>
          ) : null}

          {/* Notable Interactions */}
          {notableInteractions.length > 0 ? (
            <section
              aria-labelledby="interaksi-terdeteksi-heading"
              className="flex flex-col gap-3"
            >
              <div className="flex items-baseline justify-between gap-2">
                <h2
                  id="interaksi-terdeteksi-heading"
                  className="text-sm font-medium text-foreground"
                >
                  Interaksi &amp; verifikasi klinis
                </h2>
                <span className="font-mono text-xs tabular-nums text-muted-foreground">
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

          {/* Collapsible None Interactions */}
          {noneInteractions.length > 0 ? (
            <section
              aria-labelledby="tanpa-interaksi-heading"
              className="rounded-xl border border-border bg-card shadow-[0_1px_2px_rgba(0,0,0,0.04)] dark:shadow-none"
            >
              <button
                type="button"
                onClick={() => setShowNoneSection((prev) => !prev)}
                aria-expanded={showNoneSection}
                className="flex min-h-11 w-full items-center justify-between gap-3 rounded-xl px-5 py-3 text-left transition-colors duration-150 ease-unslop outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/40"
              >
                <span className="flex items-center gap-2">
                  <span
                    aria-hidden="true"
                    className="size-1.5 shrink-0 rounded-full bg-clinical-safe"
                  />
                  <span
                    id="tanpa-interaksi-heading"
                    className="text-sm font-medium text-foreground"
                  >
                    Tidak Ditemukan Interaksi
                  </span>
                  <span className="font-mono text-xs tabular-nums text-muted-foreground">
                    {noneInteractions.length}
                  </span>
                </span>

                <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                  <span>{showNoneSection ? "Tutup" : "Tampilkan"}</span>
                  <ChevronDown
                    className={cn(
                      "size-4 transition-transform duration-150 ease-unslop",
                      showNoneSection && "rotate-180",
                    )}
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                </span>
              </button>

              {showNoneSection ? (
                <div className="flex flex-col gap-3 border-t border-border p-5">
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
  );
}
