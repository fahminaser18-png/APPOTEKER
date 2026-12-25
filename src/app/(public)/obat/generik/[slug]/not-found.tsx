import Link from "next/link";
import { ArrowLeft, SearchX } from "lucide-react";
import { DisclaimerBanner } from "@/components/clinical";
import { AppShell } from "@/components/layout/AppShell";
import { Button } from "@/components/ui/button";

export default function GenericNotFoundPage() {
  return (
    <AppShell mainClassName="gap-6">
      <section
        aria-labelledby="generic-not-found-heading"
        className="flex flex-col gap-5 rounded-xl border border-border bg-card p-6"
      >
        <div className="flex items-start gap-3">
          <SearchX
            className="mt-1 size-4 shrink-0 text-muted-foreground"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <div className="flex flex-col gap-2">
            <h1
              id="generic-not-found-heading"
              className="text-xl font-medium text-foreground md:text-2xl"
            >
              Monografi zat aktif tidak ditemukan
            </h1>
            <p className="max-w-[68ch] text-sm leading-relaxed text-text-secondary">
              Zat aktif generik yang Anda tuju belum tersimpan pada katalog
              lokal. Anda dapat mencarinya melalui pencarian Mode Generik untuk
              menarik profil klinis terbaru dari referensi openFDA dan NCBI
              LactMed.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
          <Button asChild className="h-10 gap-2 px-4">
            <Link href="/?mode=generic">
              <span>Cari di Mode Generik</span>
            </Link>
          </Button>

          <Button asChild variant="outline" className="h-10 gap-2 px-4">
            <Link href="/">
              <ArrowLeft className="size-4" strokeWidth={1.5} aria-hidden="true" />
              <span>Kembali ke pencarian</span>
            </Link>
          </Button>
        </div>
      </section>

      <DisclaimerBanner className="mt-auto" />
    </AppShell>
  );
}
