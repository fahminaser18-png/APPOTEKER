import {
  ClinicalCardSkeleton,
  ClinicalLoadingCard,
} from "@/components/clinical/ClinicalLoadingState";

export default function InteraksiLoading() {
  return (
    <div className="flex flex-col gap-4" aria-busy="true">
      <ClinicalLoadingCard
        compact
        title="Memuat skrining interaksi"
        subtitle="Menyiapkan ruang kerja pemeriksaan interaksi obat..."
      />
      <ClinicalCardSkeleton variant="interaction-list" count={2} />
    </div>
  );
}
