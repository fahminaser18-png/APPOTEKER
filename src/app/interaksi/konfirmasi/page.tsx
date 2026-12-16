import type { Metadata } from "next";
import { InteractionConfirmView } from "@/components/clinical/InteractionConfirmView";

export const metadata: Metadata = {
  title: "Konfirmasi Daftar Obat Resep",
  description:
    "Tinjau dan sunting daftar obat hasil bacaan screenshot resep sebelum menjalankan skrining interaksi obat.",
  robots: { index: false, follow: false },
};

export default function InteraksiKonfirmasiPage() {
  return <InteractionConfirmView />;
}
