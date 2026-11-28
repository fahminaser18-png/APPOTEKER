import { describe, expect, it } from "vitest";
import {
  DESKTOP_NAV_ITEMS,
  MOBILE_BOTTOM_NAV_ITEMS,
  isNavItemActive,
} from "@/components/layout/navigation";

describe("navigation config", () => {
  it("defines all 6 core Appoteker features for DesktopSidebar", () => {
    expect(DESKTOP_NAV_ITEMS).toHaveLength(6);
    expect(DESKTOP_NAV_ITEMS.map((item) => item.id)).toEqual([
      "obat",
      "kalkulator",
      "scan-resep",
      "drp",
      "lit-review",
      "farmagazine",
    ]);
  });

  it("defines 5 MobileBottomNav items with Scan prominent in the center", () => {
    expect(MOBILE_BOTTOM_NAV_ITEMS).toHaveLength(5);
    expect(MOBILE_BOTTOM_NAV_ITEMS.map((item) => item.shortLabel)).toEqual([
      "Obat",
      "Dosis",
      "Scan",
      "DRP",
      "Berita",
    ]);
    expect(MOBILE_BOTTOM_NAV_ITEMS[2].isCenterAction).toBe(true);
  });

  it("matches active routes including nested /obat/* drug detail paths", () => {
    const obatItem = DESKTOP_NAV_ITEMS[0];
    const scanItem = DESKTOP_NAV_ITEMS[2];

    expect(isNavItemActive("/", obatItem)).toBe(true);
    expect(isNavItemActive("/obat/merek/paracetamol-500", obatItem)).toBe(true);
    expect(isNavItemActive("/obat/generik/paracetamol", obatItem)).toBe(true);
    expect(isNavItemActive("/scan-resep", obatItem)).toBe(false);
    expect(isNavItemActive("/scan-resep", scanItem)).toBe(true);
  });
});
