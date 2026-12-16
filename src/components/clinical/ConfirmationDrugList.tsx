"use client";

import * as React from "react";
import { AlertTriangle, ArrowLeftRight, Check, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { ExtractedPrescriptionDrug } from "@/lib/services/prescription-ocr";
import { cn } from "@/lib/utils";

export const MAX_EXTRACTED_DRUG_NAME_LENGTH = 160;

export interface ConfirmationDraftState {
  source: readonly ExtractedPrescriptionDrug[];
  drafts: ExtractedPrescriptionDrug[];
}

function cloneExtractedDrugs(
  items: readonly ExtractedPrescriptionDrug[],
): ExtractedPrescriptionDrug[] {
  return items.map((item) => ({
    ...item,
    brandIngredients: [...item.brandIngredients],
  }));
}

/**
 * Mengembalikan draft suntingan aktif selama sumber prop `items` belum berubah,
 * atau menyinkronkan ulang ke daftar `items` terbaru saat pemindaian baru tiba.
 */
export function resolveConfirmationDraftItems(
  state: ConfirmationDraftState,
  items: readonly ExtractedPrescriptionDrug[],
): ExtractedPrescriptionDrug[] {
  return state.source === items ? state.drafts : cloneExtractedDrugs(items);
}

/**
 * Memperbarui teks nama obat pada daftar konfirmasi sambil membatasi panjang
 * maksimal 160 karakter dan melepaskan ikatan ID katalog bila nama diubah manual.
 */
export function applyExtractedDrugNameEdit(
  drafts: readonly ExtractedPrescriptionDrug[],
  id: string,
  nextValue: string,
): ExtractedPrescriptionDrug[] {
  const boundedValue = nextValue.slice(0, MAX_EXTRACTED_DRUG_NAME_LENGTH);

  return drafts.map((item) => {
    if (item.id !== id) return item;
    // Bila teks disunting manual, lepaskan ikatan ID katalog lama agar tidak terjadi ketidakcocokan zat aktif
    const changedFromMatched =
      boundedValue.trim().toLowerCase() !==
      item.suggestedName.trim().toLowerCase();

    return {
      ...item,
      suggestedName: boundedValue,
      ...(changedFromMatched
        ? {
            matchedKind: "manual" as const,
            productId: null,
            ingredientId: null,
            brandManufacturer: null,
            brandIngredients: [],
            usanName: null,
            drugClass: null,
          }
        : {}),
    };
  });
}

export function removeExtractedDrugRow(
  drafts: readonly ExtractedPrescriptionDrug[],
  id: string,
): ExtractedPrescriptionDrug[] {
  return drafts.filter((item) => item.id !== id);
}

export interface ConfirmationDrugListProps {
  items: readonly ExtractedPrescriptionDrug[];
  existingDrugCount: number;
  onConfirmAppend: (confirmed: ExtractedPrescriptionDrug[]) => void;
  onConfirmReplace: (confirmed: ExtractedPrescriptionDrug[]) => void;
  /** Opsional: bila daftar sebelumnya kosong dan >=2 obat valid, jalankan konfirmasi sekaligus periksa interaksi */
  onConfirmAndCheck?: (confirmed: ExtractedPrescriptionDrug[]) => void;
  onCancel: () => void;
  /** Render lega sebagai kartu halaman penuh (/interaksi/konfirmasi) */
  fullPage?: boolean;
}

export function ConfirmationDrugList({
  items,
  existingDrugCount,
  onConfirmAppend,
  onConfirmReplace,
  onConfirmAndCheck,
  onCancel,
  fullPage = false,
}: ConfirmationDrugListProps) {
  const [draftState, setDraftState] = React.useState<ConfirmationDraftState>(
    () => ({
      source: items,
      drafts: cloneExtractedDrugs(items),
    }),
  );

  const draftItems = resolveConfirmationDraftItems(draftState, items);

  function handleNameChange(id: string, nextValue: string) {
    setDraftState((prev) => {
      const base = resolveConfirmationDraftItems(prev, items);
      return {
        source: items,
        drafts: applyExtractedDrugNameEdit(base, id, nextValue),
      };
    });
  }

  function handleRemoveRow(id: string) {
    setDraftState((prev) => {
      const base = resolveConfirmationDraftItems(prev, items);
      return {
        source: items,
        drafts: removeExtractedDrugRow(base, id),
      };
    });
  }

  const validDraftItems = draftItems.filter((item) => {
    const trimmedLength = item.suggestedName.trim().length;
    return trimmedLength >= 2 && trimmedLength <= MAX_EXTRACTED_DRUG_NAME_LENGTH;
  });

  const useFlexibleEmptyListFlow =
    Boolean(onConfirmAndCheck) && existingDrugCount === 0;
  const canCheckDirectly =
    useFlexibleEmptyListFlow && validDraftItems.length >= 2;

  return (
    <section
      aria-label="Konfirmasi daftar obat hasil pembacaan screenshot resep"
      className={cn(
        "flex flex-col overflow-hidden rounded-xl border",
        fullPage
          ? "border-border bg-card"
          : "gap-3 border-brand-primary/40 bg-brand-primary/5 p-3.5",
      )}
    >
      <div
        className={cn(
          "flex items-start justify-between gap-2",
          fullPage && "border-b border-border bg-muted/25 px-4 py-3.5 md:px-5",
        )}
      >
        <div className="flex flex-col gap-0.5">
          <div className="flex items-center gap-2">
            <h3
              className={cn(
                "font-semibold uppercase tracking-wider",
                fullPage
                  ? "text-sm text-muted-foreground"
                  : "text-xs text-foreground",
              )}
            >
              Konfirmasi Obat Hasil Bacaan
            </h3>
            <span className="rounded-md border border-border bg-card px-2 py-0.5 font-mono text-xs font-semibold tabular-nums text-foreground">
              {validDraftItems.length} obat
            </span>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            Periksa ejaan nama obat sebelum dimasukkan ke daftar skrining
            interaksi.
          </p>
        </div>

        {!fullPage ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={onCancel}
            aria-label="Batalkan hasil bacaan screenshot"
            className="min-h-11 min-w-11 shrink-0 text-muted-foreground hover:text-foreground md:size-8 md:min-h-8 md:min-w-8"
          >
            <X className="size-4" strokeWidth={1.75} aria-hidden="true" />
          </Button>
        ) : null}
      </div>

      <div className={cn(fullPage && "p-4 md:p-5")}>
        {draftItems.length > 0 ? (
          <ul
            className={cn(
              "flex flex-col gap-2.5",
              !fullPage && "max-h-64 overflow-y-auto pr-0.5",
            )}
          >
            {draftItems.map((item, idx) => {
              const kindLabel =
                item.matchedKind === "brand"
                  ? "Merek"
                  : item.matchedKind === "generic"
                    ? "Generik"
                    : "Manual";

              return (
                <li
                  key={item.id}
                  className={cn(
                    "flex flex-col gap-2 rounded-lg border border-border p-2.5",
                    fullPage ? "bg-background/70 p-3 md:p-3.5" : "bg-card",
                  )}
                >
                  <div className="flex items-center gap-2.5">
                    <span className="font-mono text-xs font-medium tabular-nums text-muted-foreground">
                      {idx + 1}.
                    </span>

                    <Input
                      type="text"
                      value={item.suggestedName}
                      maxLength={MAX_EXTRACTED_DRUG_NAME_LENGTH}
                      onChange={(e) => handleNameChange(item.id, e.target.value)}
                      aria-label={`Nama obat ke-${idx + 1}`}
                      className={cn(
                        "min-h-11 flex-1 bg-card text-base font-medium",
                        fullPage
                          ? "md:h-10 md:min-h-10 md:text-sm"
                          : "md:h-9 md:min-h-9 md:text-xs",
                      )}
                    />

                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      onClick={() => handleRemoveRow(item.id)}
                      aria-label={`Hapus ${item.suggestedName || "obat"} dari hasil bacaan`}
                      className="min-h-11 min-w-11 shrink-0 text-muted-foreground hover:bg-clinical-danger-bg hover:text-clinical-danger-foreground md:min-h-9 md:min-w-9"
                    >
                      <X
                        className="size-4"
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                    </Button>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 pl-6">
                    <span
                      className={cn(
                        "inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-semibold",
                        item.matchedKind === "brand"
                          ? "border-clinical-info-border bg-clinical-info-bg text-clinical-info-foreground"
                          : item.matchedKind === "generic"
                            ? "border-brand-primary/30 bg-brand-primary/10 text-brand-primary"
                            : "border-border bg-muted text-muted-foreground",
                      )}
                    >
                      {kindLabel}
                    </span>

                    {item.strength || item.dosageForm ? (
                      <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                        {[item.strength, item.dosageForm]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    ) : null}

                    {item.confidence === "low" ? (
                      <span className="inline-flex items-center gap-1 rounded border border-clinical-warning-border bg-clinical-warning-bg px-1.5 py-0.5 text-[10px] font-semibold text-clinical-warning-foreground">
                        <AlertTriangle
                          className="size-3"
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />
                        Perlu cek
                      </span>
                    ) : null}

                    {item.matchedKind === "brand" &&
                    item.brandIngredients.length > 0 ? (
                      <span className="text-[11px] text-muted-foreground">
                        Zat aktif:{" "}
                        {item.brandIngredients
                          .map((ing) => ing.innName)
                          .join(" + ")}
                      </span>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="rounded-lg border border-dashed border-border bg-muted/25 px-4 py-6 text-center text-xs text-muted-foreground">
            Seluruh baris hasil bacaan dihapus.
          </p>
        )}
      </div>

      <div
        className={cn(
          "flex flex-col gap-2.5",
          fullPage
            ? "border-t border-border bg-muted/20 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between md:px-5"
            : "pt-1",
        )}
      >
        {fullPage && useFlexibleEmptyListFlow && validDraftItems.length === 1 ? (
          <p className="text-xs text-muted-foreground">
            Baru <span className="font-mono font-semibold tabular-nums text-foreground">1</span>{" "}
            obat terbaca — simpan dulu ke daftar untuk menambahkan obat kedua.
          </p>
        ) : fullPage ? (
          <p className="text-xs text-muted-foreground">
            {existingDrugCount > 0 ? (
              <>
                Saat ini sudah ada{" "}
                <span className="font-mono font-semibold tabular-nums text-foreground">
                  {existingDrugCount}
                </span>{" "}
                obat di daftar Anda.
              </>
            ) : (
              "Pastikan seluruh ejaan obat sudah sesuai sebelum melanjutkan."
            )}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          {canCheckDirectly ? (
            <>
              <Button
                type="button"
                onClick={() => onConfirmAndCheck?.(validDraftItems)}
                className="min-h-11 gap-2 px-4 text-xs font-semibold md:min-h-10 md:text-sm"
              >
                <ArrowLeftRight
                  className="size-4"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <span>
                  Konfirmasi &amp; Periksa Interaksi (
                  <span className="font-mono tabular-nums">
                    {validDraftItems.length}
                  </span>{" "}
                  Obat)
                </span>
              </Button>

              <Button
                type="button"
                variant="outline"
                onClick={() => onConfirmAppend(validDraftItems)}
                className="min-h-11 bg-card px-3.5 text-xs font-medium md:min-h-10"
              >
                Simpan ke Daftar Dulu
              </Button>
            </>
          ) : useFlexibleEmptyListFlow ? (
            <Button
              type="button"
              disabled={validDraftItems.length === 0}
              onClick={() => onConfirmAppend(validDraftItems)}
              className="min-h-11 gap-1.5 px-4 text-xs font-semibold md:min-h-10 md:text-sm"
            >
              <Check
                className="size-4"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span>
                Simpan ke Daftar (
                <span className="font-mono tabular-nums">
                  {validDraftItems.length}
                </span>{" "}
                Obat)
              </span>
            </Button>
          ) : (
            <>
              <Button
                type="button"
                disabled={validDraftItems.length === 0}
                onClick={() => onConfirmAppend(validDraftItems)}
                className={cn(
                  "min-h-11 gap-1.5 px-3.5 text-xs font-semibold",
                  fullPage ? "md:min-h-10 md:text-sm" : "flex-1 md:min-h-9",
                )}
              >
                {existingDrugCount > 0 ? (
                  <Plus
                    className="size-3.5"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                ) : (
                  <Check
                    className="size-3.5"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                )}
                <span>
                  Tambahkan ke Daftar (
                  <span className="font-mono tabular-nums">
                    {validDraftItems.length}
                  </span>{" "}
                  Obat)
                </span>
              </Button>

              {existingDrugCount > 0 && validDraftItems.length > 0 ? (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => onConfirmReplace(validDraftItems)}
                  className={cn(
                    "min-h-11 bg-card px-3 text-xs font-medium",
                    fullPage ? "md:min-h-10" : "md:min-h-9",
                  )}
                >
                  Ganti Daftar
                </Button>
              ) : null}
            </>
          )}

          <Button
            type="button"
            variant="ghost"
            onClick={onCancel}
            className={cn(
              "min-h-11 px-3 text-xs text-muted-foreground",
              fullPage ? "md:min-h-10" : "md:min-h-9",
            )}
          >
            Batal
          </Button>
        </div>
      </div>
    </section>
  );
}
