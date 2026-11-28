"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Gauge,
  KeyRound,
  PanelLeftClose,
  PanelLeftOpen,
  ShieldCheck,
  Stethoscope,
  UserRound,
} from "lucide-react";
import {
  DEFAULT_ACCOUNT_STATUS,
  DESKTOP_NAV_ITEMS,
  isNavItemActive,
  type AccountStatusInfo,
} from "@/components/layout/navigation";
import { ThemeToggle } from "@/components/layout/theme-toggle";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface DesktopSidebarProps {
  accountStatus?: AccountStatusInfo;
  defaultCollapsed?: boolean;
  className?: string;
}

function AccountStatusSlot({
  status,
  collapsed,
}: {
  status: AccountStatusInfo;
  collapsed: boolean;
}) {
  const limit = status.testerCreditsLimit ?? 3;
  const used = Math.min(Math.max(status.testerCreditsUsed ?? 0, 0), limit);

  let title = "Akses Publik";
  let subtitle = "Info obat gratis tanpa login";
  let badgeText: string | null = null;
  let badgeToneClass =
    "border-border bg-muted text-muted-foreground";
  let Icon = UserRound;

  if (status.tier === "pro") {
    title = "Pro Aktif";
    subtitle = "Kuota AI prioritas aktif";
    badgeText = "PRO";
    badgeToneClass =
      "border-brand-primary/30 bg-brand-primary/10 text-brand-primary";
    Icon = ShieldCheck;
  } else if (status.tier === "byok") {
    title = "BYOK Aktif";
    subtitle = "Menggunakan kunci Gemini pribadi";
    badgeText = "BYOK";
    badgeToneClass =
      "border-clinical-safe-border bg-clinical-safe-bg text-clinical-safe-foreground";
    Icon = KeyRound;
  } else if (status.tier === "tester") {
    title = "Free Tester";
    subtitle = "Kuota percobaan fitur AI";
    badgeText = `${used}/${limit}`;
    badgeToneClass =
      used >= limit
        ? "border-clinical-warning-border bg-clinical-warning-bg text-clinical-warning-foreground"
        : "border-clinical-info-border bg-clinical-info-bg text-clinical-info-foreground";
    Icon = Gauge;
  }

  if (collapsed) {
    return (
      <div
        className="flex items-center justify-center"
        title={badgeText ? `${title} (${badgeText}) — ${subtitle}` : `${title} — ${subtitle}`}
      >
        <div
          role="status"
          aria-label={badgeText ? `Status akun: ${title} ${badgeText}` : `Status akun: ${title}`}
          className={cn(
            "flex size-9 items-center justify-center rounded-lg border",
            badgeToneClass,
          )}
        >
          <Icon className="size-4" strokeWidth={1.75} aria-hidden="true" />
        </div>
      </div>
    );
  }

  return (
    <div
      role="status"
      aria-label={`Status akun: ${title}`}
      className="rounded-xl border border-sidebar-border bg-muted/60 p-3"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Icon
            className="size-4 shrink-0 text-brand-primary"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span className="truncate text-xs font-semibold text-sidebar-foreground">
            {title}
          </span>
        </div>
        {badgeText ? (
          <span
            className={cn(
              "inline-flex shrink-0 items-center rounded-md border px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums",
              badgeToneClass,
            )}
          >
            {badgeText}
          </span>
        ) : null}
      </div>
      <p className="mt-1 text-[11px] leading-snug text-muted-foreground">
        {subtitle}
      </p>
    </div>
  );
}

export function DesktopSidebar({
  accountStatus = DEFAULT_ACCOUNT_STATUS,
  defaultCollapsed = false,
  className,
}: DesktopSidebarProps) {
  const pathname = usePathname();
  const [collapsed, setCollapsed] = React.useState(defaultCollapsed);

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
        <AccountStatusSlot status={accountStatus} collapsed={collapsed} />
        <ThemeToggle showLabel={!collapsed} />
      </div>
    </aside>
  );
}
