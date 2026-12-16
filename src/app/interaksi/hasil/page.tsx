import type { Metadata } from "next";
import { InteractionResultsView } from "@/components/clinical/InteractionResultsView";

export const metadata: Metadata = {
  title: "Hasil Skrining Interaksi Obat",
  description:
    "Tinjau hasil analisis duplikasi zat aktif serta interaksi obat mayor, moderat, dan minor beserta rekomendasi manajemen apoteker.",
  robots: { index: false, follow: false },
};

export default function InteraksiHasilPage() {
  return <InteractionResultsView />;
}
