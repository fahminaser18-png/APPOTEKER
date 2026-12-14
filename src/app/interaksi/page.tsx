import type { Metadata } from "next";
import { DisclaimerBanner } from "@/components/clinical/DisclaimerBanner";
import { InteractionCheckerWorkspace } from "@/components/clinical/InteractionCheckerWorkspace";
import { AppShell } from "@/components/layout/AppShell";

export const metadata: Metadata = {
  title: "Cek Interaksi Obat",
  description:
    "Ruang kerja skrining interaksi obat dan deteksi duplikasi zat aktif berbasis referensi klinis terverifikasi untuk apoteker Indonesia.",
  robots: { index: false, follow: false },
};

export default function InteraksiPage() {
  return (
    <AppShell mainClassName="gap-6">
      <InteractionCheckerWorkspace />
      <DisclaimerBanner className="mt-auto" />
    </AppShell>
  );
}
