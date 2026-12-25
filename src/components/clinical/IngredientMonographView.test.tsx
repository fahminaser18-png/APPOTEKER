import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { DrugCombinationTabs } from "@/components/clinical/DrugCombinationTabs";
import { AppShell } from "@/components/layout/AppShell";
import { createEmptyDailyUsageMap } from "@/lib/auth/features";

const mockPush = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush, refresh: vi.fn() }),
  usePathname: () => "/",
}));

vi.mock("@/components/providers/account-provider", () => ({
  useAccount: () => ({
    user: {
      id: "user-1",
      email: "apoteker@klinik.id",
      fullName: "apt. Nadia",
      role: "user",
      tier: "free",
      isProActive: false,
      proExpiresAt: null,
      dailyLimit: 3,
      resetAt: "00:00 WIB",
      dailyUsage: createEmptyDailyUsageMap(),
    },
    isLoading: false,
    isSigningOut: false,
    hasByokKey: true,
    maskedByokKey: "AIza••••••1234",
    byokModalOpen: false,
    byokModalReason: null,
    openByokModal: vi.fn(),
    closeByokModal: vi.fn(),
    saveVerifiedByokKey: vi.fn(),
    removeByokKey: vi.fn(),
    getFeatureQuota: () => createEmptyDailyUsageMap().drug_info,
    updateFeatureQuota: vi.fn(),
    refreshAccount: vi.fn(),
    signOut: vi.fn(),
  }),
}));

describe("Full-width AppShell & DrugCombinationTabs layout", () => {
  it("renders AppShell desktop header and main at full width without max-w-[1440px] cap", () => {
    const html = renderToStaticMarkup(
      <AppShell>
        <div>Workspace Content</div>
      </AppShell>,
    );

    expect(html).not.toContain("max-w-[1440px]");
    expect(html).toContain("w-full");
    expect(html).toContain("px-4 sm:px-6 md:px-8");
  });

  it("distributes 2-4 DrugCombinationTabs evenly across full width without side gaps", () => {
    const html2 = renderToStaticMarkup(
      <DrugCombinationTabs
        ingredients={[
          { id: "1", slug: "pseudoephedrine-oral", innName: "Pseudoephedrine", strengthLabel: "30 mg" },
          { id: "2", slug: "triprolidine-oral", innName: "Triprolidine", strengthLabel: "1.25 mg" },
        ]}
      />,
    );
    expect(html2).toContain("grid-cols-2");
    expect(html2).toContain("grid w-full");
    expect(html2).not.toContain("w-max");
    expect(html2).not.toContain("group-data-horizontal/tabs:h-9");
    expect(html2).toMatch(/role="tablist"[^>]*class="[^"]*\bgrid w-full grid-cols-2\b/);
    expect(html2).not.toMatch(/role="tablist"[^>]*class="[^"]*\binline-flex\b/);

    const html3 = renderToStaticMarkup(
      <DrugCombinationTabs
        ingredients={[
          { id: "1", slug: "paracetamol-oral", innName: "Paracetamol", strengthLabel: "500 mg" },
          { id: "2", slug: "caffeine-oral", innName: "Caffeine", strengthLabel: "50 mg" },
          { id: "3", slug: "chlorpheniramine-oral", innName: "Chlorpheniramine", strengthLabel: "2 mg" },
        ]}
      />,
    );
    expect(html3).toContain("grid-cols-3");
    expect(html3).not.toContain("w-max");

    const html4 = renderToStaticMarkup(
      <DrugCombinationTabs
        ingredients={[
          { id: "1", slug: "paracetamol-oral", innName: "Paracetamol", strengthLabel: "500 mg" },
          { id: "2", slug: "pseudoephedrine-oral", innName: "Pseudoephedrine", strengthLabel: "30 mg" },
          { id: "3", slug: "dextromethorphan-oral", innName: "Dextromethorphan", strengthLabel: "15 mg" },
          { id: "4", slug: "chlorpheniramine-oral", innName: "Chlorpheniramine", strengthLabel: "2 mg" },
        ]}
      />,
    );
    expect(html4).toContain("grid-cols-2 sm:grid-cols-4");
    expect(html4).not.toContain("w-max");
  });

  it("falls back to horizontal scrollable tabs when there are more than 4 ingredients", () => {
    const html5 = renderToStaticMarkup(
      <DrugCombinationTabs
        ingredients={[
          { id: "1", slug: "ing-1", innName: "Ingredient 1" },
          { id: "2", slug: "ing-2", innName: "Ingredient 2" },
          { id: "3", slug: "ing-3", innName: "Ingredient 3" },
          { id: "4", slug: "ing-4", innName: "Ingredient 4" },
          { id: "5", slug: "ing-5", innName: "Ingredient 5" },
        ]}
      />,
    );
    expect(html5).toContain("w-max");
    expect(html5).toContain("flex-none");
    expect(html5).not.toContain("grid-cols-");
  });
});
