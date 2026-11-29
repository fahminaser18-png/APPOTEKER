import type { LucideIcon } from "lucide-react";
import {
  BookOpen,
  Calculator,
  ClipboardCheck,
  Newspaper,
  Pill,
  ScanLine,
} from "lucide-react";

export interface AppNavItem {
  id: string;
  label: string;
  shortLabel: string;
  href: string;
  icon: LucideIcon;
  matchPrefixes: string[];
}

export const DESKTOP_NAV_ITEMS: AppNavItem[] = [
  {
    id: "obat",
    label: "Info Obat",
    shortLabel: "Obat",
    href: "/",
    icon: Pill,
    matchPrefixes: ["/obat"],
  },
  {
    id: "kalkulator",
    label: "Kalkulator Dosis",
    shortLabel: "Dosis",
    href: "/kalkulator",
    icon: Calculator,
    matchPrefixes: ["/kalkulator"],
  },
  {
    id: "scan-resep",
    label: "Scan Resep",
    shortLabel: "Scan",
    href: "/scan-resep",
    icon: ScanLine,
    matchPrefixes: ["/scan-resep"],
  },
  {
    id: "drp",
    label: "Cek DRP (PCNE)",
    shortLabel: "DRP",
    href: "/drp",
    icon: ClipboardCheck,
    matchPrefixes: ["/drp"],
  },
  {
    id: "lit-review",
    label: "Literature Review",
    shortLabel: "Literatur",
    href: "/lit-review",
    icon: BookOpen,
    matchPrefixes: ["/lit-review"],
  },
  {
    id: "farmagazine",
    label: "Farmagazine",
    shortLabel: "Berita",
    href: "/farmagazine",
    icon: Newspaper,
    matchPrefixes: ["/farmagazine"],
  },
];

export interface MobileNavItem extends AppNavItem {
  isCenterAction?: boolean;
}

export const MOBILE_BOTTOM_NAV_ITEMS: MobileNavItem[] = [
  DESKTOP_NAV_ITEMS[0], // Obat
  DESKTOP_NAV_ITEMS[1], // Dosis
  { ...DESKTOP_NAV_ITEMS[2], isCenterAction: true }, // Scan (prominent center)
  DESKTOP_NAV_ITEMS[3], // DRP
  DESKTOP_NAV_ITEMS[5], // Berita (Farmagazine)
];

export type AccountTier = "guest" | "tester" | "byok" | "pro" | "admin";

export interface AccountStatusInfo {
  tier: AccountTier;
  fullName?: string | null;
  email?: string | null;
  testerCreditsUsed?: number;
  testerCreditsLimit?: number;
  hasByokKey?: boolean;
  proExpiresAt?: string | null;
}

export const DEFAULT_ACCOUNT_STATUS: AccountStatusInfo = {
  tier: "guest",
};

export function isNavItemActive(pathname: string, item: AppNavItem): boolean {
  if (item.href === "/") {
    return (
      pathname === "/" ||
      item.matchPrefixes.some(
        (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
      )
    );
  }

  return (
    pathname === item.href ||
    pathname.startsWith(`${item.href}/`) ||
    item.matchPrefixes.some(
      (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
    )
  );
}
