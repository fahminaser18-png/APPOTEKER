"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Gauge,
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
import { cn } from "@/lib/utils";

export interface DesktopSidebarProps {
  accountStatus?: AccountStatusInfo;
  defaultCollapsed?: boolean;
  className?: string;
}

function buildLoginHref(pathname: string): string {
  if (
    !pathname ||
    pathname === "/" ||
    pathname === "/login" ||
    pathname === "/register"
  ) {
    return "/login";
  }
  return `/login?next=${encodeURIComponent(pathname)}`;
}

interface ResolvedAccountView {
  isAuthenticated: boolean;
  isAdmin: boolean;
  isPro: boolean;
  isFree: boolean;
  hasByokKey: boolean;
  displayName: string;
  secondaryLabel: string | null;
  quotaRemaining: number;
  quotaLimit: number;
}

function resolveAccountView(
  overrideStatus: AccountStatusInfo | undefined,
  account: ReturnType<typeof useAccount>,
): ResolvedAccountView {
  if (overrideStatus) {
    const limit = overrideStatus.testerCreditsLimit ?? 3;
    const used = Math.min(Math.max(overrideStatus.testerCreditsUsed ?? 0, 0), limit);
    const isAdmin = overrideStatus.tier === "admin";
    const isPro = overrideStatus.tier === "pro";
    const isFree = overrideStatus.tier === "tester";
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
        : "Akses Publik",
      secondaryLabel: overrideStatus.email ?? null,
      quotaRemaining: Math.max(0, limit - used),
      quotaLimit: limit,
    };
  }

  const user = account.user;
  const isAdmin = user?.role === "admin";
  const isPro = Boolean(user?.isProActive && !isAdmin);
  const isFree = Boolean(user && !isAdmin && !isPro);

  return {
    isAuthenticated: Boolean(user),
    isAdmin,
    isPro,
    isFree,
    hasByokKey: account.hasByokKey,
    displayName: user
      ? user.fullName || user.email || "Akun Terdaftar"
      : "Akses Publik",
    secondaryLabel:
      user && user.fullName && user.email ? user.email : null,
    quotaRemaining: user?.freeAiQuotaRemaining ?? 3,
    quotaLimit: user?.freeAiQuotaLimit ?? 3,
  };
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
  const loginHref = buildLoginHref(pathname);
  const isAdminPageActive = pathname.startsWith("/admin/drugs");

  let StatusIcon = UserRound;
  let collapsedToneClass = "border-border bg-muted text-muted-foreground";
  let statusSummaryLabel = "Akses Publik — Info obat gratis tanpa login";

  if (view.isAdmin) {
    StatusIcon = ShieldCheck;
    collapsedToneClass =
      "border-clinical-info-border bg-clinical-info-bg text-clinical-info-foreground";
    statusSummaryLabel = view.hasByokKey
      ? "Admin — BYOK Aktif"
      : "Admin — Panel moderasi aktif";
  } else if (view.isPro) {
    StatusIcon = ShieldCheck;
    collapsedToneClass =
      "border-brand-primary/30 bg-brand-primary/10 text-brand-primary";
    statusSummaryLabel = view.hasByokKey
      ? "Pro Aktif — BYOK Aktif"
      : "Pro Aktif — Kuota AI prioritas";
  } else if (view.hasByokKey) {
    StatusIcon = KeyRound;
    collapsedToneClass =
      "border-clinical-safe-border bg-clinical-safe-bg text-clinical-safe-foreground";
    statusSummaryLabel = view.isFree
      ? `BYOK Aktif — Free Tester: ${view.quotaRemaining}/${view.quotaLimit}`
      : "BYOK Aktif — Kunci Gemini lokal aktif";
  } else if (view.isFree) {
    StatusIcon = Gauge;
    collapsedToneClass =
      view.quotaRemaining === 0
        ? "border-clinical-warning-border bg-clinical-warning-bg text-clinical-warning-foreground"
        : "border-clinical-info-border bg-clinical-info-bg text-clinical-info-foreground";
    statusSummaryLabel = `Free Tester: ${view.quotaRemaining}/${view.quotaLimit}`;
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
          <StatusIcon className="size-4" strokeWidth={1.75} aria-hidden="true" />
        </button>

        {view.isAuthenticated ? (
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
            <LogOut className="size-4" strokeWidth={1.75} aria-hidden="true" />
          </Button>
        ) : (
          <Button
            asChild
            variant="outline"
            size="icon"
            title="Masuk akun"
            className="size-9"
          >
            <Link href={loginHref} aria-label="Masuk ke akun Appoteker">
              <LogIn className="size-4" strokeWidth={1.75} aria-hidden="true" />
            </Link>
          </Button>
        )}
      </div>
    );
  }

  return (
    <div
      role="status"
      aria-label={`Status akun: ${statusSummaryLabel}`}
      className="flex flex-col gap-2.5 rounded-xl border border-sidebar-border bg-muted/50 p-3"
    >
      {/* Baris Identitas & Lencana Status */}
      <div className="flex flex-col gap-1.5">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <StatusIcon
              className={cn(
                "size-4 shrink-0",
                view.hasByokKey && !view.isAdmin && !view.isPro
                  ? "text-clinical-safe-foreground"
                  : "text-brand-primary",
              )}
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <span className="truncate text-xs font-semibold text-sidebar-foreground">
              {view.displayName}
            </span>
          </div>

          {view.isAdmin ? (
            <Badge variant="info" className="shrink-0 rounded-md px-1.5 text-[11px]">
              Admin
            </Badge>
          ) : view.isPro ? (
            <Badge
              variant="outline"
              className="shrink-0 rounded-md border-brand-primary/30 bg-brand-primary/10 px-1.5 text-[11px] text-brand-primary"
            >
              Pro Aktif
            </Badge>
          ) : null}
        </div>

        {view.secondaryLabel ? (
          <p className="truncate text-[11px] leading-none text-muted-foreground">
            {view.secondaryLabel}
          </p>
        ) : null}

        {/* Lencana Kuota Free Tester & BYOK Aktif */}
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          {view.isFree ? (
            <span
              className={cn(
                "inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium",
                view.quotaRemaining === 0
                  ? "border-clinical-warning-border bg-clinical-warning-bg text-clinical-warning-foreground"
                  : "border-clinical-info-border bg-clinical-info-bg text-clinical-info-foreground",
              )}
            >
              <span>Free Tester:</span>
              <span className="font-mono font-semibold tabular-nums">
                {view.quotaRemaining}/{view.quotaLimit}
              </span>
            </span>
          ) : null}

          {view.hasByokKey ? (
            <Badge
              variant="safe"
              className="rounded-md px-1.5 py-0.5 text-[11px]"
            >
              BYOK Aktif
            </Badge>
          ) : null}
        </div>

        {!view.isAuthenticated && !view.hasByokKey ? (
          <p className="text-[11px] leading-snug text-muted-foreground">
            Info obat gratis tanpa login
          </p>
        ) : null}

        {!view.isAuthenticated && view.hasByokKey ? (
          <p className="text-[11px] leading-snug text-muted-foreground">
            Kunci Gemini lokal aktif di browser ini
          </p>
        ) : null}
      </div>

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
        <div className="grid grid-cols-2 gap-1.5 pt-0.5">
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

          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={isSigningOut}
            onClick={onSignOut}
            className="h-8 gap-1 px-2 text-xs font-medium text-muted-foreground hover:text-foreground"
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
      ) : (
        <div className="flex flex-col gap-1.5 pt-0.5">
          <Button
            asChild
            variant="outline"
            size="sm"
            className="h-8 w-full justify-start gap-2 px-2.5 text-xs font-medium"
          >
            <Link href={loginHref}>
              <LogIn
                className="size-3.5 shrink-0 text-brand-primary"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span>Masuk</span>
            </Link>
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onOpenByok}
            className="h-8 w-full justify-start gap-2 px-2.5 text-xs font-medium text-muted-foreground hover:text-foreground"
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
        </div>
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

  const accountView = resolveAccountView(accountStatus, account);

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
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-brand-primary">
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

          return (
            <Link
              key={item.id}
              href={item.href}
              aria-current={active ? "page" : undefined}
              title={collapsed ? item.label : undefined}
              className={cn(
                "group flex min-h-10 items-center rounded-lg border text-sm transition-colors outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50",
                collapsed
                  ? "justify-center px-0"
                  : "gap-2.5 px-2.5 py-2",
                active
                  ? "border-brand-primary/25 bg-brand-primary/10 font-medium text-brand-primary"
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
