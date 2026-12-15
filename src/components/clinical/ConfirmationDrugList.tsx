"use client";

import * as React from "react";
import { AlertTriangle, Check, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { ExtractedPrescriptionDrug } from "@/lib/services/prescription-ocr";
import { cn } from "@/lib/utils";

export interface ConfirmationDrugListProps {
  items: readonly ExtractedPrescriptionDrug[];
  existingDrugCount: number;
  onConfirmAppend: (confirmed: ExtractedPrescriptionDrug[]) => void;
  onConfirmReplace: (confirmed: ExtractedPrescriptionDrug[]) => void;
  onCancel: () => void;
}

export function ConfirmationDrugList({
  items,
  existingDrugCount,
  onConfirmAppend,
  onConfirmReplace,
  onCancel,
}: ConfirmationDrugListProps) {
  const [draftItems, setDraftItems] = React.useState<ExtractedPrescriptionDrug[]>(
    () =>
      items.map((item) => ({
        ...item,
        brandIngredients: [...item.brandIngredients],
      })),
  );

  function handleNameChange(id: string, nextValue: string) {
    setDraftItems((prev) =>
      prev.map((item) => {
        if (item.id !== id) return item;
        // Bila teks disunting manual, lepaskan ikatan ID katalog lama agar tidak terjadi ketidakcocokan zat aktif
        const changedFromMatched =
          nextValue.trim().toLowerCase() !==
          item.suggestedName.trim().toLowerCase();
        return {
          ...item,
          suggestedName: nextValue,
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
      }),
    );
  }

  function handleRemoveRow(id: string) {
    setDraftItems((prev) => prev.filter((item) => item.id !== id));
  }

  const validDraftItems = draftItems.filter(
    (item) => item.suggestedName.trim().length >= 2,
  );

  return (
    <section
      aria-label="Konfirmasi daftar obat hasil pembacaan screenshot resep"
      className="flex flex-col gap-3 rounded-xl border border-brand-primary/40 bg-brand-primary/5 p-3.5"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <div className="flex items-center gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-foreground">
              Konfirmasi Obat Hasil Bacaan
            </h3>
            <span className="rounded-md border border-border bg-card px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-foreground">
              {validDraftItems.length} obat
            </span>
          </div>
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            Periksa ejaan nama obat sebelum dimasukkan ke daftar skrining
            interaksi.
          </p>
        </div>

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
      </div>

      {draftItems.length > 0 ? (
        <ul className="flex max-h-64 flex-col gap-2 overflow-y-auto pr-0.5">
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
                className="flex flex-col gap-1.5 rounded-lg border border-border bg-card p-2.5"
              >
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[11px] font-medium tabular-nums text-muted-foreground">
                    {idx + 1}.
                  </span>

                  <Input
                    type="text"
                    value={item.suggestedName}
                    onChange={(e) => handleNameChange(item.id, e.target.value)}
                    aria-label={`Nama obat ke-${idx + 1}`}
                    className="min-h-11 flex-1 text-xs font-medium md:h-9 md:min-h-9"
                  />

                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={() => handleRemoveRow(item.id)}
                    aria-label={`Hapus ${item.suggestedName || "obat"} dari hasil bacaan`}
                    className="min-h-11 min-w-11 shrink-0 text-muted-foreground hover:bg-clinical-danger-bg hover:text-clinical-danger-foreground md:min-h-8 md:min-w-8"
                  >
                    <X className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                  </Button>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 pl-5">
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
                    <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
                      {[item.strength, item.dosageForm].filter(Boolean).join(" · ")}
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
                    <span className="text-[10px] text-muted-foreground">
                      Zat aktif:{" "}
                      {item.brandIngredients.map((ing) => ing.innName).join(" + ")}
                    </span>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="rounded-lg border border-dashed border-border bg-card px-3 py-3 text-center text-xs text-muted-foreground">
          Seluruh baris hasil bacaan dihapus.
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2 pt-1">
        <Button
          type="button"
          disabled={validDraftItems.length === 0}
          onClick={() => onConfirmAppend(validDraftItems)}
          className="min-h-11 flex-1 gap-1.5 px-3 text-xs font-semibold md:min-h-9"
        >
          {existingDrugCount > 0 ? (
            <Plus className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
          ) : (
            <Check className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
          )}
          <span>
            Tambahkan ke Daftar (
            <span className="font-mono tabular-nums">{validDraftItems.length}</span>{" "}
            Obat)
          </span>
        </Button>

        {existingDrugCount > 0 && validDraftItems.length > 0 ? (
          <Button
            type="button"
            variant="outline"
            onClick={() => onConfirmReplace(validDraftItems)}
            className="min-h-11 px-3 text-xs font-medium md:min-h-9"
          >
            Ganti Daftar
          </Button>
        ) : null}

        <Button
          type="button"
          variant="ghost"
          onClick={onCancel}
          className="min-h-11 px-3 text-xs text-muted-foreground md:min-h-9"
        >
          Batal
        </Button>
      </div>
    </section>
  );
}
