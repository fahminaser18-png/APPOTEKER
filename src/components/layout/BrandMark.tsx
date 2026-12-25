import { cn } from "@/lib/utils";

export interface BrandMarkProps {
  className?: string;
}

/**
 * Flat pharmacopoeial Rx monogram mark for Appoteker.
 * Single solid ink color, no gradient tiles, no glows, no stethoscope cliché.
 */
export function BrandMark({ className }: BrandMarkProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={cn("size-5 shrink-0 text-brand-primary", className)}
    >
      <path
        d="M5 4.5h5.25a3.75 3.75 0 0 1 0 7.5H5V4.5Z"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M5 12v5.5"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
      <path
        d="M10.25 12 18.5 20"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
      <path
        d="M18.5 13.5 12.25 20"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
    </svg>
  );
}
