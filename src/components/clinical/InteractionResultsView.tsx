"use client";

import * as React from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowLeftRight,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  ExternalLink,
  Info,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
import {
  ClinicalCardSkeleton,
  ClinicalLoadingCard,
} from "@/components/clinical/ClinicalLoadingState";
import { ContextualInteractionCard } from "@/components/clinical/ContextualInteractionCard";
import { DuplicationAlertCard } from "@/components/clinical/DuplicationAlertCard";
import {
  MIN_INTERACTION_DRUGS,
  getInteractionSourceLabel,
  selectFocusedDisplayReferenceLinks,
} from "@/components/clinical/interaction-helpers";
import {
  useInteractionSession,
  type InteractionResultTab,
} from "@/components/clinical/interaction-session-context";
import { InteractionCard } from "@/components/clinical/InteractionCard";
import {
  InteractionByokGateNotice,
  InteractionQuotaExceededNotice,
  ProgressiveBatchStatusCard,
  ScreeningLoadingSkeleton,
} from "@/components/clinical/InteractionSharedCards";
import { Button } from "@/components/ui/button";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/ui/tabs";
import {
  flattenAndSortContextualOutcomes,
  type ContextualDrugOutcome,
  type ContextualFlattenedItem,
  type ContextualInteractionType,
} from "@/lib/clinical/contextual-interactions";
import { cn } from "@/lib/utils";

function ContextualTabPanel({
  type,
  notableItems,
  noneDrugs,
}: {
  type: ContextualInteractionType;
  notableItems: ContextualFlattenedItem[];
  noneDrugs: ContextualDrugOutcome[];
}) {
  const {
    isChecking,
    isBatching,
    loadingStageText,
    foodTabState,
    diseaseTabState,
    isFoodByokRestored,
    isDiseaseByokRestored,
    openByokModal,
    handleStopContextualBatch,
    handleRetryContextualTab,
    handleRetryUnverifiedContextualDrug,
    setShowContextualNoneSection,
  } = useInteractionSession();

  const tabState = type === "food" ? foodTabState : diseaseTabState;
  const isTabByokRestored =
    type === "food" ? isFoodByokRestored : isDiseaseByokRestored;

  const isFood = type === "food";
  const contextLabel = isFood ? "obat–makanan" : "obat–penyakit";
  const loadingTitle = isFood
    ? "Memeriksa interaksi obat–makanan"
    : "Memeriksa interaksi obat–penyakit";
  const notableHeading = isFood
    ? "Interaksi obat–makanan"
    : "Interaksi obat–penyakit";
  const noneHeading = isFood
    ? "Tidak Ditemukan Interaksi Makanan"
    : "Tidak Ditemukan Interaksi Penyakit";
  const allClearHeading = isFood
    ? "Tidak Ditemukan Interaksi Obat–Makanan Bermakna"
    : "Tidak Ditemukan Interaksi Obat–Penyakit Bermakna";

  const isTabBusy =
    tabState.status === "loading" || tabState.status === "batching";
  const hasVisibleResults = notableItems.length > 0 || noneDrugs.length > 0;
  const showTabByokGate =
    tabState.accessNotice?.type === "byok_required" && !isTabByokRestored;
  const showTabByokRestoredAction =
    isTabByokRestored && !isTabBusy && !isChecking && !isBatching;
  const showTabStoppedBanner =
    !isTabBusy &&
    tabState.batchWasStopped &&
    tabState.accessNotice === null &&
    (tabState.pendingDrugs.length > 0 || tabState.drugResults.length === 0);
  const showTabErrorBanner =
    tabState.accessNotice?.type === "error" ||
    (tabState.status === "error" &&
      tabState.accessNotice === null &&
      !showTabStoppedBanner);
  const showUncheckedPendingNote =
    tabState.accessNotice !== null &&
    !isTabBusy &&
    tabState.pendingDrugs.length > 0;
  const showTabAllClearBanner =
    tabState.status === "ready" &&
    !tabState.batchWasStopped &&
    tabState.pendingDrugs.length === 0 &&
    notableItems.length === 0 &&
    noneDrugs.length > 0;
  const isResumablePartial =
    tabState.pendingDrugs.length > 0 && tabState.drugResults.length > 0;

  if (tabState.status === "idle") {
    return (
      <section className="flex flex-col items-start gap-3 rounded-xl border border-border bg-card p-5 shadow-[0_1px_2px_rgba(0,0,0,0.04)] dark:shadow-none">
        <p className="max-w-[68ch] text-sm leading-relaxed text-text-secondary">
          Pemeriksaan interaksi {contextLabel} belum dimuat untuk daftar obat
          ini.
        </p>
        <Button
          type="button"
          variant="outline"
          onClick={() => void handleRetryContextualTab(type)}
          className="min-h-11 gap-2 px-4 text-xs font-medium md:min-h-9"
        >
          <RefreshCw className="size-4" strokeWidth={1.5} aria-hidden="true" />
          <span>Periksa interaksi {contextLabel}</span>
        </Button>
      </section>
    );
  }

  if (tabState.status === "loading") {
    return (
      <div className="flex flex-col gap-4" aria-busy="true">
        <ClinicalLoadingCard
          title={loadingTitle}
          subtitle={loadingStageText}
          ariaLabel={loadingTitle}
        />
        <ClinicalCardSkeleton variant="interaction-list" count={2} />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      {tabState.status === "batching" ? (
        <ProgressiveBatchStatusCard
          title={loadingTitle}
          completed={tabState.batchProgress?.completed ?? 0}
          total={
            tabState.batchProgress?.total ??
            Math.max(1, tabState.pendingDrugs.length)
          }
          onStop={() => handleStopContextualBatch(type)}
          hasVisibleResults={hasVisibleResults}
          stageText={loadingStageText}
        />
      ) : null}

      {isTabByokRestored ? (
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
              Kunci API pribadi tersimpan di browser Anda. Lanjutkan pemeriksaan
              interaksi {contextLabel} sekarang.
            </span>
          </div>

          {showTabByokRestoredAction ? (
            <Button
              type="button"
              onClick={() => void handleRetryContextualTab(type)}
              className="min-h-11 shrink-0 gap-2 px-4 text-xs font-medium md:min-h-9"
            >
              <RefreshCw
                className="size-4"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <span>
                {isResumablePartial
                  ? "Lanjutkan pemeriksaan"
                  : "Periksa interaksi"}
              </span>
            </Button>
          ) : null}
        </div>
      ) : null}

      {showTabByokGate && tabState.accessNotice?.type === "byok_required" ? (
        <InteractionByokGateNotice
          message={tabState.accessNotice.message}
          isInvalidKey={tabState.accessNotice.isInvalidKey}
          actionHint={`Daftar obat dan hasil interaksi obat–obat tetap tersimpan. Setelah kunci aktif, lanjutkan pemeriksaan interaksi ${contextLabel}.`}
          ctaVariant="default"
          onOpenByokModal={() =>
            openByokModal(
              tabState.accessNotice?.type === "byok_required"
                ? tabState.accessNotice.message
                : undefined,
            )
          }
        />
      ) : null}

      {tabState.accessNotice?.type === "quota_exceeded" ? (
        <InteractionQuotaExceededNotice
          limit={tabState.accessNotice.limit}
          resetAt={tabState.accessNotice.resetAt}
        />
      ) : null}

      {showTabErrorBanner ? (
        <div
          role="alert"
          className="flex flex-col gap-3 rounded-xl border border-clinical-danger-border bg-clinical-danger-bg px-4 py-3 text-sm text-clinical-danger-foreground sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex items-start gap-3">
            <ShieldAlert
              className="mt-0.5 size-4 shrink-0"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <span>
              {tabState.accessNotice?.type === "error"
                ? tabState.accessNotice.message
                : `Gagal memuat pemeriksaan interaksi ${contextLabel}. Silakan coba kembali.`}
            </span>
          </div>

          <Button
            type="button"
            variant="outline"
            onClick={() => void handleRetryContextualTab(type)}
            className="min-h-11 shrink-0 gap-2 border-border-strong bg-card px-4 text-xs font-medium text-foreground hover:bg-muted md:min-h-9"
          >
            <RefreshCw
              className="size-4"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <span>
              {isResumablePartial
                ? "Lanjutkan pemeriksaan"
                : "Coba muat ulang"}
            </span>
          </Button>
        </div>
      ) : null}

      {showUncheckedPendingNote ? (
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
            Masih ada{" "}
            <span className="font-mono font-medium tabular-nums text-foreground">
              {tabState.pendingDrugs.length}
            </span>{" "}
            zat aktif yang belum selesai diperiksa.
          </span>
        </section>
      ) : null}

      {showTabStoppedBanner ? (
        <section
          role="status"
          aria-live="polite"
          className="flex flex-col gap-3 rounded-xl border border-border bg-muted/50 px-4 py-3 text-xs leading-relaxed text-text-secondary sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex items-start gap-3">
            <Info
              className="mt-0.5 size-4 shrink-0 text-muted-foreground"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <span>
              {tabState.pendingDrugs.length > 0 ? (
                <>
                  Pemeriksaan bertahap interaksi {contextLabel} dihentikan
                  sebelum selesai. Sisa{" "}
                  <span className="font-mono font-medium tabular-nums text-foreground">
                    {tabState.pendingDrugs.length}
                  </span>{" "}
                  zat aktif yang belum dicek tidak ditampilkan.
                </>
              ) : (
                `Pemeriksaan interaksi ${contextLabel} dihentikan sebelum selesai dan belum ada hasil yang tersimpan.`
              )}
            </span>
          </div>

          <Button
            type="button"
            variant="outline"
            onClick={() => void handleRetryContextualTab(type)}
            className="min-h-11 shrink-0 gap-2 px-4 text-xs font-medium text-foreground md:min-h-9"
          >
            <RefreshCw
              className="size-4"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <span>
              {tabState.pendingDrugs.length > 0
                ? "Lanjutkan pemeriksaan"
                : "Coba lagi"}
            </span>
          </Button>
        </section>
      ) : null}

      {showTabAllClearBanner ? (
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
              {allClearHeading}
            </h2>
            <p className="max-w-[68ch] text-xs leading-relaxed text-foreground sm:text-sm">
              Seluruh{" "}
              <span className="font-mono font-medium tabular-nums">
                {noneDrugs.length}
              </span>{" "}
              zat aktif yang diperiksa tidak menunjukkan interaksi{" "}
              {isFood
                ? "makanan, minuman, alkohol, maupun suplemen"
                : "penyakit maupun kontraindikasi kondisi klinis"}{" "}
              bermakna pada referensi klinis. Tetap sesuaikan penilaian dengan
              kondisi organ dan riwayat pasien.
            </p>
          </div>
        </section>
      ) : null}

      {tabState.status === "ready" &&
      !tabState.batchWasStopped &&
      tabState.pendingDrugs.length === 0 &&
      tabState.drugResults.length === 0 ? (
        <section className="rounded-xl border border-border bg-card p-5 text-sm text-text-secondary shadow-[0_1px_2px_rgba(0,0,0,0.04)] dark:shadow-none">
          Tidak ada zat aktif terpetakan untuk diperiksa pada interaksi{" "}
          {contextLabel}.
        </section>
      ) : null}

      {notableItems.length > 0 ? (
        <section
          aria-labelledby={`contextual-notable-${type}`}
          className="flex flex-col gap-3"
        >
          <div className="flex items-baseline justify-between gap-2">
            <h2
              id={`contextual-notable-${type}`}
              className="text-sm font-medium text-foreground"
            >
              {notableHeading}
            </h2>
            <span className="font-mono text-xs tabular-nums text-muted-foreground">
              {notableItems.length} temuan
            </span>
          </div>

          <div className="flex flex-col gap-3">
            {notableItems.map((item) => (
              <ContextualInteractionCard
                key={item.itemKey}
                item={item}
                defaultExpanded={false}
                onRetryUnverified={(drugNorm) =>
                  void handleRetryUnverifiedContextualDrug(type, drugNorm)
                }
                isRetrying={tabState.retryingDrugNorm === item.drugNorm}
              />
            ))}
          </div>
        </section>
      ) : null}

      {noneDrugs.length > 0 ? (
        <section
          aria-labelledby={`contextual-none-${type}`}
          className="rounded-xl border border-border bg-card shadow-[0_1px_2px_rgba(0,0,0,0.04)] dark:shadow-none"
        >
          <button
            type="button"
            onClick={() => setShowContextualNoneSection(type, (prev) => !prev)}
            aria-expanded={tabState.showNoneSection}
            className="flex min-h-11 w-full items-center justify-between gap-3 rounded-xl px-5 py-3 text-left transition-colors duration-150 ease-unslop outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/40"
          >
            <span className="flex items-center gap-2">
              <span
                aria-hidden="true"
                className="size-1.5 shrink-0 rounded-full bg-clinical-safe"
              />
              <span
                id={`contextual-none-${type}`}
                className="text-sm font-medium text-foreground"
              >
                {noneHeading}
              </span>
              <span className="font-mono text-xs tabular-nums text-muted-foreground">
                {noneDrugs.length}
              </span>
            </span>

            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
              <span>{tabState.showNoneSection ? "Tutup" : "Tampilkan"}</span>
              <ChevronDown
                className={cn(
                  "size-4 transition-transform duration-150 ease-unslop",
                  tabState.showNoneSection && "rotate-180",
                )}
                strokeWidth={1.5}
                aria-hidden="true"
              />
            </span>
          </button>

          {tabState.showNoneSection ? (
            <ul className="divide-y divide-border border-t border-border">
              {noneDrugs.map((drug) => {
                const sourceMeta = getInteractionSourceLabel({
                  sourceTier: drug.sourceTier,
                  primarySource: drug.primarySource,
                });
                const primaryLink = selectFocusedDisplayReferenceLinks(
                  drug.referenceLinks,
                )[0];

                return (
                  <li
                    key={`${drug.drugNorm}-${drug.interactionType}`}
                    className="flex flex-col gap-2 px-5 py-4 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="flex min-w-0 flex-col gap-1">
                      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                        <span className="text-sm font-medium text-foreground">
                          {drug.drugDisplay}
                        </span>
                        {drug.sourceBrands.length > 0 ? (
                          <span className="text-xs text-muted-foreground">
                            Asal merek{" "}
                            <span className="text-text-secondary">
                              {drug.sourceBrands.join(", ")}
                            </span>
                          </span>
                        ) : null}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                        <span>
                          Tidak ditemukan interaksi {contextLabel} bermakna
                        </span>
                        {sourceMeta ? (
                          <>
                            <span aria-hidden="true">·</span>
                            {sourceMeta.isDrugsCom ? (
                              <span
                                data-source-tier="drugs_com"
                                className="font-mono text-text-secondary"
                              >
                                Drugs.com
                              </span>
                            ) : (
                              <span
                                data-source-tier="secondary_clinical"
                                className="text-text-secondary"
                              >
                                Sumber Klinis Sekunder ·{" "}
                                <span className="font-mono text-foreground">
                                  {sourceMeta.label}
                                </span>
                              </span>
                            )}
                          </>
                        ) : null}
                        {drug.fromCache ? <span>· Tersimpan</span> : null}
                      </div>
                    </div>

                    {primaryLink ? (
                      <a
                        href={primaryLink.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex min-h-11 shrink-0 items-center gap-1.5 text-xs font-medium text-brand-primary hover:underline focus-visible:rounded focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none md:min-h-9"
                      >
                        <span className="font-mono">
                          {primaryLink.isDrugsCom
                            ? "Drugs.com"
                            : primaryLink.domain}
                        </span>
                        <ExternalLink
                          className="size-3.5 shrink-0"
                          strokeWidth={1.5}
                          aria-hidden="true"
                        />
                      </a>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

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
    activeResultTab,
    foodTabState,
    diseaseTabState,
    isFoodByokRestored,
    isDiseaseByokRestored,
    handleSelectResultTab,
  } = useInteractionSession();

  const foodOutcomes = React.useMemo(
    () =>
      foodTabState.drugResults.length > 0
        ? flattenAndSortContextualOutcomes(foodTabState.drugResults)
        : { notableItems: [], noneDrugs: [] },
    [foodTabState.drugResults],
  );
  const diseaseOutcomes = React.useMemo(
    () =>
      diseaseTabState.drugResults.length > 0
        ? flattenAndSortContextualOutcomes(diseaseTabState.drugResults)
        : { notableItems: [], noneDrugs: [] },
    [diseaseTabState.drugResults],
  );
  const foodNotableCount = foodOutcomes.notableItems.length;
  const diseaseNotableCount = diseaseOutcomes.notableItems.length;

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

  const showTabs = !isChecking && result !== null;
  const activeContextualTabState =
    showTabs && activeResultTab !== "drug"
      ? activeResultTab === "food"
        ? foodTabState
        : diseaseTabState
      : null;
  const activeContextualIsByokRestored =
    activeResultTab === "food" ? isFoodByokRestored : isDiseaseByokRestored;
  const isActiveTabBusy =
    activeContextualTabState?.status === "loading" ||
    activeContextualTabState?.status === "batching";
  const showCopySummaryButton =
    !isChecking && !isBatching && !isActiveTabBusy && result !== null;

  const showGlobalNotices = !showTabs || activeResultTab === "drug";
  const showByokGate =
    accessNotice?.type === "byok_required" && !isByokRestored;
  const showByokRestoredAction =
    isByokRestored &&
    byokNoticeSource !== "ocr" &&
    items.length >= MIN_INTERACTION_DRUGS &&
    !isChecking &&
    !isBatching;
  const showActiveContextualByokGate =
    activeContextualTabState !== null &&
    activeContextualTabState.accessNotice?.type === "byok_required" &&
    !activeContextualIsByokRestored;
  const showActiveContextualByokRestoredAction =
    activeContextualTabState !== null &&
    activeContextualIsByokRestored &&
    !isActiveTabBusy &&
    !isChecking &&
    !isBatching;

  const showRecheckButton =
    hasUnsyncedListChange &&
    !isChecking &&
    !isBatching &&
    items.length >= MIN_INTERACTION_DRUGS;

  const hasPrimaryCtaInBody = showGlobalNotices
    ? showByokGate || showByokRestoredAction
    : showActiveContextualByokGate || showActiveContextualByokRestoredAction;

  const recheckButtonVariant = hasPrimaryCtaInBody ? "outline" : "default";
  const drugTabNotableCount = result
    ? result.duplications.length + notableInteractions.length
    : 0;

  return (
    <div className="flex w-full flex-1 flex-col gap-6">
      {/* Header & Clean Actions */}
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <h1 className="text-balance text-[28px] leading-[1.15] font-medium text-foreground md:text-[32px]">
          Hasil skrining interaksi
        </h1>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {showCopySummaryButton ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => void handleCopySummary()}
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
          ) : null}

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

      {/* Global / Tab 1 Notices (rendered directly when Tabs are hidden or Tab 1 is active) */}
      {showGlobalNotices ? (
        <>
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
        </>
      ) : null}

      {isChecking ? (
        <ScreeningLoadingSkeleton
          stageText={loadingStageText}
          drugCount={items.length}
        />
      ) : null}

      {showTabs && result ? (
        <Tabs
          value={activeResultTab}
          onValueChange={(value) =>
            handleSelectResultTab(value as InteractionResultTab)
          }
          className="gap-5"
        >
          <TabsList
            variant="line"
            className="w-full justify-start overflow-x-auto border-b border-border group-data-horizontal/tabs:h-auto"
          >
            <TabsTrigger
              value="drug"
              className="min-h-11 flex-none px-3 sm:px-4 md:min-h-10"
            >
              <span>Obat–Obat</span>
              {drugTabNotableCount > 0 ? (
                <span className="font-mono text-xs tabular-nums text-muted-foreground">
                  {drugTabNotableCount}
                </span>
              ) : null}
            </TabsTrigger>

            <TabsTrigger
              value="food"
              className="min-h-11 flex-none px-3 sm:px-4 md:min-h-10"
            >
              <span>Obat–Makanan</span>
              {foodNotableCount > 0 ? (
                <span className="font-mono text-xs tabular-nums text-muted-foreground">
                  {foodNotableCount}
                </span>
              ) : null}
            </TabsTrigger>

            <TabsTrigger
              value="disease"
              className="min-h-11 flex-none px-3 sm:px-4 md:min-h-10"
            >
              <span>Obat–Penyakit</span>
              {diseaseNotableCount > 0 ? (
                <span className="font-mono text-xs tabular-nums text-muted-foreground">
                  {diseaseNotableCount}
                </span>
              ) : null}
            </TabsTrigger>
          </TabsList>

          <TabsContent value="drug" className="flex flex-col gap-5">
            {isBatching && batchProgress ? (
              <ProgressiveBatchStatusCard
                completed={batchProgress.completed}
                total={batchProgress.total}
                onStop={handleStopBatch}
                hasVisibleResults={
                  result.duplications.length > 0 ||
                  notableInteractions.length > 0 ||
                  noneInteractions.length > 0
                }
                stageText={loadingStageText}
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
                  pasangan yang belum dicek tidak ditampilkan. Pasangan yang
                  sudah selesai tersimpan di cache — kembali ke daftar atau
                  tekan{" "}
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
                    pasangan zat aktif yang diperiksa tidak menunjukkan
                    interaksi bermakna maupun duplikasi terapi pada referensi
                    klinis. Tetap sesuaikan penilaian dengan kondisi organ dan
                    riwayat pasien.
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
                      defaultExpanded={false}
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
          </TabsContent>

          <TabsContent value="food">
            <ContextualTabPanel
              type="food"
              notableItems={foodOutcomes.notableItems}
              noneDrugs={foodOutcomes.noneDrugs}
            />
          </TabsContent>

          <TabsContent value="disease">
            <ContextualTabPanel
              type="disease"
              notableItems={diseaseOutcomes.notableItems}
              noneDrugs={diseaseOutcomes.noneDrugs}
            />
          </TabsContent>
        </Tabs>
      ) : null}
    </div>
  );
}
