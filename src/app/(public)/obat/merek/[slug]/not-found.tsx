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
    <AppShell mainClassName="gap-5">
      <section
        aria-labelledby="brand-not-found-heading"
        className="flex flex-col gap-4 rounded-xl border border-border bg-card p-5 sm:flex-row sm:items-center sm:justify-between md:p-6"
      >
        <div className="flex items-start gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-muted-foreground">
            <SearchX className="size-5" strokeWidth={1.75} aria-hidden="true" />
          </span>
          <div className="flex flex-col gap-1">
            <h1
              id="brand-not-found-heading"
              className="text-xl font-semibold tracking-tight text-foreground md:text-2xl"
            >
              Merek Obat Tidak Ditemukan
            </h1>
            <p className="max-w-[68ch] text-sm leading-relaxed text-muted-foreground">
              Halaman profil merek obat yang Anda tuju tidak tersedia atau belum
              tercatat pada katalog Appoteker.
            </p>
          </div>
        </div>

        <Button
          asChild
          variant="outline"
          className="h-10 shrink-0 gap-2 px-3.5"
        >
          <Link href="/">
            <ArrowLeft className="size-4" strokeWidth={1.75} aria-hidden="true" />
            <span>Kembali ke Pencarian</span>
          </Link>
        </Button>
      </section>

      <SuggestBrandEmptyState genericSearchHref="/?mode=generic" />

      <DisclaimerBanner className="mt-auto" />
    </AppShell>
  );
}
