import type * as React from "react";
import { DisclaimerBanner } from "@/components/clinical/DisclaimerBanner";
import { InteractionStepBar } from "@/components/clinical/InteractionStepBar";
import { InteractionSessionProvider } from "@/components/clinical/interaction-session-context";
import { AppShell } from "@/components/layout/AppShell";

export default function InteraksiLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <AppShell mainClassName="gap-5">
      <InteractionSessionProvider>
        <InteractionStepBar />
        {children}
        <DisclaimerBanner className="mt-auto" />
      </InteractionSessionProvider>
    </AppShell>
  );
}
