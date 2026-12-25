"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  isNavItemActive,
  MOBILE_BOTTOM_NAV_ITEMS,
} from "@/components/layout/navigation";
import { cn } from "@/lib/utils";

export interface MobileBottomNavProps {
  className?: string;
}

export function MobileBottomNav({ className }: MobileBottomNavProps) {
  const pathname = usePathname();

  return (
    <nav
      aria-label="Navigasi bawah seluler"
      className={cn(
        "fixed inset-x-0 bottom-0 z-40 border-t border-border bg-card pb-[env(safe-area-inset-bottom)] md:hidden",
        className,
      )}
    >
      <ul className="grid h-16 w-full grid-cols-5 items-center px-2">
        {MOBILE_BOTTOM_NAV_ITEMS.map((item) => {
          const active = isNavItemActive(pathname, item);
          const Icon = item.icon;

          if (item.isCenterAction) {
            return (
              <li
                key={item.id}
                className="flex h-full items-center justify-center"
              >
                <Link
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  aria-label="Scan Resep"
                  className="flex min-h-11 w-full flex-col items-center justify-center gap-1 rounded-lg px-1 py-1 outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                >
                  <span
                    className={cn(
                      "flex size-7 items-center justify-center rounded-lg bg-primary text-primary-foreground transition-colors duration-150 ease-unslop",
                      active && "ring-2 ring-brand-primary/30",
                    )}
                  >
                    <Icon className="size-4" strokeWidth={1.5} aria-hidden="true" />
                  </span>
                  <span
                    className={cn(
                      "text-xs leading-none font-medium",
                      active ? "text-foreground" : "text-text-secondary",
                    )}
                  >
                    {item.shortLabel}
                  </span>
                </Link>
              </li>
            );
          }

          if (item.disabled) {
            return (
              <li
                key={item.id}
                className="flex h-full items-center justify-center"
              >
                <span
                  role="link"
                  aria-disabled="true"
                  className="flex min-h-11 w-full cursor-not-allowed flex-col items-center justify-center gap-1 rounded-lg px-1 py-1 text-xs leading-none text-muted-foreground/50 select-none"
                >
                  <Icon className="size-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
                  <span className="truncate">{item.shortLabel}</span>
                </span>
              </li>
            );
          }

          return (
            <li
              key={item.id}
              className="flex h-full items-center justify-center"
            >
              <Link
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex min-h-11 w-full flex-col items-center justify-center gap-1 rounded-lg px-1 py-1 text-xs leading-none font-medium transition-colors duration-150 ease-unslop outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                  active
                    ? "text-brand-primary"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Icon className="size-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
                <span className="truncate">{item.shortLabel}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
