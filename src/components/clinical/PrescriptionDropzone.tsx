"use client";

import * as React from "react";
import { AlertCircle, ImageUp, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  extractImageFileFromDataTransfer,
  validateClientPrescriptionFile,
} from "@/lib/client/prescription-image";
import { cn } from "@/lib/utils";

export interface PrescriptionDropzoneProps {
  disabled?: boolean;
  isExtracting?: boolean;
  onFileSelected: (file: File) => void;
  errorMessage?: string | null;
}

export function PrescriptionDropzone({
  disabled = false,
  isExtracting = false,
  onFileSelected,
  errorMessage = null,
}: PrescriptionDropzoneProps) {
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const [isDragActive, setIsDragActive] = React.useState(false);
  const [localError, setLocalError] = React.useState<string | null>(null);

  const isBusy = disabled || isExtracting;

  function handleCandidateFile(file: File | null) {
    if (!file || isBusy) return;
    const validation = validateClientPrescriptionFile(file);
    if (!validation.ok) {
      setLocalError(validation.error);
      return;
    }
    setLocalError(null);
    onFileSelected(file);
  }

  function handleInputChange(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0] ?? null;
    event.target.value = "";
    handleCandidateFile(file);
  }

  function handleDragOver(event: React.DragEvent<HTMLDivElement>) {
    event.preventDefault();
    if (!isBusy) {
      setIsDragActive(true);
    }
  }

  function handleDragLeave(event: React.DragEvent<HTMLDivElement>) {
    event.preventDefault();
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setIsDragActive(false);
    }
  }

  function handleDrop(event: React.DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setIsDragActive(false);
    if (isBusy) return;
    const file = extractImageFileFromDataTransfer(event.dataTransfer);
    if (!file) {
      setLocalError("Seret file gambar screenshot resep (PNG, JPG, atau WebP).");
      return;
    }
    handleCandidateFile(file);
  }

  const displayedError = errorMessage ?? localError;

  return (
    <div className="flex flex-col gap-2">
      <div
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={cn(
          "flex flex-col gap-2.5 rounded-xl border border-dashed px-3.5 py-3 transition-colors sm:flex-row sm:items-center sm:justify-between",
          isDragActive
            ? "border-brand-primary bg-brand-primary/5"
            : "border-border bg-muted/25",
          isBusy && "opacity-75",
        )}
      >
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground">
            {isExtracting ? (
              <Loader2
                className="size-4 animate-spin text-brand-primary motion-reduce:animate-none"
                strokeWidth={1.75}
                aria-hidden="true"
              />
            ) : (
              <ImageUp
                className="size-4"
                strokeWidth={1.75}
                aria-hidden="true"
              />
            )}
          </span>
          <div className="flex flex-col gap-0.5">
            <p className="text-xs font-medium text-foreground">
              {isExtracting
                ? "Membaca daftar obat dari screenshot resep..."
                : "Impor dari Screenshot Resep Elektronik"}
            </p>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              {isExtracting ? (
                "Daftar hasil bacaan akan ditampilkan untuk Anda konfirmasi terlebih dahulu."
              ) : (
                <>
                  Tekan{" "}
                  <kbd className="rounded border border-border bg-card px-1 py-0.5 font-mono text-[10px] font-medium text-foreground">
                    Ctrl+V
                  </kbd>{" "}
                  di halaman ini, seret gambar ke sini, atau pilih file.
                </>
              )}
            </p>
          </div>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          onChange={handleInputChange}
          disabled={isBusy}
          className="sr-only"
          aria-label="Pilih gambar screenshot resep"
        />

        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={isBusy}
          onClick={() => fileInputRef.current?.click()}
          className="min-h-11 shrink-0 px-3 text-xs font-medium md:min-h-9"
        >
          Pilih Gambar
        </Button>
      </div>

      {displayedError ? (
        <p
          role="alert"
          className="flex items-start gap-1.5 rounded-lg border border-clinical-warning-border bg-clinical-warning-bg px-3 py-2 text-xs text-clinical-warning-foreground"
        >
          <AlertCircle
            className="mt-0.5 size-3.5 shrink-0"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span>{displayedError}</span>
        </p>
      ) : null}
    </div>
  );
}
