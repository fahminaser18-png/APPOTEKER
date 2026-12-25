"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowRight,
  Clock,
  Globe,
  KeyRound,
  Loader2,
  RefreshCw,
  Search,
  ShieldAlert,
  X,
} from "lucide-react";
import {
  CatalogSourceBadge,
  ClinicalSafetyStrip,
  DrugCombinationTabs,
  SourceCitationList,
  SuggestBrandEmptyState,
  extractLactationLevel,
  extractPregnancyCategory,
  formatStrength,
  parseFdaPregnancyDetails,
  pickStrictestFdaPregnancy,
  pickStrictestTgaCategory,
  type FdaPregnancySummary,
} from "@/components/clinical";
import { useAccount } from "@/components/providers/account-provider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { DailyFeatureQuotaSnapshot } from "@/lib/auth/features";
import { buildAiRequestHeaders } from "@/lib/client/byok-storage";
import {
  formatGenericRouteDisplayTitle,
  getRouteLabelId,
  isSpecificRouteGroup,
  mapIndonesianDosageFormToRouteGroup,
  normalizeRouteGroup,
  type RouteGroup,
} from "@/lib/clinical/route-taxonomy";
import type { DrugProductSourceOrigin } from "@/lib/drugs/normalize";
import type {
  BrandLazyDiscoveryNotFoundReason,
  BrandLazyDiscoveryResult,
  DiscoveredBrandProductVariant,
} from "@/lib/services/brand-lazy-discovery";
import type {
  ActiveIngredientRecord,
  GenericDiscoveryResult,
} from "@/lib/services/drug-lazy-cache";
import type {
  BrandSearchItem,
  DrugSearchResult,
  GenericSearchItem,
} from "@/lib/services/drug-search";

type SearchMode = "brand" | "generic";

export interface DiscoveredBrandVariantsPayload {
  query: string;
  sourceOrigin: DrugProductSourceOrigin;
  sourceUrl: string | null;
  fromCache: boolean;
  products: DiscoveredBrandProductVariant[];
}

const BRAND_LAZY_DISCOVERY_PROGRESS_TEXT =
  "Merek belum ada di katalog lokal. Sedang mencari komposisi di KFA Kemenkes dan menyinkronkan profil klinis openFDA, LactMed, & TGA...";

export interface BrandDiscoveryFallbackNotice {
  title: string;
  message: string;
}

export function resolveBrandDiscoveryFallbackNotice(input: {
  reason?: BrandLazyDiscoveryNotFoundReason | null;
  httpStatus?: number;
  code?: string;
}): BrandDiscoveryFallbackNotice | null {
  if (input.reason === "TAVILY_UNAVAILABLE") {
    return {
      title: "Penelusuran katalog eksternal sementara tidak tersedia",
      message:
        "Layanan pencarian ke katalog KFA Kemenkes dan BPOM sedang tidak dapat diakses sementara. Anda dapat mencoba cari lagi sebentar lagi, berpindah ke Mode Generik menggunakan zat aktif di kemasan, atau mengusulkan merek ini di bawah.",
    };
  }

  if (input.reason === "INGREDIENT_ENRICHMENT_EMPTY") {
    return {
      title: "Sinkronisasi profil klinis melebihi batas waktu",
      message:
        "Komposisi merek terdeteksi, namun penyelarasan monografi klinis dari referensi internasional belum selesai tepat waktu. Silakan klik Coba cari lagi atau telusuri zat aktifnya di Mode Generik.",
    };
  }

  if (
    input.code === "RATE_LIMITED" ||
    (input.httpStatus === 429 && input.code !== "DAILY_FEATURE_QUOTA_EXCEEDED")
  ) {
    return {
      title: "Permintaan pencarian merek terlalu cepat",
      message:
        "Batas pencarian merek baru per menit tercapai sementara. Tunggu beberapa saat lalu klik Coba cari lagi.",
    };
  }

  if (typeof input.httpStatus === "number" && input.httpStatus >= 500) {
    return {
      title: "Penelusuran katalog eksternal mengalami gangguan sementara",
      message:
        "Pencarian ke katalog eksternal melebihi batas waktu atau sedang sibuk. Silakan klik Coba cari lagi, atau gunakan Mode Generik untuk melihat profil zat aktifnya.",
    };
  }

  return null;
}

type DiscoveryAccessNotice =
  | {
      type: "byok_required";
      message: string;
    }
  | {
      type: "quota_exceeded";
      limit: number;
      resetAt: string;
      message: string;
    };

interface DiscoverErrorPayload {
  code?: string;
  error?: string;
  limit?: number;
  resetAt?: string;
  quota?: DailyFeatureQuotaSnapshot | null;
}

function SearchSkeletonGrid({ statusText }: { statusText: string }) {
  return (
    <div className="flex flex-col gap-4" aria-busy="true">
      <div
        role="status"
        aria-live="polite"
        className="flex items-center gap-3 rounded-xl border border-border bg-card px-4 py-3 text-sm text-text-secondary"
      >
        <Loader2
          className="size-4 shrink-0 animate-spin text-brand-primary motion-reduce:animate-none"
          strokeWidth={1.5}
          aria-hidden="true"
        />
        <span>{statusText}</span>
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        {[0, 1, 2, 3].map((slot) => (
          <div
            key={slot}
            aria-hidden="true"
            className="flex flex-col gap-3 rounded-xl border border-border bg-card p-5"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="h-5 w-48 rounded bg-muted" />
              <div className="h-5 w-24 rounded bg-muted" />
            </div>
            <div className="h-4 w-64 max-w-full rounded bg-muted" />
            <div className="flex flex-wrap gap-2">
              <div className="h-6 w-28 rounded bg-muted" />
              <div className="h-6 w-24 rounded bg-muted" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function shouldIgnoreCardNavigation(event: React.MouseEvent<HTMLElement>): boolean {
  if (
    event.defaultPrevented ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  ) {
    return true;
  }
  const selection = window.getSelection()?.toString();
  if (selection && selection.trim().length > 0) {
    return true;
  }
  const target = event.target as HTMLElement | null;
  if (!target) return false;
  return Boolean(
    target.closest("a, button, input, select, textarea, [role='tab']"),
  );
}

function toBrandIngredientFdaSummary(ing: {
  fda_pregnancy_format?: FdaPregnancySummary["format"] | null;
  fda_pregnancy_category?: FdaPregnancySummary["category"] | null;
}): FdaPregnancySummary | null {
  if (!ing.fda_pregnancy_format) return null;
  return {
    format: ing.fda_pregnancy_format,
    category: ing.fda_pregnancy_category ?? null,
    isSynced: true,
  };
}

function RouteBadge({
  routeGroup,
  routeLabelId,
}: {
  routeGroup?: RouteGroup | null;
  routeLabelId?: string | null;
}) {
  const normalized = normalizeRouteGroup(routeGroup);
  const label = routeLabelId?.trim() || getRouteLabelId(normalized);
  const isSpecific = isSpecificRouteGroup(normalized);

  return (
    <span
      data-route-group={normalized}
      className={
        isSpecific
          ? "inline-flex shrink-0 items-center rounded-md border border-brand-primary/30 bg-brand-primary/10 px-2 py-0.5 text-xs font-medium text-brand-primary"
          : "inline-flex shrink-0 items-center rounded-md border border-border bg-muted px-2 py-0.5 text-xs font-normal text-text-secondary"
      }
    >
      {label}
    </span>
  );
}

function BrandResultCard({
  item,
  onNavigate,
}: {
  item: BrandSearchItem;
  onNavigate: (href: string) => void;
}) {
  const detailHref = `/obat/merek/${item.slug}`;
  const isCombination = item.ingredients.length > 1;
  const primaryIngredient = item.ingredients[0] ?? null;
  const inferredRoute = mapIndonesianDosageFormToRouteGroup(item.dosage_form);

  const primaryStrength = primaryIngredient
    ? formatStrength(
        primaryIngredient.strength_value,
        primaryIngredient.strength_unit,
      )
    : null;

  const brandFdaSummaries = item.ingredients
    .map((ing) => toBrandIngredientFdaSummary(ing))
    .filter((entry): entry is FdaPregnancySummary => entry !== null);

  const brandTopFda: FdaPregnancySummary | null =
    brandFdaSummaries.length > 0
      ? isCombination
        ? pickStrictestFdaPregnancy(brandFdaSummaries)
        : brandFdaSummaries[0]
      : null;

  const metaLine = [item.manufacturer, item.packaging].filter(Boolean).join(" · ");

  return (
    <article
      onClick={(event) => {
        if (!shouldIgnoreCardNavigation(event)) {
          onNavigate(detailHref);
        }
      }}
      className="group flex cursor-pointer flex-col justify-between overflow-hidden rounded-xl border border-border bg-card shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition-colors duration-150 ease-unslop hover:border-border-strong dark:shadow-none"
    >
      <div className="flex flex-1 flex-col gap-3 p-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-medium text-foreground">
                <Link
                  href={detailHref}
                  className="rounded-sm outline-none transition-colors duration-150 ease-unslop group-hover:text-brand-primary focus-visible:ring-2 focus-visible:ring-ring/40"
                >
                  {item.brand_name}
                </Link>
              </h3>
              {isSpecificRouteGroup(inferredRoute) ? (
                <RouteBadge routeGroup={inferredRoute} />
              ) : null}
            </div>
            {(metaLine || item.nie_bpom || item.kfa_code) ? (
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                {metaLine ? <span>{metaLine}</span> : null}
                {item.nie_bpom ? (
                  <span className="font-mono tabular-nums">
                    NIE {item.nie_bpom}
                  </span>
                ) : null}
                {item.kfa_code ? (
                  <span className="font-mono tabular-nums">
                    KFA {item.kfa_code}
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>

          <CatalogSourceBadge
            sourceType={item.source_type}
            sourceOrigin={item.source_origin}
            sourceUrl={item.source_url}
          />
        </div>

        <ClinicalSafetyStrip
          compact
          tgaCategory={
            isCombination
              ? pickStrictestTgaCategory(
                  item.ingredients.map((ing) => ing.pregnancy_category),
                )
              : primaryIngredient?.pregnancy_category
          }
          fdaPregnancy={brandTopFda}
          dosageForm={item.dosage_form}
          strengthText={!isCombination ? primaryStrength : null}
          verifiedLabel={
            item.ingredients.some((ing) => ing.has_clinical_profile)
              ? "Profil klinis tersedia"
              : null
          }
        />

        {isCombination ? (
          <div className="rounded-lg border border-border bg-muted/40 p-3">
            <p className="mb-2 text-xs text-muted-foreground">
              Komposisi kombinasi ·{" "}
              <span className="font-mono tabular-nums text-foreground">
                {item.ingredients.length}
              </span>{" "}
              zat aktif
            </p>
            <DrugCombinationTabs
              ingredients={item.ingredients.map((ing) => ({
                id: ing.id,
                slug: ing.slug,
                innName: ing.inn_name,
                usanName: ing.usan_name,
                strengthValue: ing.strength_value,
                strengthUnit: ing.strength_unit,
              }))}
              renderContent={(ing) => {
                const matched = item.ingredients.find((x) => x.id === ing.id);
                return (
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
                    <ClinicalSafetyStrip
                      compact
                      tgaCategory={matched?.pregnancy_category}
                      fdaPregnancy={
                        matched ? toBrandIngredientFdaSummary(matched) : null
                      }
                      strengthValue={matched?.strength_value}
                      strengthUnit={matched?.strength_unit}
                    />
                    <Link
                      href={`/obat/generik/${ing.slug}`}
                      className="inline-flex h-8 items-center gap-1 rounded-md px-2 font-medium text-brand-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
                    >
                      <span>Monografi {ing.innName}</span>
                      <ArrowRight
                        className="size-3.5"
                        strokeWidth={1.5}
                        aria-hidden="true"
                      />
                    </Link>
                  </div>
                );
              }}
            />
          </div>
        ) : primaryIngredient ? (
          <div className="flex flex-wrap items-center gap-2 text-xs text-text-secondary">
            <span className="text-muted-foreground">Zat aktif</span>
            <span className="font-medium text-foreground">
              {primaryIngredient.inn_name}
            </span>
            {primaryStrength ? (
              <span className="font-mono tabular-nums text-muted-foreground">
                {primaryStrength}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="flex items-center justify-between border-t border-border px-5 py-3">
        <span className="inline-flex items-center gap-2 text-xs text-muted-foreground">
          <span
            aria-hidden="true"
            className={
              item.registration_status.toLowerCase().includes("aktif")
                ? "size-1.5 shrink-0 rounded-full bg-clinical-safe"
                : "size-1.5 shrink-0 rounded-full bg-muted-foreground/60"
            }
          />
          <span>{item.registration_status}</span>
        </span>
        <Link
          href={detailHref}
          className="inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-brand-primary transition-colors duration-150 ease-unslop hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
        >
          <span>Lihat profil merek</span>
          <ArrowRight
            className="size-4 transition-transform duration-150 ease-unslop group-hover:translate-x-0.5 motion-reduce:transform-none"
            strokeWidth={1.5}
            aria-hidden="true"
          />
        </Link>
      </div>
    </article>
  );
}

function GenericResultCard({
  item,
  onNavigate,
  onSelectRouteCandidate,
}: {
  item: GenericSearchItem;
  onNavigate: (href: string) => void;
  onSelectRouteCandidate?: (item: GenericSearchItem) => void;
}) {
  const detailHref = `/obat/generik/${item.slug}`;
  const isDiscoveryCandidate = Boolean(item.is_route_discovery_candidate);
  const routeGroup = normalizeRouteGroup(item.route_group);
  const routeLabel = item.route_label_id?.trim() || getRouteLabelId(routeGroup);
  const displayTitle = formatGenericRouteDisplayTitle(item.inn_name, routeGroup);
  const tgaCategory = extractPregnancyCategory(item.pregnancy_profile);
  const fdaPregnancy = parseFdaPregnancyDetails(item.pregnancy_profile);
  const lactationLevel = extractLactationLevel(item.lactation_profile);

  function triggerOpen() {
    if (isDiscoveryCandidate && onSelectRouteCandidate) {
      onSelectRouteCandidate(item);
      return;
    }
    onNavigate(detailHref);
  }

  return (
    <article
      onClick={(event) => {
        if (!shouldIgnoreCardNavigation(event)) {
          triggerOpen();
        }
      }}
      className="group flex cursor-pointer flex-col justify-between overflow-hidden rounded-xl border border-border bg-card shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition-colors duration-150 ease-unslop hover:border-border-strong dark:shadow-none"
    >
      <div className="flex flex-1 flex-col gap-3 p-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-medium text-foreground">
                {isDiscoveryCandidate ? (
                  <button
                    type="button"
                    onClick={triggerOpen}
                    className="rounded-sm text-left outline-none transition-colors duration-150 ease-unslop group-hover:text-brand-primary focus-visible:ring-2 focus-visible:ring-ring/40"
                  >
                    {displayTitle}
                  </button>
                ) : (
                  <Link
                    href={detailHref}
                    className="rounded-sm outline-none transition-colors duration-150 ease-unslop group-hover:text-brand-primary focus-visible:ring-2 focus-visible:ring-ring/40"
                  >
                    {displayTitle}
                  </Link>
                )}
              </h3>
              <RouteBadge routeGroup={routeGroup} routeLabelId={routeLabel} />
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              {item.usan_name &&
              item.usan_name.toLowerCase() !== item.inn_name.toLowerCase() ? (
                <span>USAN: {item.usan_name}</span>
              ) : null}
              {item.drug_class ? <span>{item.drug_class}</span> : null}
            </div>
          </div>

          {item.atc_code ? (
            <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
              ATC {item.atc_code}
            </span>
          ) : null}
        </div>

        <ClinicalSafetyStrip
          tgaCategory={tgaCategory}
          fdaPregnancy={fdaPregnancy}
          lactationLevel={lactationLevel}
          needsReview={item.needs_review}
          verifiedLabel={
            item.clinical_synced_at
              ? "Referensi klinis tersimpan"
              : isDiscoveryCandidate
                ? `Sediaan ${routeLabel} (openFDA)`
                : null
          }
          compact={!item.clinical_synced_at}
        />

        {item.matched_via === "synonym" ? (
          <p className="text-xs text-muted-foreground">
            Cocok lewat sinonim{" "}
            <span className="font-medium text-foreground">
              {item.matched_term}
            </span>
          </p>
        ) : null}
      </div>

      <div className="flex items-center justify-between border-t border-border px-5 py-3">
        <span className="inline-flex items-center gap-2 text-xs text-muted-foreground">
          <span
            aria-hidden="true"
            className={
              item.clinical_synced_at
                ? "size-1.5 shrink-0 rounded-full bg-clinical-safe"
                : "size-1.5 shrink-0 rounded-full bg-muted-foreground/50"
            }
          />
          {isDiscoveryCandidate ? (
            <span>Siap dimuat untuk rute {routeLabel}</span>
          ) : (
            <span>Monografi zat aktif generik</span>
          )}
        </span>
        {isDiscoveryCandidate ? (
          <button
            type="button"
            onClick={triggerOpen}
            className="inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-brand-primary transition-colors duration-150 ease-unslop hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
          >
            <span>Muat monografi {routeLabel}</span>
            <ArrowRight
              className="size-4 transition-transform duration-150 ease-unslop group-hover:translate-x-0.5 motion-reduce:transform-none"
              strokeWidth={1.5}
              aria-hidden="true"
            />
          </button>
        ) : (
          <Link
            href={detailHref}
            className="inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-brand-primary transition-colors duration-150 ease-unslop hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
          >
            <span>Buka monografi</span>
            <ArrowRight
              className="size-4 transition-transform duration-150 ease-unslop group-hover:translate-x-0.5 motion-reduce:transform-none"
              strokeWidth={1.5}
              aria-hidden="true"
            />
          </Link>
        )}
      </div>
    </article>
  );
}

function DiscoveredGenericCard({
  ingredient,
  onNavigate,
}: {
  ingredient: ActiveIngredientRecord;
  onNavigate: (href: string) => void;
}) {
  const detailHref = `/obat/generik/${ingredient.slug}`;
  const tgaCategory = extractPregnancyCategory(ingredient.pregnancy_profile);
  const fdaPregnancy = parseFdaPregnancyDetails(ingredient.pregnancy_profile);
  const lactationLevel = extractLactationLevel(ingredient.lactation_profile);

  return (
    <article
      onClick={(event) => {
        if (!shouldIgnoreCardNavigation(event)) {
          onNavigate(detailHref);
        }
      }}
      className="group flex cursor-pointer flex-col overflow-hidden rounded-xl border border-border bg-card shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition-colors duration-150 ease-unslop hover:border-border-strong dark:shadow-none"
    >
      <div className="flex flex-col gap-4 p-5 md:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-lg font-medium text-foreground">
                <Link
                  href={detailHref}
                  className="rounded-sm outline-none transition-colors duration-150 ease-unslop group-hover:text-brand-primary focus-visible:ring-2 focus-visible:ring-ring/40"
                >
                  {formatGenericRouteDisplayTitle(
                    ingredient.inn_name,
                    ingredient.route_group,
                  )}
                </Link>
              </h3>
              {isSpecificRouteGroup(ingredient.route_group) ? (
                <RouteBadge
                  routeGroup={ingredient.route_group}
                  routeLabelId={ingredient.route_label_id}
                />
              ) : null}
            </div>
            {ingredient.drug_class ? (
              <p className="mt-1 text-sm text-text-secondary">
                {ingredient.drug_class}
              </p>
            ) : null}
          </div>
          {ingredient.atc_code ? (
            <span className="font-mono text-xs tabular-nums text-muted-foreground">
              ATC {ingredient.atc_code}
            </span>
          ) : null}
        </div>

        <ClinicalSafetyStrip
          tgaCategory={tgaCategory}
          fdaPregnancy={fdaPregnancy}
          lactationLevel={lactationLevel}
          needsReview={ingredient.needs_review}
          verifiedSources={ingredient.source_citations.map((c) => c.source)}
        />

        {ingredient.indications ? (
          <div className="flex flex-col gap-1">
            <h4 className="text-xs font-medium text-muted-foreground">
              Indikasi klinis
            </h4>
            <p className="max-w-[68ch] text-sm leading-relaxed text-foreground">
              {ingredient.indications}
            </p>
          </div>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-5 py-3 md:px-6">
        <SourceCitationList citations={ingredient.source_citations} />
        <Link
          href={detailHref}
          className="inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-brand-primary transition-colors duration-150 ease-unslop hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
        >
          <span>Buka monografi lengkap</span>
          <ArrowRight
            className="size-4 transition-transform duration-150 ease-unslop group-hover:translate-x-0.5 motion-reduce:transform-none"
            strokeWidth={1.5}
            aria-hidden="true"
          />
        </Link>
      </div>
    </article>
  );
}

function DiscoveredBrandVariantCard({
  variant,
  fallbackSourceOrigin,
  fallbackSourceUrl,
  onNavigate,
}: {
  variant: DiscoveredBrandProductVariant;
  fallbackSourceOrigin: DrugProductSourceOrigin;
  fallbackSourceUrl: string | null;
  onNavigate: (href: string) => void;
}) {
  const { product, ingredients, routeGroup, routeLabelId } = variant;
  const detailHref = `/obat/merek/${product.slug}`;
  const isCombination = ingredients.length > 1;
  const firstEntry = ingredients[0] ?? null;
  const effectiveOrigin = product.source_origin ?? fallbackSourceOrigin;
  const effectiveUrl = product.source_url ?? fallbackSourceUrl;

  const singleStrength = firstEntry
    ? formatStrength(firstEntry.strength_value, firstEntry.strength_unit)
    : null;

  return (
    <article
      data-brand-variant-route={routeGroup}
      onClick={(event) => {
        if (!shouldIgnoreCardNavigation(event)) {
          onNavigate(detailHref);
        }
      }}
      className="group flex cursor-pointer flex-col justify-between overflow-hidden rounded-xl border border-border bg-card shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition-colors duration-150 ease-unslop hover:border-border-strong dark:shadow-none"
    >
      <div className="flex flex-1 flex-col gap-4 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-lg font-medium text-foreground">
                <Link
                  href={detailHref}
                  className="rounded-sm outline-none transition-colors duration-150 ease-unslop group-hover:text-brand-primary focus-visible:ring-2 focus-visible:ring-ring/40"
                >
                  {product.brand_name}
                </Link>
              </h3>
              <RouteBadge routeGroup={routeGroup} routeLabelId={routeLabelId} />
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              {product.manufacturer ? <span>{product.manufacturer}</span> : null}
              {product.dosage_form ? <span>{product.dosage_form}</span> : null}
              {product.kfa_code ? (
                <span className="font-mono tabular-nums">
                  KFA {product.kfa_code}
                </span>
              ) : null}
              {product.nie_bpom ? (
                <span className="font-mono tabular-nums">
                  NIE {product.nie_bpom}
                </span>
              ) : null}
            </div>
          </div>
          <CatalogSourceBadge
            sourceType={product.source_type}
            sourceOrigin={effectiveOrigin}
            sourceUrl={effectiveUrl}
          />
        </div>

        {isCombination ? (
          <DrugCombinationTabs
            ingredients={ingredients.map((entry) => ({
              id: entry.ingredient.id,
              slug: entry.ingredient.slug,
              innName: entry.ingredient.inn_name,
              usanName: entry.ingredient.usan_name,
              strengthValue: entry.strength_value,
              strengthUnit: entry.strength_unit,
            }))}
            renderContent={(tabIng) => {
              const matched = ingredients.find(
                (entry) => entry.ingredient.id === tabIng.id,
              );
              if (!matched) return null;
              const full = matched.ingredient;
              return (
                <div className="flex flex-col gap-3">
                  <ClinicalSafetyStrip
                    tgaCategory={extractPregnancyCategory(full.pregnancy_profile)}
                    fdaPregnancy={parseFdaPregnancyDetails(full.pregnancy_profile)}
                    lactationLevel={extractLactationLevel(full.lactation_profile)}
                    dosageForm={product.dosage_form}
                    strengthValue={matched.strength_value}
                    strengthUnit={matched.strength_unit}
                    needsReview={full.needs_review}
                    verifiedSources={full.source_citations.map((c) => c.source)}
                  />
                  {full.indications ? (
                    <p className="max-w-[68ch] text-sm leading-relaxed text-text-secondary">
                      {full.indications}
                    </p>
                  ) : null}
                  <SourceCitationList citations={full.source_citations} />
                </div>
              );
            }}
          />
        ) : firstEntry ? (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2 text-xs text-text-secondary">
              <span className="text-muted-foreground">Zat aktif</span>
              <span className="font-medium text-foreground">
                {firstEntry.ingredient.inn_name}
              </span>
              {singleStrength ? (
                <span className="font-mono tabular-nums text-muted-foreground">
                  {singleStrength}
                </span>
              ) : null}
            </div>
            <ClinicalSafetyStrip
              tgaCategory={extractPregnancyCategory(
                firstEntry.ingredient.pregnancy_profile,
              )}
              fdaPregnancy={parseFdaPregnancyDetails(
                firstEntry.ingredient.pregnancy_profile,
              )}
              lactationLevel={extractLactationLevel(
                firstEntry.ingredient.lactation_profile,
              )}
              dosageForm={product.dosage_form}
              strengthText={singleStrength}
              needsReview={firstEntry.ingredient.needs_review}
              verifiedSources={firstEntry.ingredient.source_citations.map(
                (c) => c.source,
              )}
            />
            {firstEntry.ingredient.indications ? (
              <p className="max-w-[68ch] text-sm leading-relaxed text-text-secondary">
                {firstEntry.ingredient.indications}
              </p>
            ) : null}
            <SourceCitationList citations={firstEntry.ingredient.source_citations} />
          </div>
        ) : null}
      </div>

      <div className="flex items-center justify-between border-t border-border px-5 py-3">
        <span className="text-xs text-muted-foreground">
          Tersimpan di katalog
        </span>
        <Link
          href={detailHref}
          className="inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-brand-primary transition-colors duration-150 ease-unslop hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
        >
          <span>Lihat profil merek</span>
          <ArrowRight
            className="size-4 transition-transform duration-150 ease-unslop group-hover:translate-x-0.5 motion-reduce:transform-none"
            strokeWidth={1.5}
            aria-hidden="true"
          />
        </Link>
      </div>
    </article>
  );
}

export function DiscoveredBrandVariantsSection({
  data,
  onNavigate,
}: {
  data: DiscoveredBrandVariantsPayload;
  onNavigate: (href: string) => void;
}) {
  const [selectedRouteFilter, setSelectedRouteFilter] = React.useState<
    RouteGroup | "all"
  >("all");

  const distinctRoutes = React.useMemo(() => {
    const map = new Map<RouteGroup, string>();
    for (const item of data.products) {
      if (!map.has(item.routeGroup)) {
        map.set(item.routeGroup, item.routeLabelId);
      }
    }
    return Array.from(map.entries()).map(([routeGroup, routeLabelId]) => ({
      routeGroup,
      routeLabelId,
    }));
  }, [data.products]);

  const effectiveFilter =
    selectedRouteFilter !== "all" &&
    distinctRoutes.some((r) => r.routeGroup === selectedRouteFilter)
      ? selectedRouteFilter
      : "all";

  const visibleProducts =
    effectiveFilter === "all"
      ? data.products
      : data.products.filter((item) => item.routeGroup === effectiveFilter);

  const firstProductType =
    data.products[0]?.product.source_type ?? "indeks_obat_2021";

  return (
    <section
      aria-label="Hasil penelusuran merek obat baru"
      className="flex flex-col gap-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-sm font-medium text-foreground">
            Hasil penelusuran merek
          </h2>
          <CatalogSourceBadge
            sourceType={firstProductType}
            sourceOrigin={data.sourceOrigin}
            sourceUrl={data.sourceUrl}
          />
        </div>
        <p className="text-xs text-muted-foreground">
          <span className="font-mono font-medium tabular-nums text-foreground">
            {visibleProducts.length}
          </span>{" "}
          varian untuk &ldquo;{data.query}&rdquo;
        </p>
      </div>

      {distinctRoutes.length > 1 ? (
        <div
          role="group"
          aria-label="Filter varian rute sediaan merek"
          className="flex flex-wrap items-center gap-2"
        >
          <button
            type="button"
            onClick={() => setSelectedRouteFilter("all")}
            aria-pressed={effectiveFilter === "all"}
            className={
              effectiveFilter === "all"
                ? "inline-flex h-8 items-center gap-1.5 rounded-lg border border-border-strong bg-card px-3 text-xs font-medium text-foreground transition-colors duration-150 ease-unslop focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none dark:border-border dark:bg-muted"
                : "inline-flex h-8 items-center gap-1.5 rounded-lg border border-transparent px-3 text-xs font-normal text-text-secondary transition-colors duration-150 ease-unslop hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
            }
          >
            <span>Semua Varian</span>
            <span className="font-mono tabular-nums text-muted-foreground">
              {data.products.length}
            </span>
          </button>
          {distinctRoutes.map((route) => {
            const count = data.products.filter(
              (p) => p.routeGroup === route.routeGroup,
            ).length;
            const isSelected = effectiveFilter === route.routeGroup;
            return (
              <button
                key={route.routeGroup}
                type="button"
                onClick={() => setSelectedRouteFilter(route.routeGroup)}
                aria-pressed={isSelected}
                className={
                  isSelected
                    ? "inline-flex h-8 items-center gap-1.5 rounded-lg border border-border-strong bg-card px-3 text-xs font-medium text-foreground transition-colors duration-150 ease-unslop focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none dark:border-border dark:bg-muted"
                    : "inline-flex h-8 items-center gap-1.5 rounded-lg border border-transparent px-3 text-xs font-normal text-text-secondary transition-colors duration-150 ease-unslop hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
                }
              >
                <span>{route.routeLabelId}</span>
                <span className="font-mono tabular-nums text-muted-foreground">
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      ) : null}

      <div
        className={
          visibleProducts.length > 1
            ? "grid grid-cols-1 gap-4 xl:grid-cols-2"
            : "grid grid-cols-1 gap-4"
        }
      >
        {visibleProducts.map((variant) => (
          <DiscoveredBrandVariantCard
            key={variant.product.id}
            variant={variant}
            fallbackSourceOrigin={data.sourceOrigin}
            fallbackSourceUrl={data.sourceUrl}
            onNavigate={onNavigate}
          />
        ))}
      </div>
    </section>
  );
}

export interface DrugSearchWorkspaceProps {
  initialMode?: SearchMode;
  initialQuery?: string;
}

export function DrugSearchWorkspace({
  initialMode = "generic",
  initialQuery = "",
}: DrugSearchWorkspaceProps = {}) {
  const router = useRouter();
  const { hasByokKey, openByokModal, updateFeatureQuota, refreshAccount } =
    useAccount();
  const searchInputRef = React.useRef<HTMLInputElement>(null);
  const inputId = React.useId();

  const [mode, setMode] = React.useState<SearchMode>(initialMode);
  const [query, setQuery] = React.useState(initialQuery);
  const [lastSearchedQuery, setLastSearchedQuery] = React.useState(
    initialQuery.trim().length >= 2 ? initialQuery.trim() : "",
  );
  const [validationMessage, setValidationMessage] = React.useState<
    string | null
  >(null);

  const [isSearching, setIsSearching] = React.useState(
    initialQuery.trim().length >= 2,
  );
  const [loadingStageText, setLoadingStageText] = React.useState(
    "Mencari di katalog obat...",
  );
  const [searchResult, setSearchResult] =
    React.useState<DrugSearchResult | null>(null);
  const [discoveredGeneric, setDiscoveredGeneric] =
    React.useState<ActiveIngredientRecord | null>(null);
  const [discoveredBrand, setDiscoveredBrand] =
    React.useState<DiscoveredBrandVariantsPayload | null>(null);
  const [showSuggestBrand, setShowSuggestBrand] = React.useState(false);
  const [brandFallbackNotice, setBrandFallbackNotice] =
    React.useState<BrandDiscoveryFallbackNotice | null>(null);
  const [genericNotFoundMessage, setGenericNotFoundMessage] = React.useState<
    string | null
  >(null);
  const [accessNotice, setAccessNotice] =
    React.useState<DiscoveryAccessNotice | null>(null);
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);

  const navigateToDetail = React.useCallback(
    (href: string) => {
      router.push(href);
    },
    [router],
  );

  const handleDiscoverDenied = React.useCallback(
    (
      status: number,
      payload: DiscoverErrorPayload,
      contextMode: SearchMode = "generic",
    ): boolean => {
      if (status === 401 || payload.code === "AUTH_REQUIRED") {
        router.push("/login");
        return true;
      }

      if (
        payload.code === "BYOK_REQUIRED" ||
        payload.code === "INVALID_BYOK_KEY"
      ) {
        setAccessNotice({
          type: "byok_required",
          message:
            payload.code === "BYOK_REQUIRED" && contextMode === "brand"
              ? "Pencarian merek baru di luar katalog lokal membutuhkan Gemini API Key pribadi pada Akun Free. Pasang kunci gratis dari Google AI Studio, lalu klik Coba cari lagi."
              : payload.error ??
                "Akun Free memerlukan Gemini API Key pribadi (BYOK) untuk menarik profil obat baru dari referensi internasional.",
        });
        return true;
      }

      if (payload.code === "DAILY_FEATURE_QUOTA_EXCEEDED") {
        const limit = payload.limit ?? 3;
        const resetAt = payload.resetAt ?? "00:00 WIB";
        if (payload.quota) {
          updateFeatureQuota(payload.quota);
        } else {
          void refreshAccount();
        }
        setAccessNotice({
          type: "quota_exceeded",
          limit,
          resetAt,
          message:
            payload.error ??
            `Kuota harian ${limit}/${limit} untuk fitur Info Obat hari ini telah terpakai dan akan direset otomatis pukul ${resetAt}.`,
        });
        if (contextMode === "brand") {
          setShowSuggestBrand(true);
        }
        return true;
      }

      return false;
    },
    [refreshAccount, router, updateFeatureQuota],
  );

  function resetResults() {
    setSearchResult(null);
    setDiscoveredGeneric(null);
    setDiscoveredBrand(null);
    setShowSuggestBrand(false);
    setBrandFallbackNotice(null);
    setGenericNotFoundMessage(null);
    setAccessNotice(null);
    setErrorMessage(null);
  }

  function handleModeChange(nextMode: string) {
    if (nextMode !== "brand" && nextMode !== "generic") return;
    setMode(nextMode);
    setValidationMessage(null);
    resetResults();
    if (typeof window !== "undefined") {
      const nextUrl = new URL(window.location.href);
      if (nextMode === "brand") {
        nextUrl.searchParams.set("mode", "brand");
      } else {
        nextUrl.searchParams.delete("mode");
      }
      window.history.replaceState(
        null,
        "",
        `${nextUrl.pathname}${nextUrl.search}`,
      );
    }
  }

  async function executeSearch(targetMode: SearchMode, rawTerm: string) {
    const cleaned = rawTerm.trim();
    if (cleaned.length < 2) {
      setValidationMessage("Masukkan minimal 2 karakter nama obat");
      searchInputRef.current?.focus();
      return;
    }

    setValidationMessage(null);
    resetResults();
    setLastSearchedQuery(cleaned);
    setIsSearching(true);
    setLoadingStageText("Mencari di katalog obat...");

    try {
      const response = await fetch(
        `/api/drugs/search?mode=${encodeURIComponent(targetMode)}&q=${encodeURIComponent(cleaned)}`,
      );

      if (!response.ok) {
        if (response.status === 401) {
          router.push("/login");
          return;
        }
        const errPayload = (await response.json().catch(() => ({}))) as {
          error?: string;
        };
        setErrorMessage(
          errPayload.error ??
            "Pencarian katalog sedang mengalami kendala. Silakan coba kembali sebentar lagi.",
        );
        return;
      }

      const data = (await response.json()) as DrugSearchResult;

      if (data.items.length > 0) {
        setSearchResult(data);
        return;
      }

      if (targetMode === "brand") {
        setLoadingStageText(BRAND_LAZY_DISCOVERY_PROGRESS_TEXT);
        const discoverResponse = await fetch("/api/drugs/discover-brand", {
          method: "POST",
          headers: buildAiRequestHeaders({
            "Content-Type": "application/json",
          }),
          body: JSON.stringify({ query: cleaned }),
        });

        const discoverPayload = (await discoverResponse
          .json()
          .catch(() => ({}))) as BrandLazyDiscoveryResult | DiscoverErrorPayload;

        if (discoverResponse.ok && "status" in discoverPayload) {
          if (discoverPayload.quota) {
            updateFeatureQuota(discoverPayload.quota);
          } else if (discoverPayload.aiAccessUsed) {
            void refreshAccount();
          }

          if (
            discoverPayload.status === "found" &&
            discoverPayload.products.length > 0
          ) {
            setDiscoveredBrand({
              query: discoverPayload.query,
              sourceOrigin: discoverPayload.sourceOrigin,
              sourceUrl: discoverPayload.sourceUrl,
              fromCache: discoverPayload.fromCache,
              products: discoverPayload.products,
            });
            return;
          }
          if (discoverPayload.status === "not_found") {
            setBrandFallbackNotice(
              resolveBrandDiscoveryFallbackNotice({
                reason: discoverPayload.reason,
              }),
            );
          }
          setShowSuggestBrand(true);
          return;
        }

        if (
          handleDiscoverDenied(
            discoverResponse.status,
            discoverPayload as DiscoverErrorPayload,
            "brand",
          )
        ) {
          return;
        }

        const errPayload = discoverPayload as DiscoverErrorPayload;
        setBrandFallbackNotice(
          resolveBrandDiscoveryFallbackNotice({
            httpStatus: discoverResponse.status,
            code: errPayload.code,
          }),
        );
        setShowSuggestBrand(true);
        return;
      }

      setSearchResult(data);
    } catch {
      setErrorMessage(
        "Koneksi terputus saat mencari data obat. Periksa jaringan lalu coba kembali.",
      );
    } finally {
      setIsSearching(false);
    }
  }

  async function handleSelectRouteDiscoveryCandidate(item: GenericSearchItem) {
    const routeGroup = normalizeRouteGroup(item.route_group);
    const routeLabel = item.route_label_id?.trim() || getRouteLabelId(routeGroup);

    setIsSearching(true);
    setErrorMessage(null);
    setAccessNotice(null);
    setGenericNotFoundMessage(null);
    setLoadingStageText(
      `Menyiapkan monografi ${item.inn_name} (${routeLabel}) dari referensi openFDA & LactMed...`,
    );

    try {
      const response = await fetch("/api/drugs/discover", {
        method: "POST",
        headers: buildAiRequestHeaders({
          "Content-Type": "application/json",
        }),
        body: JSON.stringify({
          mode: "generic",
          q: item.inn_name,
          ...(isSpecificRouteGroup(routeGroup) ? { route: routeGroup } : {}),
        }),
      });

      const data = (await response.json().catch(() => ({}))) as
        | (GenericDiscoveryResult & { quota?: DailyFeatureQuotaSnapshot | null })
        | DiscoverErrorPayload;

      if (response.ok && "found" in data && data.found) {
        if (data.quota) {
          updateFeatureQuota(data.quota);
        } else if (data.source === "discovered") {
          void refreshAccount();
        }
        router.push(`/obat/generik/${data.ingredient.slug}`);
        return;
      }

      if (handleDiscoverDenied(response.status, data as DiscoverErrorPayload)) {
        return;
      }

      setErrorMessage(
        "error" in data && data.error
          ? data.error
          : `Gagal menyiapkan monografi ${item.inn_name} (${routeLabel}) dari referensi internasional.`,
      );
    } catch {
      setErrorMessage(
        "Koneksi terputus saat menghubungi referensi klinis internasional.",
      );
    } finally {
      setIsSearching(false);
    }
  }

  async function handleGenericReferenceLookup() {
    const cleaned = lastSearchedQuery.trim();
    if (cleaned.length < 2) return;

    setIsSearching(true);
    setErrorMessage(null);
    setAccessNotice(null);
    setGenericNotFoundMessage(null);
    setLoadingStageText("Memeriksa referensi openFDA & LactMed...");

    try {
      const response = await fetch(
        `/api/drugs/discover?mode=generic&q=${encodeURIComponent(cleaned)}`,
        {
          headers: buildAiRequestHeaders(),
        },
      );

      const data = (await response.json().catch(() => ({}))) as
        | (GenericDiscoveryResult & { quota?: DailyFeatureQuotaSnapshot | null })
        | DiscoverErrorPayload;

      if (response.ok && "found" in data && data.found) {
        if (data.quota) {
          updateFeatureQuota(data.quota);
        } else if (data.source === "discovered") {
          void refreshAccount();
        }
        setDiscoveredGeneric(data.ingredient);
        setSearchResult(null);
        return;
      }

      if (handleDiscoverDenied(response.status, data as DiscoverErrorPayload)) {
        return;
      }

      if (response.status === 404) {
        setGenericNotFoundMessage(
          `Zat aktif "${cleaned}" tidak ditemukan pada referensi klinis resmi openFDA maupun RxNorm. Periksa kembali ejaan nama generik obat.`,
        );
        setSearchResult(null);
        return;
      }

      setErrorMessage(
        "error" in data && data.error
          ? data.error
          : "Gagal mengambil profil klinis dari referensi internasional. Silakan coba kembali.",
      );
    } catch {
      setErrorMessage(
        "Koneksi terputus saat menghubungi referensi klinis internasional.",
      );
    } finally {
      setIsSearching(false);
    }
  }

  React.useEffect(() => {
    const cleaned = initialQuery.trim();
    if (cleaned.length < 2) {
      return;
    }

    let isActive = true;
    const controller = new AbortController();

    async function runInitialSearch() {
      try {
        const response = await fetch(
          `/api/drugs/search?mode=${encodeURIComponent(initialMode)}&q=${encodeURIComponent(cleaned)}`,
          { signal: controller.signal },
        );

        if (!isActive) return;

        if (!response.ok) {
          const errPayload = (await response.json().catch(() => ({}))) as {
            error?: string;
          };
          setErrorMessage(
            errPayload.error ??
              "Pencarian katalog sedang mengalami kendala. Silakan coba kembali sebentar lagi.",
          );
          return;
        }

        const data = (await response.json()) as DrugSearchResult;
        if (!isActive) return;

        if (data.items.length > 0 || initialMode === "generic") {
          setSearchResult(data);
          return;
        }

        setLoadingStageText(BRAND_LAZY_DISCOVERY_PROGRESS_TEXT);
        const discoverResponse = await fetch("/api/drugs/discover-brand", {
          method: "POST",
          headers: buildAiRequestHeaders({
            "Content-Type": "application/json",
          }),
          body: JSON.stringify({ query: cleaned }),
          signal: controller.signal,
        });

        if (!isActive) return;

        const discoverPayload = (await discoverResponse
          .json()
          .catch(() => ({}))) as BrandLazyDiscoveryResult | DiscoverErrorPayload;

        if (!isActive) return;

        if (discoverResponse.ok && "status" in discoverPayload) {
          if (discoverPayload.quota) {
            updateFeatureQuota(discoverPayload.quota);
          } else if (discoverPayload.aiAccessUsed) {
            void refreshAccount();
          }

          if (
            discoverPayload.status === "found" &&
            discoverPayload.products.length > 0
          ) {
            setDiscoveredBrand({
              query: discoverPayload.query,
              sourceOrigin: discoverPayload.sourceOrigin,
              sourceUrl: discoverPayload.sourceUrl,
              fromCache: discoverPayload.fromCache,
              products: discoverPayload.products,
            });
            return;
          }
          if (discoverPayload.status === "not_found") {
            setBrandFallbackNotice(
              resolveBrandDiscoveryFallbackNotice({
                reason: discoverPayload.reason,
              }),
            );
          }
        } else if (
          handleDiscoverDenied(
            discoverResponse.status,
            discoverPayload as DiscoverErrorPayload,
            "brand",
          )
        ) {
          return;
        } else {
          const errPayload = discoverPayload as DiscoverErrorPayload;
          setBrandFallbackNotice(
            resolveBrandDiscoveryFallbackNotice({
              httpStatus: discoverResponse.status,
              code: errPayload.code,
            }),
          );
        }
        setShowSuggestBrand(true);
      } catch (error: unknown) {
        if (
          !isActive ||
          (error instanceof DOMException && error.name === "AbortError")
        ) {
          return;
        }
        setErrorMessage(
          "Koneksi terputus saat mencari data obat. Periksa jaringan lalu coba kembali.",
        );
      } finally {
        if (isActive) {
          setIsSearching(false);
        }
      }
    }

    void runInitialSearch();

    return () => {
      isActive = false;
      controller.abort();
    };
  }, [
    handleDiscoverDenied,
    initialMode,
    initialQuery,
    refreshAccount,
    updateFeatureQuota,
  ]);

  React.useEffect(() => {
    function handleShortcutKeyDown(event: KeyboardEvent) {
      if (
        event.key !== "/" ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      ) {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      event.preventDefault();
      searchInputRef.current?.focus();
    }

    window.addEventListener("keydown", handleShortcutKeyDown);
    return () => window.removeEventListener("keydown", handleShortcutKeyDown);
  }, []);

  function handleFormSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void executeSearch(mode, query);
  }

  function handleSwitchToGeneric(suggestedTerm?: string) {
    setMode("generic");
    resetResults();
    setValidationMessage(null);
    if (suggestedTerm && suggestedTerm.trim().length > 0) {
      setQuery(suggestedTerm.trim());
    }
    requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });
  }

  function focusSearchInMode(targetMode: SearchMode) {
    setMode(targetMode);
    setValidationMessage(null);
    resetResults();
    requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });
  }

  const isGenericEmptyPromptVisible =
    !isSearching &&
    searchResult !== null &&
    searchResult.mode === "generic" &&
    searchResult.items.length === 0 &&
    !discoveredGeneric &&
    !genericNotFoundMessage;

  const hasSecondaryPanelPrimaryAction =
    (showSuggestBrand ||
      isGenericEmptyPromptVisible ||
      accessNotice?.type === "byok_required") &&
    query.trim().toLowerCase() === lastSearchedQuery.trim().toLowerCase();

  const isIdleState =
    !isSearching &&
    !searchResult &&
    !discoveredGeneric &&
    !discoveredBrand &&
    !showSuggestBrand &&
    !brandFallbackNotice &&
    !genericNotFoundMessage &&
    !accessNotice &&
    !errorMessage;

  return (
    <div className="flex w-full flex-1 flex-col gap-6">
      {/* Header & Search Panel */}
      <section aria-labelledby="pusat-obat-heading" className="flex flex-col gap-5">
        <div className="flex flex-col gap-2">
          <h1
            id="pusat-obat-heading"
            className="text-balance text-[28px] leading-[1.15] font-medium text-foreground md:text-[32px]"
          >
            Pusat informasi obat
          </h1>
          <p className="max-w-[64ch] text-pretty text-sm leading-relaxed text-text-secondary">
            Cari merek lokal, cek keamanan kehamilan dan menyusui, serta tinjau
            monografi dosis klinis dalam satu ruang kerja
          </p>
        </div>

        {/* Search Surface */}
        <div className="w-full overflow-hidden rounded-xl border border-border bg-card p-5 shadow-[0_1px_2px_rgba(0,0,0,0.04)] md:p-6 dark:shadow-none">
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <Tabs
                value={mode}
                onValueChange={handleModeChange}
                className="w-full sm:w-auto"
              >
                <TabsList
                  aria-label="Mode pencarian obat"
                  className="grid h-9 w-full grid-cols-2 sm:w-72"
                >
                  <TabsTrigger value="generic" className="text-xs sm:text-sm">
                    Mode Generik
                  </TabsTrigger>
                  <TabsTrigger value="brand" className="text-xs sm:text-sm">
                    Mode Merek
                  </TabsTrigger>
                </TabsList>
              </Tabs>

              <p className="text-xs text-muted-foreground">
                {mode === "generic"
                  ? "Profil zat aktif per rute, dosis, TGA, dan LactMed"
                  : "Katalog merek dagang Indonesia, KFA Kemenkes, dan komposisi"}
              </p>
            </div>

            <form
              role="search"
              onSubmit={handleFormSubmit}
              className="flex flex-col gap-3 sm:flex-row"
              noValidate
            >
              <div className="relative flex-1">
                <label htmlFor={inputId} className="sr-only">
                  {mode === "brand"
                    ? "Cari nama merek obat"
                    : "Cari nama zat aktif generik"}
                </label>
                <Search
                  className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
                <Input
                  ref={searchInputRef}
                  id={inputId}
                  name="q"
                  type="search"
                  autoComplete="off"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    if (validationMessage) setValidationMessage(null);
                  }}
                  placeholder={
                    mode === "brand"
                      ? "Ketik nama merek dagang"
                      : "Ketik nama zat aktif generik"
                  }
                  aria-invalid={Boolean(validationMessage)}
                  aria-describedby={
                    validationMessage ? `${inputId}-error` : `${inputId}-hint`
                  }
                  className="h-11 pr-10 pl-10"
                />
                {query.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => {
                      setQuery("");
                      setValidationMessage(null);
                      resetResults();
                      searchInputRef.current?.focus();
                    }}
                    aria-label="Hapus kata kunci pencarian"
                    className="absolute top-1/2 right-1.5 flex size-8 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 ease-unslop hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
                  >
                    <X className="size-4" strokeWidth={1.5} aria-hidden="true" />
                  </button>
                ) : (
                  <kbd
                    aria-hidden="true"
                    title="Tekan / untuk fokus pencarian"
                    className="pointer-events-none absolute top-1/2 right-3 hidden -translate-y-1/2 items-center rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground sm:inline-flex"
                  >
                    /
                  </kbd>
                )}
              </div>

              <Button
                type="submit"
                variant={
                  hasSecondaryPanelPrimaryAction ? "outline" : "default"
                }
                disabled={isSearching}
                className="h-11 gap-2 px-5 sm:w-auto"
              >
                <Search className="size-4" strokeWidth={1.5} aria-hidden="true" />
                <span>Cari obat</span>
              </Button>
            </form>

            {validationMessage ? (
              <p
                id={`${inputId}-error`}
                role="alert"
                className="text-xs font-medium text-clinical-danger-foreground"
              >
                {validationMessage}
              </p>
            ) : (
              <p id={`${inputId}-hint`} className="text-xs text-muted-foreground">
                {mode === "brand"
                  ? "Menampilkan komposisi zat aktif, kekuatan sediaan, industri farmasi, dan pemisahan tab otomatis untuk kombinasi"
                  : "Mendukung perbedaan ejaan internasional dan sinonim klinis seperti Parasetamol, Acetaminophen, atau PCT"}
              </p>
            )}
          </div>
        </div>
      </section>

      {/* Search Loading */}
      {isSearching ? <SearchSkeletonGrid statusText={loadingStageText} /> : null}

      {/* Access / BYOK / Quota Notices */}
      {accessNotice?.type === "byok_required" ? (
        <section
          role="alert"
          aria-label="Pengaturan kunci API pribadi diperlukan"
          className="flex flex-col gap-4 rounded-xl border border-clinical-warning-border border-l-2 border-l-clinical-warning bg-clinical-warning-bg p-5 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex items-start gap-3">
            <KeyRound
              className="mt-0.5 size-4 shrink-0 text-clinical-warning-foreground"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <div className="flex flex-col gap-1">
              <p className="text-sm font-medium text-clinical-warning-foreground">
                Kunci API Gemini (BYOK) diperlukan
              </p>
              <p className="max-w-[68ch] text-xs leading-relaxed text-foreground sm:text-sm">
                {accessNotice.message}
              </p>
            </div>
          </div>

          <div className="flex flex-col gap-2 sm:shrink-0 sm:flex-row sm:items-center">
            <Button
              type="button"
              variant={hasByokKey ? "outline" : "default"}
              onClick={() => openByokModal(accessNotice.message)}
              className="h-10 shrink-0 gap-2 px-4"
            >
              <KeyRound className="size-4" strokeWidth={1.5} aria-hidden="true" />
              <span>Atur API key (BYOK)</span>
            </Button>
            {lastSearchedQuery.trim().length >= 2 ? (
              <Button
                type="button"
                variant={hasByokKey ? "default" : "outline"}
                onClick={() => void executeSearch(mode, lastSearchedQuery)}
                disabled={isSearching}
                className="h-10 shrink-0 gap-2 px-4"
              >
                <RefreshCw className="size-4" strokeWidth={1.5} aria-hidden="true" />
                <span>Coba cari lagi</span>
              </Button>
            ) : null}
          </div>
        </section>
      ) : null}

      {accessNotice?.type === "quota_exceeded" ? (
        <section
          role="alert"
          aria-label="Kuota harian fitur tercapai"
          className="flex items-start gap-3 rounded-xl border border-clinical-warning-border border-l-2 border-l-clinical-warning bg-clinical-warning-bg p-5"
        >
          <Clock
            className="mt-0.5 size-4 shrink-0 text-clinical-warning-foreground"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <div className="flex flex-col gap-1">
            <p className="text-sm font-medium text-clinical-warning-foreground">
              Kuota harian fitur tercapai (
              <span className="font-mono tabular-nums">
                {accessNotice.limit}/{accessNotice.limit}
              </span>
              )
            </p>
            <p className="max-w-[68ch] text-xs leading-relaxed text-foreground sm:text-sm">
              Kuota{" "}
              <span className="font-mono font-medium tabular-nums">
                {accessNotice.limit}/{accessNotice.limit}
              </span>{" "}
              untuk penarikan profil obat baru hari ini telah terpakai dan akan
              direset otomatis pukul{" "}
              <span className="font-mono font-medium tabular-nums">
                {accessNotice.resetAt}
              </span>
              . Obat yang sudah tersimpan di katalog tetap dapat dibaca tanpa
              memotong kuota.
            </p>
          </div>
        </section>
      ) : null}

      {errorMessage ? (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-xl border border-clinical-danger-border bg-clinical-danger-bg px-4 py-3 text-sm text-clinical-danger-foreground"
        >
          <ShieldAlert
            className="mt-0.5 size-4 shrink-0"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <span>{errorMessage}</span>
        </div>
      ) : null}

      {/* Brand Catalog Results */}
      {!isSearching &&
      searchResult &&
      searchResult.mode === "brand" &&
      searchResult.items.length > 0 ? (
        <section
          aria-label="Hasil pencarian merek obat"
          className="flex flex-col gap-4"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-sm font-medium text-foreground">
              Hasil mode merek
            </h2>
            <p className="text-xs text-muted-foreground">
              <span className="font-mono font-medium tabular-nums text-foreground">
                {searchResult.total}
              </span>{" "}
              produk untuk &ldquo;{searchResult.query}&rdquo;
            </p>
          </div>
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            {searchResult.items.map((item) => (
              <BrandResultCard
                key={item.id}
                item={item}
                onNavigate={navigateToDetail}
              />
            ))}
          </div>
        </section>
      ) : null}

      {/* Generic Catalog Results */}
      {!isSearching &&
      searchResult &&
      searchResult.mode === "generic" &&
      searchResult.items.length > 0 ? (
        <section
          aria-label="Hasil pencarian zat aktif generik"
          className="flex flex-col gap-4"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-sm font-medium text-foreground">
              Hasil mode generik
            </h2>
            <p className="text-xs text-muted-foreground">
              <span className="font-mono font-medium tabular-nums text-foreground">
                {searchResult.total}
              </span>{" "}
              zat aktif untuk &ldquo;{searchResult.query}&rdquo;
            </p>
          </div>
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            {searchResult.items.map((item) => (
              <GenericResultCard
                key={item.id}
                item={item}
                onNavigate={navigateToDetail}
                onSelectRouteCandidate={(candidate) =>
                  void handleSelectRouteDiscoveryCandidate(candidate)
                }
              />
            ))}
          </div>
        </section>
      ) : null}

      {/* Discovered Brand Variants */}
      {!isSearching && discoveredBrand ? (
        <DiscoveredBrandVariantsSection
          data={discoveredBrand}
          onNavigate={navigateToDetail}
        />
      ) : null}

      {/* Discovered Generic */}
      {!isSearching && discoveredGeneric ? (
        <section
          aria-label="Hasil monografi dari referensi internasional"
          className="flex flex-col gap-4"
        >
          <h2 className="text-sm font-medium text-foreground">
            Profil klinis referensi internasional
          </h2>
          <DiscoveredGenericCard
            ingredient={discoveredGeneric}
            onNavigate={navigateToDetail}
          />
        </section>
      ) : null}

      {/* Brand Fallback Notice */}
      {!isSearching && brandFallbackNotice ? (
        <section
          role="alert"
          aria-label="Informasi gangguan sementara penelusuran katalog eksternal"
          className="flex flex-col gap-4 rounded-xl border border-clinical-warning-border border-l-2 border-l-clinical-warning bg-clinical-warning-bg p-5 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex items-start gap-3">
            <AlertTriangle
              className="mt-0.5 size-4 shrink-0 text-clinical-warning-foreground"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <div className="flex flex-col gap-1">
              <p className="text-sm font-medium text-clinical-warning-foreground">
                {brandFallbackNotice.title}
              </p>
              <p className="max-w-[68ch] text-xs leading-relaxed text-foreground sm:text-sm">
                {brandFallbackNotice.message}
              </p>
            </div>
          </div>
          {lastSearchedQuery.trim().length >= 2 ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => void executeSearch("brand", lastSearchedQuery)}
              disabled={isSearching}
              className="h-9 shrink-0 gap-2 px-4"
            >
              <RefreshCw className="size-4" strokeWidth={1.5} aria-hidden="true" />
              <span>Coba cari lagi</span>
            </Button>
          ) : null}
        </section>
      ) : null}

      {/* Brand Suggest Empty State */}
      {!isSearching && showSuggestBrand ? (
        <SuggestBrandEmptyState
          key={lastSearchedQuery}
          initialBrandName={lastSearchedQuery}
          onSwitchToGeneric={handleSwitchToGeneric}
        />
      ) : null}

      {/* Generic Empty Prompt */}
      {isGenericEmptyPromptVisible ? (
        <section
          aria-label="Zat aktif belum tersimpan di katalog lokal"
          className="flex flex-col gap-4 rounded-xl border border-border bg-card p-5 sm:flex-row sm:items-center sm:justify-between md:p-6"
        >
          <div className="flex items-start gap-3">
            <Globe
              className="mt-0.5 size-4 shrink-0 text-muted-foreground"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <div className="flex flex-col gap-1">
              <h2 className="text-base font-medium text-foreground">
                &ldquo;{lastSearchedQuery}&rdquo; belum ada di katalog lokal
              </h2>
              <p className="max-w-[68ch] text-sm leading-relaxed text-text-secondary">
                Tarik profil klinis terbaru langsung dari referensi resmi
                openFDA dan NCBI LactMed untuk zat aktif ini
              </p>
            </div>
          </div>

          <Button
            type="button"
            onClick={() => void handleGenericReferenceLookup()}
            className="h-10 shrink-0 gap-2 px-4"
          >
            <Globe className="size-4" strokeWidth={1.5} aria-hidden="true" />
            <span>Cari di referensi internasional</span>
          </Button>
        </section>
      ) : null}

      {/* Generic Not Found */}
      {!isSearching && genericNotFoundMessage ? (
        <div
          role="status"
          aria-live="polite"
          className="flex items-start gap-3 rounded-xl border border-clinical-warning-border bg-clinical-warning-bg px-4 py-3 text-sm text-clinical-warning-foreground"
        >
          <AlertTriangle
            className="mt-0.5 size-4 shrink-0"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <p className="max-w-[68ch] leading-relaxed">
            {genericNotFoundMessage}
          </p>
        </div>
      ) : null}

      {/* Idle State — Asymmetric 2-Column Clinical Index (no 01/02/03 template grid) */}
      {isIdleState ? (
        <section
          aria-label="Panduan cepat ruang kerja klinis"
          className="grid grid-cols-1 gap-4 lg:grid-cols-12"
        >
          {/* Left 7 cols: Hairline Reference Ledger */}
          <div className="flex flex-col overflow-hidden rounded-xl border border-border bg-card shadow-[0_1px_2px_rgba(0,0,0,0.04)] lg:col-span-7 dark:shadow-none">
            <div className="border-b border-border px-5 py-4">
              <h2 className="text-sm font-medium text-foreground">
                Alur penelusuran monografi
              </h2>
            </div>

            <div className="divide-y divide-border">
              <button
                type="button"
                onClick={() => focusSearchInMode("generic")}
                className="group flex w-full items-start justify-between gap-4 px-5 py-4 text-left transition-colors duration-150 ease-unslop hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
              >
                <div className="flex flex-col gap-1">
                  <span className="text-sm font-medium text-foreground transition-colors duration-150 ease-unslop group-hover:text-brand-primary">
                    Monografi generik per rute sediaan
                  </span>
                  <span className="max-w-[54ch] text-xs leading-relaxed text-text-secondary">
                    Bandingkan dosis, kategori kehamilan TGA/FDA, keamanan
                    laktasi, dan penyesuaian ginjal atau hati secara terpisah
                    untuk oral, topikal, injeksi, maupun oftalmik
                  </span>
                </div>
                <ArrowRight
                  className="mt-1 size-4 shrink-0 text-muted-foreground transition-transform duration-150 ease-unslop group-hover:translate-x-0.5 group-hover:text-foreground motion-reduce:transform-none"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
              </button>

              <button
                type="button"
                onClick={() => focusSearchInMode("brand")}
                className="group flex w-full items-start justify-between gap-4 px-5 py-4 text-left transition-colors duration-150 ease-unslop hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
              >
                <div className="flex flex-col gap-1">
                  <span className="text-sm font-medium text-foreground transition-colors duration-150 ease-unslop group-hover:text-brand-primary">
                    Katalog merek lokal &amp; kombinasi
                  </span>
                  <span className="max-w-[54ch] text-xs leading-relaxed text-text-secondary">
                    Telusuri merek dagang Indonesia dan KFA Kemenkes untuk
                    memindai zat aktif penyusun serta kekuatan sediaan
                  </span>
                </div>
                <ArrowRight
                  className="mt-1 size-4 shrink-0 text-muted-foreground transition-transform duration-150 ease-unslop group-hover:translate-x-0.5 group-hover:text-foreground motion-reduce:transform-none"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
              </button>
            </div>
          </div>

          {/* Right 5 cols: Dedicated Prescription Screening Jump Card */}
          <div className="flex flex-col justify-between gap-4 rounded-xl border border-border border-l-2 border-l-brand-primary bg-card p-5 shadow-[0_1px_2px_rgba(0,0,0,0.04)] lg:col-span-5 dark:shadow-none">
            <div className="flex flex-col gap-2">
              <span className="font-mono text-xs text-muted-foreground">
                Polifarmasi &amp; e-resep
              </span>
              <h2 className="text-base font-medium text-foreground">
                Skrining interaksi resep
              </h2>
              <p className="text-sm leading-relaxed text-text-secondary">
                Susun daftar obat pasien atau tempel screenshot e-resep untuk
                mendeteksi duplikasi zat aktif serta interaksi mayor, moderat,
                dan minor sebelum penyerahan obat.
              </p>
            </div>

            <div className="pt-2">
              <Button asChild variant="outline" className="h-9 gap-2 px-4">
                <Link href="/interaksi">
                  <span>Buka Cek Interaksi</span>
                  <ArrowRight className="size-4" strokeWidth={1.5} aria-hidden="true" />
                </Link>
              </Button>
            </div>
          </div>
        </section>
      ) : null}
    </div>
  );
}
