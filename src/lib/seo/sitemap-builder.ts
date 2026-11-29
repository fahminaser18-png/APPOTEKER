import type { MetadataRoute } from "next";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createPublicSupabaseClient } from "@/lib/supabase/server";

const SITEMAP_PAGE_SIZE = 1000;
const MAX_URLS_PER_TABLE = 24_000;

interface GenericSlugRow {
  slug: string;
  updated_at: string | null;
  clinical_synced_at: string | null;
}

interface BrandSlugRow {
  slug: string;
  updated_at: string | null;
}

function parseOptionalDate(value: string | null | undefined): Date | undefined {
  if (!value) return undefined;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

async function fetchGenericSlugRows(supabase: SupabaseClient): Promise<GenericSlugRow[]> {
  const rows: GenericSlugRow[] = [];
  let from = 0;

  while (rows.length < MAX_URLS_PER_TABLE) {
    const { data, error } = await supabase
      .from("active_ingredients")
      .select("slug, updated_at, clinical_synced_at")
      .order("slug", { ascending: true })
      .range(from, from + SITEMAP_PAGE_SIZE - 1);

    if (error) {
      throw new Error(`Gagal memuat slug active_ingredients untuk sitemap: ${error.message}`);
    }

    const batch = (data ?? []) as GenericSlugRow[];
    rows.push(...batch);
    if (batch.length < SITEMAP_PAGE_SIZE) break;
    from += SITEMAP_PAGE_SIZE;
  }

  return rows.slice(0, MAX_URLS_PER_TABLE);
}

async function fetchBrandSlugRows(supabase: SupabaseClient): Promise<BrandSlugRow[]> {
  const rows: BrandSlugRow[] = [];
  let from = 0;

  while (rows.length < MAX_URLS_PER_TABLE) {
    const { data, error } = await supabase
      .from("drug_products")
      .select("slug, updated_at")
      .order("slug", { ascending: true })
      .range(from, from + SITEMAP_PAGE_SIZE - 1);

    if (error) {
      throw new Error(`Gagal memuat slug drug_products untuk sitemap: ${error.message}`);
    }

    const batch = (data ?? []) as BrandSlugRow[];
    rows.push(...batch);
    if (batch.length < SITEMAP_PAGE_SIZE) break;
    from += SITEMAP_PAGE_SIZE;
  }

  return rows.slice(0, MAX_URLS_PER_TABLE);
}

export async function buildSitemapEntries(
  siteUrl: string,
  supabaseFactory: () => SupabaseClient = createPublicSupabaseClient,
): Promise<MetadataRoute.Sitemap> {
  const entries: MetadataRoute.Sitemap = [
    {
      url: `${siteUrl}/`,
      lastModified: new Date(),
      changeFrequency: "daily",
      priority: 1,
    },
  ];

  let supabase: SupabaseClient;
  try {
    supabase = supabaseFactory();
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(
      `[sitemap] Klien Supabase belum siap saat build/render, fallback ke beranda:`,
      message,
    );
    return entries;
  }

  try {
    const [generics, brands] = await Promise.all([
      fetchGenericSlugRows(supabase),
      fetchBrandSlugRows(supabase),
    ]);

    for (const row of generics) {
      const slug = typeof row.slug === "string" ? row.slug.trim() : "";
      if (!slug) continue;
      entries.push({
        url: `${siteUrl}/obat/generik/${encodeURIComponent(slug)}`,
        lastModified: parseOptionalDate(row.updated_at ?? row.clinical_synced_at),
        changeFrequency: "weekly",
        priority: row.clinical_synced_at ? 0.8 : 0.7,
      });
    }

    for (const row of brands) {
      const slug = typeof row.slug === "string" ? row.slug.trim() : "";
      if (!slug) continue;
      entries.push({
        url: `${siteUrl}/obat/merek/${encodeURIComponent(slug)}`,
        lastModified: parseOptionalDate(row.updated_at),
        changeFrequency: "weekly",
        priority: 0.8,
      });
    }
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(
      `[sitemap] Gagal mengambil daftar slug obat dari Supabase, menggunakan fallback aman:`,
      message,
    );
  }

  return entries;
}
