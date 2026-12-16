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
import { Badge } from "@/components/ui/badge";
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

  // Pastikan maksimal 1 tombol Primary (--brand-primary) dalam satu viewport (DESIGN.md §6.5)
  const hasOtherPrimaryCta = showOcrByokGate;

  return (
    <div className="flex w-full flex-1 flex-col gap-5">
      {/* Header Halaman Susun Daftar Obat */}
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex flex-col gap-1">
          <h1 className="text-balance text-2xl font-semibold tracking-tight text-foreground md:text-3xl">
            Cek Interaksi Obat
          </h1>
          <p className="max-w-[68ch] text-pretty text-sm leading-relaxed text-muted-foreground md:text-[15px]">
            Susun daftar obat pasien (termasuk resep polifarmasi) atau tempel
            screenshot e-resep untuk mendeteksi duplikasi zat aktif serta
            interaksi mayor, moderat, dan minor.
          </p>
        </div>

        {/* Indikator Kuota Harian Cek Interaksi */}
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

      {/* Pemberitahuan OCR BYOK / Kuota bila terjadi saat unggah screenshot */}
      {showOcrByokRestored ? (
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

      {/* KARTU 1 — Input Pencarian Katalog & Impor Screenshot Resep (Full-Width) */}
      <section
        aria-labelledby="tambah-obat-heading"
        className="flex flex-col overflow-hidden rounded-xl border border-border bg-card"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/25 px-4 py-3 md:px-5">
          <h2
            id="tambah-obat-heading"
            className="text-sm font-semibold uppercase tracking-wider text-muted-foreground"
          >
            Tambah Obat ke Daftar
          </h2>
          <span className="text-xs text-muted-foreground">
            Cari merek lokal/generik atau impor screenshot e-resep
          </span>
        </div>

        <div className="flex flex-col gap-4 p-4 md:p-5">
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
        </div>
      </section>

      {/* KARTU 2 — Daftar Obat Terpilih (Layar Penuh Lega + Preset Cepat + CTA Utama) */}
      <section
        aria-labelledby="daftar-obat-heading"
        className="flex flex-col overflow-hidden rounded-xl border border-border bg-card"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/25 px-4 py-3 md:px-5">
          <div className="flex items-center gap-2">
            <h2
              id="daftar-obat-heading"
              className="text-sm font-semibold uppercase tracking-wider text-muted-foreground"
            >
              Daftar Obat
            </h2>
            <span
              data-drug-count={items.length}
              className="rounded-md border border-border bg-card px-2 py-0.5 font-mono text-xs font-semibold tabular-nums text-foreground"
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
                className="min-h-11 gap-1.5 bg-card px-3 text-xs font-medium md:min-h-8"
              >
                <Link href="/interaksi/konfirmasi">
                  <ClipboardCheck
                    className="size-3.5 text-brand-primary"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <span>
                    Lanjutkan Konfirmasi (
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
        </div>

        <div className="flex flex-col gap-4 p-4 md:p-5">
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

          {items.length > 0 ? (
            <ul
              aria-label="Daftar obat terpilih untuk cek interaksi"
              className="grid max-h-[420px] grid-cols-1 gap-2.5 overflow-y-auto pr-1 md:grid-cols-2 2xl:grid-cols-3"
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
            <div className="flex flex-col gap-4">
              <div className="rounded-xl border border-dashed border-border bg-muted/25 px-4 py-6 text-center">
                <p className="text-sm font-semibold text-foreground">
                  Belum ada obat dipilih
                </p>
                <p className="mx-auto mt-1 max-w-[56ch] text-xs leading-relaxed text-muted-foreground">
                  Tambahkan minimal{" "}
                  <span className="font-mono font-semibold tabular-nums text-foreground">
                    {MIN_INTERACTION_DRUGS}
                  </span>{" "}
                  obat lewat pencarian katalog di atas, tempel screenshot
                  e-resep (Ctrl+V), atau pilih salah satu contoh cepat di bawah.
                </p>
              </div>

              {/* Contoh Cepat Preset (3 Kolom Penuh) */}
              <div className="flex flex-col gap-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Contoh Cepat — Klik untuk Mengisi Daftar
                  </h3>
                  <span className="text-xs text-muted-foreground">
                    Merek kombinasi otomatis dipecah ke zat aktif penyusunnya
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
                  {QUICK_INTERACTION_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => handleApplyPreset(preset)}
                      className="group flex min-h-11 flex-col items-start justify-between gap-1.5 rounded-xl border border-border bg-background/70 p-3.5 text-left transition-colors duration-150 outline-none hover:border-brand-primary/50 hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <div className="flex w-full items-start justify-between gap-2">
                        <span className="text-sm font-semibold text-foreground transition-colors group-hover:text-brand-primary">
                          {preset.label}
                        </span>
                        <ArrowRight
                          className="mt-0.5 size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-brand-primary motion-reduce:transform-none"
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />
                      </div>
                      <span className="text-xs leading-relaxed text-muted-foreground">
                        {preset.description}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer Aksi Utama — Maksimal 1 Tombol Primary per Viewport */}
        <div className="flex flex-col gap-3 border-t border-border bg-muted/20 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between md:px-5">
          <div className="text-xs text-muted-foreground">
            {items.length === 1 ? (
              <span>
                Tambahkan minimal{" "}
                <span className="font-mono font-semibold tabular-nums text-foreground">
                  1
                </span>{" "}
                obat lagi untuk mengaktifkan pemeriksaan.
              </span>
            ) : hasUnsyncedListChange && !isChecking && !isBatching ? (
              <span className="text-clinical-warning-foreground">
                Daftar obat berubah — tekan Periksa Interaksi untuk memperbarui
                hasil.
              </span>
            ) : isFree && interactionQuota.remaining === 0 ? (
              <span>
                Reset kuota baru pukul{" "}
                <span className="font-mono tabular-nums text-foreground">
                  {QUOTA_RESET_AT_LABEL}
                </span>
                . Pasangan tersimpan tetap bisa dicek langsung.
              </span>
            ) : items.length >= MIN_INTERACTION_DRUGS ? (
              <span>
                Siap memeriksa{" "}
                <span className="font-mono font-semibold tabular-nums text-foreground">
                  {items.length}
                </span>{" "}
                obat pada halaman hasil skrining penuh.
              </span>
            ) : (
              <span>
                Minimal{" "}
                <span className="font-mono font-semibold tabular-nums text-foreground">
                  {MIN_INTERACTION_DRUGS}
                </span>{" "}
                obat diperlukan untuk memulai skrining interaksi.
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {result && !hasUnsyncedListChange && !isChecking ? (
              <Button
                asChild
                variant="outline"
                className="h-11 gap-1.5 bg-card px-4 text-xs font-medium sm:h-10"
              >
                <Link href="/interaksi/hasil">
                  <span>Lihat Hasil Terakhir</span>
                  <ArrowRight
                    className="size-3.5"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                </Link>
              </Button>
            ) : null}

            <Button
              type="button"
              variant={hasOtherPrimaryCta ? "outline" : "default"}
              disabled={!canCheck}
              onClick={() => void handleRunCheck()}
              className="h-11 w-full gap-2 px-5 text-sm font-semibold sm:h-10 sm:w-auto"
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
          </div>
        </div>
      </section>
    </div>
  );
}
