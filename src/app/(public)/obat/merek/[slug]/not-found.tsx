import Link from "next/link";
import { ArrowLeft, SearchX } from "lucide-react";
import {
  DisclaimerBanner,
  SuggestBrandEmptyState,
} from "@/components/clinical";
import { AppShell } from "@/components/layout/AppShell";
import { Button } from "@/components/ui/button";

export default function BrandNotFoundPage() {
  return (
    <AppShell mainClassName="gap-6">
      <section
        aria-labelledby="brand-not-found-heading"
        className="flex flex-col gap-4 rounded-xl border border-border bg-card p-6 sm:flex-row sm:items-center sm:justify-between"
      >
        <div className="flex items-start gap-3">
          <SearchX
            className="mt-1 size-4 shrink-0 text-muted-foreground"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <div className="flex flex-col gap-1">
            <h1
              id="brand-not-found-heading"
              className="text-xl font-medium text-foreground md:text-2xl"
            >
              Merek obat tidak ditemukan
            </h1>
            <p className="max-w-[68ch] text-sm leading-relaxed text-text-secondary">
              Profil merek obat yang Anda tuju tidak tersedia atau belum
              tercatat pada katalog Appoteker
            </p>
          </div>
        </div>

        <Button asChild variant="outline" className="h-9 shrink-0 gap-2 px-4">
          <Link href="/">
            <ArrowLeft className="size-4" strokeWidth={1.5} aria-hidden="true" />
            <span>Kembali ke pencarian</span>
          </Link>
        </Button>
      </section>

      <SuggestBrandEmptyState genericSearchHref="/?mode=generic" />

      <DisclaimerBanner className="mt-auto" />
    </AppShell>
  );
}
