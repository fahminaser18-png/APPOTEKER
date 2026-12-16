import type { Metadata } from "next";
import { InteractionInputView } from "@/components/clinical/InteractionInputView";

export const metadata: Metadata = {
  title: "Cek Interaksi Obat",
  description:
    "Susun daftar obat pasien atau impor screenshot resep elektronik untuk mendeteksi duplikasi zat aktif dan interaksi obat berbasis referensi klinis terverifikasi.",
  robots: { index: false, follow: false },
};

export default function InteraksiPage() {
  return <InteractionInputView />;
}
