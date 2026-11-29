import type { MetadataRoute } from "next";
import { getSiteUrl } from "@/lib/seo/site-url";
import { buildSitemapEntries } from "@/lib/seo/sitemap-builder";

export const revalidate = 3600;

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  return buildSitemapEntries(getSiteUrl());
}
