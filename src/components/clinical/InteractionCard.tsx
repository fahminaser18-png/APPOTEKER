"use client";

import * as React from "react";
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ClipboardCheck,
  ExternalLink,
  HelpCircle,
  Info,
  Loader2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { ClinicalNumericText } from "@/components/clinical/ClinicalNumericText";
import {
  getInteractionSourceLabel,
  getSeverityDisplayMeta,
  selectFocusedDisplayReferenceLinks,
} from "@/components/clinical/interaction-helpers";
import type { InteractionPairOutcome } from "@/lib/clinical/interaction-engine";
import { cn } from "@/lib/utils";

export interface InteractionCardProps {
  interaction: InteractionPairOutcome;
  defaultExpanded?: boolean;
  onRetryUnverified?: (interaction: InteractionPairOutcome) => void;
  isRetrying?: boolean;
  className?: string;
}

function SeverityIcon({
  severity,
  verificationStatus,
}: {
  severity: InteractionPairOutcome["severity"];
  verificationStatus: InteractionPairOutcome["verificationStatus"];
}) {
  if (verificationStatus === "unverified") {
    return (
      <HelpCircle
        className="size-3.5 shrink-0"
        strokeWidth={1.75}
        aria-hidden="true"
      />
    );
  }

  switch (severity) {
    case "major":
      return (
        <ShieldAlert
          className="size-3.5 shrink-0"
          strokeWidth={1.75}
          aria-hidden="true"
        />
      );
    case "moderate":
      return (
        <AlertTriangle
          className="size-3.5 shrink-0"
          strokeWidth={1.75}
          aria-hidden="true"
        />
      );
    case "minor":
      return (
        <Info
          className="size-3.5 shrink-0"
          strokeWidth={1.75}
          aria-hidden="true"
        />
      );
    case "none":
      return (
        <CheckCircle2
          className="size-3.5 shrink-0"
          strokeWidth={1.75}
          aria-hidden="true"
        />
      );
    default:
      return (
        <AlertCircle
          className="size-3.5 shrink-0"
          strokeWidth={1.75}
          aria-hidden="true"
        />
      );
  }
}

/**
 * Kartu Hasil Interaksi Klinis (DESIGN.md §5.5).
 * - Kartu Major selalu terbuka dengan aksen garis kiri merah 4px.
 * - Kartu Moderate, Minor, dan None mendukung accordion ringkas agar polifarmasi tetap bersih.
 * - Menampilkan lencana sumber transparan (Drugs.com vs Sumber Klinis Sekunder) serta
 *   tautan referensi primer 1-klik yang memprioritaskan Drugs.com di posisi teratas.
 */
export function InteractionCard({
  interaction,
  defaultExpanded,
  onRetryUnverified,
  isRetrying = false,
  className,
}: InteractionCardProps) {
  const severityMeta = getSeverityDisplayMeta(
    interaction.severity,
    interaction.verificationStatus,
  );
  const sourceMeta = getInteractionSourceLabel(interaction);
  const sortedLinks = React.useMemo(
    () => selectFocusedDisplayReferenceLinks(interaction.referenceLinks),
    [interaction.referenceLinks],
  );

  const initialOpen =
    severityMeta.isAlwaysExpanded ||
    (defaultExpanded !== undefined
      ? defaultExpanded
      : interaction.verificationStatus === "unverified");

  const [expanded, setExpanded] = React.useState(initialOpen);
  const contentId = React.useId();

  const isExpanded = severityMeta.isAlwaysExpanded ? true : expanded;
  const isUnverified = interaction.verificationStatus === "unverified";
  const hasBrandOrigin =
    interaction.drugASourceBrands.length > 0 ||
    interaction.drugBSourceBrands.length > 0;

  const headerInner = (
    <div className="flex w-full flex-col gap-2 text-left">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            data-severity-badge={
              isUnverified ? "unverified" : interaction.severity
            }
            className={cn(
              "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold",
              severityMeta.badgeClassName,
            )}
          >
            <SeverityIcon
              severity={interaction.severity}
              verificationStatus={interaction.verificationStatus}
            />
            <span>{severityMeta.badgeLabel}</span>
          </span>

          {sourceMeta ? (
            sourceMeta.isDrugsCom ? (
              <span
                data-source-tier="drugs_com"
                className="inline-flex items-center gap-1 rounded-full border border-clinical-info-border bg-clinical-info-bg px-2.5 py-0.5 text-xs font-medium text-clinical-info-foreground"
              >
                <ShieldCheck
                  className="size-3 shrink-0"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <span>Drugs.com</span>
              </span>
            ) : (
              <>
                <span
                  data-source-tier="secondary_clinical"
                  className="inline-flex items-center gap-1 rounded-full border border-clinical-warning-border bg-clinical-warning-bg px-2.5 py-0.5 text-xs font-medium text-clinical-warning-foreground"
                >
                  <span>Sumber Klinis Sekunder</span>
                </span>
                <span className="inline-flex items-center rounded-full border border-border bg-muted px-2.5 py-0.5 text-xs font-medium text-foreground">
                  {sourceMeta.label}
                </span>
              </>
            )
          ) : null}

          {interaction.fromCache ? (
            <span className="inline-flex items-center rounded-full border border-border bg-muted/70 px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
              Data Tersimpan
            </span>
          ) : null}
        </div>

        {!severityMeta.isAlwaysExpanded ? (
          <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
            <span className="hidden sm:inline">
              {isExpanded ? "Sembunyikan" : "Lihat Detail"}
            </span>
            <ChevronDown
              className={cn(
                "size-4 shrink-0 transition-transform duration-150",
                isExpanded && "rotate-180",
              )}
              strokeWidth={1.75}
              aria-hidden="true"
            />
          </span>
        ) : null}
      </div>

      <div className="flex flex-col gap-1">
        <h3 className="text-base font-semibold tracking-tight text-foreground md:text-[17px]">
          <span>{interaction.drugADisplay}</span>
          <span
            aria-hidden="true"
            className="mx-2 font-mono text-sm font-normal text-muted-foreground"
          >
            +
          </span>
          <span>{interaction.drugBDisplay}</span>
        </h3>

        {hasBrandOrigin ? (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <span>Asal merek:</span>
            {interaction.drugASourceBrands.length > 0 ? (
              <span className="inline-flex flex-wrap items-center gap-1 rounded-md border border-border bg-muted/60 px-2 py-0.5 text-foreground">
                <span className="font-medium">
                  {interaction.drugASourceBrands.join(", ")}
                </span>
                <span className="text-muted-foreground">
                  ({interaction.drugADisplay})
                </span>
              </span>
            ) : null}
            {interaction.drugBSourceBrands.length > 0 ? (
              <span className="inline-flex flex-wrap items-center gap-1 rounded-md border border-border bg-muted/60 px-2 py-0.5 text-foreground">
                <span className="font-medium">
                  {interaction.drugBSourceBrands.join(", ")}
                </span>
                <span className="text-muted-foreground">
                  ({interaction.drugBDisplay})
                </span>
              </span>
            ) : null}
          </div>
        ) : null}

        {!isExpanded && interaction.summaryId ? (
          <p className="line-clamp-2 max-w-[68ch] pt-0.5 text-sm leading-relaxed text-muted-foreground">
            <ClinicalNumericText text={interaction.summaryId} />
          </p>
        ) : null}
      </div>
    </div>
  );

  return (
    <article
      data-interaction-pair={interaction.pairKey}
      data-severity={interaction.severity}
      data-verification-status={interaction.verificationStatus}
      className={cn(
        "flex flex-col rounded-xl border transition-colors",
        severityMeta.cardBorderClassName,
        className,
      )}
    >
      {/* Header kartu (tombol accordion untuk Moderate/Minor/Unverified/None; statis terbuka untuk Major) */}
      {severityMeta.isAlwaysExpanded ? (
        <div className="p-4 md:p-5">{headerInner}</div>
      ) : (
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={isExpanded}
          aria-controls={contentId}
          className="flex min-h-11 w-full items-start rounded-xl p-4 transition-colors outline-none hover:bg-muted/30 focus-visible:ring-2 focus-visible:ring-ring md:p-5"
        >
          {headerInner}
        </button>
      )}

      {/* Konten detail klinis terstruktur */}
      {isExpanded ? (
        <div
          id={contentId}
          className="flex flex-col gap-4 border-t border-border px-4 py-4 md:px-5"
        >
          {isUnverified ? (
            <div
              role="status"
              className="flex flex-col gap-3 rounded-lg border border-dashed border-clinical-warning-border bg-clinical-warning-bg p-3.5 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="flex items-start gap-2.5">
                <AlertTriangle
                  className="mt-0.5 size-4 shrink-0 text-clinical-warning-foreground"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <div className="flex flex-col gap-1">
                  <p className="text-xs font-semibold text-clinical-warning-foreground">
                    Verifikasi Sementara Gagal — Jangan Dianggap Aman
                  </p>
                  <p className="max-w-[68ch] text-xs leading-relaxed text-foreground">
                    Pasangan obat ini belum berhasil diverifikasi dari referensi
                    klinis daring saat ini. Tidak adanya hasil terverifikasi
                    bukan berarti pasangan ini bebas interaksi.
                  </p>
                </div>
              </div>

              {onRetryUnverified ? (
                <button
                  type="button"
                  disabled={isRetrying}
                  onClick={() => onRetryUnverified(interaction)}
                  className="inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-border bg-card px-3.5 text-xs font-medium text-foreground transition-colors outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 md:min-h-9"
                >
                  {isRetrying ? (
                    <>
                      <Loader2
                        className="size-3.5 animate-spin text-brand-primary motion-reduce:animate-none"
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                      <span>Memverifikasi Ulang...</span>
                    </>
                  ) : (
                    <>
                      <RefreshCw
                        className="size-3.5 text-brand-primary"
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                      <span>Coba Verifikasi Ulang</span>
                    </>
                  )}
                </button>
              ) : null}
            </div>
          ) : null}

          {/* Ringkasan Klinis */}
          {interaction.summaryId ? (
            <section className="flex flex-col gap-1">
              <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Ringkasan Klinis
              </h4>
              <p className="max-w-[68ch] text-sm leading-relaxed text-foreground md:text-[15px]">
                <ClinicalNumericText text={interaction.summaryId} />
              </p>
            </section>
          ) : null}

          {/* Mekanisme & Dampak Klinis */}
          {interaction.mechanismId || interaction.clinicalEffectId ? (
            <div
              className={cn(
                "grid grid-cols-1 gap-3.5",
                interaction.mechanismId &&
                  interaction.clinicalEffectId &&
                  "xl:grid-cols-2",
              )}
            >
              {interaction.mechanismId ? (
                <section className="flex flex-col gap-1 rounded-lg border border-border bg-background/60 p-3.5">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Mekanisme
                  </h4>
                  <p className="max-w-[68ch] text-sm leading-relaxed text-foreground">
                    <ClinicalNumericText text={interaction.mechanismId} />
                  </p>
                </section>
              ) : null}

              {interaction.clinicalEffectId ? (
                <section className="flex flex-col gap-1 rounded-lg border border-border bg-background/60 p-3.5">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Dampak Klinis
                  </h4>
                  <p className="max-w-[68ch] text-sm leading-relaxed text-foreground">
                    <ClinicalNumericText text={interaction.clinicalEffectId} />
                  </p>
                </section>
              ) : null}
            </div>
          ) : null}

          {/* Rekomendasi Manajemen Apoteker */}
          {interaction.managementId ? (
            <section className="flex flex-col gap-1.5 rounded-lg border border-border bg-muted/45 p-3.5">
              <div className="flex items-center gap-1.5">
                <ClipboardCheck
                  className="size-4 shrink-0 text-brand-primary"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <h4 className="text-xs font-semibold uppercase tracking-wider text-foreground">
                  Rekomendasi Manajemen Apoteker
                </h4>
              </div>
              <p className="max-w-[68ch] text-sm leading-relaxed text-foreground">
                <ClinicalNumericText text={interaction.managementId} />
              </p>
            </section>
          ) : null}

          {/* Chip Parameter Monitoring */}
          {interaction.monitoringParameters.length > 0 ? (
            <section className="flex flex-col gap-2">
              <div className="flex items-center gap-1.5">
                <Activity
                  className="size-3.5 shrink-0 text-muted-foreground"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Parameter Monitoring
                </h4>
              </div>
              <ul
                aria-label="Parameter monitoring klinis"
                className="flex flex-wrap gap-1.5"
              >
                {interaction.monitoringParameters.map((param) => (
                  <li
                    key={param}
                    className="inline-flex items-center rounded-lg border border-border bg-muted/60 px-2.5 py-1 text-xs font-medium text-foreground"
                  >
                    <ClinicalNumericText text={param} />
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {/* Tautan Referensi Primer 1-Klik (hanya dirender jika tersedia URL valid) */}
          {sortedLinks.length > 0 ? (
            <section className="flex flex-col gap-2 border-t border-border pt-3">
              <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Tautan Referensi Primer
              </h4>
              <ul
                aria-label="Tautan referensi klinis terverifikasi"
                className="flex flex-col gap-1.5"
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
                        className={cn(
                          "group/ref flex min-h-11 items-center justify-between gap-2.5 rounded-lg border px-3 py-2 text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring md:min-h-9",
                          isPrimaryDrugsCom
                            ? "border-clinical-info-border bg-clinical-info-bg text-clinical-info-foreground hover:border-clinical-info/60"
                            : "border-border bg-background text-foreground hover:bg-muted",
                        )}
                      >
                        <span className="flex min-w-0 flex-wrap items-center gap-2">
                          {isPrimaryDrugsCom ? (
                            <span className="shrink-0 rounded-md border border-clinical-info-border bg-card px-1.5 py-0.5 text-[11px] font-semibold text-clinical-info-foreground">
                              Drugs.com
                            </span>
                          ) : (
                            <span className="shrink-0 rounded-md border border-border bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                              {link.domain}
                            </span>
                          )}
                          <span className="truncate font-medium group-hover/ref:underline">
                            {link.title}
                          </span>
                        </span>

                        <ExternalLink
                          className="size-3 shrink-0 opacity-80 transition-transform duration-150 group-hover/ref:translate-x-0.5 motion-reduce:transform-none"
                          strokeWidth={1.75}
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
