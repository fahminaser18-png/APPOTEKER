"use client";

import * as React from "react";
import { formatStrength } from "@/components/clinical/clinical-helpers";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

export interface DrugCombinationIngredient {
  id: string;
  slug: string;
  innName: string;
  usanName?: string | null;
  strengthValue?: number | null;
  strengthUnit?: string | null;
  strengthLabel?: string | null;
  content?: React.ReactNode;
}

export interface DrugCombinationTabsProps {
  ingredients: DrugCombinationIngredient[];
  value?: string;
  defaultValue?: string;
  onValueChange?: (ingredientId: string) => void;
  renderContent?: (ingredient: DrugCombinationIngredient) => React.ReactNode;
  hideTabBarWhenSingle?: boolean;
  className?: string;
}

export function DrugCombinationTabs({
  ingredients,
  value,
  defaultValue,
  onValueChange,
  renderContent,
  hideTabBarWhenSingle = false,
  className,
}: DrugCombinationTabsProps) {
  if (ingredients.length === 0) {
    return null;
  }

  const firstId = ingredients[0].id;
  const resolvedDefault = defaultValue ?? firstId;

  if (ingredients.length === 1 && hideTabBarWhenSingle) {
    const single = ingredients[0];
    return (
      <div className={cn("w-full", className)}>
        {renderContent ? renderContent(single) : single.content ?? null}
      </div>
    );
  }

  const isEvenFullWidth = ingredients.length <= 4;
  const evenColsClass =
    ingredients.length === 2
      ? "grid-cols-2"
      : ingredients.length === 3
        ? "grid-cols-3"
        : ingredients.length === 4
          ? "grid-cols-2 sm:grid-cols-4"
          : "grid-cols-1";

  return (
    <Tabs
      value={value}
      defaultValue={value === undefined ? resolvedDefault : undefined}
      onValueChange={onValueChange}
      className={cn("w-full gap-4", className)}
    >
      <div className="w-full overflow-x-auto border-b border-border no-scrollbar">
        <TabsList
          variant="line"
          aria-label="Daftar zat aktif penyusun obat kombinasi"
          className={cn(
            "h-auto group-data-horizontal/tabs:h-auto rounded-none bg-transparent p-0",
            isEvenFullWidth
              ? `grid w-full ${evenColsClass}`
              : "flex w-max min-w-full justify-start gap-2",
          )}
        >
          {ingredients.map((item) => {
            const strength =
              item.strengthLabel?.trim() ||
              formatStrength(item.strengthValue, item.strengthUnit);

            return (
              <TabsTrigger
                key={item.id}
                value={item.id}
                className={cn(
                  "min-h-11 gap-2 rounded-none px-4 py-2 text-sm font-medium text-text-secondary after:bottom-0 after:h-0.5 data-active:text-foreground",
                  isEvenFullWidth
                    ? "w-full min-w-0 overflow-hidden justify-center"
                    : "flex-none",
                )}
              >
                <span className="truncate">{item.innName}</span>
                {strength ? (
                  <span className="shrink-0 font-mono text-xs font-normal tabular-nums text-muted-foreground">
                    {strength}
                  </span>
                ) : null}
              </TabsTrigger>
            );
          })}
        </TabsList>
      </div>

      {ingredients.map((item) => {
        const panel = renderContent ? renderContent(item) : item.content;
        if (panel === undefined || panel === null) return null;

        return (
          <TabsContent key={item.id} value={item.id} className="mt-0">
            {panel}
          </TabsContent>
        );
      })}
    </Tabs>
  );
}
