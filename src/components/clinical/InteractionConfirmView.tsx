"use client";

import Link from "next/link";
import { ArrowLeft, ScanLine } from "lucide-react";
import { ConfirmationDrugList } from "@/components/clinical/ConfirmationDrugList";
import { useInteractionSession } from "@/components/clinical/interaction-session-context";
import { Button } from "@/components/ui/button";

export function InteractionConfirmView() {
  const {
    items,
    stagedOcrItems,
    ocrSessionId,
    handleConfirmOcrAndCheck,
    handleConfirmOcrAppend,
    handleConfirmOcrReplace,
    handleCancelOcr,
  } = useInteractionSession();

  if (stagedOcrItems === null) {
    return (
      <section
        aria-labelledby="konfirmasi-kosong-heading"
        className="flex flex-col items-start gap-4 rounded-xl border border-border bg-card p-5 md:p-6"
      >
        <div className="flex items-start gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-brand-primary">
            <ScanLine className="size-5" strokeWidth={1.75} aria-hidden="true" />
          </span>
          <div className="flex flex-col gap-1">
            <h1
              id="konfirmasi-kosong-heading"
              className="text-lg font-semibold tracking-tight text-foreground md:text-xl"
            >
              Belum Ada Hasil Bacaan Screenshot Resep
            </h1>
            <p className="max-w-[68ch] text-sm leading-relaxed text-muted-foreground">
              Tempel screenshot e-resep (Ctrl+V) atau unggah gambar resep dari
              halaman Susun Obat terlebih dahulu. Halaman ini akan menampilkan
              daftar obat hasil bacaan untuk Anda verifikasi sebelum skrining
              interaksi dijalankan.
            </p>
          </div>
        </div>

        <div className="border-t border-border pt-4">
          <Button asChild className="h-11 gap-2 px-4 sm:h-10">
            <Link href="/interaksi">
              <ArrowLeft
                className="size-4"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span>Kembali ke Susun Obat</span>
            </Link>
          </Button>
        </div>
      </section>
    );
  }

  return (
    <div className="flex w-full flex-1 flex-col gap-5">
      {/* Header Halaman Konfirmasi */}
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
              <span>Kembali ke Susun Obat</span>
            </Link>
          </div>
          <h1 className="text-balance text-2xl font-semibold tracking-tight text-foreground md:text-3xl">
            Konfirmasi Daftar Obat Resep
          </h1>
          <p className="max-w-[68ch] text-pretty text-sm leading-relaxed text-muted-foreground md:text-[15px]">
            Tinjau, sunting ejaan, atau hapus baris obat hasil bacaan screenshot
            sebelum menjalankan skrining interaksi.
          </p>
        </div>
      </header>

      {/* Layar Penuh ConfirmationDrugList (HITL Wajib) */}
      <ConfirmationDrugList
        key={ocrSessionId}
        fullPage
        items={stagedOcrItems}
        existingDrugCount={items.length}
        onConfirmAndCheck={handleConfirmOcrAndCheck}
        onConfirmAppend={handleConfirmOcrAppend}
        onConfirmReplace={handleConfirmOcrReplace}
        onCancel={handleCancelOcr}
      />
    </div>
  );
}
