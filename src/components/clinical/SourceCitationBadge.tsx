import { ExternalLink } from "lucide-react";
import {
  getBrandProvenanceDisplay,
  isSafeHttpUrl,
} from "@/components/clinical/clinical-helpers";
import type { SectionCitation } from "@/lib/clinical/monograph-dosing";
import type {
  DrugProductSourceOrigin,
  DrugProductSourceType,
  SourceCitation,
} from "@/lib/drugs/normalize";
import { cn } from "@/lib/utils";

export interface CatalogSourceBadgeProps {
  sourceType: DrugProductSourceType;
  sourceOrigin?: DrugProductSourceOrigin | null;
  sourceUrl?: string | null;
  className?: string;
}

/**
 * Quiet provenance tag for brand catalog origin (KFA Kemenkes, Katalog Farmasi Indonesia,
 * Indeks Obat 2021, openFDA Global, Terverifikasi Admin). Neutral chrome, never alarm blue.
 */
export function CatalogSourceBadge({
  sourceType,
  sourceOrigin,
  sourceUrl,
  className,
}: CatalogSourceBadgeProps) {
  const provenance = getBrandProvenanceDisplay(sourceType, sourceOrigin);

  const badgeClass = cn(
    "inline-flex items-center gap-1.5 rounded-md border border-border bg-muted/60 px-2 py-1 text-xs leading-none font-normal text-text-secondary",
    className,
  );

  const isExternalProvenance =
    (provenance.kind === "kfa" || provenance.kind === "bpom_fallback") &&
    isSafeHttpUrl(sourceUrl);

  if (isExternalProvenance) {
    return (
      <a
        href={sourceUrl}
        target="_blank"
        rel="noopener noreferrer"
        title={`Buka sumber komposisi ${provenance.label}`}
        aria-label={`Sumber komposisi: ${provenance.label} (buka di tab baru)`}
        className={cn(
          badgeClass,
          "transition-colors duration-150 ease-unslop hover:border-border-strong hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none",
        )}
      >
        <span>{provenance.label}</span>
        <ExternalLink
          className="size-3.5 shrink-0 text-muted-foreground"
          strokeWidth={1.5}
          aria-hidden="true"
        />
      </a>
    );
  }

  return (
    <span className={badgeClass}>
      <span>
        {provenance.label}
        {provenance.year ? (
          <>
            {" ("}
            <span className="font-mono tabular-nums">{provenance.year}</span>
            {")"}
          </>
        ) : null}
      </span>
    </span>
  );
}

export interface SourceCitationBadgeProps {
  source?: string;
  sectionLabel?: string | null;
  url?: string | null;
  note?: string | null;
  catalogSource?: DrugProductSourceType;
  className?: string;
}

export function SourceCitationBadge({
  source,
  sectionLabel,
  url,
  note,
  catalogSource,
  className,
}: SourceCitationBadgeProps) {
  if (catalogSource) {
    return (
      <CatalogSourceBadge sourceType={catalogSource} className={className} />
    );
  }

  const label = source?.trim();
  if (!label) {
    return null;
  }

  const cleanSection = sectionLabel?.trim() || null;
  const displayLabel = cleanSection ? `${label} · ${cleanSection}` : label;
  const titleText = note
    ? `${displayLabel} — ${note}`
    : `Buka referensi ${displayLabel}`;
  const baseClass = cn(
    "inline-flex items-center gap-1.5 rounded-md border border-border bg-muted/60 px-2 py-1 text-xs leading-none font-normal text-text-secondary transition-colors duration-150 ease-unslop",
    className,
  );

  if (isSafeHttpUrl(url)) {
    return (
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        title={titleText}
        aria-label={`${displayLabel} (buka di tab baru)`}
        className={cn(
          baseClass,
          "hover:border-border-strong hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none",
        )}
      >
        <span>{displayLabel}</span>
        <ExternalLink
          className="size-3.5 shrink-0 text-muted-foreground"
          strokeWidth={1.5}
          aria-hidden="true"
        />
      </a>
    );
  }

  return (
    <span title={note ?? displayLabel} className={baseClass}>
      <span>{displayLabel}</span>
    </span>
  );
}

export interface SectionCitationFooterProps {
  citations: SectionCitation[];
  emptyFallbackLabel?: string;
  className?: string;
}

export function SectionCitationFooter({
  citations,
  emptyFallbackLabel,
  className,
}: SectionCitationFooterProps) {
  const verifiedCitations: SectionCitation[] = [];
  const seen = new Set<string>();

  for (const item of citations) {
    if (!item || typeof item !== "object") continue;
    const source = item.source?.trim() ?? "";
    const url = item.url?.trim() ?? "";
    if (!source || isInternalNonClinicalCitation(source) || !isSafeHttpUrl(url)) {
      continue;
    }

    const sectionLabel = item.sectionLabel?.trim() ?? "";
    const dedupeKey = `${url.replace(/\/+$/, "").toLowerCase()}|${sectionLabel.toLowerCase()}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    verifiedCitations.push({
      ...item,
      source,
      sectionLabel,
      url,
      quoteSnippet: item.quoteSnippet?.trim() || null,
    });
  }

  if (verifiedCitations.length === 0) {
    const cleanFallback = emptyFallbackLabel?.trim();
    if (!cleanFallback) {
      return null;
    }
    return (
      <div
        className={cn(
          "border-t border-border bg-muted/25 px-5 py-3 text-xs text-muted-foreground md:px-6",
          className,
        )}
      >
        <span>{cleanFallback}</span>
      </div>
    );
  }

  const primarySnippet =
    verifiedCitations.find((c) => Boolean(c.quoteSnippet))?.quoteSnippet ?? null;

  return (
    <div
      aria-label="Sumber terverifikasi bagian ini"
      className={cn(
        "flex flex-col gap-2 border-t border-border bg-muted/25 px-5 py-3 md:px-6",
        className,
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-medium text-muted-foreground">
          Sumber terverifikasi:
        </span>
        {verifiedCitations.map((citation, index) => (
          <SourceCitationBadge
            key={`${citation.source}-${citation.sectionLabel}-${citation.url}-${index}`}
            source={citation.source}
            sectionLabel={citation.sectionLabel || null}
            url={citation.url}
            note={citation.quoteSnippet ?? null}
          />
        ))}
      </div>

      {primarySnippet ? (
        <p className="max-w-[68ch] text-xs leading-relaxed text-muted-foreground">
          “{primarySnippet}”
        </p>
      ) : null}
    </div>
  );
}

export interface SourceCitationListProps {
  citations: SourceCitation[];
  catalogSource?: DrugProductSourceType;
  className?: string;
}

function isInternalNonClinicalCitation(source: string | undefined): boolean {
  if (!source) return false;
  const lower = source.toLowerCase();
  return lower.includes("rxnav") || lower.includes("rxnorm");
}

export function SourceCitationList({
  citations,
  catalogSource,
  className,
}: SourceCitationListProps) {
  const visibleCitations = citations.filter(
    (citation) => !isInternalNonClinicalCitation(citation.source),
  );

  if (!catalogSource && visibleCitations.length === 0) {
    return null;
  }

  return (
    <div
      aria-label="Daftar sumber referensi klinis"
      className={cn("flex flex-wrap items-center gap-2", className)}
    >
      {catalogSource ? (
        <CatalogSourceBadge sourceType={catalogSource} />
      ) : null}
      {visibleCitations.map((citation, index) => (
        <SourceCitationBadge
          key={`${citation.source}-${citation.url ?? index}`}
          source={citation.source}
          url={citation.url}
          note={citation.note}
        />
      ))}
    </div>
  );
}
