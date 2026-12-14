import { AlertOctagon, Pill } from "lucide-react";
import { ClinicalNumericText } from "@/components/clinical/ClinicalNumericText";
import type { ActiveIngredientDuplication } from "@/lib/clinical/interaction-engine";
import { cn } from "@/lib/utils";

export interface DuplicationAlertCardProps {
  duplication: ActiveIngredientDuplication;
  className?: string;
}

/**
 * Kartu peringatan kritis Duplikasi Zat Aktif (DESIGN.md §5.5).
 * Selalu tampil terbuka paling atas dengan aksen garis tepi kiri merah 4px tanpa animasi berkedip.
 */
export function DuplicationAlertCard({
  duplication,
  className,
}: DuplicationAlertCardProps) {
  const originBadges =
    duplication.sourceItems.length > 0
      ? duplication.sourceItems
      : duplication.sourceBrands.map((brand, idx) => ({
          inputIndex: idx,
          label: brand,
          sourceType: "brand" as const,
        }));

  const showUsan =
    duplication.usanName &&
    duplication.usanName.toLowerCase() !==
      duplication.ingredientDisplay.toLowerCase();

  return (
    <article
      role="alert"
      data-card-kind="duplication"
      className={cn(
        "flex flex-col gap-3 rounded-xl border border-clinical-danger-border border-l-4 border-l-clinical-danger bg-clinical-danger-bg p-4 md:p-5",
        className,
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-2.5">
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border border-clinical-danger-border bg-card text-clinical-danger-foreground">
            <AlertOctagon
              className="size-4"
              strokeWidth={1.75}
              aria-hidden="true"
            />
          </span>

          <div className="flex flex-col gap-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center rounded-full border border-clinical-danger-border bg-card px-2.5 py-0.5 text-xs font-semibold text-clinical-danger-foreground">
                Duplikasi Zat Aktif
              </span>
              <span className="text-xs font-medium text-clinical-danger-foreground">
                Waspada Risiko Overdosis
              </span>
            </div>

            <h3 className="mt-1 text-base font-semibold tracking-tight text-foreground md:text-lg">
              {duplication.ingredientDisplay}
              {showUsan ? (
                <span className="ml-1.5 text-sm font-normal text-muted-foreground">
                  ({duplication.usanName})
                </span>
              ) : null}
            </h3>
          </div>
        </div>

        <span className="rounded-md border border-clinical-danger-border bg-card px-2 py-0.5 font-mono text-xs font-semibold tabular-nums text-clinical-danger-foreground">
          {originBadges.length} obat mengandung zat ini
        </span>
      </div>

      <p className="max-w-[68ch] text-sm leading-relaxed text-foreground">
        <ClinicalNumericText text={duplication.messageId} />
      </p>

      <div className="flex flex-col gap-1.5 border-t border-clinical-danger-border/60 pt-2.5">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-clinical-danger-foreground">
          Sumber Obat Terdeteksi
        </span>
        <ul
          aria-label={`Daftar obat yang mengandung ${duplication.ingredientDisplay}`}
          className="flex flex-wrap gap-1.5"
        >
          {originBadges.map((source) => (
            <li
              key={`${duplication.ingredientNorm}-${source.inputIndex}-${source.label}`}
              className="inline-flex items-center gap-1.5 rounded-lg border border-clinical-danger-border bg-card px-2.5 py-1 text-xs font-medium text-foreground"
            >
              <Pill
                className="size-3.5 shrink-0 text-clinical-danger-foreground"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span>{source.label}</span>
              {source.sourceType === "brand" ? (
                <span className="text-[11px] font-normal text-muted-foreground">
                  (Merek)
                </span>
              ) : source.sourceType === "generic" ? (
                <span className="text-[11px] font-normal text-muted-foreground">
                  (Generik)
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      </div>
    </article>
  );
}
