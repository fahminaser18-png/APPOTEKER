import Link from "next/link";
import { ArrowLeft, FlaskConical, SearchX } from "lucide-react";
import { DisclaimerBanner } from "@/components/clinical";
import { AppShell } from "@/components/layout/AppShell";
import { Button } from "@/components/ui/button";

export default function GenericNotFoundPage() {
  return (
    <AppShell mainClassName="gap-6">
      <section
        aria-labelledby="generic-not-found-heading"
        className="flex flex-col gap-5 rounded-xl border border-border bg-card p-5 md:p-6"
      >
        <div className="flex items-start gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-muted-foreground">
            <SearchX className="size-5" strokeWidth={1.75} aria-hidden="true" />
          </span>
          <div className="flex flex-col gap-1.5">
            <h1
              id="generic-not-found-heading"
              className="text-xl font-semibold tracking-tight text-foreground md:text-2xl"
            >
              Monografi Zat Aktif Tidak Ditemukan
            </h1>
            <p className="max-w-[68ch] text-sm leading-relaxed text-muted-foreground">
              Zat aktif generik yang Anda tuju belum tersimpan pada katalog
              lokal. Anda dapat mencarinya melalui halaman Pencarian Mode
              Generik untuk menarik profil klinis terbaru langsung dari
              referensi internasional openFDA dan NCBI LactMed.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 border-t border-border pt-4">
          <Button asChild className="h-10 gap-2 px-4">
            <Link href="/?mode=generic">
              <FlaskConical
                className="size-4"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span>Cari di Mode Generik</span>
            </Link>
          </Button>

          <Button asChild variant="outline" className="h-10 gap-2 px-4">
            <Link href="/">
              <ArrowLeft
                className="size-4"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span>Kembali ke Mode Merek</span>
            </Link>
          </Button>
        </div>
      </section>

      <DisclaimerBanner className="mt-auto" />
    </AppShell>
  );
}
