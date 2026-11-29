import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft, Lock, LogIn, ShieldAlert } from "lucide-react";
import {
  AdminDrugModerationWorkspace,
  type QueueStatusCounts,
} from "@/components/admin/AdminDrugModerationWorkspace";
import { AppShell } from "@/components/layout/AppShell";
import { Button } from "@/components/ui/button";
import { listBrandRequests } from "@/lib/services/brand-requests";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { requireAdminUser } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Moderasi Katalog Merek Obat",
  description:
    "Panel moderasi khusus apoteker Admin untuk memverifikasi dan menerbitkan usulan merek obat lokal baru.",
  robots: { index: false, follow: false },
};

function AdminAccessGateCard({
  mode,
}: {
  mode: "unauthenticated" | "forbidden" | "unavailable";
}) {
  const isForbidden = mode === "forbidden";
  const isUnavailable = mode === "unavailable";

  return (
    <AppShell mainClassName="gap-6">
      <section
        aria-labelledby="admin-access-heading"
        className="flex flex-col gap-5 rounded-xl border border-border bg-card p-5 md:p-6"
      >
        <div className="flex items-start gap-3.5">
          <span
            className={
              isForbidden
                ? "flex size-11 shrink-0 items-center justify-center rounded-xl border border-clinical-danger-border bg-clinical-danger-bg text-clinical-danger-foreground"
                : "flex size-11 shrink-0 items-center justify-center rounded-xl border border-clinical-warning-border bg-clinical-warning-bg text-clinical-warning-foreground"
            }
          >
            {isForbidden ? (
              <ShieldAlert
                className="size-5"
                strokeWidth={1.75}
                aria-hidden="true"
              />
            ) : (
              <Lock className="size-5" strokeWidth={1.75} aria-hidden="true" />
            )}
          </span>

          <div className="flex flex-col gap-1.5">
            <span
              className={
                isForbidden
                  ? "w-fit rounded-full border border-clinical-danger-border bg-clinical-danger-bg px-2.5 py-0.5 text-xs font-medium text-clinical-danger-foreground"
                  : "w-fit rounded-full border border-clinical-warning-border bg-clinical-warning-bg px-2.5 py-0.5 text-xs font-medium text-clinical-warning-foreground"
              }
            >
              {isForbidden
                ? "Akses Ditolak"
                : isUnavailable
                  ? "Layanan Belum Siap"
                  : "Butuh Sesi Admin"}
            </span>

            <h1
              id="admin-access-heading"
              className="text-xl font-semibold tracking-tight text-foreground md:text-2xl"
            >
              {isForbidden
                ? "Halaman Khusus Apoteker Admin"
                : isUnavailable
                  ? "Panel Moderasi Belum Dapat Dimuat"
                  : "Sesi Admin Diperlukan"}
            </h1>

            <p className="max-w-[68ch] text-sm leading-relaxed text-muted-foreground">
              {isForbidden
                ? "Akun yang sedang aktif tidak memiliki izin untuk meninjau atau menyetujui antrean usulan merek obat lokal. Hubungi pengelola Appoteker apabila Anda memerlukan hak akses Admin."
                : isUnavailable
                  ? "Verifikasi sesi Admin sementara tidak dapat dihubungi. Silakan muat ulang halaman ini beberapa saat lagi."
                  : "Halaman moderasi usulan merek obat lokal hanya dapat dibuka menggunakan sesi akun Admin yang terautentikasi. Masuk sebagai Admin terlebih dahulu untuk meninjau dan menerbitkan usulan merek baru."}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 border-t border-border pt-4">
          {mode === "unauthenticated" ? (
            <>
              <Button asChild className="h-11 gap-2 px-4 sm:h-10">
                <Link href="/login?next=/admin/drugs">
                  <LogIn
                    className="size-4"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <span>Masuk sebagai Admin</span>
                </Link>
              </Button>
              <Button
                asChild
                variant="outline"
                className="h-11 gap-2 px-4 sm:h-10"
              >
                <Link href="/">
                  <ArrowLeft
                    className="size-4"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <span>Kembali ke Pusat Informasi Obat</span>
                </Link>
              </Button>
            </>
          ) : (
            <>
              <Button asChild className="h-11 gap-2 px-4 sm:h-10">
                <Link href="/">
                  <ArrowLeft
                    className="size-4"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <span>Kembali ke Pusat Informasi Obat</span>
                </Link>
              </Button>
              {isForbidden ? (
                <Button
                  asChild
                  variant="outline"
                  className="h-11 gap-2 px-4 sm:h-10"
                >
                  <Link href="/login?next=/admin/drugs">
                    <LogIn
                      className="size-4"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                    <span>Ganti ke Akun Admin</span>
                  </Link>
                </Button>
              ) : null}
            </>
          )}
        </div>
      </section>
    </AppShell>
  );
}

export default async function AdminDrugsModerationPage() {
  let authResult: Awaited<ReturnType<typeof requireAdminUser>>;

  try {
    authResult = await requireAdminUser();
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[/admin/drugs] Gagal memeriksa sesi Admin:", message);
    return <AdminAccessGateCard mode="unavailable" />;
  }

  if (!authResult.ok) {
    return (
      <AdminAccessGateCard
        mode={authResult.status === 403 ? "forbidden" : "unauthenticated"}
      />
    );
  }

  let pendingItems: Awaited<ReturnType<typeof listBrandRequests>>["items"] = [];
  let initialCounts: QueueStatusCounts = {
    pending: 0,
    approved: 0,
    rejected: 0,
  };
  let loadFailed = false;

  try {
    const supabaseAdmin = createSupabaseAdminClient();

    const [pendingQueue, approvedCountRes, rejectedCountRes] =
      await Promise.all([
        listBrandRequests(
          { status: "pending", limit: 50, offset: 0 },
          supabaseAdmin,
        ),
        supabaseAdmin
          .from("drug_brand_requests")
          .select("id", { count: "exact", head: true })
          .eq("status", "approved"),
        supabaseAdmin
          .from("drug_brand_requests")
          .select("id", { count: "exact", head: true })
          .eq("status", "rejected"),
      ]);

    pendingItems = pendingQueue.items;
    initialCounts = {
      pending: pendingQueue.total,
      approved: approvedCountRes.count ?? 0,
      rejected: rejectedCountRes.count ?? 0,
    };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[/admin/drugs] Gagal memuat antrean moderasi:", message);
    loadFailed = true;
  }

  if (loadFailed) {
    return <AdminAccessGateCard mode="unavailable" />;
  }

  return (
    <AppShell mainClassName="gap-5">
      <AdminDrugModerationWorkspace
        initialItems={pendingItems}
        initialCounts={initialCounts}
        adminEmail={authResult.user.email ?? null}
      />
    </AppShell>
  );
}
