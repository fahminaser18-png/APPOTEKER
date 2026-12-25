"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Check, ChevronRight } from "lucide-react";
import { useInteractionSession } from "@/components/clinical/interaction-session-context";
import { cn } from "@/lib/utils";

export interface InteractionStepBarProps {
  className?: string;
}

export function InteractionStepBar({ className }: InteractionStepBarProps) {
  const pathname = usePathname();
  const { items, stagedOcrItems, result, isChecking, isBatching } =
    useInteractionSession();

  const activeStep: 1 | 2 | 3 = pathname.startsWith("/interaksi/konfirmasi")
    ? 2
    : pathname.startsWith("/interaksi/hasil")
      ? 3
      : 1;

  const hasConfirmData = stagedOcrItems !== null;
  const hasResultsData = result !== null || isChecking || isBatching;

  const steps = [
    {
      number: "1",
      stepId: 1 as const,
      label: "Susun Obat",
      href: "/interaksi",
      enabled: true,
      completed: activeStep > 1 && items.length > 0,
      badge: items.length > 0 ? `${items.length} obat` : null,
    },
    {
      number: "2",
      stepId: 2 as const,
      label: "Konfirmasi Resep",
      href: "/interaksi/konfirmasi",
      enabled: hasConfirmData || activeStep === 2,
      completed: false,
      badge: hasConfirmData
        ? `${stagedOcrItems.length} terbaca`
        : "Opsional",
    },
    {
      number: "3",
      stepId: 3 as const,
      label: "Hasil Skrining",
      href: "/interaksi/hasil",
      enabled: hasResultsData || activeStep === 3,
      completed: false,
      badge: isChecking || isBatching ? "Memproses" : result ? "Siap" : null,
    },
  ];

  return (
    <nav
      aria-label="Tahapan skrining interaksi obat"
      className={cn(
        "w-full overflow-x-auto border-b border-border pb-4 no-scrollbar",
        className,
      )}
    >
      <ol className="flex min-w-max items-center gap-2 sm:gap-3">
        {steps.map((step, idx) => {
          const isCurrent = activeStep === step.stepId;

          const inner = (
            <span className="inline-flex items-center gap-2">
              <span
                className={cn(
                  "flex size-6 shrink-0 items-center justify-center rounded-md border font-mono text-xs font-medium tabular-nums",
                  isCurrent
                    ? "border-brand-primary bg-brand-primary/10 text-brand-primary"
                    : step.completed
                      ? "border-clinical-safe-border bg-clinical-safe-bg text-clinical-safe-foreground"
                      : "border-border bg-muted text-muted-foreground",
                )}
              >
                {step.completed ? (
                  <Check className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
                ) : (
                  step.number
                )}
              </span>

              <span
                className={cn(
                  "text-sm",
                  isCurrent
                    ? "font-medium text-foreground"
                    : step.enabled
                      ? "text-text-secondary group-hover:text-foreground"
                      : "text-muted-foreground",
                )}
              >
                {step.label}
              </span>

              {step.badge ? (
                <span className="hidden font-mono text-xs tabular-nums text-muted-foreground sm:inline">
                  · {step.badge}
                </span>
              ) : null}
            </span>
          );

          return (
            <li key={step.number} className="flex items-center gap-2 sm:gap-3">
              {idx > 0 ? (
                <ChevronRight
                  className="size-4 shrink-0 text-muted-foreground/60"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
              ) : null}

              {step.enabled && !isCurrent ? (
                <Link
                  href={step.href}
                  className="group inline-flex h-9 items-center rounded-lg px-2 transition-colors duration-150 ease-unslop outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40"
                >
                  {inner}
                </Link>
              ) : (
                <span
                  aria-current={isCurrent ? "step" : undefined}
                  aria-disabled={!step.enabled ? "true" : undefined}
                  className={cn(
                    "inline-flex h-9 items-center rounded-lg px-2",
                    isCurrent && "bg-muted/60",
                    !step.enabled && "cursor-default select-none",
                  )}
                >
                  {inner}
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
