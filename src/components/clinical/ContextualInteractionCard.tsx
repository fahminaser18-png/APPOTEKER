"use client";

import * as React from "react";
import {
  AlertCircle,
  AlertTriangle,
  ChevronDown,
  ExternalLink,
  HelpCircle,
  Loader2,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
import { ClinicalNumericText } from "@/components/clinical/ClinicalNumericText";
import {
  getInteractionSourceLabel,
  getSeverityDisplayMeta,
  selectFocusedDisplayReferenceLinks,
} from "@/components/clinical/interaction-helpers";
import type { ContextualFlattenedItem } from "@/lib/clinical/contextual-interactions";
import { cn } from "@/lib/utils";

export interface ContextualInteractionCardProps {
  item: ContextualFlattenedItem;
  defaultExpanded?: boolean;
  onRetryUnverified?: (drugNorm: string) => void;
  isRetrying?: boolean;
  className?: string;
}

function ContextualSeverityMarker({
  severity,
  verificationStatus,
}: {
  severity: ContextualFlattenedItem["severity"];
  verificationStatus: ContextualFlattenedItem["verificationStatus"];
}) {
  if (verificationStatus === "unverified") {
    return (
      <HelpCircle
        className="size-3.5 shrink-0"
        strokeWidth={1.5}
        aria-hidden="true"
      />
    );
  }

  switch (severity) {
    case "major":
      return (
        <ShieldAlert
          className="size-3.5 shrink-0"
          strokeWidth={1.5}
          aria-hidden="true"
        />
      );
    case "moderate":
      return (
        <AlertTriangle
          className="size-3.5 shrink-0"
          strokeWidth={1.5}
          aria-hidden="true"
        />
      );
    case "minor":
      return (
        <span
          aria-hidden="true"
          className="size-1.5 shrink-0 rounded-full bg-clinical-info"
        />
      );
    case "none":
      return (
        <span
          aria-hidden="true"
          className="size-1.5 shrink-0 rounded-full bg-clinical-safe"
        />
      );
    default:
      return (
        <AlertCircle
          className="size-3.5 shrink-0"
          strokeWidth={1.5}
          aria-hidden="true"
        />
      );
  }
}

export function ContextualInteractionCard({
  item,
  defaultExpanded = false,
  onRetryUnverified,
  isRetrying = false,
  className,
}: ContextualInteractionCardProps) {
  const severityMeta = getSeverityDisplayMeta(
    item.severity,
    item.verificationStatus,
  );
  const sourceMeta = getInteractionSourceLabel({
    sourceTier: item.sourceTier,
    primarySource: item.primarySource,
  });
  const isUnverified = item.verificationStatus === "unverified";
  const sortedLinks = React.useMemo(
    () =>
      isUnverified ? [] : selectFocusedDisplayReferenceLinks(item.referenceLinks),
    [isUnverified, item.referenceLinks],
  );

  const initialOpen = severityMeta.isAlwaysExpanded || defaultExpanded;
  const [expanded, setExpanded] = React.useState(initialOpen);
  const contentId = React.useId();

  const isExpanded = severityMeta.isAlwaysExpanded ? true : expanded;
  const hasTarget = item.kind !== "drug_status" && Boolean(item.targetLabelId);
  const hasBrandOrigin = item.sourceBrands.length > 0;
  const contextLabel =
    item.interactionType === "food" ? "obat–makanan" : "obat–penyakit";

  const headerInner = (
    <div className="flex w-full flex-col gap-2 text-left">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span
            data-severity-badge={isUnverified ? "unverified" : item.severity}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs leading-none font-medium",
              severityMeta.badgeClassName,
            )}
          >
            <ContextualSeverityMarker
              severity={item.severity}
              verificationStatus={item.verificationStatus}
            />
            <span>{severityMeta.badgeLabel}</span>
          </span>

          {sourceMeta ? (
            sourceMeta.isDrugsCom ? (
              <span
                data-source-tier="drugs_com"
                className="font-mono text-xs text-text-secondary"
              >
                Drugs.com
              </span>
            ) : (
              <span
                data-source-tier="secondary_clinical"
                className="inline-flex items-center gap-1.5 text-xs text-text-secondary"
              >
                <span className="text-clinical-warning-foreground">
                  Sumber Klinis Sekunder
                </span>
                <span aria-hidden="true" className="text-muted-foreground">
                  ·
                </span>
                <span className="font-mono text-foreground">
                  {sourceMeta.label}
                </span>
              </span>
            )
          ) : null}

          {item.fromCache ? (
            <span className="text-xs text-muted-foreground">
              {sourceMeta ? "· Tersimpan" : "Tersimpan"}
            </span>
          ) : null}
        </div>

        {!severityMeta.isAlwaysExpanded ? (
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
            <span className="hidden sm:inline">
              {isExpanded ? "Sembunyikan" : "Lihat detail"}
            </span>
            <ChevronDown
              className={cn(
                "size-4 shrink-0 transition-transform duration-150 ease-unslop",
                isExpanded && "rotate-180",
              )}
              strokeWidth={1.5}
              aria-hidden="true"
            />
          </span>
        ) : null}
      </div>

      <div className="flex flex-col gap-1">
        <h3 className="text-base font-medium text-foreground">
          <span>{item.drugDisplay}</span>
          {hasTarget ? (
            <>
              <span
                aria-hidden="true"
                className="mx-2 font-mono text-sm font-normal text-muted-foreground"
              >
                ×
              </span>
              <span>{item.targetLabelId}</span>
            </>
          ) : null}
        </h3>

        {hasBrandOrigin ? (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <span>Asal merek</span>
            <span className="text-text-secondary">
              <span className="font-medium text-foreground">
                {item.sourceBrands.join(", ")}
              </span>{" "}
              ({item.drugDisplay})
            </span>
          </div>
        ) : null}
      </div>
    </div>
  );

  return (
    <article
      data-contextual-item={item.itemKey}
      data-interaction-type={item.interactionType}
      data-severity={item.severity}
      data-verification-status={item.verificationStatus}
      className={cn(
        "flex flex-col rounded-xl border shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition-colors duration-150 ease-unslop dark:shadow-none",
        severityMeta.cardBorderClassName,
        className,
      )}
    >
      {severityMeta.isAlwaysExpanded ? (
        <div className="p-5 md:p-6">{headerInner}</div>
      ) : (
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={isExpanded}
          aria-controls={contentId}
          className="flex min-h-11 w-full items-start rounded-xl p-5 transition-colors duration-150 ease-unslop outline-none hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring/40 md:p-6"
        >
          {headerInner}
        </button>
      )}

      {isExpanded ? (
        <div
          id={contentId}
          className="flex flex-col gap-5 border-t border-border px-5 py-5 md:px-6"
        >
          {isUnverified ? (
            <div
              role="status"
              className="flex flex-col gap-3 rounded-lg border border-dashed border-clinical-warning-border bg-clinical-warning-bg p-4 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="flex items-start gap-3">
                <AlertTriangle
                  className="mt-0.5 size-4 shrink-0 text-clinical-warning-foreground"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
                <div className="flex flex-col gap-1">
                  <p className="text-xs font-medium text-clinical-warning-foreground">
                    Verifikasi Sementara Gagal — Jangan Dianggap Aman
                  </p>
                  <p className="max-w-[68ch] text-xs leading-relaxed text-foreground">
                    Interaksi {contextLabel} untuk {item.drugDisplay} belum
                    berhasil diverifikasi dari referensi klinis daring saat ini.
                    Tidak adanya hasil terverifikasi bukan berarti obat ini
                    bebas interaksi {contextLabel}.
                  </p>
                </div>
              </div>

              {onRetryUnverified ? (
                <button
                  type="button"
                  disabled={isRetrying}
                  onClick={() => onRetryUnverified(item.drugNorm)}
                  className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-lg border border-border-strong bg-card px-4 text-xs font-medium text-foreground transition-colors duration-150 ease-unslop outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 disabled:pointer-events-none disabled:opacity-50 md:min-h-9 dark:border-border dark:bg-muted"
                >
                  {isRetrying ? (
                    <>
                      <Loader2
                        className="size-4 animate-spin text-brand-primary motion-reduce:animate-none"
                        strokeWidth={1.5}
                        aria-hidden="true"
                      />
                      <span>Memverifikasi ulang...</span>
                    </>
                  ) : (
                    <>
                      <RefreshCw
                        className="size-4 text-muted-foreground"
                        strokeWidth={1.5}
                        aria-hidden="true"
                      />
                      <span>Coba Verifikasi Ulang</span>
                    </>
                  )}
                </button>
              ) : null}
            </div>
          ) : null}

          {item.summaryId ? (
            <section className="flex flex-col gap-1">
              <h4 className="text-xs font-medium text-muted-foreground">
                Ringkasan Klinis
              </h4>
              <p className="max-w-[68ch] text-sm leading-relaxed text-foreground">
                <ClinicalNumericText text={item.summaryId} />
              </p>
            </section>
          ) : null}

          {item.managementId ? (
            <section className="flex flex-col gap-1 border-l-2 border-l-brand-primary pl-4">
              <h4 className="text-xs font-medium text-foreground">
                Rekomendasi Manajemen Apoteker
              </h4>
              <p className="max-w-[68ch] text-sm leading-relaxed text-foreground">
                <ClinicalNumericText text={item.managementId} />
              </p>
            </section>
          ) : null}

          {item.mechanismId || item.clinicalEffectId ? (
            <div
              className={cn(
                "grid grid-cols-1 gap-4 border-t border-border pt-4",
                item.mechanismId && item.clinicalEffectId && "xl:grid-cols-2",
              )}
            >
              {item.mechanismId ? (
                <section className="flex flex-col gap-1">
                  <h4 className="text-xs font-medium text-muted-foreground">
                    Mekanisme
                  </h4>
                  <p className="max-w-[68ch] text-sm leading-relaxed text-text-secondary">
                    <ClinicalNumericText text={item.mechanismId} />
                  </p>
                </section>
              ) : null}

              {item.clinicalEffectId ? (
                <section className="flex flex-col gap-1">
                  <h4 className="text-xs font-medium text-muted-foreground">
                    Dampak Klinis
                  </h4>
                  <p className="max-w-[68ch] text-sm leading-relaxed text-text-secondary">
                    <ClinicalNumericText text={item.clinicalEffectId} />
                  </p>
                </section>
              ) : null}
            </div>
          ) : null}

          {item.monitoringParameters.length > 0 ? (
            <section className="flex flex-col gap-2">
              <h4 className="text-xs font-medium text-muted-foreground">
                Parameter Monitoring
              </h4>
              <ul
                aria-label="Parameter monitoring klinis"
                className="flex flex-wrap gap-2"
              >
                {item.monitoringParameters.map((param) => (
                  <li
                    key={param}
                    className="inline-flex items-center rounded-md border border-border bg-muted/60 px-2 py-1 text-xs text-foreground"
                  >
                    <ClinicalNumericText text={param} />
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {sortedLinks.length > 0 ? (
            <section className="flex flex-col gap-2 border-t border-border pt-4">
              <h4 className="text-xs font-medium text-muted-foreground">
                Tautan Referensi Primer
              </h4>
              <ul
                aria-label="Tautan referensi klinis terverifikasi"
                className="flex flex-col gap-2"
              >
                {sortedLinks.map((link, index) => {
                  const isPrimaryDrugsCom = index === 0 && link.isDrugsCom;
                  return (
                    <li key={link.href}>
                      <a
                        href={link.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        data-reference-primary={
                          isPrimaryDrugsCom ? "drugs_com" : undefined
                        }
                        className="group/ref flex min-h-11 items-center justify-between gap-3 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs text-foreground transition-colors duration-150 ease-unslop outline-none hover:border-border-strong hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-ring/40 md:min-h-9"
                      >
                        <span className="flex min-w-0 flex-wrap items-center gap-2">
                          <span
                            className={cn(
                              "shrink-0 font-mono text-xs",
                              isPrimaryDrugsCom
                                ? "font-medium text-brand-primary"
                                : "text-muted-foreground",
                            )}
                          >
                            {isPrimaryDrugsCom ? "Drugs.com" : link.domain}
                          </span>
                          <span className="truncate font-normal text-foreground group-hover/ref:underline">
                            {link.title}
                          </span>
                        </span>

                        <ExternalLink
                          className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 ease-unslop group-hover/ref:translate-x-0.5 motion-reduce:transform-none"
                          strokeWidth={1.5}
                          aria-hidden="true"
                        />
                      </a>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}
