import * as React from "react";
import Link from "next/link";
import { Stethoscope } from "lucide-react";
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
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-lg focus:border focus:border-brand-primary focus:bg-card focus:px-3.5 focus:py-2 focus:text-sm focus:font-medium focus:text-foreground"
      >
        Langsung ke konten utama
      </a>

      <DesktopSidebar accountStatus={accountStatus} />

      <div className="flex min-h-screen min-w-0 flex-1 flex-col">
        {/* Compact mobile top bar (< 768px) */}
        <header className="sticky top-0 z-30 flex h-14 w-full items-center justify-between border-b border-border bg-card px-4 md:hidden">
          <Link
            href="/"
            className="flex items-center gap-2.5 rounded-lg py-1 outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="flex size-8 items-center justify-center rounded-lg bg-brand-primary text-primary-foreground">
              <Stethoscope
                className="size-4"
                strokeWidth={1.75}
                aria-hidden="true"
              />
            </span>
            <span className="text-base font-semibold tracking-tight text-foreground">
              Appoteker
            </span>
          </Link>

          <div className="flex items-center gap-2">
            <MobileAccountMenu />
            <ThemeToggle />
          </div>
        </header>

        {/* Full-width desktop context bar sejajar border-b sidebar h-14 */}
        <header className="sticky top-0 z-20 hidden h-14 w-full shrink-0 items-center border-b border-border bg-card px-6 md:flex lg:px-8">
          {topBarContent ?? <DesktopContextBar />}
        </header>

        {/* Full-Width Clinical Workspace Area */}
        <main
          id="main-content"
          tabIndex={-1}
          className={cn(
            "flex w-full flex-1 flex-col px-4 pt-5 pb-24 outline-none sm:px-6 md:py-6 md:pb-8 lg:px-8",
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
