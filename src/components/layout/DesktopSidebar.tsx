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
  Stethoscope,
  UserRound,
} from "lucide-react";
import {
  DESKTOP_NAV_ITEMS,
  isNavItemActive,
  type AccountStatusInfo,
} from "@/components/layout/navigation";
import { ThemeToggle } from "@/components/layout/theme-toggle";
import { useAccount } from "@/components/providers/account-provider";
import { Badge } from "@/components/ui/badge";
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
        ? overrideStatus.fullName || overrideStatus.email || "Akun Terdaftar"
        : "Sesi Diperlukan",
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
      ? user.fullName || user.email || "Akun Terdaftar"
      : account.isLoading
        ? "Memuat Sesi..."
        : "Belum Masuk",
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
  let collapsedToneClass = "border-border bg-muted text-muted-foreground";
  let statusSummaryLabel = "Masuk akun Appoteker";

  if (view.isAdmin) {
    StatusIcon = ShieldCheck;
    collapsedToneClass =
      "border-clinical-info-border bg-clinical-info-bg text-clinical-info-foreground";
    statusSummaryLabel = "Admin — Moderasi Obat & akses penuh";
  } else if (view.isPro) {
    StatusIcon = ShieldCheck;
    collapsedToneClass =
      "border-brand-primary/30 bg-brand-primary/10 text-brand-primary";
    statusSummaryLabel = "Pro Aktif — Akses penuh tanpa batas harian";
  } else if (view.isFree) {
    if (view.hasByokKey) {
      StatusIcon = KeyRound;
      collapsedToneClass = isQuotaExhausted
        ? "border-clinical-warning-border bg-clinical-warning-bg text-clinical-warning-foreground"
        : "border-clinical-safe-border bg-clinical-safe-bg text-clinical-safe-foreground";
      statusSummaryLabel = `Akun Free — BYOK Aktif — ${view.quotaRemaining}/${view.quotaLimit} hari ini (${view.activeFeatureLabel})`;
    } else {
      StatusIcon = AlertTriangle;
      collapsedToneClass =
        "border-clinical-warning-border bg-clinical-warning-bg text-clinical-warning-foreground";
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
            title="Moderasi Obat (/admin/drugs)"
            className={cn(
              "flex size-9 items-center justify-center rounded-lg border transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
              isAdminPageActive
                ? "border-brand-primary/30 bg-brand-primary/10 text-brand-primary"
                : "border-border bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground",
            )}
          >
            <ShieldCheck
              className="size-4"
              strokeWidth={1.75}
              aria-hidden="true"
            />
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
                "flex size-9 items-center justify-center rounded-lg border transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                collapsedToneClass,
              )}
            >
              <StatusIcon
                className="size-4"
                strokeWidth={1.75}
                aria-hidden="true"
              />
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
              <LogOut
                className="size-4"
                strokeWidth={1.75}
                aria-hidden="true"
              />
            </Button>
          </>
        ) : (
          <Button
            asChild
            variant="outline"
            size="icon"
            title="Masuk akun"
            className="size-9"
          >
            <Link href="/login" aria-label="Masuk ke akun Appoteker">
              <LogIn
                className="size-4"
                strokeWidth={1.75}
                aria-hidden="true"
              />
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
      className="flex flex-col overflow-hidden rounded-xl border border-sidebar-border bg-muted/40"
    >
      {/* Identitas & Lencana Tier / Role */}
      <div className="flex flex-col gap-2 p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            {view.isAuthenticated ? (
              <span
                aria-hidden="true"
                className={cn(
                  "flex size-7 shrink-0 items-center justify-center rounded-full border font-mono text-[11px] font-semibold tracking-tight",
                  view.isFree && !view.hasByokKey
                    ? "border-clinical-warning-border bg-clinical-warning-bg text-clinical-warning-foreground"
                    : view.isAdmin
                      ? "border-clinical-info-border bg-clinical-info-bg text-clinical-info-foreground"
                      : "border-brand-primary/25 bg-brand-primary/10 text-brand-primary",
                )}
              >
                {initials}
              </span>
            ) : (
              <StatusIcon
                className="size-4 shrink-0 text-muted-foreground"
                strokeWidth={1.75}
                aria-hidden="true"
              />
            )}
            <div className="flex min-w-0 flex-col">
              <span className="truncate text-xs font-semibold text-sidebar-foreground">
                {view.displayName}
              </span>
              {view.secondaryLabel ? (
                <p className="mt-0.5 truncate text-[11px] leading-none text-muted-foreground">
                  {view.secondaryLabel}
                </p>
              ) : null}
            </div>
          </div>

          {view.isAdmin ? (
            <Badge
              variant="info"
              className="shrink-0 rounded-md px-1.5 text-[11px]"
            >
              Admin
            </Badge>
          ) : view.isPro ? (
            <Badge
              variant="outline"
              className="shrink-0 rounded-md border-brand-primary/30 bg-brand-primary/10 px-1.5 text-[11px] text-brand-primary"
            >
              Pro Aktif
            </Badge>
          ) : view.isFree ? (
            <Badge
              variant="outline"
              className="shrink-0 rounded-md bg-card px-1.5 text-[11px]"
            >
              Akun Free
            </Badge>
          ) : null}
        </div>

        {/* Akun Free: Status Kunci BYOK + Kuota Fitur Aktif Hari Ini */}
        {view.isFree ? (
          <div className="flex flex-col gap-1.5 pt-0.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {view.hasByokKey ? (
                <Badge
                  variant="safe"
                  className="rounded-md px-1.5 py-0.5 text-[11px]"
                >
                  BYOK Aktif
                </Badge>
              ) : (
                <Badge
                  variant="warning"
                  className="rounded-md px-1.5 py-0.5 text-[11px]"
                >
                  Butuh API Key
                </Badge>
              )}
            </div>

            <div
              className={cn(
                "flex items-center justify-between gap-2 rounded-lg border px-2 py-1.5 text-[11px]",
                isQuotaExhausted
                  ? "border-clinical-warning-border bg-clinical-warning-bg text-clinical-warning-foreground"
                  : "border-border bg-card text-muted-foreground",
              )}
            >
              <span className="truncate font-medium">
                {view.activeFeatureLabel}
              </span>
              <span className="shrink-0 font-mono font-semibold tabular-nums text-foreground">
                {view.quotaRemaining}/{view.quotaLimit} hari ini
              </span>
            </div>

            {isQuotaExhausted ? (
              <p className="text-[11px] leading-snug text-clinical-warning-foreground">
                Reset otomatis{" "}
                <span className="font-mono tabular-nums">
                  {QUOTA_RESET_AT_LABEL}
                </span>
              </p>
            ) : null}
          </div>
        ) : null}

        {/* Pro / Admin: lencana opsional bila BYOK juga aktif */}
        {(view.isPro || view.isAdmin) && view.hasByokKey ? (
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            <Badge
              variant="safe"
              className="rounded-md px-1.5 py-0.5 text-[11px]"
            >
              BYOK Aktif
            </Badge>
          </div>
        ) : null}
      </div>

      {/* Footer Aksi Akun & Admin */}
      <div className="flex flex-col gap-1.5 border-t border-sidebar-border/80 bg-card/60 p-2.5">
        {/* Tautan Khusus Admin ke Moderasi Obat */}
        {view.isAdmin ? (
          <Link
            href="/admin/drugs"
            aria-current={isAdminPageActive ? "page" : undefined}
            className={cn(
              "flex min-h-9 items-center gap-2 rounded-lg border px-2.5 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
              isAdminPageActive
                ? "border-brand-primary/30 bg-brand-primary/10 text-brand-primary"
                : "border-border bg-card text-foreground hover:bg-muted",
            )}
          >
            <ShieldCheck
              className="size-3.5 shrink-0 text-brand-primary"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <span className="truncate">Moderasi Obat</span>
          </Link>
        ) : null}

        {/* Tombol Aksi */}
        {view.isAuthenticated ? (
          <div className="flex flex-col gap-1.5">
            {view.isFree ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onOpenByok}
                className="h-8 w-full justify-start gap-2 px-2.5 text-xs font-medium"
              >
                <KeyRound
                  className="size-3.5 shrink-0 text-brand-primary"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <span className="truncate">
                  {view.hasByokKey
                    ? "Kelola API Key (BYOK)"
                    : "Atur API Key (BYOK)"}
                </span>
              </Button>
            ) : null}

            <div
              className={cn(
                "grid gap-1.5",
                view.isFree ? "grid-cols-1" : "grid-cols-2",
              )}
            >
              {!view.isFree ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={onOpenByok}
                  className="h-8 gap-1 px-2 text-xs font-medium"
                >
                  <KeyRound
                    className="size-3.5 shrink-0 text-brand-primary"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <span className="truncate">BYOK</span>
                </Button>
              ) : null}

              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={isSigningOut}
                onClick={onSignOut}
                className={cn(
                  "h-8 gap-1.5 px-2.5 text-xs font-medium text-muted-foreground hover:text-foreground",
                  view.isFree && "w-full justify-start",
                )}
              >
                <LogOut
                  className="size-3.5 shrink-0"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <span className="truncate">
                  {isSigningOut ? "Keluar..." : "Keluar"}
                </span>
              </Button>
            </div>
          </div>
        ) : (
          <Button
            asChild
            variant="outline"
            size="sm"
            className="h-8 w-full justify-start gap-2 px-2.5 text-xs font-medium"
          >
            <Link href="/login">
              <LogIn
                className="size-3.5 shrink-0 text-brand-primary"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span>Masuk</span>
            </Link>
          </Button>
        )}
      </div>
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
        "sticky top-0 hidden h-screen shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground transition-[width] duration-200 ease-out motion-reduce:transition-none md:flex",
        collapsed ? "w-[68px]" : "w-[240px]",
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
            className="flex min-w-0 items-center gap-2.5 rounded-lg py-1 outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-brand-primary text-primary-foreground">
              <Stethoscope
                className="size-4"
                strokeWidth={1.75}
                aria-hidden="true"
              />
            </span>
            <span className="flex min-w-0 flex-col">
              <span className="truncate text-sm font-semibold tracking-tight text-foreground">
                Appoteker
              </span>
              <span className="truncate text-[11px] leading-none text-muted-foreground">
                Ruang Kerja Klinis
              </span>
            </span>
          </Link>
        ) : null}

        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={() => setCollapsed((prev) => !prev)}
          aria-expanded={!collapsed}
          aria-label={
            collapsed
              ? "Bentangkan navigasi samping"
              : "Ciutkan navigasi samping"
          }
          title={collapsed ? "Bentangkan sidebar" : "Ciutkan sidebar"}
          className="size-9 shrink-0 text-muted-foreground hover:text-foreground"
        >
          {collapsed ? (
            <PanelLeftOpen
              className="size-4"
              strokeWidth={1.75}
              aria-hidden="true"
            />
          ) : (
            <PanelLeftClose
              className="size-4"
              strokeWidth={1.75}
              aria-hidden="true"
            />
          )}
        </Button>
      </div>

      {/* Primary 6-Feature Navigation */}
      <nav
        aria-label="Navigasi utama"
        className={cn(
          "flex flex-1 flex-col gap-1 overflow-y-auto py-3",
          collapsed ? "px-2" : "px-3",
        )}
      >
        {!collapsed ? (
          <p className="px-2.5 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            Modul Klinis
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
                  "flex min-h-10 cursor-not-allowed items-center rounded-lg border border-transparent text-sm text-muted-foreground/60 select-none",
                  collapsed
                    ? "justify-center px-0"
                    : "justify-between gap-2 px-2.5 py-2",
                )}
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <Icon
                    className="size-5 shrink-0 text-muted-foreground/50"
                    strokeWidth={1.75}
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
                  <span className="shrink-0 rounded-md border border-border bg-muted px-1.5 py-0.5 text-[10px] leading-none font-medium text-muted-foreground">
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
                "group relative flex min-h-10 items-center rounded-lg border text-sm transition-colors duration-150 outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50",
                collapsed ? "justify-center px-0" : "gap-2.5 px-2.5 py-2",
                active
                  ? cn(
                      "border-brand-primary/25 bg-brand-primary/10 font-medium text-brand-primary",
                      !collapsed &&
                        "before:absolute before:top-1/2 before:left-0 before:h-5 before:w-[3px] before:-translate-y-1/2 before:rounded-r-full before:bg-brand-primary",
                    )
                  : "border-transparent text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
            >
              <Icon
                className={cn(
                  "size-5 shrink-0 transition-colors",
                  active
                    ? "text-brand-primary"
                    : "text-muted-foreground group-hover:text-foreground",
                )}
                strokeWidth={1.75}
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

      {/* Account Status Slot & Theme Toggle */}
      <div
        className={cn(
          "mt-auto flex shrink-0 flex-col gap-2.5 border-t border-sidebar-border py-3",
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
