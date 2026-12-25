import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"
import { Slot } from "radix-ui"

const badgeVariants = cva(
  "group/badge inline-flex h-6 w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-md border border-transparent px-2 text-xs font-medium whitespace-nowrap transition-colors duration-150 ease-unslop focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 [&>svg]:pointer-events-none [&>svg]:size-3.5!",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground [a]:hover:bg-primary/90",
        secondary:
          "bg-secondary text-secondary-foreground [a]:hover:bg-secondary/80",
        destructive:
          "border-clinical-danger-border bg-clinical-danger-bg text-clinical-danger-foreground",
        outline:
          "border-border bg-transparent text-text-secondary [a]:hover:bg-muted [a]:hover:text-foreground",
        ghost:
          "text-text-secondary hover:bg-muted hover:text-foreground",
        link: "text-brand-primary underline-offset-4 hover:underline",
        danger:
          "border-clinical-danger-border bg-clinical-danger-bg text-clinical-danger-foreground",
        warning:
          "border-clinical-warning-border bg-clinical-warning-bg text-clinical-warning-foreground",
        safe: "border-clinical-safe-border bg-clinical-safe-bg text-clinical-safe-foreground",
        info: "border-clinical-info-border bg-clinical-info-bg text-clinical-info-foreground",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

function Badge({
  className,
  variant = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"span"> &
  VariantProps<typeof badgeVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "span"

  return (
    <Comp
      data-slot="badge"
      data-variant={variant}
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  )
}

export { Badge, badgeVariants }
