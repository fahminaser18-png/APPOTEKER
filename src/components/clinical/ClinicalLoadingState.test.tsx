import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  ClinicalCardSkeleton,
  ClinicalInlineProgressBar,
  ClinicalLoadingCard,
} from "@/components/clinical/ClinicalLoadingState";

describe("ClinicalLoadingState shared loading system", () => {
  it("renders indeterminate progress bar cleanly when no multi-item progress is active", () => {
    const html = renderToStaticMarkup(
      <ClinicalLoadingCard
        title="Memuat monografi obat"
        subtitle="Menyiapkan data dosis dan profil keamanan klinis..."
      />,
    );

    expect(html).toContain('role="status"');
    expect(html).toContain('role="progressbar"');
    expect(html).toContain("Memuat monografi obat");
    expect(html).toContain("Menyiapkan data dosis dan profil keamanan klinis...");
    expect(html).toContain("clinical-indeterminate-bar");
    expect(html).not.toContain("animate-bounce");
    expect(html).not.toContain("0/1");
  });

  it("renders determinate mono progress counter when multi-item progress > 0", () => {
    const html = renderToStaticMarkup(
      <ClinicalLoadingCard
        title="Memeriksa interaksi obat"
        progress={{ completed: 3, total: 10 }}
      />,
    );

    expect(html).toContain("3/10");
    expect(html).toContain("font-mono");
    expect(html).toContain("tabular-nums");
    expect(html).toContain('aria-valuenow="3"');
    expect(html).toContain('aria-valuemax="10"');
    expect(html).not.toContain("clinical-indeterminate-bar");
  });

  it("renders shimmer skeleton variants for interaction, search, monograph, and detail pages", () => {
    const interactionHtml = renderToStaticMarkup(
      <ClinicalCardSkeleton variant="interaction-list" count={2} />,
    );
    const searchHtml = renderToStaticMarkup(
      <ClinicalCardSkeleton variant="search-grid" count={4} />,
    );
    const monographHtml = renderToStaticMarkup(
      <ClinicalCardSkeleton variant="monograph-grid" />,
    );
    const detailHtml = renderToStaticMarkup(
      <ClinicalCardSkeleton variant="detail-page" />,
    );
    const inlineHtml = renderToStaticMarkup(
      <ClinicalInlineProgressBar label="Membaca screenshot resep" />,
    );

    expect(interactionHtml).toContain("clinical-shimmer-track");
    expect(searchHtml).toContain("clinical-shimmer-track");
    expect(monographHtml).toContain("Indikasi klinis");
    expect(monographHtml).toContain("Dosis dewasa");
    expect(monographHtml).toContain("clinical-shimmer-track");
    expect(detailHtml).toContain("Indikasi klinis");
    expect(detailHtml).toContain("clinical-shimmer-track");
    expect(inlineHtml).toContain('role="progressbar"');
    expect(inlineHtml).toContain("clinical-indeterminate-bar");
  });
});
