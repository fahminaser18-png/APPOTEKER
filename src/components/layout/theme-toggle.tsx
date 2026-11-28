"use client";

import { Moon, Sun } from "lucide-react";
import { useTheme } from "next-themes";
import { Button } from "@/components/ui/button";

export function ThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme();

  function handleToggle() {
    setTheme(resolvedTheme === "dark" ? "light" : "dark");
  }

  return (
    <Button
      type="button"
      variant="outline"
      size="icon"
      onClick={handleToggle}
      aria-label="Ganti tema terang atau gelap"
      title="Ganti tema terang atau gelap"
    >
      <Moon
        className="size-4 dark:hidden"
        strokeWidth={1.75}
        aria-hidden="true"
      />
      <Sun
        className="hidden size-4 dark:block"
        strokeWidth={1.75}
        aria-hidden="true"
      />
    </Button>
  );
}
