"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  AlertTriangle,
  KeyRound,
  LogIn,
  LogOut,
  PanelLeftClose,
  PanelLeftOpen,
  ShieldCheck,
  UserRound,
} from "lucide-react";
import { BrandMark } from "@/components/layout/BrandMark";
import {
  DESKTOP_NAV_ITEMS,
  isNavItemActive,
  type AccountStatusInfo,
} from "@/components/layout/navigation";
import { ThemeToggle } from "@/components/layout/theme-toggle";
import { useAccount } from "@/components/providers/account-provider";
import { Button } from "@/components/ui/button";
import {
  AI_FEATURE_LABELS,
  FREE_DAILY_FEATURE_LIMIT,
  QUOTA_RESET_AT_LABEL,
  resolveFeatureKeyFromPathname,
} from "@/lib/auth/features";
import { cn } from "@/lib/utils";

export interface DesktopSidebarProps {
  accountStatus?: AccountStatusInfo;
  defaultCollapsed?: boolean;
  className?: string;
}

interface ResolvedAccountView {
  isAuthenticated: boolean;
  isAdmin: boolean;
  isPro: boolean;
  isFree: boolean;
  hasByokKey: boolean;
  displayName: string;
  secondaryLabel: string | null;
  activeFeatureLabel: string;
  quotaRemaining: number;
  quotaLimit: number;
}

function resolveAccountView(
  overrideStatus: AccountStatusInfo | undefined,
  account: ReturnType<typeof useAccount>,
  pathname: string,
): ResolvedAccountView {
  const activeFeatureKey = resolveFeatureKeyFromPathname(pathname);
  const activeFeatureLabel = AI_FEATURE_LABELS[activeFeatureKey];

  if (overrideStatus) {
    const limit = overrideStatus.testerCreditsLimit ?? FREE_DAILY_FEATURE_LIMIT;
    const used = Math.min(
      Math.max(overrideStatus.testerCreditsUsed ?? 0, 0),
      limit,
    );
    const isAdmin = overrideStatus.tier === "admin";
    const isPro = overrideStatus.tier === "pro";
    const isFree =
      overrideStatus.tier === "tester" || overrideStatus.tier === "byok";
    const hasByokKey =
      Boolean(overrideStatus.hasByokKey) || overrideStatus.tier === "byok";
    const isAuthenticated = isAdmin || isPro || isFree;

    return {
      isAuthenticated,
      isAdmin,
      isPro,
      isFree,
      hasByokKey,
      displayName: isAuthenticated
        ? overrideStatus.fullName || overrideStatus.email || "Akun terdaftar"
        : "Sesi diperlukan",
      secondaryLabel: overrideStatus.email ?? null,
      activeFeatureLabel,
      quotaRemaining: Math.max(0, limit - used),
      quotaLimit: limit,
    };
  }

  const user = account.user;
  const isAdmin = user?.role === "admin";
  const isPro = Boolean(user?.isProActive && !isAdmin);
  const isFree = Boolean(user && !isAdmin && !isPro);
  const featureQuota = account.getFeatureQuota(activeFeatureKey);

  return {
    isAuthenticated: Boolean(user),
    isAdmin,
    isPro,
    isFree,
    hasByokKey: account.hasByokKey,
    displayName: user
      ? user.fullName || user.email || "Akun terdaftar"
      : account.isLoading
        ? "Memuat sesi"
        : "Belum masuk",
    secondaryLabel: user && user.fullName && user.email ? user.email : null,
    activeFeatureLabel,
    quotaRemaining: featureQuota.remaining,
    quotaLimit: featureQuota.limit,
  };
}

function getAccountInitials(displayName: string): string {
  const cleaned = displayName
    .replace(/^(apt\.|dr\.|drs\.|prof\.)\s+/i, "")
    .trim();
  if (!cleaned) return "AP";

  const words = cleaned.split(/[\s@._-]+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0][0] ?? ""}${words[1][0] ?? ""}`.toUpperCase();
  }
  return cleaned.slice(0, 2).toUpperCase();
}

function AccountStatusSlot({
  view,
  collapsed,
  pathname,
  isSigningOut,
  onOpenByok,
  onSignOut,
}: {
  view: ResolvedAccountView;
  collapsed: boolean;
  pathname: string;
  isSigningOut: boolean;
  onOpenByok: () => void;
  onSignOut: () => void;
}) {
  const isAdminPageActive = pathname.startsWith("/admin/drugs");
  const isQuotaExhausted = view.isFree && view.quotaRemaining === 0;

  let StatusIcon = UserRound;
  let statusSummaryLabel = "Masuk akun Appoteker";
  let tierLabel: string | null = null;

  if (view.isAdmin) {
    StatusIcon = ShieldCheck;
    statusSummaryLabel = "Admin — Moderasi obat & akses penuh";
    tierLabel = "Admin";
  } else if (view.isPro) {
    StatusIcon = ShieldCheck;
    statusSummaryLabel = "Pro aktif — Akses penuh tanpa batas harian";
    tierLabel = "Pro";
  } else if (view.isFree) {
    tierLabel = view.hasByokKey ? "BYOK aktif" : "Butuh API key";
    if (view.hasByokKey) {
      StatusIcon = KeyRound;
      statusSummaryLabel = `Akun Free — BYOK Aktif — ${view.quotaRemaining}/${view.quotaLimit} hari ini (${view.activeFeatureLabel})`;
    } else {
      StatusIcon = AlertTriangle;
      statusSummaryLabel = `Akun Free — Butuh API Key — ${view.quotaRemaining}/${view.quotaLimit} hari ini`;
    }
  }

  if (collapsed) {
    return (
      <div className="flex flex-col items-center gap-2">
        {view.isAdmin ? (
          <Link
            href="/admin/drugs"
            aria-label="Moderasi Obat Admin"
            title="Moderasi obat (/admin/drugs)"
            className={cn(
              "flex size-9 items-center justify-center rounded-lg transition-colors duration-150 ease-unslop outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
              isAdminPageActive
                ? "bg-muted text-foreground"
                : "text-muted-foreground hover:bg-muted hover:text-foreground",
            )}
          >
            <ShieldCheck className="size-4" strokeWidth={1.5} aria-hidden="true" />
          </Link>
        ) : null}

        {view.isAuthenticated ? (
          <>
            <button
              type="button"
              onClick={onOpenByok}
              aria-label={`Pengaturan API Key BYOK (${statusSummaryLabel})`}
              title={statusSummaryLabel}
              className={cn(
                "flex size-9 items-center justify-center rounded-lg transition-colors duration-150 ease-unslop outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                view.isFree && !view.hasByokKey
                  ? "bg-clinical-warning-bg text-clinical-warning-foreground"
                  : "text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
            >
              <StatusIcon className="size-4" strokeWidth={1.5} aria-hidden="true" />
            </button>

            <Button
              type="button"
              variant="ghost"
              size="icon"
              disabled={isSigningOut}
              onClick={onSignOut}
              aria-label="Keluar dari akun"
              title="Keluar"
              className="size-9 text-muted-foreground hover:text-foreground"
            >
              <LogOut className="size-4" strokeWidth={1.5} aria-hidden="true" />
            </Button>
          </>
        ) : (
          <Button
            asChild
            variant="ghost"
            size="icon"
            title="Masuk akun"
            className="size-9"
          >
            <Link href="/login" aria-label="Masuk ke akun Appoteker">
              <LogIn className="size-4" strokeWidth={1.5} aria-hidden="true" />
            </Link>
          </Button>
        )}
      </div>
    );
  }

  const initials = getAccountInitials(view.displayName);

  return (
    <div
      role="status"
      aria-label={`Status akun: ${statusSummaryLabel}`}
      className="flex flex-col gap-3"
    >
      {/* Identity row — quiet, no nested card box */}
      <div className="flex items-center gap-3 px-1">
        {view.isAuthenticated ? (
          <span
            aria-hidden="true"
            className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-card font-mono text-xs font-medium text-text-secondary"
          >
            {initials}
          </span>
        ) : (
          <span
            aria-hidden="true"
            className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground"
          >
            <StatusIcon className="size-4" strokeWidth={1.5} />
          </span>
        )}
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-sm font-medium text-sidebar-foreground">
              {view.displayName}
            </span>
            {tierLabel ? (
              <span
                className={cn(
                  "shrink-0 text-xs font-medium",
                  view.isFree && !view.hasByokKey
                    ? "text-clinical-warning-foreground"
                    : view.isPro
                      ? "text-brand-primary"
                      : "text-muted-foreground",
                )}
              >
                {tierLabel}
              </span>
            ) : null}
          </div>
          {view.secondaryLabel ? (
            <p className="truncate text-xs text-muted-foreground">
              {view.secondaryLabel}
            </p>
          ) : null}
        </div>
      </div>

      {/* Active feature quota line (Free users only) — flat hairline row */}
      {view.isFree ? (
        <div className="flex flex-col gap-1 border-t border-sidebar-border pt-3 px-1">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="truncate text-text-secondary">
              {view.activeFeatureLabel}
            </span>
            <span
              className={cn(
                "shrink-0 font-mono font-medium tabular-nums",
                isQuotaExhausted
                  ? "text-clinical-warning-foreground"
                  : "text-foreground",
              )}
            >
              {view.quotaRemaining}/{view.quotaLimit} hari ini
            </span>
          </div>
          {isQuotaExhausted ? (
            <p className="text-xs text-clinical-warning-foreground">
              Reset{" "}
              <span className="font-mono tabular-nums">
                {QUOTA_RESET_AT_LABEL}
              </span>
            </p>
          ) : null}
        </div>
      ) : null}

      {/* Admin link */}
      {view.isAdmin ? (
        <Link
          href="/admin/drugs"
          aria-current={isAdminPageActive ? "page" : undefined}
          className={cn(
            "relative flex h-9 items-center gap-2 rounded-lg px-3 text-sm transition-colors duration-150 ease-unslop outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
            isAdminPageActive
              ? "bg-muted font-medium text-foreground before:absolute before:inset-y-1.5 before:left-0 before:w-0.5 before:rounded-r-sm before:bg-brand-primary"
              : "text-text-secondary hover:bg-muted/70 hover:text-foreground",
          )}
        >
          <ShieldCheck
            className="size-4 shrink-0 text-muted-foreground"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <span className="truncate">Moderasi obat</span>
        </Link>
      ) : null}

      {/* Compact utility actions */}
      {view.isAuthenticated ? (
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onOpenByok}
            className={cn(
              "h-8 flex-1 justify-start gap-2 px-2 text-xs",
              view.isFree && !view.hasByokKey
                ? "text-clinical-warning-foreground hover:bg-clinical-warning-bg hover:text-clinical-warning-foreground"
                : "text-text-secondary hover:text-foreground",
            )}
          >
            <KeyRound
              className="size-4 shrink-0"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <span className="truncate">
              {view.hasByokKey ? "API key" : "Atur API key"}
            </span>
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            disabled={isSigningOut}
            onClick={onSignOut}
            aria-label="Keluar dari akun"
            title={isSigningOut ? "Keluar..." : "Keluar"}
            className="size-8 shrink-0 text-muted-foreground hover:text-foreground"
          >
            <LogOut className="size-4" strokeWidth={1.5} aria-hidden="true" />
          </Button>
        </div>
      ) : (
        <Button
          asChild
          variant="outline"
          size="sm"
          className="h-8 w-full justify-start gap-2 px-3 text-xs"
        >
          <Link href="/login">
            <LogIn className="size-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
            <span>Masuk</span>
          </Link>
        </Button>
      )}
    </div>
  );
}

export function DesktopSidebar({
  accountStatus,
  defaultCollapsed = false,
  className,
}: DesktopSidebarProps) {
  const pathname = usePathname();
  const [collapsed, setCollapsed] = React.useState(defaultCollapsed);
  const account = useAccount();

  const accountView = resolveAccountView(accountStatus, account, pathname);

  return (
    <aside
      aria-label="Sidebar navigasi Appoteker"
      data-collapsed={collapsed ? "true" : "false"}
      className={cn(
        "sticky top-0 hidden h-screen shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground md:flex",
        collapsed ? "w-16" : "w-60",
        className,
      )}
    >
      {/* Brand & Collapse Trigger */}
      <div
        className={cn(
          "flex h-14 shrink-0 items-center border-b border-sidebar-border",
          collapsed ? "justify-center px-2" : "justify-between px-4",
        )}
      >
        {!collapsed ? (
          <Link
            href="/"
            className="flex min-w-0 items-center gap-2 rounded-lg py-1 outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
          >
            <BrandMark className="size-5" />
            <span className="truncate text-base leading-none font-medium text-foreground">
              Appoteker
            </span>
          </Link>
        ) : null}

        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={() => setCollapsed((prev) => !prev)}
          aria-expanded={!collapsed}
          aria-label={
            collapsed
              ? "Bentangkan navigasi samping"
              : "Ciutkan navigasi samping"
          }
          title={collapsed ? "Bentangkan sidebar" : "Ciutkan sidebar"}
          className="size-8 shrink-0 text-muted-foreground hover:text-foreground"
        >
          {collapsed ? (
            <PanelLeftOpen className="size-4" strokeWidth={1.5} aria-hidden="true" />
          ) : (
            <PanelLeftClose className="size-4" strokeWidth={1.5} aria-hidden="true" />
          )}
        </Button>
      </div>

      {/* Primary Feature Navigation — 36px dense rows, 4px gaps, 16px aligned icons */}
      <nav
        aria-label="Navigasi utama"
        className={cn(
          "flex flex-1 flex-col gap-1 overflow-y-auto py-4",
          collapsed ? "px-2" : "px-3",
        )}
      >
        {!collapsed ? (
          <p className="mt-2 mb-2 px-3 text-xs font-normal text-muted-foreground">
            Modul klinis
          </p>
        ) : null}

        {DESKTOP_NAV_ITEMS.map((item) => {
          const active = isNavItemActive(pathname, item);
          const Icon = item.icon;

          if (item.disabled) {
            return (
              <div
                key={item.id}
                role="link"
                aria-disabled="true"
                title={
                  collapsed
                    ? `${item.label} (${item.statusBadge ?? "Segera"})`
                    : `${item.label} belum aktif`
                }
                className={cn(
                  "flex h-9 cursor-not-allowed items-center rounded-lg text-sm text-muted-foreground/60 select-none",
                  collapsed
                    ? "justify-center px-0"
                    : "justify-between gap-2 px-3",
                )}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <Icon
                    className="size-4 shrink-0 text-muted-foreground/50"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                  {!collapsed ? (
                    <span className="truncate">{item.label}</span>
                  ) : (
                    <span className="sr-only">
                      {item.label} ({item.statusBadge ?? "Segera"})
                    </span>
                  )}
                </span>
                {!collapsed && item.statusBadge ? (
                  <span className="shrink-0 font-mono text-xs text-muted-foreground">
                    {item.statusBadge}
                  </span>
                ) : null}
              </div>
            );
          }

          return (
            <Link
              key={item.id}
              href={item.href}
              aria-current={active ? "page" : undefined}
              title={collapsed ? item.label : undefined}
              className={cn(
                "group relative flex h-9 items-center rounded-lg text-sm transition-colors duration-150 ease-unslop outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                collapsed ? "justify-center px-0" : "gap-2 px-3",
                active
                  ? cn(
                      "bg-muted font-medium text-foreground dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]",
                      !collapsed &&
                        "before:absolute before:inset-y-1.5 before:left-0 before:w-0.5 before:rounded-r-sm before:bg-brand-primary",
                    )
                  : "text-text-secondary hover:bg-muted/70 hover:text-foreground",
              )}
            >
              <Icon
                className={cn(
                  "size-4 shrink-0 transition-colors duration-150 ease-unslop",
                  active
                    ? "text-foreground"
                    : "text-muted-foreground group-hover:text-foreground",
                )}
                strokeWidth={1.5}
                aria-hidden="true"
              />
              {!collapsed ? (
                <span className="truncate">{item.label}</span>
              ) : (
                <span className="sr-only">{item.label}</span>
              )}
            </Link>
          );
        })}
      </nav>

      {/* Quiet Account & Theme Footer */}
      <div
        className={cn(
          "mt-auto flex shrink-0 flex-col gap-3 border-t border-sidebar-border py-4",
          collapsed ? "items-center px-2" : "px-3",
        )}
      >
        <AccountStatusSlot
          view={accountView}
          collapsed={collapsed}
          pathname={pathname}
          isSigningOut={account.isSigningOut}
          onOpenByok={() => account.openByokModal()}
          onSignOut={() => void account.signOut()}
        />
        <ThemeToggle showLabel={!collapsed} />
      </div>
    </aside>
  );
}
