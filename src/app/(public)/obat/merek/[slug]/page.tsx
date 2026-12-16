import { cache } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { after } from "next/server";
import { BrandDetailView } from "@/components/clinical/BrandDetailView";
import {
  extractPregnancyCategory,
  formatStrength,
  pickStrictestTgaCategory,
} from "@/components/clinical/clinical-helpers";
import { AppShell } from "@/components/layout/AppShell";
import { getBrandDetailBySlug } from "@/lib/services/drug-detail";
import {
  createDefaultDrugLazyCacheDeps,
  isClinicalSyncStale,
  refreshStaleIngredientInBackground,
} from "@/lib/services/drug-lazy-cache";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface BrandPageProps {
  params: Promise<{ slug: string }>;
}

function normalizeRouteSlug(raw: string): string {
  try {
    return decodeURIComponent(raw).trim().toLowerCase();
  } catch {
    return raw.trim().toLowerCase();
  }
}

const loadBrandDetail = cache(async (slug: string) => {
  const cleanSlug = normalizeRouteSlug(slug);
  if (!cleanSlug) return null;
  const supabase = await createServerSupabaseClient();
  return getBrandDetailBySlug(cleanSlug, supabase);
});

export async function generateMetadata({
  params,
}: BrandPageProps): Promise<Metadata> {
  const { slug } = await params;
  const data = await loadBrandDetail(slug);

  if (!data) {
    return {
      title: "Merek Obat Tidak Ditemukan",
      description:
        "Profil merek obat yang dicari tidak tersedia pada katalog Appoteker.",
      robots: { index: false, follow: false },
    };
  }

  const { product, ingredients } = data;
  const ingredientList = ingredients
    .map((item) => {
      const strength = formatStrength(item.strength_value, item.strength_unit);
      return strength
        ? `${item.ingredient.inn_name} ${strength}`
        : item.ingredient.inn_name;
    })
    .join(" + ");

  const strictestTga = pickStrictestTgaCategory(
    ingredients.map((i) =>
      extractPregnancyCategory(i.ingredient.pregnancy_profile),
    ),
  );

  const titleParts = [product.brand_name];
  if (product.dosage_form) {
    titleParts.push(product.dosage_form);
  }
  const pageTitle = `${titleParts.join(" ")} — Indikasi, Dosis & Keamanan`;

  const descParts = [
    `Informasi klinis ${product.brand_name}`,
    product.manufacturer ? `(${product.manufacturer})` : null,
    ingredientList ? `mengandung ${ingredientList}.` : ".",
    strictestTga ? `Kategori kehamilan TGA: ${strictestTga}.` : null,
    "Tinjau indikasi, dosis dewasa dan anak, penyesuaian ginjal/hati, efek samping, serta keamanan menyusui LactMed.",
  ].filter(Boolean);

  const description = descParts.join(" ").replace(/\s+\./g, ".");
  const canonicalPath = `/obat/merek/${product.slug}`;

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

export default async function BrandDetailPage({ params }: BrandPageProps) {
  const { slug } = await params;
  const data = await loadBrandDetail(slug);

  if (!data) {
    notFound();
  }

  // Background refresh untuk zat aktif yang profil klinisnya sudah > 180 hari (AGENTS.md §6.4)
  const staleIngredients = data.ingredients
    .map((item) => item.ingredient)
    .filter(
      (ing) =>
        ing.clinical_synced_at !== null &&
        isClinicalSyncStale(ing.clinical_synced_at),
    );

  if (staleIngredients.length > 0) {
    after(async () => {
      try {
        const supabaseAdmin = createSupabaseAdminClient();
        const deps = createDefaultDrugLazyCacheDeps(supabaseAdmin);
        for (const stale of staleIngredients) {
          await refreshStaleIngredientInBackground(stale, deps);
        }
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        console.warn(
          `[BrandDetailPage] Pembaruan latar belakang cache >180 hari dilewati (${data.product.slug}):`,
          message,
        );
      }
    });
  }

  return (
    <AppShell mainClassName="gap-5">
      <BrandDetailView data={data} />
    </AppShell>
  );
}
