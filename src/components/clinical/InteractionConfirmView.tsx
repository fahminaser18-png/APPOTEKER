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
        className="flex flex-col items-start gap-4 rounded-xl border border-border bg-card p-6 shadow-[0_1px_2px_rgba(0,0,0,0.04)] dark:shadow-none"
      >
        <div className="flex items-start gap-3">
          <ScanLine
            className="mt-1 size-4 shrink-0 text-muted-foreground"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <div className="flex flex-col gap-1">
            <h1
              id="konfirmasi-kosong-heading"
              className="text-lg font-medium text-foreground md:text-xl"
            >
              Belum Ada Hasil Bacaan Screenshot Resep
            </h1>
            <p className="max-w-[68ch] text-sm leading-relaxed text-text-secondary">
              Tempel screenshot e-resep (Ctrl+V) atau unggah gambar resep dari
              halaman Susun Obat terlebih dahulu. Halaman ini akan menampilkan
              daftar obat hasil bacaan untuk Anda verifikasi sebelum skrining
              interaksi dijalankan.
            </p>
          </div>
        </div>

        <div className="border-t border-border pt-4">
          <Button asChild className="h-10 gap-2 px-4">
            <Link href="/interaksi">
              <ArrowLeft className="size-4" strokeWidth={1.5} aria-hidden="true" />
              <span>Kembali ke Susun Obat</span>
            </Link>
          </Button>
        </div>
      </section>
    );
  }

  return (
    <div className="flex w-full flex-1 flex-col gap-6">
      <header className="flex flex-col gap-2">
        <h1 className="text-balance text-[28px] leading-[1.15] font-medium text-foreground md:text-[32px]">
          Konfirmasi Daftar Obat Resep
        </h1>
        <p className="max-w-[68ch] text-pretty text-sm leading-relaxed text-text-secondary">
          Tinjau, sunting ejaan, atau hapus baris obat hasil bacaan screenshot
          sebelum menjalankan skrining interaksi
        </p>
      </header>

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
