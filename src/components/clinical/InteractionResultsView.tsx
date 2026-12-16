"use client";

import Link from "next/link";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowLeftRight,
  CheckCircle2,
  ChevronDown,
  FlaskConical,
  Info,
  Pill,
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

  // Guard akses langsung (mis. hard refresh F5 atau dibuka tanpa menjalankan skrining)
  if (!hasAnyActiveState) {
    const hasEnoughDrugs = items.length >= MIN_INTERACTION_DRUGS;

    return (
      <section
        aria-labelledby="hasil-kosong-heading"
        className="flex flex-col items-start gap-4 rounded-xl border border-border bg-card p-5 md:p-6"
      >
        <div className="flex items-start gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-brand-primary">
            <ArrowLeftRight
              className="size-5"
              strokeWidth={1.75}
              aria-hidden="true"
            />
          </span>
          <div className="flex flex-col gap-1">
            <h1
              id="hasil-kosong-heading"
              className="text-lg font-semibold tracking-tight text-foreground md:text-xl"
            >
              {hasEnoughDrugs
                ? "Daftar Obat Siap Diperiksa"
                : "Belum Ada Hasil Skrining Interaksi"}
            </h1>
            <p className="max-w-[68ch] text-sm leading-relaxed text-muted-foreground">
              {hasEnoughDrugs ? (
                <>
                  Saat ini terdapat{" "}
                  <span className="font-mono font-semibold tabular-nums text-foreground">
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
                className="h-11 gap-2 px-4 sm:h-10"
              >
                <ArrowLeftRight
                  className="size-4"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <span>Periksa Interaksi Sekarang</span>
              </Button>
              <Button
                asChild
                variant="outline"
                className="h-11 gap-2 px-4 sm:h-10"
              >
                <Link href="/interaksi">
                  <ArrowLeft
                    className="size-4"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <span>Ubah Daftar Obat</span>
                </Link>
              </Button>
            </>
          ) : (
            <Button asChild className="h-11 gap-2 px-4 sm:h-10">
              <Link href="/interaksi">
                <ArrowLeft
                  className="size-4"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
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

  // Pastikan maksimal 1 tombol Primary (--brand-primary) dalam satu viewport (DESIGN.md §6.5)
  const recheckButtonVariant =
    showByokGate || showByokRestoredAction ? "outline" : "default";

  return (
    <div className="flex w-full flex-1 flex-col gap-5">
      {/* Header & Bar Aksi Hasil */}
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex flex-col gap-1.5">
          <div>
            <Link
              href="/interaksi"
              className="inline-flex min-h-8 items-center gap-1.5 rounded-md text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <ArrowLeft
                className="size-3.5"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span>Ubah Daftar Obat</span>
            </Link>
          </div>
          <h1 className="text-balance text-2xl font-semibold tracking-tight text-foreground md:text-3xl">
            Hasil Skrining Interaksi
          </h1>
          <p className="max-w-[68ch] text-pretty text-sm leading-relaxed text-muted-foreground">
            Urutan temuan diprioritaskan mulai dari Duplikasi Zat Aktif,
            Interaksi Major, Moderate, hingga Minor.
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Button
            asChild
            variant="outline"
            className="min-h-11 gap-1.5 bg-card px-3.5 text-xs font-medium md:min-h-9"
          >
            <Link href="/interaksi">
              <ArrowLeft
                className="size-3.5"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span>Ubah Daftar Obat</span>
            </Link>
          </Button>

          {showRecheckButton ? (
            <Button
              type="button"
              variant={recheckButtonVariant}
              disabled={!canCheck}
              onClick={() => void handleRunCheck()}
              className="min-h-11 gap-1.5 px-3.5 text-xs font-semibold md:min-h-9"
            >
              <RefreshCw
                className="size-3.5"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span>Periksa Ulang</span>
            </Button>
          ) : null}
        </div>
      </header>

      {/* Strip Ringkas Daftar Obat yang Diperiksa */}
      {items.length > 0 ? (
        <section
          aria-label="Daftar obat yang sedang diperiksa"
          className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card px-4 py-3 md:px-5"
        >
          <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Obat Diperiksa (
            <span className="font-mono tabular-nums text-foreground">
              {items.length}
            </span>
            ):
          </span>
          <ul className="flex flex-wrap items-center gap-1.5">
            {items.map((item) => (
              <li
                key={item.key}
                className="inline-flex items-center gap-1.5 rounded-md border border-border bg-muted/40 px-2 py-0.5 text-xs font-medium text-foreground"
              >
                {item.kind === "brand" ? (
                  <Pill
                    className="size-3 shrink-0 text-clinical-info-foreground"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                ) : item.kind === "generic" ? (
                  <FlaskConical
                    className="size-3 shrink-0 text-brand-primary"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                ) : null}
                <span>{item.label}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* Pemberitahuan Kunci BYOK Siap Dipakai Kembali */}
      {isByokRestored ? (
        <div
          role="status"
          aria-live="polite"
          className="flex flex-col gap-3 rounded-xl border border-clinical-safe-border bg-clinical-safe-bg px-4 py-3 text-xs leading-relaxed text-clinical-safe-foreground sm:flex-row sm:items-center sm:justify-between sm:text-sm"
        >
          <div className="flex items-start gap-2.5">
            <CheckCircle2
              className="mt-0.5 size-4 shrink-0"
              strokeWidth={1.75}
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
              className="h-10 shrink-0 gap-1.5 px-4 text-xs font-semibold"
            >
              <ArrowLeftRight
                className="size-3.5"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span>Periksa Interaksi</span>
            </Button>
          ) : null}
        </div>
      ) : null}

      {/* Gatekeeper BYOK / Kuota Harian / Error */}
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
          stageText={loadingStageText}
          drugCount={items.length}
        />
      ) : null}

      {/* Hasil Skrining Interaksi (Layar Penuh) */}
      {!isChecking && result ? (
        <div className="flex flex-col gap-4">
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
                pasangan yang belum dicek tidak ditampilkan. Pasangan yang sudah
                selesai telah tersimpan di cache — kembali ke daftar atau tekan{" "}
                <strong className="font-medium text-foreground">
                  Periksa Interaksi
                </strong>{" "}
                lagi kapan saja untuk melanjutkan.
              </span>
            </section>
          ) : null}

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

          {/* Status Aman Ringkas bila seluruh pasangan selesai & 0 Duplikasi / 0 Signifikan */}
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
                  pasangan zat aktif yang diperiksa tidak menunjukkan interaksi
                  bermakna maupun duplikasi terapi pada referensi klinis. Tetap
                  sesuaikan penilaian dengan kondisi organ dan riwayat pasien.
                </p>
              </div>
            </section>
          ) : null}

          {/* Daftar Interaksi Terdeteksi & Belum Terverifikasi */}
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

          {/* Seksi Collapsible: Pasangan Tanpa Interaksi Bermakna */}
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
  );
}
