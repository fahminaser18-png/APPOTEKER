import { Database, ExternalLink, Globe, ShieldCheck } from "lucide-react";
import {
  getCatalogSourceMeta,
  isSafeHttpUrl,
} from "@/components/clinical/clinical-helpers";
import type { DrugProductSourceType, SourceCitation } from "@/lib/drugs/normalize";
import { cn } from "@/lib/utils";

export interface CatalogSourceBadgeProps {
  sourceType: DrugProductSourceType;
  className?: string;
}

/**
 * Label asal katalog non-tautan untuk transparansi halaman Mode Merek (DESIGN.md §5.6):
 * - Indeks Obat (2021)
 * - openFDA Global
 * - Terverifikasi Admin
 */
export function CatalogSourceBadge({
  sourceType,
  className,
}: CatalogSourceBadgeProps) {
  const meta = getCatalogSourceMeta(sourceType);

  const Icon =
    sourceType === "admin_verified"
      ? ShieldCheck
      : sourceType === "openfda_global"
        ? Globe
        : Database;

  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border border-clinical-info-border bg-clinical-info-bg px-2.5 py-0.5 text-xs leading-tight font-medium text-clinical-info-foreground",
        className,
      )}
    >
      <Icon className="size-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
      <span>
        {meta.prefix}
        {meta.year ? (
          <>
            {" ("}
            <span className="font-mono tabular-nums">{meta.year}</span>
            {")"}
          </>
        ) : null}
      </span>
    </span>
  );
}

export interface SourceCitationBadgeProps {
  /** Nama referensi eksternal (mis. openFDA, LactMed, TGA, DDInter, PubMed, OpenAlex) */
  source?: string;
  /** URL sumber eksternal (hanya http/https yang dirender sebagai tautan) */
  url?: string | null;
  /** Catatan opsional untuk tooltip/aria-label (mis. nomor akses atau DOI) */
  note?: string | null;
  /** Mode non-tautan untuk menampilkan asal katalog obat */
  catalogSource?: DrugProductSourceType;
  className?: string;
}

export function SourceCitationBadge({
  source,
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

  const titleText = note ? `${label} — ${note}` : `Buka referensi ${label}`;
  const baseClass = cn(
    "inline-flex items-center gap-1 rounded-full border border-clinical-info-border bg-clinical-info-bg px-2.5 py-0.5 text-xs leading-tight font-medium text-clinical-info-foreground transition-colors",
    className,
  );

  if (isSafeHttpUrl(url)) {
    return (
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        title={titleText}
        aria-label={`${label} (buka di tab baru)`}
        className={cn(
          baseClass,
          "hover:border-clinical-info/60 hover:bg-clinical-info/15 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        )}
      >
        <span>{label}</span>
        <ExternalLink
          className="size-3 shrink-0"
          strokeWidth={1.75}
          aria-hidden="true"
        />
      </a>
    );
  }

  return (
    <span title={note ?? label} className={baseClass}>
      <span>{label}</span>
    </span>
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
      className={cn("flex flex-wrap items-center gap-1.5", className)}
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
