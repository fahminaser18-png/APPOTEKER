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
        className="flex flex-col gap-5 rounded-xl border border-border bg-card p-6 shadow-[0_1px_2px_rgba(0,0,0,0.04)] dark:shadow-none"
      >
        <div className="flex items-start gap-3">
          {isForbidden ? (
            <ShieldAlert
              className="mt-1 size-4 shrink-0 text-clinical-danger-foreground"
              strokeWidth={1.5}
              aria-hidden="true"
            />
          ) : (
            <Lock
              className="mt-1 size-4 shrink-0 text-clinical-warning-foreground"
              strokeWidth={1.5}
              aria-hidden="true"
            />
          )}

          <div className="flex flex-col gap-2">
            <span
              className={
                isForbidden
                  ? "font-mono text-xs text-clinical-danger-foreground"
                  : "font-mono text-xs text-clinical-warning-foreground"
              }
            >
              {isForbidden
                ? "Akses ditolak"
                : isUnavailable
                  ? "Layanan belum siap"
                  : "Butuh sesi admin"}
            </span>

            <h1
              id="admin-access-heading"
              className="text-xl font-medium text-foreground md:text-2xl"
            >
              {isForbidden
                ? "Halaman khusus apoteker admin"
                : isUnavailable
                  ? "Panel moderasi belum dapat dimuat"
                  : "Sesi admin diperlukan"}
            </h1>

            <p className="max-w-[68ch] text-sm leading-relaxed text-text-secondary">
              {isForbidden
                ? "Akun yang sedang aktif tidak memiliki izin untuk meninjau atau menyetujui antrean usulan merek obat lokal. Hubungi pengelola Appoteker apabila Anda memerlukan hak akses admin."
                : isUnavailable
                  ? "Verifikasi sesi admin sementara tidak dapat dihubungi. Silakan muat ulang halaman ini beberapa saat lagi."
                  : "Halaman moderasi usulan merek obat lokal hanya dapat dibuka menggunakan sesi akun admin yang terautentikasi. Masuk sebagai admin terlebih dahulu untuk meninjau dan menerbitkan usulan merek baru."}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
          {mode === "unauthenticated" ? (
            <>
              <Button asChild className="h-10 gap-2 px-4">
                <Link href="/login?next=/admin/drugs">
                  <LogIn className="size-4" strokeWidth={1.5} aria-hidden="true" />
                  <span>Masuk sebagai admin</span>
                </Link>
              </Button>
              <Button asChild variant="outline" className="h-10 gap-2 px-4">
                <Link href="/">
                  <ArrowLeft className="size-4" strokeWidth={1.5} aria-hidden="true" />
                  <span>Kembali ke pusat informasi obat</span>
                </Link>
              </Button>
            </>
          ) : (
            <>
              <Button asChild className="h-10 gap-2 px-4">
                <Link href="/">
                  <ArrowLeft className="size-4" strokeWidth={1.5} aria-hidden="true" />
                  <span>Kembali ke pusat informasi obat</span>
                </Link>
              </Button>
              {isForbidden ? (
                <Button asChild variant="outline" className="h-10 gap-2 px-4">
                  <Link href="/login?next=/admin/drugs">
                    <LogIn className="size-4" strokeWidth={1.5} aria-hidden="true" />
                    <span>Ganti ke akun admin</span>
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
    <AppShell mainClassName="gap-6">
      <AdminDrugModerationWorkspace
        initialItems={pendingItems}
        initialCounts={initialCounts}
        adminEmail={authResult.user.email ?? null}
      />
    </AppShell>
  );
}
