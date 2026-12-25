"use client";

import { Moon, Sun } from "lucide-react";
import { useTheme } from "next-themes";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface ThemeToggleProps {
  showLabel?: boolean;
  className?: string;
}

export function ThemeToggle({
  showLabel = false,
  className,
}: ThemeToggleProps) {
  const { resolvedTheme, setTheme } = useTheme();

  function handleToggle() {
    setTheme(resolvedTheme === "dark" ? "light" : "dark");
  }

  if (showLabel) {
    return (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={handleToggle}
        aria-label="Ganti tema terang atau gelap"
        className={cn(
          "h-8 w-full justify-start gap-2 px-2 text-xs font-normal text-text-secondary hover:text-foreground",
          className,
        )}
      >
        <Moon
          className="size-4 shrink-0 text-muted-foreground dark:hidden"
          strokeWidth={1.5}
          aria-hidden="true"
        />
        <Sun
          className="hidden size-4 shrink-0 text-muted-foreground dark:block"
          strokeWidth={1.5}
          aria-hidden="true"
        />
        <span className="truncate dark:hidden">Mode gelap</span>
        <span className="hidden truncate dark:inline">Mode terang</span>
      </Button>
    );
  }

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      onClick={handleToggle}
      aria-label="Ganti tema terang atau gelap"
      title="Ganti tema terang atau gelap"
      className={cn("size-8 shrink-0 text-muted-foreground hover:text-foreground", className)}
    >
      <Moon className="size-4 dark:hidden" strokeWidth={1.5} aria-hidden="true" />
      <Sun className="hidden size-4 dark:block" strokeWidth={1.5} aria-hidden="true" />
    </Button>
  );
}
