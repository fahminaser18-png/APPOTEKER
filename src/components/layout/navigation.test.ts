import { describe, expect, it } from "vitest";
import { resolveDesktopContextTrail } from "@/components/layout/DesktopContextBar";
import {
  DESKTOP_NAV_ITEMS,
  MOBILE_BOTTOM_NAV_ITEMS,
  isNavItemActive,
} from "@/components/layout/navigation";
import { resolveFeatureKeyFromPathname } from "@/lib/auth/features";
import {
  buildLoginRedirectUrl,
  isUnauthenticatedAllowedPath,
} from "@/lib/supabase/proxy";
import type { NextRequest } from "next/server";

describe("navigation config", () => {
  it("mengaktifkan menu Cek Interaksi (/interaksi) dan menjaga Kalkulator Dosis tetap nonaktif/ditunda di DesktopSidebar", () => {
    expect(DESKTOP_NAV_ITEMS.map((item) => item.id)).toEqual([
      "obat",
      "interaksi",
      "kalkulator",
      "scan-resep",
      "drp",
      "lit-review",
      "farmagazine",
    ]);

    const interaksiItem = DESKTOP_NAV_ITEMS.find((item) => item.id === "interaksi");
    const kalkulatorItem = DESKTOP_NAV_ITEMS.find((item) => item.id === "kalkulator");

    expect(interaksiItem?.href).toBe("/interaksi");
    expect(interaksiItem?.disabled).toBeUndefined();

    expect(kalkulatorItem?.href).toBe("/kalkulator");
    expect(kalkulatorItem?.disabled).toBe(true);
    expect(kalkulatorItem?.statusBadge).toBe("Segera");
  });

  it("defines 5 MobileBottomNav items with Interaksi active and Scan prominent in the center", () => {
    expect(MOBILE_BOTTOM_NAV_ITEMS).toHaveLength(5);
    expect(MOBILE_BOTTOM_NAV_ITEMS.map((item) => item.shortLabel)).toEqual([
      "Obat",
      "Interaksi",
      "Scan",
      "DRP",
      "Berita",
    ]);
    expect(MOBILE_BOTTOM_NAV_ITEMS[1].href).toBe("/interaksi");
    expect(MOBILE_BOTTOM_NAV_ITEMS[1].disabled).toBeUndefined();
    expect(MOBILE_BOTTOM_NAV_ITEMS[2].isCenterAction).toBe(true);
  });

  it("matches active routes including /interaksi and nested /obat/* paths while keeping disabled items inactive", () => {
    const obatItem = DESKTOP_NAV_ITEMS.find((i) => i.id === "obat")!;
    const interaksiItem = DESKTOP_NAV_ITEMS.find((i) => i.id === "interaksi")!;
    const kalkulatorItem = DESKTOP_NAV_ITEMS.find((i) => i.id === "kalkulator")!;
    const scanItem = DESKTOP_NAV_ITEMS.find((i) => i.id === "scan-resep")!;

    expect(isNavItemActive("/", obatItem)).toBe(true);
    expect(isNavItemActive("/obat/merek/paracetamol-500", obatItem)).toBe(true);
    expect(isNavItemActive("/obat/generik/paracetamol", obatItem)).toBe(true);
    expect(isNavItemActive("/interaksi", obatItem)).toBe(false);

    expect(isNavItemActive("/interaksi", interaksiItem)).toBe(true);
    expect(isNavItemActive("/interaksi/riwayat", interaksiItem)).toBe(true);
    expect(isNavItemActive("/kalkulator", kalkulatorItem)).toBe(false);
    expect(isNavItemActive("/scan-resep", scanItem)).toBe(true);
  });

  it("memetakan /interaksi ke kuota fitur interaction_check dan melindunginya dengan middleware Wajib Login", () => {
    expect(resolveFeatureKeyFromPathname("/interaksi")).toBe("interaction_check");
    expect(isUnauthenticatedAllowedPath("/interaksi")).toBe(false);

    const fakeRequest = {
      url: "https://appoteker.id/interaksi",
      nextUrl: new URL("https://appoteker.id/interaksi"),
    } as unknown as NextRequest;

    const redirectUrl = buildLoginRedirectUrl(fakeRequest);
    expect(redirectUrl.pathname).toBe("/login");
    expect(redirectUrl.searchParams.get("next")).toBe("/interaksi");
  });

  it("memetakan breadcrumb DesktopContextBar untuk ketiga halaman Cek Interaksi (/interaksi, /konfirmasi, /hasil)", () => {
    expect(resolveDesktopContextTrail("/interaksi")).toEqual({
      section: "Cek Interaksi",
    });
    expect(resolveDesktopContextTrail("/interaksi/konfirmasi")).toEqual({
      section: "Cek Interaksi",
      detail: "Konfirmasi Resep",
    });
    expect(resolveDesktopContextTrail("/interaksi/hasil")).toEqual({
      section: "Cek Interaksi",
      detail: "Hasil Skrining",
    });
  });
});
