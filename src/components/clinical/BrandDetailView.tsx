"use client";

import * as React from "react";
import Link from "next/link";
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  ChevronRight,
  FileText,
  FlaskConical,
  Layers,
  Package,
  Pill,
} from "lucide-react";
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

  return (
    <div className="flex w-full flex-1 flex-col gap-5">
      {/* Breadcrumb & Aksi Kembali */}
      <nav
        aria-label="Navigasi lokasi halaman"
        className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground"
      >
        <ol className="flex min-w-0 flex-wrap items-center gap-1.5">
          <li>
            <Link
              href="/"
              className="inline-flex min-h-8 items-center gap-1 rounded-md px-1.5 font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <ArrowLeft
                className="size-3.5 shrink-0"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span>Pusat Informasi Obat</span>
            </Link>
          </li>
          <li aria-hidden="true">
            <ChevronRight className="size-3.5" strokeWidth={1.75} />
          </li>
          <li>Mode Merek</li>
          <li aria-hidden="true">
            <ChevronRight className="size-3.5" strokeWidth={1.75} />
          </li>
          <li
            aria-current="page"
            className="truncate font-medium text-foreground"
          >
            {product.brand_name}
          </li>
        </ol>
      </nav>

      {/* Header Obat + Metadata + ClinicalSafetyStrip (Aturan 3 Detik) */}
      <section
        aria-labelledby="brand-detail-heading"
        className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4 md:p-5"
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1
                id="brand-detail-heading"
                className="text-balance text-2xl font-semibold tracking-tight text-foreground md:text-3xl"
              >
                {product.brand_name}
              </h1>
              {product.is_generic_branded ? (
                <span className="rounded-md border border-border bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
                  Generik Berlogo
                </span>
              ) : null}
            </div>

            {/* Metadata Pabrik, Bentuk Sediaan, Kekuatan, Kemasan, NIE */}
            <dl className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground md:text-sm">
              {product.manufacturer ? (
                <div className="inline-flex items-center gap-1.5">
                  <Building2
                    className="size-4 shrink-0 text-muted-foreground"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <dt className="sr-only">Pabrik</dt>
                  <dd className="font-medium text-foreground">
                    {product.manufacturer}
                  </dd>
                </div>
              ) : null}

              {product.dosage_form ? (
                <div className="inline-flex items-center gap-1.5">
                  <Pill
                    className="size-4 shrink-0 text-muted-foreground"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <dt className="sr-only">Bentuk Sediaan</dt>
                  <dd>{product.dosage_form}</dd>
                </div>
              ) : null}

              {formattedStrengths.length > 0 ? (
                <div className="inline-flex items-center gap-1.5">
                  <FlaskConical
                    className="size-4 shrink-0 text-muted-foreground"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <dt className="sr-only">Kekuatan Sediaan</dt>
                  <dd className="font-mono font-semibold tabular-nums text-foreground">
                    {formattedStrengths.join(" + ")}
                  </dd>
                </div>
              ) : null}

              {product.packaging ? (
                <div className="inline-flex items-center gap-1.5">
                  <Package
                    className="size-4 shrink-0 text-muted-foreground"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <dt className="sr-only">Kemasan</dt>
                  <dd>{product.packaging}</dd>
                </div>
              ) : null}

              {product.nie_bpom ? (
                <div className="inline-flex items-center gap-1.5">
                  <FileText
                    className="size-4 shrink-0 text-muted-foreground"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <dt className="text-muted-foreground">NIE:</dt>
                  <dd className="font-mono font-medium tabular-nums text-foreground">
                    {product.nie_bpom}
                  </dd>
                </div>
              ) : null}
            </dl>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <CatalogSourceBadge sourceType={product.source_type} />
            <span className="rounded-full border border-border bg-muted px-2.5 py-0.5 text-xs font-medium text-muted-foreground">
              {product.registration_status}
            </span>
          </div>
        </div>

        {/* ClinicalSafetyStrip tepat di bawah header obat (DESIGN.md §5.1) */}
        <div className="border-t border-border pt-3.5">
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
            <p className="mt-2 text-xs text-muted-foreground">
              Ringkasan keamanan di atas mencerminkan kategori risiko paling
              ketat di antara{" "}
              <span className="font-mono font-semibold tabular-nums text-foreground">
                {ingredients.length}
              </span>{" "}
              zat aktif penyusun. Pilih tab zat aktif di bawah untuk meninjau
              monografi masing-masing komponen.
            </p>
          ) : null}
        </div>
      </section>

      {/* Monografi Zat Aktif: Tab Otomatis untuk Kombinasi, Langsung untuk Tunggal */}
      {isCombination ? (
        <section
          aria-label="Profil klinis zat aktif obat kombinasi"
          className="flex flex-col gap-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="inline-flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-muted-foreground">
              <Layers
                className="size-4 shrink-0 text-brand-primary"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span>
                Komposisi Kombinasi (
                <span className="font-mono tabular-nums text-foreground">
                  {ingredients.length}
                </span>{" "}
                Zat Aktif)
              </span>
            </h2>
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
              // Hanya render panel tab aktif agar Lazy Caching dipicu tepat untuk zat aktif yang dibuka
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
          {/* Identitas Zat Aktif Penyusun + Tautan ke Mode Generik */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3.5 md:px-5">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                <FlaskConical
                  className="size-4 shrink-0 text-brand-primary"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <span>Zat Aktif:</span>
              </span>
              <span className="font-semibold text-foreground">
                {singleItem.ingredient.inn_name}
              </span>
              {singleItem.ingredient.usan_name &&
              singleItem.ingredient.usan_name.toLowerCase() !==
                singleItem.ingredient.inn_name.toLowerCase() ? (
                <span className="text-xs text-muted-foreground">
                  (USAN: {singleItem.ingredient.usan_name})
                </span>
              ) : null}
              {singleItem.ingredient.drug_class ? (
                <span className="text-xs text-muted-foreground">
                  · {singleItem.ingredient.drug_class}
                </span>
              ) : null}
              {singleItem.ingredient.atc_code ? (
                <span className="rounded-md border border-border bg-muted px-2 py-0.5 font-mono text-xs font-medium tabular-nums text-foreground">
                  ATC {singleItem.ingredient.atc_code}
                </span>
              ) : null}
              {singleItem.ingredient.rxcui ? (
                <span className="rounded-md border border-border bg-muted px-2 py-0.5 font-mono text-xs font-medium tabular-nums text-foreground">
                  RxCUI {singleItem.ingredient.rxcui}
                </span>
              ) : null}
            </div>

            <Link
              href={`/obat/generik/${singleItem.ingredient.slug}`}
              className="inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-lg border border-border bg-background px-3 text-xs font-semibold text-brand-primary transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <span>Lihat Monografi Generik</span>
              <ArrowRight
                className="size-3.5"
                strokeWidth={1.75}
                aria-hidden="true"
              />
            </Link>
          </div>

          <IngredientMonographView
            ingredient={singleItem.ingredient}
            onIngredientSynced={handleIngredientSynced}
            showSafetyStrip={false}
          />
        </section>
      ) : (
        <section className="rounded-xl border border-border bg-card p-5 text-sm text-muted-foreground">
          Komposisi zat aktif untuk merek ini belum tertaut pada katalog. Anda
          dapat mencari profil klinis berdasarkan nama zat aktif melalui{" "}
          <Link
            href="/?mode=generic"
            className="font-semibold text-brand-primary hover:underline"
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
