import { tokenizeClinicalNumericText } from "@/components/clinical/clinical-helpers";

export interface ClinicalNumericTextProps {
  text: string;
}

/**
 * Merender teks monografi klinis sambil membungkus angka dosis, rentang,
 * dan satuan klinis dalam `font-mono tabular-nums` (DESIGN.md §2).
 */
export function ClinicalNumericText({ text }: ClinicalNumericTextProps) {
  const segments = tokenizeClinicalNumericText(text);

  return (
    <>
      {segments.map((segment, index) =>
        segment.isNumeric ? (
          <span
            key={index}
            className="font-mono font-medium tabular-nums text-foreground"
          >
            {segment.text}
          </span>
        ) : (
          <span key={index}>{segment.text}</span>
        ),
      )}
    </>
  );
}
