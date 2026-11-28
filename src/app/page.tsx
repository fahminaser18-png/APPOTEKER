import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Database,
  Search,
  ShieldAlert,
  Stethoscope,
} from "lucide-react";
import { DisclaimerBanner } from "@/components/clinical/disclaimer-banner";
import { ThemeToggle } from "@/components/layout/theme-toggle";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

export default function HomePage() {
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <header className="sticky top-0 z-10 border-b border-border bg-card">
        <div className="mx-auto flex h-14 w-full max-w-4xl items-center justify-between px-4">
          <div className="flex items-center gap-2.5">
            <div className="flex size-8 items-center justify-center rounded-lg border border-border bg-muted text-brand-primary">
              <Stethoscope
                className="size-5"
                strokeWidth={1.75}
                aria-hidden="true"
              />
            </div>
            <div className="flex items-baseline gap-2">
              <span className="text-base font-semibold tracking-tight text-foreground">
                Appoteker
              </span>
              <span className="hidden text-xs text-muted-foreground sm:inline">
                CDSS Kefarmasian
              </span>
            </div>
          </div>

          <ThemeToggle />
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-4 px-4 py-6 md:py-8">
        <section aria-labelledby="home-heading" className="flex flex-col gap-1.5">
          <h1
            id="home-heading"
            className="text-balance text-2xl font-semibold tracking-tight text-foreground md:text-3xl"
          >
            Pusat Informasi Obat
          </h1>
          <p className="max-w-[68ch] text-pretty text-sm leading-relaxed text-muted-foreground md:text-[15px]">
            Cari merek lokal, cek interaksi resep, dan analisis DRP PCNE V9.1
            dalam satu ruang kerja.
          </p>
        </section>

        <Card>
          <CardHeader>
            <CardTitle className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
              Pencarian Katalog — Fondasi Fitur 1
            </CardTitle>
            <CardDescription className="max-w-[68ch] leading-relaxed">
              Pilih mode pencarian merek lokal atau zat aktif generik. Endpoint
              pencarian fuzzy PostgreSQL (
              <span className="font-mono tabular-nums text-foreground">
                pg_trgm
              </span>
              ) dan Auto-Discovery akan dihubungkan pada tahap seeding dan API
              berikutnya.
            </CardDescription>
          </CardHeader>

          <CardContent className="flex flex-col gap-3">
            <Tabs defaultValue="merek" className="w-full">
              <TabsList className="grid w-full max-w-xs grid-cols-2">
                <TabsTrigger value="merek">Mode Merek</TabsTrigger>
                <TabsTrigger value="generik">Mode Generik</TabsTrigger>
              </TabsList>

              <TabsContent value="merek" className="mt-3">
                <div className="flex flex-col gap-2 sm:flex-row">
                  <div className="relative flex-1">
                    <Search
                      className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                    <Input
                      type="search"
                      disabled
                      aria-label="Cari nama merek obat"
                      placeholder="Ketik nama merek lokal Indonesia..."
                      className="h-10 pl-9"
                    />
                  </div>
                  <Button type="button" disabled className="h-10 px-4">
                    Cari Obat
                  </Button>
                </div>
              </TabsContent>

              <TabsContent value="generik" className="mt-3">
                <div className="flex flex-col gap-2 sm:flex-row">
                  <div className="relative flex-1">
                    <Search
                      className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                    <Input
                      type="search"
                      disabled
                      aria-label="Cari nama zat aktif generik"
                      placeholder="Ketik nama zat aktif INN atau USAN..."
                      className="h-10 pl-9"
                    />
                  </div>
                  <Button type="button" disabled className="h-10 px-4">
                    Cari Obat
                  </Button>
                </div>
              </TabsContent>
            </Tabs>

            <div className="flex items-center gap-2 rounded-lg border border-border bg-muted px-3 py-2 text-xs text-muted-foreground">
              <Database
                className="size-4 shrink-0 text-brand-primary"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span>
                Status tahap ini: fondasi aplikasi, token desain klinis, dan
                skema migrasi awal siap. Data katalog belum di-seed.
              </span>
            </div>
          </CardContent>
        </Card>

        <section
          aria-label="Standar token visual klinis"
          className="grid gap-3 md:grid-cols-2 md:gap-4"
        >
          <Card>
            <CardHeader>
              <CardTitle className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
                Kode Risiko Klinis Semantik
              </CardTitle>
              <CardDescription>
                Token warna terkunci untuk Light dan Dark Mode sesuai DESIGN.md.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-2">
              <Badge variant="danger">
                <ShieldAlert strokeWidth={1.75} aria-hidden="true" />
                Kritis / Mayor
              </Badge>
              <Badge variant="warning">
                <AlertTriangle strokeWidth={1.75} aria-hidden="true" />
                Waspada / Moderat
              </Badge>
              <Badge variant="safe">
                <CheckCircle2 strokeWidth={1.75} aria-hidden="true" />
                Aman / Terapeutik
              </Badge>
              <Badge variant="info">
                <BookOpen strokeWidth={1.75} aria-hidden="true" />
                Referensi / Minor
              </Badge>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
                Keamanan Baca Angka Klinis
              </CardTitle>
              <CardDescription>
                Seluruh kekuatan sediaan dan dosis memakai JetBrains Mono
                tabular.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid grid-cols-2 gap-2">
              <div className="rounded-lg border border-border bg-muted px-3 py-2">
                <p className="text-xs text-muted-foreground">Skala Massa</p>
                <p className="font-mono text-sm font-medium tabular-nums text-foreground">
                  50 mg / 500 mg
                </p>
              </div>
              <div className="rounded-lg border border-border bg-muted px-3 py-2">
                <p className="text-xs text-muted-foreground">Skala Volume</p>
                <p className="font-mono text-sm font-medium tabular-nums text-foreground">
                  0.5 mL / 5.0 mL
                </p>
              </div>
            </CardContent>
          </Card>
        </section>

        <DisclaimerBanner className="mt-auto" />
      </main>
    </div>
  );
}
