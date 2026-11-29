import { DisclaimerBanner } from "@/components/clinical/DisclaimerBanner";
import { DrugSearchWorkspace } from "@/components/clinical/DrugSearchWorkspace";
import { AppShell } from "@/components/layout/AppShell";

interface HomePageProps {
  searchParams: Promise<{ mode?: string; q?: string }>;
}

export default async function HomePage({ searchParams }: HomePageProps) {
  const params = await searchParams;
  const initialMode = params.mode === "generic" ? "generic" : "brand";
  const initialQuery = typeof params.q === "string" ? params.q.trim() : "";

  return (
    <AppShell mainClassName="gap-6">
      <DrugSearchWorkspace
        initialMode={initialMode}
        initialQuery={initialQuery}
      />
      <DisclaimerBanner className="mt-auto" />
    </AppShell>
  );
}
