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
    "border-border bg-card text-foreground hover:bg-muted";

  if (isAdmin) {
    TriggerIcon = ShieldCheck;
    triggerLabel = <span>Admin</span>;
  } else if (isPro) {
    TriggerIcon = ShieldCheck;
    triggerLabel = <span>Pro</span>;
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
      if (isQuotaExhausted) {
        triggerToneClass =
          "border-clinical-warning-border bg-clinical-warning-bg text-clinical-warning-foreground";
      }
    } else {
      TriggerIcon = AlertTriangle;
      triggerLabel = <span>Butuh key</span>;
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
            "inline-flex h-9 max-w-[160px] items-center gap-2 rounded-lg border px-3 text-xs font-medium transition-colors duration-150 ease-unslop outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
            triggerToneClass,
          )}
        >
          <TriggerIcon
            className="size-4 shrink-0 text-muted-foreground"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <span className="truncate">{triggerLabel}</span>
          <ChevronDown
            className={cn(
              "size-4 shrink-0 text-muted-foreground transition-transform duration-150 ease-unslop",
              open && "rotate-180",
            )}
            strokeWidth={1.5}
            aria-hidden="true"
          />
        </button>
      </PopoverPrimitive.Trigger>

      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          align="end"
          sideOffset={8}
          collisionPadding={12}
          className="z-50 w-[min(calc(100vw-2rem),20rem)] rounded-2xl border border-border bg-card p-4 text-card-foreground shadow-[0_8px_24px_rgba(0,0,0,0.08)] outline-none duration-200 ease-unslop data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:slide-out-to-top-1 data-[state=open]:slide-in-from-top-1 dark:shadow-none"
        >
          <div className="flex flex-col gap-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-foreground">
                  {user
                    ? user.fullName || user.email || "Akun terdaftar"
                    : "Belum masuk"}
                </p>
                <p className="truncate text-xs text-text-secondary">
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
                <span className="shrink-0 font-mono text-xs text-muted-foreground">
                  Admin
                </span>
              ) : isPro ? (
                <span className="shrink-0 font-mono text-xs text-brand-primary">
                  Pro
                </span>
              ) : isFree ? (
                <span className="shrink-0 font-mono text-xs text-muted-foreground">
                  Free
                </span>
              ) : null}
            </div>

            {isFree ? (
              <div className="flex flex-col gap-2 border-t border-border pt-3">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="truncate text-text-secondary">
                    {activeFeatureLabel}
                  </span>
                  <span
                    className={cn(
                      "shrink-0 font-mono font-medium tabular-nums",
                      isQuotaExhausted
                        ? "text-clinical-warning-foreground"
                        : "text-foreground",
                    )}
                  >
                    {featureQuota.remaining}/{featureQuota.limit} hari ini
                  </span>
                </div>

                {isQuotaExhausted ? (
                  <p className="text-xs text-clinical-warning-foreground">
                    Reset harian pukul{" "}
                    <span className="font-mono tabular-nums">
                      {QUOTA_RESET_AT_LABEL}
                    </span>
                  </p>
                ) : null}
              </div>
            ) : null}

            {hasByokKey && maskedByokKey ? (
              <p className="text-xs text-muted-foreground">
                Kunci lokal{" "}
                <span className="font-mono tabular-nums text-foreground">
                  {maskedByokKey}
                </span>
              </p>
            ) : null}
          </div>

          {isAdmin ? (
            <div className="mt-3 border-t border-border pt-3">
              <Link
                href="/admin/drugs"
                onClick={() => setOpen(false)}
                className={cn(
                  "flex h-10 w-full items-center gap-2 rounded-lg px-3 text-sm font-medium transition-colors duration-150 ease-unslop outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                  pathname.startsWith("/admin/drugs")
                    ? "bg-muted text-foreground"
                    : "text-text-secondary hover:bg-muted hover:text-foreground",
                )}
              >
                <ShieldCheck
                  className="size-4 shrink-0 text-muted-foreground"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
                <span>Moderasi obat</span>
              </Link>
            </div>
          ) : null}

          <div className="mt-3 flex flex-col gap-1 border-t border-border pt-3">
            {user ? (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    setOpen(false);
                    openByokModal();
                  }}
                  className="h-10 w-full justify-start gap-2 px-3 text-sm font-normal text-foreground"
                >
                  <KeyRound
                    className="size-4 text-muted-foreground"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                  <span>
                    {hasByokKey
                      ? "Kelola API key (BYOK)"
                      : "Atur API key (BYOK)"}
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
                  className="h-10 w-full justify-start gap-2 px-3 text-sm font-normal text-text-secondary hover:text-foreground"
                >
                  <LogOut
                    className="size-4 text-muted-foreground"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                  <span>{isSigningOut ? "Keluar..." : "Keluar"}</span>
                </Button>
              </>
            ) : (
              <Button
                asChild
                variant="outline"
                className="h-10 w-full justify-start gap-2 px-3 text-sm"
              >
                <Link href="/login" onClick={() => setOpen(false)}>
                  <LogIn
                    className="size-4 text-muted-foreground"
                    strokeWidth={1.5}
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
