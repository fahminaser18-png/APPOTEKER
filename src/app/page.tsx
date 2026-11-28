import { DisclaimerBanner } from "@/components/clinical/DisclaimerBanner";
import { DrugSearchWorkspace } from "@/components/clinical/DrugSearchWorkspace";
import { AppShell } from "@/components/layout/AppShell";

export default function HomePage() {
  return (
    <AppShell mainClassName="gap-6">
      <DrugSearchWorkspace />
      <DisclaimerBanner className="mt-auto" />
    </AppShell>
  );
}
