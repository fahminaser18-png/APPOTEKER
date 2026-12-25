import { cache } from "react";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { after } from "next/server";
import { GenericDetailView } from "@/components/clinical/GenericDetailView";
import { extractPregnancyCategory } from "@/components/clinical/clinical-helpers";
import { AppShell } from "@/components/layout/AppShell";
import {
  discoverAvailableRoutesFromOpenFda,
  getRouteLabelId,
  isSpecificRouteGroup,
} from "@/lib/clinical/route-taxonomy";
import { getGenericDetailBySlug } from "@/lib/services/drug-detail";
import {
  createDefaultDrugLazyCacheDeps,
  isClinicalSyncStale,
  refreshStaleIngredientInBackground,
} from "@/lib/services/drug-lazy-cache";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface GenericPageProps {
  params: Promise<{ slug: string }>;
}

function normalizeRouteSlug(raw: string): string {
  try {
    return decodeURIComponent(raw).trim().toLowerCase();
  } catch {
    return raw.trim().toLowerCase();
  }
}

const loadGenericDetail = cache(async (slug: string) => {
  const cleanSlug = normalizeRouteSlug(slug);
  if (!cleanSlug) return null;
  const supabase = await createServerSupabaseClient();
  return getGenericDetailBySlug(cleanSlug, supabase, {
    discoverRoutes: (term) =>
      discoverAvailableRoutesFromOpenFda(term, { timeoutMs: 2_500 }),
  });
});

export async function generateMetadata({
  params,
}: GenericPageProps): Promise<Metadata> {
  const { slug } = await params;
  const data = await loadGenericDetail(slug);

  if (!data) {
    return {
      title: "Monografi Obat Tidak Ditemukan",
      description:
        "Monografi zat aktif generik yang dicari tidak tersedia pada katalog Appoteker.",
      robots: { index: false, follow: false },
    };
  }

  const { ingredient, presentations } = data;
  const tgaCategory = extractPregnancyCategory(ingredient.pregnancy_profile);
  const formsSummary = presentations
    .slice(0, 4)
    .map((p) => p.dosageForm)
    .join(", ");

  const hasSpecificRoute = isSpecificRouteGroup(ingredient.route_group);
  const routeSuffix = hasSpecificRoute
    ? ` (${ingredient.route_label_id || getRouteLabelId(ingredient.route_group)})`
    : "";
  const pageTitle = `${ingredient.inn_name}${routeSuffix} — Monografi Dosis, Kehamilan TGA & Menyusui`;

  // Tanpa nama pabrik maupun merek pada metadata halaman Mode Generik
  const descParts = [
    `Monografi klinis zat aktif ${ingredient.inn_name}`,
    ingredient.usan_name &&
    ingredient.usan_name.toLowerCase() !== ingredient.inn_name.toLowerCase()
      ? `(USAN: ${ingredient.usan_name})`
      : null,
    ingredient.drug_class ? `— ${ingredient.drug_class}.` : ".",
    formsSummary ? `Sediaan lazim: ${formsSummary}.` : null,
    tgaCategory ? `Kategori kehamilan TGA: ${tgaCategory}.` : null,
    "Lengkap dengan indikasi, dosis dewasa & anak, penyesuaian ginjal/hati, efek samping, dan referensi LactMed.",
  ].filter(Boolean);

  const description = descParts.join(" ").replace(/\s+\./g, ".");
  const canonicalPath = `/obat/generik/${ingredient.slug}`;

  return {
    title: pageTitle,
    description,
    alternates: {
      canonical: canonicalPath,
    },
    openGraph: {
      title: `${pageTitle} | Appoteker`,
      description,
      type: "article",
      locale: "id_ID",
      url: canonicalPath,
    },
  };
}

export default async function GenericDetailPage({ params }: GenericPageProps) {
  const { slug } = await params;
  const cleanSlug = normalizeRouteSlug(slug);
  const data = await loadGenericDetail(slug);

  if (!data) {
    notFound();
  }

  // Arahkan rapi slug lama (non-rute) ke slug kanonik rute jika entri lama telah dipisah
  if (data.ingredient.slug !== cleanSlug) {
    redirect(`/obat/generik/${encodeURIComponent(data.ingredient.slug)}`);
  }

  // Background refresh jika data klinis > 180 hari (AGENTS.md §6.4)
  if (
    data.ingredient.clinical_synced_at !== null &&
    isClinicalSyncStale(data.ingredient.clinical_synced_at)
  ) {
    after(async () => {
      try {
        const supabaseAdmin = createSupabaseAdminClient();
        const deps = createDefaultDrugLazyCacheDeps(supabaseAdmin);
        await refreshStaleIngredientInBackground(data.ingredient, deps);
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        console.warn(
          `[GenericDetailPage] Pembaruan latar belakang cache >180 hari dilewati (${data.ingredient.slug}):`,
          message,
        );
      }
    });
  }

  return (
    <AppShell mainClassName="gap-6">
      <GenericDetailView data={data} />
    </AppShell>
  );
}
