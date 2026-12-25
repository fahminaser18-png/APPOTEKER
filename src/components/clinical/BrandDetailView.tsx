"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowLeft, ArrowRight } from "lucide-react";
import {
  CatalogSourceBadge,
  ClinicalSafetyStrip,
  DisclaimerBanner,
  DrugCombinationTabs,
  extractLactationLevel,
  extractPregnancyCategory,
  formatStrength,
  parseFdaPregnancyDetails,
  pickStrictestFdaPregnancy,
  pickStrictestLactationLevel,
  pickStrictestTgaCategory,
} from "@/components/clinical";
import { IngredientMonographView } from "@/components/clinical/IngredientMonographView";
import {
  getRouteLabelId,
  isSpecificRouteGroup,
  normalizeRouteGroup,
} from "@/lib/clinical/route-taxonomy";
import type { BrandDetailData, BrandDetailIngredient } from "@/lib/services/drug-detail";
import type { ActiveIngredientRecord } from "@/lib/services/drug-lazy-cache";

export interface BrandDetailViewProps {
  data: BrandDetailData;
}

export function BrandDetailView({ data }: BrandDetailViewProps) {
  const { product } = data;
  const [syncedById, setSyncedById] = React.useState<
    Record<string, ActiveIngredientRecord>
  >({});
  const [selectedIngredientId, setSelectedIngredientId] = React.useState<
    string | null
  >(null);

  const ingredients = React.useMemo<BrandDetailIngredient[]>(
    () =>
      data.ingredients.map((item) => ({
        ...item,
        ingredient: syncedById[item.ingredient.id] ?? item.ingredient,
      })),
    [data.ingredients, syncedById],
  );

  const activeIngredientId =
    selectedIngredientId &&
    ingredients.some((item) => item.ingredient.id === selectedIngredientId)
      ? selectedIngredientId
      : (ingredients[0]?.ingredient.id ?? "");

  const handleIngredientSynced = React.useCallback(
    (updated: ActiveIngredientRecord) => {
      setSyncedById((prev) => ({
        ...prev,
        [updated.id]: updated,
      }));
    },
    [],
  );

  const isCombination = ingredients.length > 1;
  const singleItem = ingredients.length === 1 ? ingredients[0] : null;
  const inferredRouteGroup = normalizeRouteGroup(data.inferredRouteGroup);
  const inferredRouteLabelId =
    data.inferredRouteLabelId?.trim() || getRouteLabelId(inferredRouteGroup);
  const hasSpecificBrandRoute = isSpecificRouteGroup(inferredRouteGroup);

  const formattedStrengths = ingredients
    .map((item) => {
      const s = formatStrength(item.strength_value, item.strength_unit);
      if (!s) return null;
      return isCombination ? `${item.ingredient.inn_name} ${s}` : s;
    })
    .filter((val): val is string => Boolean(val));

  const topTgaCategory = isCombination
    ? pickStrictestTgaCategory(
        ingredients.map((i) =>
          extractPregnancyCategory(i.ingredient.pregnancy_profile),
        ),
      )
    : extractPregnancyCategory(singleItem?.ingredient.pregnancy_profile);

  const topFdaPregnancy = isCombination
    ? pickStrictestFdaPregnancy(
        ingredients.map((i) =>
          parseFdaPregnancyDetails(i.ingredient.pregnancy_profile),
        ),
      )
    : parseFdaPregnancyDetails(singleItem?.ingredient.pregnancy_profile);

  const topLactationLevel = isCombination
    ? pickStrictestLactationLevel(
        ingredients.map((i) =>
          extractLactationLevel(i.ingredient.lactation_profile),
        ),
      )
    : extractLactationLevel(singleItem?.ingredient.lactation_profile);

  const topNeedsReview = ingredients.some((i) => i.ingredient.needs_review);

  const topVerifiedSources = Array.from(
    new Set(
      ingredients.flatMap((i) =>
        i.ingredient.source_citations.map((c) => c.source),
      ),
    ),
  );

  const numericOnlyStrengths = ingredients
    .map((item) => formatStrength(item.strength_value, item.strength_unit))
    .filter((val): val is string => Boolean(val));

  const joinedStrengths = numericOnlyStrengths.join(" + ");
  const topStrengthText = !isCombination
    ? formatStrength(singleItem?.strength_value, singleItem?.strength_unit)
    : joinedStrengths.length > 0 && joinedStrengths.length <= 32
      ? joinedStrengths
      : `${ingredients.length} zat aktif`;

  const metadataItems = [
    product.manufacturer
      ? {
          id: "manufacturer",
          label: "Industri farmasi",
          value: product.manufacturer,
          mono: false,
        }
      : null,
    product.dosage_form
      ? {
          id: "dosage_form",
          label: "Bentuk sediaan",
          value: product.dosage_form,
          mono: false,
        }
      : null,
    formattedStrengths.length > 0
      ? {
          id: "strength",
          label: "Kekuatan sediaan",
          value: formattedStrengths.join(" + "),
          mono: true,
        }
      : null,
    product.packaging
      ? {
          id: "packaging",
          label: "Kemasan",
          value: product.packaging,
          mono: false,
        }
      : null,
    product.nie_bpom
      ? {
          id: "nie_bpom",
          label: "NIE BPOM",
          value: product.nie_bpom,
          mono: true,
        }
      : null,
    product.kfa_code
      ? {
          id: "kfa_code",
          label: "Kode KFA",
          value: product.kfa_code,
          mono: true,
        }
      : null,
  ].filter((entry): entry is NonNullable<typeof entry> => entry !== null);

  const metadataGridColsClass =
    metadataItems.length <= 1
      ? "grid-cols-1"
      : metadataItems.length === 2
        ? "grid-cols-1 sm:grid-cols-2"
        : metadataItems.length === 3
          ? "grid-cols-1 sm:grid-cols-3"
          : metadataItems.length === 4
            ? "grid-cols-2 lg:grid-cols-4"
            : "grid-cols-2 sm:grid-cols-3 lg:grid-cols-5";

  return (
    <div className="flex w-full flex-1 flex-col gap-6">
      {/* Quiet Single Back Link (no duplicated desktop breadcrumb trail) */}
      <nav aria-label="Navigasi kembali" className="flex items-center">
        <Link
          href="/?mode=brand"
          className="inline-flex h-8 items-center gap-2 rounded-lg text-sm text-text-secondary transition-colors duration-150 ease-unslop hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
        >
          <ArrowLeft className="size-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
          <span>Kembali ke pencarian merek</span>
        </Link>
      </nav>

      {/* Monograph Header + Hairline Metadata Ledger + Drug Safety Strip */}
      <section
        aria-labelledby="brand-detail-heading"
        className="flex flex-col overflow-hidden rounded-xl border border-border bg-card shadow-[0_1px_2px_rgba(0,0,0,0.04)] dark:shadow-none"
      >
        <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-start sm:justify-between md:p-6">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1
                id="brand-detail-heading"
                className="text-balance text-[28px] leading-[1.15] font-medium text-foreground md:text-[32px]"
              >
                {product.brand_name}
              </h1>
              {hasSpecificBrandRoute ? (
                <span className="inline-flex items-center rounded-md border border-border bg-muted px-2 py-1 text-xs font-medium text-foreground">
                  {inferredRouteLabelId}
                </span>
              ) : null}
              {product.is_generic_branded ? (
                <span className="text-xs text-muted-foreground">
                  Generik berlogo
                </span>
              ) : null}
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-3">
            <CatalogSourceBadge
              sourceType={product.source_type}
              sourceOrigin={product.source_origin}
              sourceUrl={product.source_url}
            />
            <span className="inline-flex items-center gap-1.5 text-xs text-text-secondary">
              <span
                aria-hidden="true"
                className={
                  product.registration_status.toLowerCase().includes("aktif")
                    ? "size-1.5 shrink-0 rounded-full bg-clinical-safe"
                    : "size-1.5 shrink-0 rounded-full bg-muted-foreground/60"
                }
              />
              <span>{product.registration_status}</span>
            </span>
          </div>
        </div>

        {/* Hairline Metadata Ledger */}
        {metadataItems.length > 0 ? (
          <dl
            className={`grid gap-px border-t border-border bg-border ${metadataGridColsClass}`}
          >
            {metadataItems.map((meta) => (
              <div
                key={meta.id}
                className="flex flex-col gap-1 bg-card px-5 py-3 md:px-6"
              >
                <dt className="text-xs font-normal text-muted-foreground">
                  {meta.label}
                </dt>
                <dd
                  className={
                    meta.mono
                      ? "font-mono text-sm font-medium tabular-nums text-foreground"
                      : "text-sm font-normal text-foreground"
                  }
                >
                  {meta.value}
                </dd>
              </div>
            ))}
          </dl>
        ) : null}

        {/* Drug Safety Ledger */}
        <div className="border-t border-border bg-muted/30 px-5 py-4 md:px-6">
          <ClinicalSafetyStrip
            tgaCategory={topTgaCategory}
            fdaPregnancy={topFdaPregnancy}
            lactationLevel={topLactationLevel}
            dosageForm={product.dosage_form}
            strengthText={topStrengthText}
            needsReview={topNeedsReview}
            verifiedSources={topVerifiedSources}
          />
          {isCombination ? (
            <p className="mt-2 text-xs leading-relaxed text-text-secondary">
              Ringkasan di atas mencerminkan risiko paling ketat di antara{" "}
              <span className="font-mono font-medium tabular-nums text-foreground">
                {ingredients.length}
              </span>{" "}
              zat aktif penyusun. Pilih tab zat aktif di bawah untuk meninjau
              monografi masing-masing komponen.
            </p>
          ) : null}
        </div>
      </section>

      {/* Active Ingredient Monograph */}
      {isCombination ? (
        <section
          aria-label="Profil klinis zat aktif obat kombinasi"
          className="flex flex-col gap-4"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-base font-medium text-foreground">
              Komposisi kombinasi
            </h2>
            <span className="font-mono text-xs tabular-nums text-muted-foreground">
              {ingredients.length} zat aktif
            </span>
          </div>

          <DrugCombinationTabs
            value={activeIngredientId}
            onValueChange={setSelectedIngredientId}
            ingredients={ingredients.map((item) => ({
              id: item.ingredient.id,
              slug: item.ingredient.slug,
              innName: item.ingredient.inn_name,
              usanName: item.ingredient.usan_name,
              strengthValue: item.strength_value,
              strengthUnit: item.strength_unit,
            }))}
            renderContent={(tabItem) => {
              if (tabItem.id !== activeIngredientId) {
                return null;
              }
              const matched = ingredients.find(
                (i) => i.ingredient.id === tabItem.id,
              );
              if (!matched) return null;

              return (
                <IngredientMonographView
                  ingredient={matched.ingredient}
                  onIngredientSynced={handleIngredientSynced}
                  showSafetyStrip
                  showGenericMonographLink
                  dosageForm={product.dosage_form}
                  preferredRouteGroup={
                    hasSpecificBrandRoute ? inferredRouteGroup : undefined
                  }
                  strengthText={formatStrength(
                    matched.strength_value,
                    matched.strength_unit,
                  )}
                />
              );
            }}
          />
        </section>
      ) : singleItem ? (
        <section
          aria-label="Profil klinis zat aktif tunggal"
          className="flex flex-col gap-4"
        >
          {/* Active Ingredient Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
              <span className="text-xs text-muted-foreground">Zat aktif</span>
              <span className="text-base font-medium text-foreground">
                {singleItem.ingredient.inn_name}
              </span>
              {isSpecificRouteGroup(singleItem.ingredient.route_group) ? (
                <span className="rounded-md border border-border bg-muted px-2 py-0.5 text-xs font-medium text-text-secondary">
                  {singleItem.ingredient.route_label_id?.trim() ||
                    getRouteLabelId(
                      normalizeRouteGroup(singleItem.ingredient.route_group),
                    )}
                </span>
              ) : null}
              {singleItem.ingredient.usan_name &&
              singleItem.ingredient.usan_name.toLowerCase() !==
                singleItem.ingredient.inn_name.toLowerCase() ? (
                <span className="text-xs text-muted-foreground">
                  USAN: {singleItem.ingredient.usan_name}
                </span>
              ) : null}
              {singleItem.ingredient.drug_class ? (
                <span className="text-xs text-text-secondary">
                  · {singleItem.ingredient.drug_class}
                </span>
              ) : null}
              {singleItem.ingredient.atc_code ? (
                <span className="font-mono text-xs tabular-nums text-muted-foreground">
                  ATC {singleItem.ingredient.atc_code}
                </span>
              ) : null}
            </div>

            <Link
              href={`/obat/generik/${singleItem.ingredient.slug}`}
              className="inline-flex h-9 shrink-0 items-center gap-2 rounded-lg border border-border-strong bg-card px-3 text-xs font-medium text-foreground transition-colors duration-150 ease-unslop hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none dark:border-border dark:bg-muted"
            >
              <span>Lihat monografi generik</span>
              <ArrowRight className="size-4 text-muted-foreground" strokeWidth={1.5} aria-hidden="true" />
            </Link>
          </div>

          <IngredientMonographView
            ingredient={singleItem.ingredient}
            onIngredientSynced={handleIngredientSynced}
            preferredRouteGroup={
              hasSpecificBrandRoute ? inferredRouteGroup : undefined
            }
            showSafetyStrip={false}
          />
        </section>
      ) : (
        <section className="rounded-xl border border-border bg-card p-6 text-sm text-text-secondary">
          Komposisi zat aktif untuk merek ini belum tertaut pada katalog. Anda
          dapat mencari profil klinis berdasarkan nama zat aktif melalui{" "}
          <Link
            href="/?mode=generic"
            className="font-medium text-brand-primary hover:underline"
          >
            Mode Generik
          </Link>
          .
        </section>
      )}

      <DisclaimerBanner className="mt-auto" />
    </div>
  );
}
