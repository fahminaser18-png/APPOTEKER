"use client";

import * as React from "react";
import { AlertCircle, ImageUp, Loader2 } from "lucide-react";
import { ClinicalInlineProgressBar } from "@/components/clinical/ClinicalLoadingState";
import { Button } from "@/components/ui/button";
import {
  extractImageFileFromDataTransfer,
  validateClientPrescriptionFile,
} from "@/lib/client/prescription-image";
import { cn } from "@/lib/utils";

export interface DropzoneLocalErrorState {
  message: string;
  againstServerError: string | null;
  againstIsExtracting: boolean;
}

export function resolveDropzoneDisplayedError(params: {
  isExtracting: boolean;
  serverError: string | null;
  localError: DropzoneLocalErrorState | null;
}): string | null {
  if (params.isExtracting) {
    return null;
  }

  if (
    params.localError &&
    params.serverError === params.localError.againstServerError &&
    params.isExtracting === params.localError.againstIsExtracting
  ) {
    return params.localError.message;
  }

  return params.serverError;
}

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
  const [localErrorState, setLocalErrorState] =
    React.useState<DropzoneLocalErrorState | null>(null);

  if (isExtracting && localErrorState !== null) {
    setLocalErrorState(null);
  }

  const isBusy = disabled || isExtracting;

  function raiseLocalError(message: string) {
    setLocalErrorState({
      message,
      againstServerError: errorMessage,
      againstIsExtracting: isExtracting,
    });
  }

  function handleCandidateFile(file: File | null) {
    if (!file || isBusy) return;
    const validation = validateClientPrescriptionFile(file);
    if (!validation.ok) {
      raiseLocalError(validation.error);
      return;
    }
    setLocalErrorState(null);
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
      raiseLocalError("Seret file gambar screenshot resep (PNG, JPG, atau WebP).");
      return;
    }
    handleCandidateFile(file);
  }

  const displayedError = resolveDropzoneDisplayedError({
    isExtracting,
    serverError: errorMessage,
    localError: localErrorState,
  });

  return (
    <div className="flex flex-col gap-2">
      <div
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={cn(
          "flex flex-col gap-3 rounded-lg border border-dashed px-4 py-3 transition-colors duration-150 ease-unslop",
          isExtracting
            ? "border-brand-primary/40 bg-card"
            : isDragActive
              ? "border-brand-primary bg-brand-primary/5"
              : "border-border-strong bg-muted/40 dark:border-border",
          disabled && !isExtracting && "opacity-75",
        )}
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <span className="mt-0.5 text-muted-foreground">
              {isExtracting ? (
                <Loader2
                  className="size-4 animate-spin text-brand-primary motion-reduce:animate-none"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
              ) : (
                <ImageUp className="size-4" strokeWidth={1.5} aria-hidden="true" />
              )}
            </span>
            <div className="flex flex-col gap-1">
              <p className="text-sm font-medium text-foreground">
                {isExtracting
                  ? "Membaca daftar obat dari screenshot resep..."
                  : "Impor dari screenshot resep elektronik"}
              </p>
              <p className="text-xs leading-relaxed text-text-secondary">
                {isExtracting ? (
                  "Daftar hasil bacaan akan ditampilkan untuk Anda konfirmasi terlebih dahulu"
                ) : (
                  <>
                    Tekan{" "}
                    <kbd className="rounded border border-border bg-card px-1.5 py-0.5 font-mono text-xs text-foreground">
                      Ctrl+V
                    </kbd>{" "}
                    di halaman ini, seret gambar ke sini, atau pilih file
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

        {isExtracting ? (
          <ClinicalInlineProgressBar label="Membaca screenshot resep" />
        ) : null}
      </div>

      {displayedError ? (
        <p
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-clinical-warning-border bg-clinical-warning-bg px-3 py-2 text-xs text-clinical-warning-foreground"
        >
          <AlertCircle
            className="mt-0.5 size-4 shrink-0"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <span>{displayedError}</span>
        </p>
      ) : null}
    </div>
  );
}
