import {
  ClinicalCardSkeleton,
  ClinicalLoadingCard,
} from "@/components/clinical/ClinicalLoadingState";
import { AppShell } from "@/components/layout/AppShell";

export default function BrandDetailLoading() {
  return (
    <AppShell mainClassName="gap-6">
      <div className="flex flex-col gap-4" aria-busy="true">
        <ClinicalLoadingCard
          compact
          title="Memuat profil merek obat"
          subtitle="Menyiapkan komposisi zat aktif dan monografi klinis..."
        />
        <ClinicalCardSkeleton variant="detail-page" />
      </div>
    </AppShell>
  );
}
