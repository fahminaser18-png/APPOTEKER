import { AlertOctagon } from "lucide-react";
import { ClinicalNumericText } from "@/components/clinical/ClinicalNumericText";
import type { ActiveIngredientDuplication } from "@/lib/clinical/interaction-engine";
import { cn } from "@/lib/utils";

export interface DuplicationAlertCardProps {
  duplication: ActiveIngredientDuplication;
  className?: string;
}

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
        "flex flex-col gap-4 rounded-xl border border-clinical-danger-border border-l-4 border-l-clinical-danger bg-clinical-danger-bg p-5 md:p-6",
        className,
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <AlertOctagon
            className="mt-1 size-4 shrink-0 text-clinical-danger-foreground"
            strokeWidth={1.5}
            aria-hidden="true"
          />

          <div className="flex flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2 text-xs text-clinical-danger-foreground">
              <span className="font-medium">Duplikasi Zat Aktif</span>
              <span aria-hidden="true">·</span>
              <span>Waspada risiko overdosis</span>
            </div>

            <h3 className="text-base font-medium text-foreground md:text-lg">
              {duplication.ingredientDisplay}
              {showUsan ? (
                <span className="ml-2 text-sm font-normal text-text-secondary">
                  ({duplication.usanName})
                </span>
              ) : null}
            </h3>
          </div>
        </div>

        <span className="font-mono text-xs font-medium tabular-nums text-clinical-danger-foreground">
          {originBadges.length} obat mengandung zat ini
        </span>
      </div>

      <p className="max-w-[68ch] text-sm leading-relaxed text-foreground">
        <ClinicalNumericText text={duplication.messageId} />
      </p>

      <div className="flex flex-col gap-2 border-t border-clinical-danger-border pt-3">
        <span className="text-xs font-medium text-clinical-danger-foreground">
          Sumber obat terdeteksi
        </span>
        <ul
          aria-label={`Daftar obat yang mengandung ${duplication.ingredientDisplay}`}
          className="flex flex-wrap gap-2"
        >
          {originBadges.map((source) => (
            <li
              key={`${duplication.ingredientNorm}-${source.inputIndex}-${source.label}`}
              className="inline-flex items-center gap-1.5 rounded-md border border-clinical-danger-border bg-card px-2 py-1 text-xs font-medium text-foreground"
            >
              <span>{source.label}</span>
              {source.sourceType === "brand" ? (
                <span className="font-normal text-muted-foreground">Merek</span>
              ) : source.sourceType === "generic" ? (
                <span className="font-normal text-muted-foreground">
                  Generik
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      </div>
    </article>
  );
}
