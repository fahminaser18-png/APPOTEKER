"use client";

import * as React from "react";
import {
  Check,
  FlaskConical,
  Loader2,
  Pill,
  Plus,
  Search,
  X,
} from "lucide-react";
import {
  buildBrandBuilderItem,
  buildGenericBuilderItem,
  buildManualBuilderItem,
  type InteractionBuilderItem,
} from "@/components/clinical/interaction-helpers";
import { Input } from "@/components/ui/input";
import { isSpecificRouteGroup } from "@/lib/clinical/route-taxonomy";
import type {
  BrandSearchItem,
  DrugSearchResult,
  GenericSearchItem,
} from "@/lib/services/drug-search";
import { cn } from "@/lib/utils";

export interface InteractionDrugPickerProps {
  disabled?: boolean;
  disabledPlaceholder?: string;
  existingKeys: ReadonlySet<string>;
  onSelectItem: (item: InteractionBuilderItem) => void;
  onUnauthorized?: () => void;
}

interface PickerOption {
  id: string;
  group: "brand" | "generic" | "manual";
  builderItem: InteractionBuilderItem;
  alreadyAdded: boolean;
  subtitle: string | null;
  compositionLine: string | null;
}

export function InteractionDrugPicker({
  disabled = false,
  disabledPlaceholder,
  existingKeys,
  onSelectItem,
  onUnauthorized,
}: InteractionDrugPickerProps) {
  const inputId = React.useId();
  const listboxId = React.useId();
  const containerRef = React.useRef<HTMLDivElement>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);

  const [query, setQuery] = React.useState("");
  const [isOpen, setIsOpen] = React.useState(false);
  const [isSearching, setIsSearching] = React.useState(false);
  const [searchError, setSearchError] = React.useState<string | null>(null);
  const [brandResults, setBrandResults] = React.useState<BrandSearchItem[]>([]);
  const [genericResults, setGenericResults] = React.useState<
    GenericSearchItem[]
  >([]);
  const [activeIndex, setActiveIndex] = React.useState(-1);

  const cleanedQuery = query.trim();

  React.useEffect(() => {
    if (cleanedQuery.length < 2) {
      return;
    }

    let active = true;
    const controller = new AbortController();

    const timer = setTimeout(async () => {
      setIsSearching(true);
      setSearchError(null);

      try {
        const encoded = encodeURIComponent(cleanedQuery);
        const [brandRes, genericRes] = await Promise.all([
          fetch(`/api/drugs/search?mode=brand&q=${encoded}&limit=6`, {
            signal: controller.signal,
            cache: "no-store",
          }),
          fetch(`/api/drugs/search?mode=generic&q=${encoded}&limit=6&expandRoutes=false`, {
            signal: controller.signal,
            cache: "no-store",
          }),
        ]);

        if (!active) return;

        if (brandRes.status === 401 || genericRes.status === 401) {
          onUnauthorized?.();
          return;
        }

        let nextBrands: BrandSearchItem[] = [];
        let nextGenerics: GenericSearchItem[] = [];

        if (brandRes.ok) {
          const payload = (await brandRes.json()) as DrugSearchResult;
          if (payload.mode === "brand") {
            nextBrands = payload.items;
          }
        }

        if (genericRes.ok) {
          const payload = (await genericRes.json()) as DrugSearchResult;
          if (payload.mode === "generic") {
            nextGenerics = payload.items;
          }
        }

        if (!brandRes.ok && !genericRes.ok) {
          setSearchError(
            "Pencarian katalog sementara terkendala. Anda tetap dapat menambahkan nama zat aktif secara manual.",
          );
        }

        setBrandResults(nextBrands);
        setGenericResults(nextGenerics);
        setActiveIndex(0);
      } catch (error: unknown) {
        if (
          !active ||
          (error instanceof DOMException && error.name === "AbortError")
        ) {
          return;
        }
        setSearchError(
          "Koneksi pencarian katalog terganggu. Anda tetap dapat menambahkan nama obat secara manual.",
        );
      } finally {
        if (active) {
          setIsSearching(false);
        }
      }
    }, 220);

    return () => {
      active = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [cleanedQuery, onUnauthorized]);

  React.useEffect(() => {
    function handleOutsidePointer(event: PointerEvent) {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setIsOpen(false);
      }
    }

    document.addEventListener("pointerdown", handleOutsidePointer);
    return () => {
      document.removeEventListener("pointerdown", handleOutsidePointer);
    };
  }, []);

  const options = React.useMemo<PickerOption[]>(() => {
    const list: PickerOption[] = [];

    for (const item of brandResults) {
      const builderItem = buildBrandBuilderItem(item);
      const subtitleParts = [item.dosage_form, item.manufacturer].filter(
        Boolean,
      );
      const compositionLine =
        builderItem.kind === "brand" && builderItem.ingredients.length > 0
          ? builderItem.ingredients
              .map((ing) =>
                ing.strengthText
                  ? `${ing.innName} ${ing.strengthText}`
                  : ing.innName,
              )
              .join(" + ")
          : null;

      list.push({
        id: builderItem.key,
        group: "brand",
        builderItem,
        alreadyAdded: existingKeys.has(builderItem.key),
        subtitle: subtitleParts.length > 0 ? subtitleParts.join(" · ") : null,
        compositionLine,
      });
    }

    for (const item of genericResults) {
      const builderItem = buildGenericBuilderItem(item);
      const subtitleParts: string[] = [];
      if (isSpecificRouteGroup(item.route_group) && item.route_label_id) {
        subtitleParts.push(`Rute: ${item.route_label_id}`);
      }
      if (
        item.usan_name &&
        item.usan_name.toLowerCase() !== item.inn_name.toLowerCase()
      ) {
        subtitleParts.push(`USAN: ${item.usan_name}`);
      }
      if (item.drug_class) {
        subtitleParts.push(item.drug_class);
      }
      if (item.matched_via === "synonym") {
        subtitleParts.push(`Sinonim: ${item.matched_term}`);
      }

      list.push({
        id: builderItem.key,
        group: "generic",
        builderItem,
        alreadyAdded: existingKeys.has(builderItem.key),
        subtitle: subtitleParts.length > 0 ? subtitleParts.join(" · ") : null,
        compositionLine: null,
      });
    }

    const manualItem = buildManualBuilderItem(cleanedQuery);
    if (manualItem) {
      list.push({
        id: manualItem.key,
        group: "manual",
        builderItem: manualItem,
        alreadyAdded: existingKeys.has(manualItem.key),
        subtitle: "Tambahkan langsung sebagai teks zat aktif atau kombinasi",
        compositionLine: null,
      });
    }

    return list;
  }, [brandResults, cleanedQuery, existingKeys, genericResults]);

  const brandOptions = options.filter((opt) => opt.group === "brand");
  const genericOptions = options.filter((opt) => opt.group === "generic");
  const manualOption = options.find((opt) => opt.group === "manual") ?? null;

  function commitOption(option: PickerOption) {
    if (disabled) return;
    onSelectItem(option.builderItem);
    setQuery("");
    setBrandResults([]);
    setGenericResults([]);
    setIsOpen(false);
    setActiveIndex(-1);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (disabled) return;

    if (event.key === "Escape") {
      setIsOpen(false);
      return;
    }

    if (event.key === "ArrowDown") {
      if (!isOpen && cleanedQuery.length >= 2) {
        setIsOpen(true);
      }
      if (options.length > 0) {
        event.preventDefault();
        setActiveIndex((prev) => (prev + 1) % options.length);
      }
      return;
    }

    if (event.key === "ArrowUp") {
      if (options.length > 0) {
        event.preventDefault();
        setActiveIndex((prev) => (prev <= 0 ? options.length - 1 : prev - 1));
      }
      return;
    }

    if (event.key === "Enter") {
      if (cleanedQuery.length < 2) return;
      event.preventDefault();

      if (isOpen && activeIndex >= 0 && activeIndex < options.length) {
        commitOption(options[activeIndex]);
        return;
      }

      if (manualOption) {
        commitOption(manualOption);
      }
    }
  }

  const showDropdown = !disabled && isOpen && cleanedQuery.length >= 2;
  const activeOptionId =
    showDropdown && activeIndex >= 0 && activeIndex < options.length
      ? `${listboxId}-opt-${activeIndex}`
      : undefined;

  return (
    <div ref={containerRef} className="flex flex-col gap-1.5">
      <label
        htmlFor={inputId}
        className="text-xs font-semibold uppercase tracking-wider text-muted-foreground"
      >
        Cari &amp; Tambah Obat
      </label>

      <div className="relative">
        <div className="relative flex items-center">
          <Search
            className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground"
            strokeWidth={1.75}
            aria-hidden="true"
          />

          <Input
            ref={inputRef}
            id={inputId}
            type="text"
            role="combobox"
            aria-expanded={showDropdown}
            aria-controls={showDropdown ? listboxId : undefined}
            aria-activedescendant={activeOptionId}
            aria-autocomplete="list"
            autoComplete="off"
            spellCheck={false}
            disabled={disabled}
            value={query}
            onFocus={() => {
              if (cleanedQuery.length >= 2) {
                setIsOpen(true);
              }
            }}
            onChange={(event) => {
              const nextVal = event.target.value;
              setQuery(nextVal);
              if (nextVal.trim().length >= 2) {
                setIsOpen(true);
              } else {
                setIsOpen(false);
                setBrandResults([]);
                setGenericResults([]);
                setIsSearching(false);
                setSearchError(null);
                setActiveIndex(-1);
              }
            }}
            onKeyDown={handleKeyDown}
            placeholder={
              disabled
                ? (disabledPlaceholder ?? "Input obat sementara dinonaktifkan")
                : "Ketik merek lokal, zat aktif generik, atau nama manual..."
            }
            className="h-11 bg-background pr-10 pl-10 text-sm"
          />

          {query.length > 0 && !disabled ? (
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setBrandResults([]);
                setGenericResults([]);
                setIsSearching(false);
                setSearchError(null);
                setActiveIndex(-1);
                setIsOpen(false);
                inputRef.current?.focus();
              }}
              aria-label="Hapus kata kunci obat"
              className="absolute top-1/2 right-1.5 flex size-9 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <X className="size-4" strokeWidth={1.75} aria-hidden="true" />
            </button>
          ) : null}
        </div>

        {showDropdown ? (
          <div
            id={listboxId}
            role="listbox"
            aria-label="Saran obat untuk skrining interaksi"
            className="absolute top-[calc(100%+0.375rem)] right-0 left-0 z-30 max-h-[22rem] overflow-y-auto rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-xs"
          >
          {isSearching ? (
            <div
              role="status"
              aria-live="polite"
              className="flex items-center gap-2 px-3 py-2.5 text-xs text-muted-foreground"
            >
              <Loader2
                className="size-3.5 shrink-0 animate-spin text-brand-primary motion-reduce:animate-none"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span>Mencari di katalog merek lokal dan generik...</span>
            </div>
          ) : null}

          {searchError ? (
            <p className="px-3 py-2 text-xs text-clinical-warning-foreground">
              {searchError}
            </p>
          ) : null}

          {/* Grup 1: Merek Lokal */}
          {brandOptions.length > 0 ? (
            <div className="flex flex-col gap-0.5 pb-1">
              <p className="px-2.5 pt-1.5 pb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Merek Lokal
              </p>
              {brandOptions.map((option) => {
                const flatIndex = options.indexOf(option);
                const isActive = flatIndex === activeIndex;
                return (
                  <button
                    key={option.id}
                    id={`${listboxId}-opt-${flatIndex}`}
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    onMouseEnter={() => setActiveIndex(flatIndex)}
                    onClick={() => commitOption(option)}
                    className={cn(
                      "flex min-h-11 w-full flex-col gap-0.5 rounded-lg px-2.5 py-2 text-left transition-colors outline-none",
                      isActive
                        ? "bg-muted text-foreground"
                        : "hover:bg-muted/70",
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <Pill
                          className="size-3.5 shrink-0 text-brand-primary"
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />
                        <span className="truncate text-sm font-medium text-foreground">
                          {option.builderItem.label}
                        </span>
                      </span>

                      <span className="flex shrink-0 items-center gap-1.5">
                        {option.alreadyAdded ? (
                          <span className="inline-flex items-center gap-0.5 text-[11px] font-medium text-clinical-safe-foreground">
                            <Check
                              className="size-3"
                              strokeWidth={1.75}
                              aria-hidden="true"
                            />
                            <span>Dipilih</span>
                          </span>
                        ) : null}
                        <span className="rounded-md border border-clinical-info-border bg-clinical-info-bg px-1.5 py-0.5 text-[10px] font-medium text-clinical-info-foreground">
                          Merek
                        </span>
                      </span>
                    </div>

                    {option.compositionLine ? (
                      <p className="pl-5 text-xs text-foreground/90">
                        <span className="text-muted-foreground">Zat aktif: </span>
                        <span className="font-mono text-[11px] tabular-nums">
                          {option.compositionLine}
                        </span>
                      </p>
                    ) : null}

                    {option.subtitle ? (
                      <p className="truncate pl-5 text-[11px] text-muted-foreground">
                        {option.subtitle}
                      </p>
                    ) : null}
                  </button>
                );
              })}
            </div>
          ) : null}

          {/* Grup 2: Zat Aktif Generik */}
          {genericOptions.length > 0 ? (
            <div
              className={cn(
                "flex flex-col gap-0.5 pb-1",
                brandOptions.length > 0 && "border-t border-border pt-1",
              )}
            >
              <p className="px-2.5 pt-1.5 pb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Zat Aktif Generik
              </p>
              {genericOptions.map((option) => {
                const flatIndex = options.indexOf(option);
                const isActive = flatIndex === activeIndex;
                return (
                  <button
                    key={option.id}
                    id={`${listboxId}-opt-${flatIndex}`}
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    onMouseEnter={() => setActiveIndex(flatIndex)}
                    onClick={() => commitOption(option)}
                    className={cn(
                      "flex min-h-11 w-full flex-col gap-0.5 rounded-lg px-2.5 py-2 text-left transition-colors outline-none",
                      isActive
                        ? "bg-muted text-foreground"
                        : "hover:bg-muted/70",
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <FlaskConical
                          className="size-3.5 shrink-0 text-brand-primary"
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />
                        <span className="truncate text-sm font-medium text-foreground">
                          {option.builderItem.label}
                        </span>
                      </span>

                      <span className="flex shrink-0 items-center gap-1.5">
                        {option.alreadyAdded ? (
                          <span className="inline-flex items-center gap-0.5 text-[11px] font-medium text-clinical-safe-foreground">
                            <Check
                              className="size-3"
                              strokeWidth={1.75}
                              aria-hidden="true"
                            />
                            <span>Dipilih</span>
                          </span>
                        ) : null}
                        <span className="rounded-md border border-brand-primary/30 bg-brand-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-brand-primary">
                          Generik
                        </span>
                      </span>
                    </div>

                    {option.subtitle ? (
                      <p className="truncate pl-5 text-[11px] text-muted-foreground">
                        {option.subtitle}
                      </p>
                    ) : null}
                  </button>
                );
              })}
            </div>
          ) : null}

          {/* Opsi Tambah Manual selalu tersedia di bagian bawah */}
          {manualOption ? (
            <div
              className={cn(
                "pt-1",
                (brandOptions.length > 0 || genericOptions.length > 0) &&
                  "border-t border-border",
              )}
            >
              {(() => {
                const flatIndex = options.indexOf(manualOption);
                const isActive = flatIndex === activeIndex;
                return (
                  <button
                    id={`${listboxId}-opt-${flatIndex}`}
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    onMouseEnter={() => setActiveIndex(flatIndex)}
                    onClick={() => commitOption(manualOption)}
                    className={cn(
                      "flex min-h-11 w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition-colors outline-none",
                      isActive
                        ? "bg-muted text-foreground"
                        : "hover:bg-muted/70",
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="flex size-6 shrink-0 items-center justify-center rounded-md border border-border bg-card text-brand-primary">
                        <Plus
                          className="size-3.5"
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium text-foreground">
                          Tambah &ldquo;{manualOption.builderItem.label}&rdquo;
                        </span>
                        <span className="block truncate text-[11px] text-muted-foreground">
                          Sebagai teks zat aktif manual
                        </span>
                      </span>
                    </span>

                    <span className="shrink-0 rounded-md border border-border bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                      Manual
                    </span>
                  </button>
                );
              })()}
            </div>
          ) : null}
        </div>
      ) : null}
      </div>

      <p className="text-xs leading-relaxed text-muted-foreground">
        Pilih dari katalog merek lokal, zat aktif generik, atau tekan{" "}
        <kbd className="rounded border border-border bg-muted px-1 py-0.5 font-mono text-[11px] text-foreground">
          Enter
        </kbd>{" "}
        untuk menambahkan teks manual.
      </p>
    </div>
  );
}
