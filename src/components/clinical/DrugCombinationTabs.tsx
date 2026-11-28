"use client";

import * as React from "react";
import { FlaskConical } from "lucide-react";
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
          className="h-auto w-max min-w-full justify-start gap-1 rounded-none bg-transparent p-0"
        >
          {ingredients.map((item) => {
            const strength =
              item.strengthLabel?.trim() ||
              formatStrength(item.strengthValue, item.strengthUnit);

            return (
              <TabsTrigger
                key={item.id}
                value={item.id}
                className="min-h-11 flex-none gap-2 rounded-none px-3.5 py-2.5 text-sm font-medium text-muted-foreground after:bottom-0 after:h-0.5 data-active:text-brand-primary"
              >
                <FlaskConical
                  className="size-4 shrink-0"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <span>{item.innName}</span>
                {strength ? (
                  <span className="rounded-md border border-border bg-muted px-1.5 py-0.5 font-mono text-xs font-medium tabular-nums text-foreground">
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
