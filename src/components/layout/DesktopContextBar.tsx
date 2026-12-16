"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  AlertTriangle,
  ChevronRight,
  KeyRound,
  ShieldCheck,
} from "lucide-react";
import {
  DESKTOP_NAV_ITEMS,
  isNavItemActive,
} from "@/components/layout/navigation";
import { useAccount } from "@/components/providers/account-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  AI_FEATURE_LABELS,
  resolveFeatureKeyFromPathname,
} from "@/lib/auth/features";
import { cn } from "@/lib/utils";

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
  const { user, hasByokKey, getFeatureQuota, openByokModal } = useAccount();

  const trail = resolveDesktopContextTrail(pathname);
  const activeFeatureKey = resolveFeatureKeyFromPathname(pathname);
  const activeFeatureLabel = AI_FEATURE_LABELS[activeFeatureKey];
  const featureQuota = getFeatureQuota(activeFeatureKey);

  const isAdmin = user?.role === "admin";
  const isPro = Boolean(user?.isProActive && !isAdmin);
  const isFree = Boolean(user && !isAdmin && !isPro);
  const isQuotaExhausted = isFree && featureQuota.remaining === 0;
  const isAdminRoute = pathname.startsWith("/admin/drugs");

  return (
    <div className="flex w-full items-center justify-between gap-4">
      {/* Kiri: Konteks modul aktif (gaya hairline workspace bar) */}
      <div className="flex min-w-0 items-center gap-2 text-xs">
        <span
          aria-hidden="true"
          className="size-1.5 shrink-0 rounded-full bg-brand-primary"
        />
        <span className="truncate font-semibold text-foreground">
          {trail.section}
        </span>
        {trail.detail ? (
          <>
            <ChevronRight
              className="size-3.5 shrink-0 text-muted-foreground"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <span className="truncate text-muted-foreground">
              {trail.detail}
            </span>
          </>
        ) : null}
      </div>

      {/* Kanan: Ringkasan status akun/kuota & aksi cepat non-primary */}
      {user ? (
        <div className="flex shrink-0 items-center gap-2">
          {isAdmin ? (
            <>
              <Badge
                variant="info"
                className="h-7 rounded-md px-2 text-[11px] font-medium"
              >
                Admin
              </Badge>
              {!isAdminRoute ? (
                <Button
                  asChild
                  variant="outline"
                  size="sm"
                  className="h-8 gap-1.5 px-2.5 text-xs"
                >
                  <Link href="/admin/drugs">
                    <ShieldCheck
                      className="size-3.5 text-brand-primary"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                    <span>Moderasi Obat</span>
                  </Link>
                </Button>
              ) : null}
            </>
          ) : isPro ? (
            <Badge
              variant="outline"
              className="h-7 rounded-md border-brand-primary/30 bg-brand-primary/10 px-2.5 text-[11px] font-medium text-brand-primary"
            >
              Pro Aktif
            </Badge>
          ) : isFree ? (
            <div className="flex items-center gap-2">
              <div
                className={cn(
                  "inline-flex h-8 items-center gap-2 rounded-lg border px-2.5 text-xs",
                  isQuotaExhausted
                    ? "border-clinical-warning-border bg-clinical-warning-bg text-clinical-warning-foreground"
                    : "border-border bg-muted/40 text-muted-foreground",
                )}
              >
                <span className="font-medium">{activeFeatureLabel}</span>
                <span className="font-mono font-semibold tabular-nums text-foreground">
                  {featureQuota.remaining}/{featureQuota.limit}
                </span>
              </div>

              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => openByokModal()}
                className={cn(
                  "h-8 gap-1.5 px-2.5 text-xs",
                  !hasByokKey &&
                    "border-clinical-warning-border bg-clinical-warning-bg text-clinical-warning-foreground hover:bg-clinical-warning-bg/80 hover:text-clinical-warning-foreground",
                )}
              >
                {hasByokKey ? (
                  <>
                    <KeyRound
                      className="size-3.5 text-clinical-safe-foreground"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                    <span>BYOK Aktif</span>
                  </>
                ) : (
                  <>
                    <AlertTriangle
                      className="size-3.5"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                    <span>Atur API Key</span>
                  </>
                )}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
