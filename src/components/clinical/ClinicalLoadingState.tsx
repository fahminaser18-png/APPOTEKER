import type * as React from "react";
import { Activity } from "lucide-react";
import { cn } from "@/lib/utils";

export interface ClinicalLoadingCardProps {
  title: string;
  subtitle?: string;
  ariaLabel?: string;
  progress?: {
    completed: number;
    total: number;
  } | null;
  action?: React.ReactNode;
  compact?: boolean;
  className?: string;
}

/**
 * Komponen loading utama seragam lintas seluruh fitur Appoteker.
 * Mengikuti DESIGN.md: tenang, presisi klinis, tanpa glow neon/emoji,
 * dan menghormati `prefers-reduced-motion`.
 */
export function ClinicalLoadingCard({
  title,
  subtitle,
  ariaLabel,
  progress,
  action,
  compact = false,
  className,
}: ClinicalLoadingCardProps) {
  const hasProgressCount = Boolean(progress && progress.total > 1);
  const safeTotal = Math.max(1, progress?.total ?? 1);
  const clampedCompleted = Math.min(Math.max(0, progress?.completed ?? 0), safeTotal);
  const showDeterminate = hasProgressCount && clampedCompleted > 0;
  const ratio = clampedCompleted / safeTotal;

  return (
    <section
      role="status"
      aria-live="polite"
      aria-label={ariaLabel ?? title}
      className={cn(
        "flex flex-col items-center rounded-xl border border-border bg-card text-center shadow-[0_1px_2px_rgba(0,0,0,0.04)] dark:shadow-none",
        compact ? "gap-4 px-5 py-7 md:py-8" : "gap-5 px-6 py-10 md:py-12",
        className,
      )}
    >
      {/* Calm clinical emblem with smooth rotating outer ring */}
      <div
        className={cn(
          "relative flex items-center justify-center",
          compact ? "size-12" : "size-14",
        )}
      >
        <span
          aria-hidden="true"
          className="absolute inset-0 rounded-full border-2 border-border"
        />
        <span
          aria-hidden="true"
          className="absolute inset-0 animate-spin rounded-full border-2 border-transparent border-t-brand-primary motion-reduce:animate-none"
        />
        <div
          className={cn(
            "flex items-center justify-center rounded-full bg-brand-primary/10 text-brand-primary",
            compact ? "size-8" : "size-10",
          )}
        >
          <Activity
            className={compact ? "size-4" : "size-5"}
            strokeWidth={1.75}
            aria-hidden="true"
          />
        </div>
      </div>

      <div className="flex flex-col items-center gap-1.5">
        <p
          className={cn(
            "font-medium text-foreground",
            compact ? "text-sm sm:text-base" : "text-base",
          )}
        >
          {title}
        </p>
        {subtitle ? (
          <p className="max-w-[48ch] text-xs leading-relaxed text-text-secondary sm:text-sm">
            {subtitle}
          </p>
        ) : null}
      </div>

      {/* Smooth progress bar */}
      <div className="flex w-full max-w-sm flex-col items-center gap-2">
        <div
          role="progressbar"
          aria-label={`Progres ${title.toLowerCase()}`}
          aria-valuemin={0}
          aria-valuemax={safeTotal}
          aria-valuenow={clampedCompleted}
          className="relative h-1.5 w-full overflow-hidden rounded-full bg-muted"
        >
          {showDeterminate ? (
            <div
              className="h-full w-full origin-left rounded-full bg-brand-primary transition-transform duration-300 ease-unslop motion-reduce:transition-none"
              style={{ transform: `scaleX(${ratio})` }}
            />
          ) : (
            <div className="clinical-indeterminate-bar h-full w-[38%] rounded-full bg-brand-primary" />
          )}
        </div>

        {hasProgressCount ? (
          <span className="font-mono text-xs tabular-nums text-muted-foreground">
            {clampedCompleted}/{safeTotal}
          </span>
        ) : null}
      </div>

      {action ? <div>{action}</div> : null}
    </section>
  );
}

export function ClinicalInlineProgressBar({
  label = "Memproses",
  className,
}: {
  label?: string;
  className?: string;
}) {
  return (
    <div
      role="progressbar"
      aria-label={label}
      className={cn(
        "relative h-1 w-full overflow-hidden rounded-full bg-muted",
        className,
      )}
    >
      <div className="clinical-indeterminate-bar h-full w-[38%] rounded-full bg-brand-primary" />
    </div>
  );
}

export type ClinicalCardSkeletonVariant =
  | "interaction-list"
  | "search-grid"
  | "monograph-grid"
  | "detail-page";

const MONOGRAPH_SKELETON_TITLES = [
  "Indikasi klinis",
  "Dosis dewasa",
  "Dosis anak (pediatrik)",
  "Penyesuaian ginjal & hati",
] as const;

export function ClinicalCardSkeleton({
  variant,
  count = 2,
  className,
}: {
  variant: ClinicalCardSkeletonVariant;
  count?: number;
  className?: string;
}) {
  if (variant === "interaction-list") {
    return (
      <div className={cn("flex flex-col gap-3", className)} aria-hidden="true">
        {Array.from({ length: count }).map((_, idx) => (
          <div
            key={idx}
            className="flex items-center justify-between gap-4 rounded-xl border border-border border-l-4 border-l-muted-foreground/25 bg-card p-5 md:p-6"
          >
            <div className="flex min-w-0 flex-1 flex-col gap-2.5">
              <div className="flex items-center gap-2">
                <div className="clinical-shimmer-track h-5 w-16 rounded-md bg-muted" />
                <div className="clinical-shimmer-track h-4 w-24 rounded bg-muted/80" />
              </div>
              <div className="clinical-shimmer-track h-5 w-56 max-w-full rounded bg-muted" />
            </div>
            <div className="clinical-shimmer-track h-4 w-20 shrink-0 rounded bg-muted/70" />
          </div>
        ))}
      </div>
    );
  }

  if (variant === "search-grid") {
    return (
      <div
        className={cn("grid grid-cols-1 gap-4 xl:grid-cols-2", className)}
        aria-hidden="true"
      >
        {Array.from({ length: Math.max(2, count) }).map((_, slot) => (
          <div
            key={slot}
            className="flex flex-col gap-3 rounded-xl border border-border bg-card p-5"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="clinical-shimmer-track h-5 w-48 max-w-[70%] rounded bg-muted" />
              <div className="clinical-shimmer-track h-5 w-20 rounded-md bg-muted/80" />
            </div>
            <div className="clinical-shimmer-track h-4 w-64 max-w-full rounded bg-muted/80" />
            <div className="flex flex-wrap gap-2 pt-1">
              <div className="clinical-shimmer-track h-6 w-28 rounded-md bg-muted/75" />
              <div className="clinical-shimmer-track h-6 w-24 rounded-md bg-muted/75" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (variant === "monograph-grid") {
    return (
      <div
        className={cn("grid grid-cols-1 gap-3 lg:grid-cols-2", className)}
        aria-hidden="true"
      >
        {MONOGRAPH_SKELETON_TITLES.map((title) => (
          <div
            key={title}
            className="flex items-center justify-between gap-4 rounded-xl border border-border bg-card px-5 py-4"
          >
            <span className="text-sm font-medium text-muted-foreground">
              {title}
            </span>
            <div className="flex items-center gap-2">
              <div className="clinical-shimmer-track h-5 w-20 rounded-md bg-muted" />
              <div className="clinical-shimmer-track h-4 w-4 rounded bg-muted/70" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  // variant === "detail-page"
  return (
    <div className={cn("flex flex-col gap-4", className)} aria-hidden="true">
      {/* Header & Safety Strip Placeholder */}
      <div className="flex flex-col gap-4 rounded-xl border border-border bg-card p-5 md:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="clinical-shimmer-track h-7 w-64 max-w-full rounded bg-muted" />
          <div className="clinical-shimmer-track h-6 w-28 rounded-md bg-muted/80" />
        </div>
        <div className="flex flex-wrap gap-2">
          <div className="clinical-shimmer-track h-7 w-28 rounded-md bg-muted/80" />
          <div className="clinical-shimmer-track h-7 w-32 rounded-md bg-muted/80" />
          <div className="clinical-shimmer-track h-7 w-36 rounded-md bg-muted/80" />
        </div>
      </div>

      <ClinicalCardSkeleton variant="monograph-grid" />
    </div>
  );
}
