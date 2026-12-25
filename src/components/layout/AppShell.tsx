import * as React from "react";
import Link from "next/link";
import { BrandMark } from "@/components/layout/BrandMark";
import { DesktopContextBar } from "@/components/layout/DesktopContextBar";
import { DesktopSidebar } from "@/components/layout/DesktopSidebar";
import { MobileAccountMenu } from "@/components/layout/MobileAccountMenu";
import { MobileBottomNav } from "@/components/layout/MobileBottomNav";
import type { AccountStatusInfo } from "@/components/layout/navigation";
import { ThemeToggle } from "@/components/layout/theme-toggle";
import { cn } from "@/lib/utils";

export interface AppShellProps {
  children: React.ReactNode;
  accountStatus?: AccountStatusInfo;
  topBarContent?: React.ReactNode;
  mainClassName?: string;
}

export function AppShell({
  children,
  accountStatus,
  topBarContent,
  mainClassName,
}: AppShellProps) {
  return (
    <div className="flex min-h-screen w-full bg-background text-foreground">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-lg focus:border focus:border-brand-primary focus:bg-card focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-foreground"
      >
        Langsung ke konten utama
      </a>

      <DesktopSidebar accountStatus={accountStatus} />

      <div className="flex min-h-screen min-w-0 flex-1 flex-col">
        {/* Compact mobile top bar (< 768px) */}
        <header className="sticky top-0 z-30 flex h-14 w-full items-center justify-between border-b border-border bg-background px-4 md:hidden">
          <Link
            href="/"
            className="flex items-center gap-2 rounded-lg py-1 outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
          >
            <BrandMark className="size-5" />
            <span className="text-base leading-none font-medium text-foreground">
              Appoteker
            </span>
          </Link>

          <div className="flex items-center gap-2">
            <MobileAccountMenu />
            <ThemeToggle />
          </div>
        </header>

        {/* Quiet full-width desktop context bar aligned to sidebar header h-14 */}
        <header className="sticky top-0 z-20 hidden h-14 w-full shrink-0 items-center border-b border-border bg-background md:flex">
          <div className="mx-auto flex w-full max-w-[1440px] items-center px-4 sm:px-6 md:px-8">
            {topBarContent ?? <DesktopContextBar />}
          </div>
        </header>

        {/* Fluid clinical workspace capped at 1440px */}
        <main
          id="main-content"
          tabIndex={-1}
          className={cn(
            "mx-auto flex w-full max-w-[1440px] flex-1 flex-col px-4 pt-6 pb-24 outline-none sm:px-6 md:px-8 md:py-8",
            mainClassName,
          )}
        >
          {children}
        </main>
      </div>

      <MobileBottomNav />
    </div>
  );
}
