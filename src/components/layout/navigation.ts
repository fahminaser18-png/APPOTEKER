import type { LucideIcon } from "lucide-react";
import {
  ArrowLeftRight,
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
  disabled?: boolean;
  statusBadge?: string;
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
    id: "interaksi",
    label: "Cek Interaksi",
    shortLabel: "Interaksi",
    href: "/interaksi",
    icon: ArrowLeftRight,
    matchPrefixes: ["/interaksi"],
  },
  {
    id: "kalkulator",
    label: "Kalkulator Dosis",
    shortLabel: "Dosis",
    href: "/kalkulator",
    icon: Calculator,
    matchPrefixes: ["/kalkulator"],
    disabled: true,
    statusBadge: "Segera",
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
  DESKTOP_NAV_ITEMS[1], // Interaksi (aktif; Kalkulator Dosis ditunda)
  { ...DESKTOP_NAV_ITEMS[3], isCenterAction: true }, // Scan (prominent center)
  DESKTOP_NAV_ITEMS[4], // DRP
  DESKTOP_NAV_ITEMS[6], // Berita (Farmagazine)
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
  if (item.disabled) {
    return false;
  }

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
