"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Clock,
  KeyRound,
  Loader2,
} from "lucide-react";
import {
  ClinicalSafetyStrip,
  DisclaimerBanner,
  extractLactationLevel,
  extractPregnancyCategory,
  parseFdaPregnancyDetails,
} from "@/components/clinical";
import { IngredientMonographView } from "@/components/clinical/IngredientMonographView";
import { useAccount } from "@/components/providers/account-provider";
import { Button } from "@/components/ui/button";
import type { DailyFeatureQuotaSnapshot } from "@/lib/auth/features";
import { buildAiRequestHeaders } from "@/lib/client/byok-storage";
import {
  getRouteLabelId,
  isSpecificRouteGroup,
  normalizeRouteGroup,
  type RouteGroup,
} from "@/lib/clinical/route-taxonomy";
import type {
  AggregatedDosagePresentation,
  GenericDetailData,
  SiblingRouteLink,
} from "@/lib/services/drug-detail";
import type {
  ActiveIngredientRecord,
  GenericDiscoveryResult,
} from "@/lib/services/drug-lazy-cache";

export interface GenericDetailViewProps {
  data: GenericDetailData;
}

function DosagePresentationsCard({
  presentations,
}: {
  presentations: AggregatedDosagePresentation[];
}) {
  return (
    <section
      aria-labelledby="sediaan-lazim-heading"
      className="flex flex-col overflow-hidden rounded-xl border border-border bg-card shadow-[0_1px_2px_rgba(0,0,0,0.04)] dark:shadow-none"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border px-5 py-4 md:px-6">
        <h2
          id="sediaan-lazim-heading"
          className="text-sm font-medium text-foreground"
        >
          Bentuk sediaan &amp; kekuatan lazim
        </h2>

        {presentations.length > 0 ? (
          <span className="font-mono text-xs tabular-nums text-muted-foreground">
            {presentations.length} kelompok sediaan
          </span>
        ) : null}
      </div>

      <div className="p-5 md:p-6">
        {presentations.length === 0 ? (
          <p className="max-w-[68ch] text-sm leading-relaxed text-text-secondary">
            Belum ada daftar bentuk sediaan dan kekuatan lokal yang teragregasi
            untuk zat aktif ini
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {presentations.map((group) => (
              <div
                key={group.dosageForm}
                className="flex flex-col gap-2 rounded-lg border border-border bg-muted/40 p-4"
              >
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-sm font-medium text-foreground">
                    {group.dosageForm}
                  </span>
                  <span className="font-mono text-xs tabular-nums text-muted-foreground">
                    {group.productCount} entri
                  </span>
                </div>

                {group.strengths.length > 0 ? (
                  <div className="flex flex-wrap gap-2">
                    {group.strengths.map((strength) => (
                      <span
                        key={strength}
                        className="rounded border border-border bg-card px-2 py-0.5 font-mono text-xs tabular-nums text-foreground"
                      >
                        {strength}
                      </span>
                    ))}
                  </div>
                ) : (
                  <span className="text-xs text-muted-foreground">
                    Kekuatan sediaan bervariasi sesuai formulasi
                  </span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

export function GenericDetailView({ data }: GenericDetailViewProps) {
  const router = useRouter();
  const { openByokModal, updateFeatureQuota, refreshAccount } = useAccount();

  const [syncedOverride, setSyncedOverride] =
    React.useState<ActiveIngredientRecord | null>(null);
  const [switchingRoute, setSwitchingRoute] = React.useState<RouteGroup | null>(
    null,
  );
  const [routeSwitchError, setRouteSwitchError] = React.useState<{
    kind: "byok_required" | "quota_exceeded" | "generic";
    message: string;
    limit?: number;
    resetAt?: string;
  } | null>(null);

  const ingredient =
    syncedOverride && syncedOverride.id === data.ingredient.id
      ? syncedOverride
      : data.ingredient;

  const routeGroup = normalizeRouteGroup(ingredient.route_group);
  const routeLabelId =
    ingredient.route_label_id?.trim() || getRouteLabelId(routeGroup);
  const isSpecificRoute = isSpecificRouteGroup(routeGroup);

  const tgaCategory = extractPregnancyCategory(ingredient.pregnancy_profile);
  const fdaPregnancy = parseFdaPregnancyDetails(ingredient.pregnancy_profile);
  const lactationLevel = extractLactationLevel(ingredient.lactation_profile);

  const primaryPresentation = data.presentations[0];
  const summaryDosageForm =
    data.presentations.length > 1
      ? "Multi Sediaan"
      : primaryPresentation?.dosageForm ?? null;

  const summaryStrength =
    primaryPresentation && primaryPresentation.strengths.length > 0
      ? primaryPresentation.strengths.slice(0, 2).join(" / ")
      : null;

  async function handleSwitchUncachedRoute(sibling: SiblingRouteLink) {
    if (switchingRoute !== null) return;
    setSwitchingRoute(sibling.routeGroup);
    setRouteSwitchError(null);

    try {
      const response = await fetch("/api/drugs/discover", {
        method: "POST",
        headers: buildAiRequestHeaders({
          "Content-Type": "application/json",
        }),
        body: JSON.stringify({
          mode: "generic",
          q: ingredient.inn_name,
          route: sibling.routeGroup,
        }),
      });

      const payload = (await response.json().catch(() => ({}))) as
        | (GenericDiscoveryResult & {
            quota?: DailyFeatureQuotaSnapshot | null;
          })
        | {
            code?: string;
            error?: string;
            limit?: number;
            resetAt?: string;
            quota?: DailyFeatureQuotaSnapshot | null;
          };

      if (response.ok && "found" in payload && payload.found) {
        if (payload.quota) {
          updateFeatureQuota(payload.quota);
        } else if (payload.source === "discovered") {
          void refreshAccount();
        }
        router.push(`/obat/generik/${payload.ingredient.slug}`);
        return;
      }

      if (response.status === 401) {
        router.push("/login");
        return;
      }

      const errorCode = "code" in payload ? payload.code : undefined;

      if (
        errorCode === "BYOK_REQUIRED" ||
        errorCode === "INVALID_BYOK_KEY"
      ) {
        setRouteSwitchError({
          kind: "byok_required",
          message:
            ("error" in payload && payload.error) ||
            `Akun Free memerlukan Gemini API Key pribadi (BYOK) untuk menarik monografi ${ingredient.inn_name} sediaan ${sibling.routeLabelId}.`,
        });
        return;
      }

      if (errorCode === "DAILY_FEATURE_QUOTA_EXCEEDED") {
        const limit =
          "limit" in payload && typeof payload.limit === "number"
            ? payload.limit
            : 3;
        const resetAt =
          "resetAt" in payload && typeof payload.resetAt === "string"
            ? payload.resetAt
            : "00:00 WIB";
        if ("quota" in payload && payload.quota) {
          updateFeatureQuota(payload.quota);
        } else {
          void refreshAccount();
        }
        setRouteSwitchError({
          kind: "quota_exceeded",
          limit,
          resetAt,
          message:
            ("error" in payload && payload.error) ||
            `Kuota harian ${limit}/${limit} untuk fitur Info Obat hari ini telah terpakai dan akan direset pukul ${resetAt}.`,
        });
        return;
      }

      setRouteSwitchError({
        kind: "generic",
        message:
          ("error" in payload && payload.error) ||
          `Monografi ${ingredient.inn_name} untuk sediaan ${sibling.routeLabelId} belum dapat disiapkan saat ini.`,
      });
    } catch {
      setRouteSwitchError({
        kind: "generic",
        message:
          "Koneksi terputus saat menyiapkan monografi rute sediaan lain. Periksa jaringan lalu coba kembali.",
      });
    } finally {
      setSwitchingRoute(null);
    }
  }

  return (
    <div className="flex w-full flex-1 flex-col gap-6">
      {/* Quiet Single Back Link */}
      <nav aria-label="Navigasi kembali" className="flex items-center">
        <Link
          href="/?mode=generic"
          className="inline-flex h-8 items-center gap-2 rounded-lg text-sm text-text-secondary transition-colors duration-150 ease-unslop hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
        >
          <ArrowLeft className="size-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
          <span>Kembali ke pencarian generik</span>
        </Link>
      </nav>

      {/* Monograph Header + Route Switcher + Safety Strip */}
      <section
        aria-labelledby="generic-detail-heading"
        className="flex flex-col overflow-hidden rounded-xl border border-border bg-card shadow-[0_1px_2px_rgba(0,0,0,0.04)] dark:shadow-none"
      >
        <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-start sm:justify-between md:p-6">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-3">
              <h1
                id="generic-detail-heading"
                className="text-balance text-[28px] leading-[1.15] font-medium text-foreground md:text-[32px]"
              >
                {ingredient.inn_name}
              </h1>
              <span
                data-active-route={routeGroup}
                className={
                  isSpecificRoute
                    ? "inline-flex items-center rounded-md border border-brand-primary/30 bg-brand-primary/10 px-2 py-1 text-xs font-medium text-brand-primary"
                    : "inline-flex items-center rounded-md border border-border bg-muted px-2 py-1 text-xs font-normal text-text-secondary"
                }
              >
                {routeLabelId}
              </span>
            </div>

            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-text-secondary">
              {ingredient.usan_name &&
              ingredient.usan_name.toLowerCase() !==
                ingredient.inn_name.toLowerCase() ? (
                <span>
                  USAN{" "}
                  <span className="font-medium text-foreground">
                    {ingredient.usan_name}
                  </span>
                </span>
              ) : null}
              {ingredient.drug_class ? <span>{ingredient.drug_class}</span> : null}
            </div>

            {data.synonyms.length > 0 ? (
              <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
                <span className="text-muted-foreground">Sinonim</span>
                {data.synonyms.slice(0, 8).map((syn) => (
                  <span
                    key={syn}
                    className="rounded border border-border bg-muted/60 px-2 py-0.5 text-text-secondary"
                  >
                    {syn}
                  </span>
                ))}
              </div>
            ) : null}

            {/* Sibling Route Switcher */}
            {data.siblingRoutes.length > 0 ? (
              <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-border pt-4">
                <span className="text-xs text-muted-foreground">
                  Rute sediaan lain
                </span>
                {data.siblingRoutes.map((sibling) =>
                  sibling.isCachedInDb ? (
                    <Link
                      key={sibling.routeGroup}
                      href={`/obat/generik/${sibling.slug}`}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border-strong bg-card px-3 text-xs font-medium text-foreground transition-colors duration-150 ease-unslop hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none dark:border-border dark:bg-muted"
                    >
                      <span>Lihat sediaan {sibling.routeLabelId}</span>
                      <ArrowRight
                        className="size-3.5 shrink-0 text-muted-foreground"
                        strokeWidth={1.5}
                        aria-hidden="true"
                      />
                    </Link>
                  ) : (
                    <button
                      key={sibling.routeGroup}
                      type="button"
                      disabled={switchingRoute !== null}
                      onClick={() => void handleSwitchUncachedRoute(sibling)}
                      className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-border-strong bg-card px-3 text-xs font-medium text-foreground transition-colors duration-150 ease-unslop hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60 dark:border-border dark:bg-muted"
                    >
                      {switchingRoute === sibling.routeGroup ? (
                        <Loader2
                          className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
                          strokeWidth={1.5}
                          aria-hidden="true"
                        />
                      ) : null}
                      <span>Lihat sediaan {sibling.routeLabelId}</span>
                      {switchingRoute !== sibling.routeGroup ? (
                        <ArrowRight
                          className="size-3.5 shrink-0 text-muted-foreground"
                          strokeWidth={1.5}
                          aria-hidden="true"
                        />
                      ) : null}
                    </button>
                  ),
                )}
              </div>
            ) : null}

            {routeSwitchError ? (
              <div
                role="alert"
                className="mt-4 flex flex-col gap-3 rounded-lg border border-clinical-warning-border border-l-2 border-l-clinical-warning bg-clinical-warning-bg px-4 py-3 text-xs sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex items-start gap-2">
                  {routeSwitchError.kind === "byok_required" ? (
                    <KeyRound
                      className="mt-0.5 size-4 shrink-0 text-clinical-warning-foreground"
                      strokeWidth={1.5}
                      aria-hidden="true"
                    />
                  ) : routeSwitchError.kind === "quota_exceeded" ? (
                    <Clock
                      className="mt-0.5 size-4 shrink-0 text-clinical-warning-foreground"
                      strokeWidth={1.5}
                      aria-hidden="true"
                    />
                  ) : (
                    <AlertTriangle
                      className="mt-0.5 size-4 shrink-0 text-clinical-warning-foreground"
                      strokeWidth={1.5}
                      aria-hidden="true"
                    />
                  )}
                  <span className="max-w-[68ch] leading-relaxed text-foreground">
                    {routeSwitchError.message}
                  </span>
                </div>
                {routeSwitchError.kind === "byok_required" ? (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => openByokModal(routeSwitchError.message)}
                    className="h-8 shrink-0 gap-2 px-3"
                  >
                    <KeyRound className="size-4" strokeWidth={1.5} aria-hidden="true" />
                    <span>Atur API key (BYOK)</span>
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>

          {ingredient.atc_code ? (
            <span className="shrink-0 font-mono text-xs font-medium tabular-nums text-muted-foreground">
              ATC {ingredient.atc_code}
            </span>
          ) : null}
        </div>

        {/* Drug Safety Ledger */}
        <div className="border-t border-border bg-muted/30 px-5 py-4 md:px-6">
          <ClinicalSafetyStrip
            tgaCategory={tgaCategory}
            fdaPregnancy={fdaPregnancy}
            lactationLevel={lactationLevel}
            dosageForm={summaryDosageForm}
            strengthText={summaryStrength}
            needsReview={ingredient.needs_review}
            verifiedSources={ingredient.source_citations.map((c) => c.source)}
          />
        </div>
      </section>

      {/* Complete Clinical Monograph */}
      <IngredientMonographView
        ingredient={ingredient}
        onIngredientSynced={setSyncedOverride}
        showSafetyStrip={false}
        supplementarySection={
          <DosagePresentationsCard presentations={data.presentations} />
        }
      />

      <DisclaimerBanner className="mt-auto" />
    </div>
  );
}
