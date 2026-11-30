"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  AlertTriangle,
  ChevronDown,
  KeyRound,
  LogIn,
  LogOut,
  ShieldCheck,
  UserRound,
} from "lucide-react";
import { Popover as PopoverPrimitive } from "radix-ui";
import { useAccount } from "@/components/providers/account-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  AI_FEATURE_LABELS,
  QUOTA_RESET_AT_LABEL,
  resolveFeatureKeyFromPathname,
} from "@/lib/auth/features";
import { cn } from "@/lib/utils";

export function MobileAccountMenu() {
  const pathname = usePathname();
  const {
    user,
    isLoading,
    isSigningOut,
    hasByokKey,
    maskedByokKey,
    getFeatureQuota,
    openByokModal,
    signOut,
  } = useAccount();

  const [open, setOpen] = React.useState(false);

  const activeFeatureKey = resolveFeatureKeyFromPathname(pathname);
  const activeFeatureLabel = AI_FEATURE_LABELS[activeFeatureKey];
  const featureQuota = getFeatureQuota(activeFeatureKey);

  const isAdmin = user?.role === "admin";
  const isPro = Boolean(user?.isProActive && !isAdmin);
  const isFree = Boolean(user && !isAdmin && !isPro);
  const isQuotaExhausted = isFree && featureQuota.remaining === 0;

  let triggerLabel: React.ReactNode = <span>Akun</span>;
  let TriggerIcon = UserRound;
  let triggerToneClass =
    "border-border bg-background text-foreground hover:bg-muted";

  if (isAdmin) {
    TriggerIcon = ShieldCheck;
    triggerLabel = <span>Admin</span>;
    triggerToneClass =
      "border-clinical-info-border bg-clinical-info-bg text-clinical-info-foreground";
  } else if (isPro) {
    TriggerIcon = ShieldCheck;
    triggerLabel = <span>Pro Aktif</span>;
    triggerToneClass =
      "border-brand-primary/30 bg-brand-primary/10 text-brand-primary";
  } else if (isFree) {
    if (hasByokKey) {
      TriggerIcon = KeyRound;
      triggerLabel = (
        <span className="inline-flex items-center gap-1">
          <span>BYOK</span>
          <span className="font-mono tabular-nums">
            {featureQuota.remaining}/{featureQuota.limit}
          </span>
        </span>
      );
      triggerToneClass = isQuotaExhausted
        ? "border-clinical-warning-border bg-clinical-warning-bg text-clinical-warning-foreground"
        : "border-clinical-safe-border bg-clinical-safe-bg text-clinical-safe-foreground";
    } else {
      TriggerIcon = AlertTriangle;
      triggerLabel = <span>Butuh Key</span>;
      triggerToneClass =
        "border-clinical-warning-border bg-clinical-warning-bg text-clinical-warning-foreground";
    }
  } else if (!isLoading) {
    TriggerIcon = UserRound;
    triggerLabel = <span>Masuk</span>;
  }

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
      <PopoverPrimitive.Trigger asChild>
        <button
          type="button"
          aria-label="Buka panel status akun dan pengaturan BYOK"
          className={cn(
            "inline-flex min-h-9 max-w-[165px] items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
            triggerToneClass,
          )}
        >
          <TriggerIcon
            className="size-3.5 shrink-0"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span className="truncate">{triggerLabel}</span>
          <ChevronDown
            className={cn(
              "size-3.5 shrink-0 opacity-75 transition-transform duration-150",
              open && "rotate-180",
            )}
            strokeWidth={1.75}
            aria-hidden="true"
          />
        </button>
      </PopoverPrimitive.Trigger>

      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          align="end"
          sideOffset={8}
          collisionPadding={12}
          className="z-50 w-[min(calc(100vw-1.5rem),20rem)] rounded-xl border border-border bg-card p-3.5 text-card-foreground shadow-xs outline-none data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95"
        >
          {/* Ringkasan Identitas & Status Tier */}
          <div className="flex flex-col gap-2">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-foreground">
                  {user
                    ? user.fullName || user.email || "Akun Terdaftar"
                    : "Belum Masuk"}
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {user
                    ? user.fullName && user.email
                      ? user.email
                      : isAdmin
                        ? "Hak akses moderasi katalog aktif"
                        : isPro
                          ? "Akses penuh tanpa batas harian"
                          : "Akun Free terdaftar"
                    : "Masuk untuk mengakses Appoteker"}
                </p>
              </div>

              {isAdmin ? (
                <Badge variant="info" className="shrink-0 rounded-full px-2">
                  Admin
                </Badge>
              ) : isPro ? (
                <Badge
                  variant="outline"
                  className="shrink-0 rounded-full border-brand-primary/30 bg-brand-primary/10 px-2 text-brand-primary"
                >
                  Pro Aktif
                </Badge>
              ) : isFree ? (
                <Badge variant="outline" className="shrink-0 rounded-full px-2">
                  Akun Free
                </Badge>
              ) : null}
            </div>

            {/* Akun Free: Status BYOK + Kuota Fitur Aktif Hari Ini */}
            {isFree ? (
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {hasByokKey ? (
                    <Badge variant="safe" className="rounded-md px-2 py-0.5">
                      BYOK Aktif
                    </Badge>
                  ) : (
                    <Badge variant="warning" className="rounded-md px-2 py-0.5">
                      Butuh API Key
                    </Badge>
                  )}
                </div>

                <div
                  className={cn(
                    "flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-xs",
                    isQuotaExhausted
                      ? "border-clinical-warning-border bg-clinical-warning-bg text-clinical-warning-foreground"
                      : "border-border bg-muted/40 text-muted-foreground",
                  )}
                >
                  <span className="truncate font-medium">
                    {activeFeatureLabel}
                  </span>
                  <span className="shrink-0 font-mono font-semibold tabular-nums text-foreground">
                    {featureQuota.remaining}/{featureQuota.limit} hari ini
                  </span>
                </div>

                {isQuotaExhausted ? (
                  <p className="text-[11px] text-clinical-warning-foreground">
                    Kuota harian fitur ini direset pukul{" "}
                    <span className="font-mono tabular-nums">
                      {QUOTA_RESET_AT_LABEL}
                    </span>
                    .
                  </p>
                ) : null}
              </div>
            ) : hasByokKey ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge variant="safe" className="rounded-md px-2 py-0.5">
                  BYOK Aktif
                </Badge>
              </div>
            ) : null}

            {hasByokKey && maskedByokKey ? (
              <p className="text-[11px] text-muted-foreground">
                Kunci lokal:{" "}
                <span className="font-mono tabular-nums text-foreground">
                  {maskedByokKey}
                </span>
              </p>
            ) : null}
          </div>

          {/* Tautan Khusus Admin ke Moderasi Obat */}
          {isAdmin ? (
            <div className="mt-3 border-t border-border pt-3">
              <Link
                href="/admin/drugs"
                onClick={() => setOpen(false)}
                className={cn(
                  "flex min-h-11 w-full items-center gap-2 rounded-lg border px-3 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  pathname.startsWith("/admin/drugs")
                    ? "border-brand-primary/30 bg-brand-primary/10 text-brand-primary"
                    : "border-border bg-muted/50 text-foreground hover:bg-muted",
                )}
              >
                <ShieldCheck
                  className="size-4 shrink-0 text-brand-primary"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <span>Moderasi Obat</span>
              </Link>
            </div>
          ) : null}

          {/* Tombol Aksi */}
          <div className="mt-3 flex flex-col gap-2 border-t border-border pt-3">
            {user ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setOpen(false);
                    openByokModal();
                  }}
                  className="h-11 w-full justify-start gap-2 px-3 text-xs font-medium"
                >
                  <KeyRound
                    className="size-4 text-brand-primary"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <span>
                    {hasByokKey
                      ? "Kelola API Key (BYOK)"
                      : "Atur API Key (BYOK)"}
                  </span>
                </Button>

                <Button
                  type="button"
                  variant="ghost"
                  disabled={isSigningOut}
                  onClick={() => {
                    setOpen(false);
                    void signOut();
                  }}
                  className="h-11 w-full justify-start gap-2 px-3 text-xs font-medium text-muted-foreground hover:text-foreground"
                >
                  <LogOut
                    className="size-4"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <span>{isSigningOut ? "Keluar..." : "Keluar"}</span>
                </Button>
              </>
            ) : (
              <Button
                asChild
                variant="outline"
                className="h-11 w-full justify-start gap-2 px-3 text-xs font-medium"
              >
                <Link href="/login" onClick={() => setOpen(false)}>
                  <LogIn
                    className="size-4 text-brand-primary"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <span>Masuk</span>
                </Link>
              </Button>
            )}
          </div>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
