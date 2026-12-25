"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { AlertTriangle, ChevronRight, ShieldCheck } from "lucide-react";
import {
  DESKTOP_NAV_ITEMS,
  isNavItemActive,
} from "@/components/layout/navigation";
import { useAccount } from "@/components/providers/account-provider";
import { Button } from "@/components/ui/button";

export interface ContextTrail {
  section: string;
  detail?: string;
}

export function resolveDesktopContextTrail(pathname: string): ContextTrail {
  if (pathname.startsWith("/admin/drugs")) {
    return { section: "Admin", detail: "Moderasi Merek Obat" };
  }
  if (pathname.startsWith("/obat/merek/")) {
    return { section: "Pusat Informasi Obat", detail: "Mode Merek" };
  }
  if (pathname.startsWith("/obat/generik/")) {
    return { section: "Pusat Informasi Obat", detail: "Mode Generik" };
  }
  if (pathname.startsWith("/interaksi/konfirmasi")) {
    return { section: "Cek Interaksi", detail: "Konfirmasi Resep" };
  }
  if (pathname.startsWith("/interaksi/hasil")) {
    return { section: "Cek Interaksi", detail: "Hasil Skrining" };
  }

  const matched = DESKTOP_NAV_ITEMS.find((item) =>
    isNavItemActive(pathname, item),
  );
  if (matched) {
    return { section: matched.label };
  }

  return { section: "Ruang Kerja Klinis" };
}

export function DesktopContextBar() {
  const pathname = usePathname();
  const { user, hasByokKey, openByokModal } = useAccount();

  const trail = resolveDesktopContextTrail(pathname);

  const isAdmin = user?.role === "admin";
  const isPro = Boolean(user?.isProActive && !isAdmin);
  const isFree = Boolean(user && !isAdmin && !isPro);
  const isAdminRoute = pathname.startsWith("/admin/drugs");

  return (
    <div className="flex w-full items-center justify-between gap-4">
      <div className="flex min-w-0 items-center gap-2 text-sm">
        <span className="truncate font-medium text-foreground">
          {trail.section}
        </span>
        {trail.detail ? (
          <>
            <ChevronRight
              className="size-4 shrink-0 text-muted-foreground"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <span className="truncate text-text-secondary">{trail.detail}</span>
          </>
        ) : null}
      </div>

      {/* Quiet right slot: only show actionable shortcuts, never duplicate sidebar quota */}
      {user ? (
        <div className="flex shrink-0 items-center gap-2">
          {isAdmin && !isAdminRoute ? (
            <Button asChild variant="outline" size="sm" className="h-8 gap-2">
              <Link href="/admin/drugs">
                <ShieldCheck
                  className="size-4 text-muted-foreground"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
                <span>Moderasi obat</span>
              </Link>
            </Button>
          ) : isFree && !hasByokKey ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => openByokModal()}
              className="h-8 gap-2 border-clinical-warning-border bg-clinical-warning-bg text-clinical-warning-foreground hover:bg-clinical-warning-bg/80"
            >
              <AlertTriangle
                className="size-4"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <span>Atur API key</span>
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
