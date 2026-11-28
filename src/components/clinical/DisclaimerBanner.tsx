import { Info } from "lucide-react";
import { cn } from "@/lib/utils";

export interface DisclaimerBannerProps {
  className?: string;
}

export function DisclaimerBanner({ className }: DisclaimerBannerProps) {
  return (
    <aside
      role="note"
      aria-label="Penafian klinis"
      className={cn(
        "flex items-start gap-2.5 rounded-xl border border-clinical-info-border bg-clinical-info-bg px-3.5 py-2.5 text-xs leading-relaxed text-foreground",
        className,
      )}
    >
      <Info
        className="mt-0.5 size-4 shrink-0 text-clinical-info-foreground"
        strokeWidth={1.75}
        aria-hidden="true"
      />
      <p className="max-w-[68ch] text-pretty text-muted-foreground">
        Informasi pada Appoteker berfungsi sebagai alat bantu keputusan klinis
        (CDSS) dan edukasi kefarmasian. Seluruh keputusan terapi dan verifikasi
        dosis tetap menjadi tanggung jawab apoteker dan tenaga medis berwenang
        berdasarkan kondisi klinis pasien.
      </p>
    </aside>
  );
}
