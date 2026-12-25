import {
  ClinicalCardSkeleton,
  ClinicalLoadingCard,
} from "@/components/clinical/ClinicalLoadingState";
import { AppShell } from "@/components/layout/AppShell";

export default function GenericDetailLoading() {
  return (
    <AppShell mainClassName="gap-6">
      <div className="flex flex-col gap-4" aria-busy="true">
        <ClinicalLoadingCard
          compact
          title="Memuat monografi obat"
          subtitle="Menyiapkan data dosis dan profil keamanan klinis..."
        />
        <ClinicalCardSkeleton variant="detail-page" />
      </div>
    </AppShell>
  );
}
