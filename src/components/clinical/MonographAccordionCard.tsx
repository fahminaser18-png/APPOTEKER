"use client";

import * as React from "react";
import { ChevronDown } from "lucide-react";
import type { ClinicalRiskTone } from "@/components/clinical/clinical-helpers";
import { SectionCitationFooter } from "@/components/clinical/SourceCitationBadge";
import type { SectionCitation } from "@/lib/clinical/monograph-dosing";
import { cn } from "@/lib/utils";

const STATUS_TONE_CLASS: Record<ClinicalRiskTone, string> = {
  safe: "border-clinical-safe-border bg-clinical-safe-bg text-clinical-safe-foreground",
  warning:
    "border-clinical-warning-border bg-clinical-warning-bg text-clinical-warning-foreground",
  danger:
    "border-clinical-danger-border bg-clinical-danger-bg text-clinical-danger-foreground",
  info: "border-clinical-info-border bg-clinical-info-bg text-clinical-info-foreground",
  neutral: "border-border bg-muted text-muted-foreground",
};

export interface MonographAccordionCardProps {
  id: string;
  title: string;
  isOpen: boolean;
  onToggle: () => void;
  statusLabel?: string | null;
  statusTone?: ClinicalRiskTone;
  accentTone?: ClinicalRiskTone;
  citations?: SectionCitation[];
  citationEmptyFallbackLabel?: string;
  bodyClassName?: string;
  footer?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}

/**
 * Collapsible clinical monograph card following the Pharmacopoeia Ledger system.
 * Uses native HTML `hidden` on the content region (rather than unmounting) so
 * SSR HTML and clinical references remain intact while keeping initial density calm.
 */
export function MonographAccordionCard({
  id,
  title,
  isOpen,
  onToggle,
  statusLabel,
  statusTone = "neutral",
  accentTone,
  citations,
  citationEmptyFallbackLabel,
  bodyClassName,
  footer,
  children,
  className,
}: MonographAccordionCardProps) {
  const headingId = `${id}-heading`;
  const panelId = `${id}-panel`;
  const cleanStatusLabel = statusLabel?.trim() || null;

  return (
    <section
      aria-labelledby={headingId}
      className={cn(
        "flex flex-col overflow-hidden rounded-xl border border-border bg-card shadow-[0_1px_2px_rgba(0,0,0,0.04)] dark:shadow-none",
        accentTone === "danger" && "border-l-2 border-l-clinical-danger",
        accentTone === "warning" && "border-l-2 border-l-clinical-warning",
        className,
      )}
    >
      <h2 id={headingId} className="m-0">
        <button
          type="button"
          aria-expanded={isOpen}
          aria-controls={panelId}
          onClick={onToggle}
          className="flex min-h-12 w-full cursor-pointer items-center justify-between gap-3 px-5 py-4 text-left transition-colors duration-150 ease-unslop hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/40 focus-visible:outline-none md:px-6"
        >
          <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
            <span className="text-sm font-medium text-foreground">
              {title}
            </span>

            {cleanStatusLabel ? (
              <span
                data-status-pill="true"
                className={cn(
                  "inline-flex max-w-full items-center truncate rounded-md border px-2 py-1 text-xs leading-none font-medium tabular-nums sm:max-w-[280px]",
                  STATUS_TONE_CLASS[statusTone],
                )}
              >
                {cleanStatusLabel}
              </span>
            ) : null}
          </span>

          <ChevronDown
            className={cn(
              "size-4 shrink-0 text-muted-foreground transition-transform duration-150 ease-unslop motion-reduce:transition-none",
              isOpen && "rotate-180",
            )}
            strokeWidth={1.5}
            aria-hidden="true"
          />
        </button>
      </h2>

      <div
        id={panelId}
        role="region"
        aria-labelledby={headingId}
        hidden={!isOpen}
        className="border-t border-border"
      >
        <div className={cn("p-5 md:p-6", bodyClassName)}>{children}</div>
        {footer}
        {citations && citations.length > 0 ? (
          <SectionCitationFooter
            citations={citations}
            emptyFallbackLabel={citationEmptyFallbackLabel}
          />
        ) : citationEmptyFallbackLabel ? (
          <SectionCitationFooter
            citations={[]}
            emptyFallbackLabel={citationEmptyFallbackLabel}
          />
        ) : null}
      </div>
    </section>
  );
}
