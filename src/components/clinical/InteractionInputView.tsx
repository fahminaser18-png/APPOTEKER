"use client";

import Link from "next/link";
import {
  AlertCircle,
  ArrowLeftRight,
  ArrowRight,
  CheckCircle2,
  ClipboardCheck,
  Info,
  Loader2,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import {
  MAX_INTERACTION_DRUGS,
  MIN_INTERACTION_DRUGS,
  QUICK_INTERACTION_PRESETS,
} from "@/components/clinical/interaction-helpers";
import { useInteractionSession } from "@/components/clinical/interaction-session-context";
import { InteractionDrugPicker } from "@/components/clinical/InteractionDrugPicker";
import {
  InteractionByokGateNotice,
  InteractionQuotaExceededNotice,
  SelectedDrugRow,
} from "@/components/clinical/InteractionSharedCards";
import { PrescriptionDropzone } from "@/components/clinical/PrescriptionDropzone";
import { Button } from "@/components/ui/button";
import { QUOTA_RESET_AT_LABEL } from "@/lib/auth/features";
import { cn } from "@/lib/utils";

export function InteractionInputView() {
  const {
    items,
    existingKeys,
    builderFeedback,
    isChecking,
    result,
    hasUnsyncedListChange,
    accessNotice,
    isByokRestored,
    byokNoticeSource,
    isExtractingOcr,
    effectiveOcrError,
    stagedOcrItems,
    isBatching,
    canCheck,
    interactionQuota,
    isAdmin,
    isPro,
    isFree,
    openByokModal,
    handleUnauthorized,
    handleAddItem,
    handleRemoveItem,
    handleClearList,
    handleApplyPreset,
    handlePrescriptionImageFile,
    handleRunCheck,
  } = useInteractionSession();

  const showOcrByokGate =
    accessNotice?.type === "byok_required" &&
    !isByokRestored &&
    byokNoticeSource === "ocr";
  const showOcrByokRestored = isByokRestored && byokNoticeSource === "ocr";
  const showOcrQuotaNotice =
    accessNotice?.type === "quota_exceeded" && byokNoticeSource === "ocr";
  const showOcrErrorBanner =
    accessNotice?.type === "error" && byokNoticeSource === "ocr";

  const hasOtherPrimaryCta = showOcrByokGate;

  return (
    <div className="flex w-full flex-1 flex-col gap-6">
      {/* Page Header */}
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex flex-col gap-2">
          <h1 className="text-balance text-[28px] leading-[1.15] font-medium text-foreground md:text-[32px]">
            Cek Interaksi Obat
          </h1>
          <p className="max-w-[68ch] text-pretty text-sm leading-relaxed text-text-secondary">
            Susun daftar obat pasien (termasuk resep polifarmasi) atau tempel
            screenshot e-resep untuk mendeteksi duplikasi zat aktif serta
            interaksi mayor, moderat, dan minor
          </p>
        </div>

        {/* Quiet Inline Quota Meta */}
        {isFree ? (
          <div
            role="status"
            aria-label={`Sisa kuota Cek Interaksi ${interactionQuota.remaining} dari ${interactionQuota.limit} hari ini`}
            className={cn(
              "inline-flex w-fit shrink-0 items-center gap-2 text-xs",
              interactionQuota.remaining === 0
                ? "text-clinical-warning-foreground"
                : "text-text-secondary",
            )}
          >
            <span>Kuota Cek Interaksi</span>
            <span className="font-mono font-medium tabular-nums text-foreground">
              {interactionQuota.remaining}/{interactionQuota.limit} hari ini
            </span>
          </div>
        ) : isPro ? (
          <span className="shrink-0 font-mono text-xs text-brand-primary">
            Pro aktif · Tanpa batas harian
          </span>
        ) : isAdmin ? (
          <span className="shrink-0 font-mono text-xs text-muted-foreground">
            Akses admin
          </span>
        ) : null}
      </header>

      {/* OCR BYOK / Quota / Error Notices */}
      {showOcrByokRestored ? (
        <div
          role="status"
          aria-live="polite"
          className="flex items-start gap-3 rounded-xl border border-clinical-safe-border bg-clinical-safe-bg px-4 py-3 text-xs leading-relaxed text-clinical-safe-foreground sm:text-sm"
        >
          <CheckCircle2
            className="mt-0.5 size-4 shrink-0"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <span>
            Kunci API pribadi tersimpan di browser Anda. Tempel atau unggah
            ulang screenshot resep untuk membaca daftar obat.
          </span>
        </div>
      ) : null}

      {showOcrByokGate && accessNotice?.type === "byok_required" ? (
        <InteractionByokGateNotice
          message={accessNotice.message}
          isInvalidKey={accessNotice.isInvalidKey}
          actionHint="Daftar obat yang sudah Anda susun tetap tersimpan. Setelah kunci aktif, tempel atau unggah ulang screenshot resep Anda."
          ctaVariant="default"
          onOpenByokModal={() => openByokModal(accessNotice.message)}
        />
      ) : null}

      {showOcrQuotaNotice && accessNotice?.type === "quota_exceeded" ? (
        <InteractionQuotaExceededNotice
          limit={accessNotice.limit}
          resetAt={accessNotice.resetAt}
        />
      ) : null}

      {showOcrErrorBanner && accessNotice?.type === "error" ? (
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

      {/* Section 1: Drug Input & Screenshot Dropzone */}
      <section
        aria-labelledby="tambah-obat-heading"
        className="flex flex-col gap-4 rounded-xl border border-border bg-card p-5 shadow-[0_1px_2px_rgba(0,0,0,0.04)] md:p-6 dark:shadow-none"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2
            id="tambah-obat-heading"
            className="text-sm font-medium text-foreground"
          >
            Tambah Obat ke Daftar
          </h2>
          <span className="text-xs text-muted-foreground">
            Cari merek lokal/generik atau impor screenshot e-resep
          </span>
        </div>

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

        <PrescriptionDropzone
          disabled={isChecking || isBatching}
          isExtracting={isExtractingOcr}
          onFileSelected={(file) => void handlePrescriptionImageFile(file)}
          errorMessage={effectiveOcrError}
        />
      </section>

      {/* Section 2: Selected Drug List & Primary Action */}
      <section
        aria-labelledby="daftar-obat-heading"
        className="flex flex-col overflow-hidden rounded-xl border border-border bg-card shadow-[0_1px_2px_rgba(0,0,0,0.04)] dark:shadow-none"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-5 py-4 md:px-6">
          <div className="flex items-baseline gap-2">
            <h2
              id="daftar-obat-heading"
              className="text-sm font-medium text-foreground"
            >
              Daftar obat
            </h2>
            <span
              data-drug-count={items.length}
              className="font-mono text-xs tabular-nums text-muted-foreground"
            >
              {items.length} obat
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {stagedOcrItems !== null ? (
              <Button
                asChild
                variant="outline"
                size="sm"
                className="min-h-11 gap-2 px-3 text-xs font-medium md:min-h-8"
              >
                <Link href="/interaksi/konfirmasi">
                  <ClipboardCheck
                    className="size-4 text-muted-foreground"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                  <span>
                    Lanjutkan konfirmasi (
                    <span className="font-mono tabular-nums">
                      {stagedOcrItems.length}
                    </span>
                    )
                  </span>
                </Link>
              </Button>
            ) : null}

            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={items.length === 0 || isChecking || isExtractingOcr}
              onClick={handleClearList}
              className="min-h-11 gap-2 px-3 text-xs text-text-secondary hover:text-foreground md:min-h-8"
            >
              <Trash2 className="size-4" strokeWidth={1.5} aria-hidden="true" />
              <span>Bersihkan daftar</span>
            </Button>
          </div>
        </div>

        <div className="flex flex-col gap-5 p-5 md:p-6">
          {builderFeedback ? (
            <p
              role="status"
              aria-live="polite"
              className={cn(
                "flex items-start gap-2 rounded-lg border px-3 py-2 text-xs leading-relaxed",
                builderFeedback.tone === "info"
                  ? "border-border bg-muted/60 text-text-secondary"
                  : "border-clinical-warning-border bg-clinical-warning-bg text-clinical-warning-foreground",
              )}
            >
              {builderFeedback.tone === "info" ? (
                <Info
                  className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
              ) : (
                <AlertCircle
                  className="mt-0.5 size-4 shrink-0"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
              )}
              <span>{builderFeedback.message}</span>
            </p>
          ) : null}

          {items.length > 0 ? (
            <ul
              aria-label="Daftar obat terpilih untuk cek interaksi"
              className="grid max-h-[420px] grid-cols-1 gap-3 overflow-y-auto pr-1 md:grid-cols-2 2xl:grid-cols-3"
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
            <div className="flex flex-col gap-5">
              <div className="flex flex-col gap-1 py-2">
                <p className="text-sm font-medium text-foreground">
                  Belum ada obat dipilih
                </p>
                <p className="max-w-[60ch] text-xs leading-relaxed text-text-secondary">
                  Tambahkan minimal{" "}
                  <span className="font-mono font-medium tabular-nums text-foreground">
                    {MIN_INTERACTION_DRUGS}
                  </span>{" "}
                  obat lewat pencarian di atas, tempel screenshot e-resep
                  (Ctrl+V), atau pilih contoh pasangan klinis di bawah
                </p>
              </div>

              {/* Clean Hairline Preset List (replaces 3 nested rounded-xl cards) */}
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h3 className="text-xs font-medium text-muted-foreground">
                    Contoh cepat
                  </h3>
                  <span className="text-xs text-muted-foreground">
                    Merek kombinasi otomatis dipecah ke zat aktif penyusunnya
                  </span>
                </div>

                <div className="divide-y divide-border overflow-hidden rounded-lg border border-border">
                  {QUICK_INTERACTION_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => handleApplyPreset(preset)}
                      className="group flex min-h-11 w-full items-center justify-between gap-4 bg-background/50 px-4 py-3 text-left transition-colors duration-150 ease-unslop outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring/40"
                    >
                      <div className="flex min-w-0 flex-col gap-0.5 sm:flex-row sm:items-baseline sm:gap-3">
                        <span className="text-sm font-medium text-foreground transition-colors duration-150 ease-unslop group-hover:text-brand-primary">
                          {preset.label}
                        </span>
                        <span className="text-xs text-text-secondary">
                          {preset.description}
                        </span>
                      </div>
                      <ArrowRight
                        className="size-4 shrink-0 text-muted-foreground transition-transform duration-150 ease-unslop group-hover:translate-x-0.5 group-hover:text-foreground motion-reduce:transform-none"
                        strokeWidth={1.5}
                        aria-hidden="true"
                      />
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer Primary Action */}
        <div className="flex flex-col gap-3 border-t border-border px-5 py-4 sm:flex-row sm:items-center sm:justify-between md:px-6">
          <div className="text-xs text-text-secondary">
            {items.length === 1 ? (
              <span>
                Tambahkan minimal{" "}
                <span className="font-mono font-medium tabular-nums text-foreground">
                  1
                </span>{" "}
                obat lagi untuk mengaktifkan pemeriksaan
              </span>
            ) : hasUnsyncedListChange && !isChecking && !isBatching ? (
              <span className="text-clinical-warning-foreground">
                Daftar obat berubah — tekan Periksa Interaksi untuk memperbarui
                hasil
              </span>
            ) : isFree && interactionQuota.remaining === 0 ? (
              <span>
                Reset kuota pukul{" "}
                <span className="font-mono tabular-nums text-foreground">
                  {QUOTA_RESET_AT_LABEL}
                </span>
                . Pasangan tersimpan tetap bisa dicek langsung.
              </span>
            ) : items.length >= MIN_INTERACTION_DRUGS ? (
              <span>
                Siap memeriksa{" "}
                <span className="font-mono font-medium tabular-nums text-foreground">
                  {items.length}
                </span>{" "}
                obat pada halaman hasil skrining
              </span>
            ) : (
              <span>
                Minimal{" "}
                <span className="font-mono font-medium tabular-nums text-foreground">
                  {MIN_INTERACTION_DRUGS}
                </span>{" "}
                obat diperlukan untuk memulai skrining
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {result && !hasUnsyncedListChange && !isChecking ? (
              <Button
                asChild
                variant="outline"
                className="h-10 gap-2 px-4 text-xs font-medium"
              >
                <Link href="/interaksi/hasil">
                  <span>Lihat hasil terakhir</span>
                  <ArrowRight className="size-4" strokeWidth={1.5} aria-hidden="true" />
                </Link>
              </Button>
            ) : null}

            <Button
              type="button"
              variant={hasOtherPrimaryCta ? "outline" : "default"}
              disabled={!canCheck}
              onClick={() => void handleRunCheck()}
              className="h-10 w-full gap-2 px-5 text-sm font-medium sm:w-auto"
            >
              {isChecking ? (
                <>
                  <Loader2
                    className="size-4 animate-spin motion-reduce:animate-none"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                  <span>Memeriksa interaksi...</span>
                </>
              ) : isBatching ? (
                <>
                  <Loader2
                    className="size-4 animate-spin motion-reduce:animate-none"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                  <span>Melanjutkan verifikasi...</span>
                </>
              ) : (
                <>
                  <ArrowLeftRight
                    className="size-4"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                  <span>Periksa Interaksi</span>
                </>
              )}
            </Button>
          </div>
        </div>
      </section>
    </div>
  );
}
