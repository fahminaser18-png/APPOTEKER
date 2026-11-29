import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import robots from "@/app/robots";
import { getSiteUrl } from "./site-url";
import { buildSitemapEntries } from "./sitemap-builder";

function createMockSupabaseForSitemap(params: {
  generics?: Array<{ slug: string; updated_at: string | null; clinical_synced_at: string | null }>;
  brands?: Array<{ slug: string; updated_at: string | null }>;
  errorMessage?: string;
}): SupabaseClient {
  return {
    from(table: string) {
      return {
        select() {
          return {
            order() {
              return {
                async range(from: number, to: number) {
                  if (params.errorMessage) {
                    return { data: null, error: { message: params.errorMessage } };
                  }
                  const rows =
                    table === "active_ingredients"
                      ? (params.generics ?? [])
                      : (params.brands ?? []);
                  return { data: rows.slice(from, to + 1), error: null };
                },
              };
            },
          };
        },
      };
    },
  } as unknown as SupabaseClient;
}

describe("SEO utilities & metadata routes", () => {
  it("resolves site URL with priority NEXT_PUBLIC_APP_URL > VERCEL_PROJECT_PRODUCTION_URL > VERCEL_URL > localhost", () => {
    expect(getSiteUrl({ NEXT_PUBLIC_APP_URL: "https://appoteker.id/extra" })).toBe(
      "https://appoteker.id",
    );
    expect(
      getSiteUrl({ VERCEL_PROJECT_PRODUCTION_URL: "appoteker.vercel.app" }),
    ).toBe("https://appoteker.vercel.app");
    expect(getSiteUrl({ VERCEL_URL: "preview-123.vercel.app" })).toBe(
      "https://preview-123.vercel.app",
    );
    expect(getSiteUrl({})).toBe("http://localhost:3000");
  });

  it("robots() allows / and /obat/ and disallows /admin/ and /api/", () => {
    const config = robots();
    const rules = Array.isArray(config.rules) ? config.rules[0] : config.rules;

    expect(rules?.userAgent).toBe("*");
    expect(rules?.allow).toEqual(["/", "/obat/"]);
    expect(rules?.disallow).toEqual(["/admin/", "/api/"]);
    expect(config.sitemap).toMatch(/\/sitemap\.xml$/);
  });

  it("buildSitemapEntries maps /, /obat/generik/[slug], and /obat/merek/[slug]", async () => {
    const mockClient = createMockSupabaseForSitemap({
      generics: [
        {
          slug: "paracetamol",
          updated_at: "2026-11-28T10:00:00.000Z",
          clinical_synced_at: "2026-11-28T10:00:00.000Z",
        },
      ],
      brands: [
        {
          slug: "sanmol-tablet-500-mg",
          updated_at: "2026-11-20T00:00:00.000Z",
        },
      ],
    });

    const entries = await buildSitemapEntries("https://appoteker.id", () => mockClient);

    expect(entries.map((item) => item.url)).toEqual([
      "https://appoteker.id/",
      "https://appoteker.id/obat/generik/paracetamol",
      "https://appoteker.id/obat/merek/sanmol-tablet-500-mg",
    ]);
    expect(entries[0]?.priority).toBe(1);
    expect(entries[1]?.priority).toBe(0.8);
    expect(entries[2]?.priority).toBe(0.8);
  });

  it("buildSitemapEntries falls back safely to homepage when Supabase env is missing or query fails", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    try {
      const missingEnvEntries = await buildSitemapEntries("https://appoteker.id", () => {
        throw new Error("NEXT_PUBLIC_SUPABASE_URL missing");
      });
      expect(missingEnvEntries.map((item) => item.url)).toEqual(["https://appoteker.id/"]);

      const queryErrorClient = createMockSupabaseForSitemap({
        errorMessage: "connection refused",
      });
      const queryErrorEntries = await buildSitemapEntries(
        "https://appoteker.id",
        () => queryErrorClient,
      );
      expect(queryErrorEntries.map((item) => item.url)).toEqual(["https://appoteker.id/"]);
    } finally {
      warnSpy.mockRestore();
    }
  });
});
