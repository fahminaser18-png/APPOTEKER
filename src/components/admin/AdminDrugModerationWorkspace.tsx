"use client";

import * as React from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Globe,
  Inbox,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  X,
  XCircle,
} from "lucide-react";
import {
  extractIngredientSearchHints,
  formatModerationTimestamp,
  parseOptionalStrengthValue,
} from "@/components/admin/moderation-helpers";
import { extractPregnancyCategory } from "@/components/clinical/clinical-helpers";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { buildAiRequestHeaders } from "@/lib/client/byok-storage";
import type { DrugBrandRequestRecord } from "@/lib/services/brand-requests";
import type { GenericDiscoveryResult } from "@/lib/services/drug-lazy-cache";
import type { GenericSearchItem } from "@/lib/services/drug-search";
import { cn } from "@/lib/utils";

export type ModerationFilterStatus = "pending" | "approved" | "rejected" | "all";

export interface QueueStatusCounts {
  pending: number;
  approved: number;
  rejected: number;
}

interface LinkedIngredientDraft {
  ingredient_id: string;
  inn_name: string;
  usan_name: string | null;
  slug: string;
  strength_value_text: string;
  strength_unit: string;
}

interface ActionBannerState {
  tone: "safe" | "warning" | "danger";
  title: string;
  detail: string;
  publishedSlug?: string;
}

export interface AdminDrugModerationWorkspaceProps {
  initialItems: DrugBrandRequestRecord[];
  initialCounts: QueueStatusCounts;
  adminEmail?: string | null;
}

function StatusTag({ status }: { status: DrugBrandRequestRecord["status"] }) {
  if (status === "approved") {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-clinical-safe-foreground">
        <span
          aria-hidden="true"
          className="size-1.5 shrink-0 rounded-full bg-clinical-safe"
        />
        <span>Disetujui</span>
      </span>
    );
  }
  if (status === "rejected") {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-clinical-danger-foreground">
        <span
          aria-hidden="true"
          className="size-1.5 shrink-0 rounded-full bg-clinical-danger"
        />
        <span>Ditolak</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-clinical-warning-foreground">
      <span
        aria-hidden="true"
        className="size-1.5 shrink-0 rounded-full bg-clinical-warning"
      />
      <span>Menunggu</span>
    </span>
  );
}

export function AdminDrugModerationWorkspace({
  initialItems,
  initialCounts,
  adminEmail,
}: AdminDrugModerationWorkspaceProps) {
  const formId = React.useId();
  const autocompleteBoxRef = React.useRef<HTMLDivElement>(null);

  const initialFirst = initialItems[0] ?? null;

  const [statusFilter, setStatusFilter] =
    React.useState<ModerationFilterStatus>("pending");
  const [items, setItems] =
    React.useState<DrugBrandRequestRecord[]>(initialItems);
  const [counts, setCounts] = React.useState<QueueStatusCounts>(initialCounts);
  const [selectedId, setSelectedId] = React.useState<string | null>(
    initialFirst?.id ?? null,
  );
  const [isLoadingQueue, setIsLoadingQueue] = React.useState(false);
  const [queueError, setQueueError] = React.useState<string | null>(null);

  const [brandName, setBrandName] = React.useState(
    initialFirst?.brand_name ?? "",
  );
  const [manufacturer, setManufacturer] = React.useState(
    initialFirst?.manufacturer ?? "",
  );
  const [dosageForm, setDosageForm] = React.useState(
    initialFirst?.dosage_form ?? "",
  );
  const [packaging, setPackaging] = React.useState("");
  const [nieBpom, setNieBpom] = React.useState("");
  const [adminNotes, setAdminNotes] = React.useState(
    initialFirst?.admin_notes ?? "",
  );
  const [linkedIngredients, setLinkedIngredients] = React.useState<
    LinkedIngredientDraft[]
  >([]);

  const [ingredientQuery, setIngredientQuery] = React.useState("");
  const [ingredientResults, setIngredientResults] = React.useState<
    GenericSearchItem[]
  >([]);
  const [isSearchingIngredients, setIsSearchingIngredients] =
    React.useState(false);
  const [isDiscoveringIngredient, setIsDiscoveringIngredient] =
    React.useState(false);
  const [ingredientSearchError, setIngredientSearchError] = React.useState<
    string | null
  >(null);
  const [isDropdownOpen, setIsDropdownOpen] = React.useState(false);
  const [highlightedIndex, setHighlightedIndex] = React.useState(0);

  const [submittingAction, setSubmittingAction] = React.useState<
    "approve" | "reject" | null
  >(null);
  const [formError, setFormError] = React.useState<string | null>(null);
  const [actionBanner, setActionBanner] =
    React.useState<ActionBannerState | null>(null);

  const selectedRequest = React.useMemo(
    () => items.find((item) => item.id === selectedId) ?? null,
    [items, selectedId],
  );

  function applySelectedRequestForm(request: DrugBrandRequestRecord | null) {
    if (!request) {
      setBrandName("");
      setManufacturer("");
      setDosageForm("");
      setPackaging("");
      setNieBpom("");
      setAdminNotes("");
      setLinkedIngredients([]);
      setIngredientQuery("");
      setIngredientResults([]);
      setIngredientSearchError(null);
      setIsSearchingIngredients(false);
      setIsDropdownOpen(false);
      setFormError(null);
      return;
    }

    setBrandName(request.brand_name);
    setManufacturer(request.manufacturer ?? "");
    setDosageForm(request.dosage_form ?? "");
    setPackaging("");
    setNieBpom("");
    setAdminNotes(request.admin_notes ?? "");
    setLinkedIngredients([]);
    setIngredientQuery("");
    setIngredientResults([]);
    setIngredientSearchError(null);
    setIsSearchingIngredients(false);
    setIsDropdownOpen(false);
    setFormError(null);
  }

  function handleIngredientQueryChange(nextValue: string) {
    setIngredientQuery(nextValue);
    if (nextValue.trim().length < 2) {
      setIngredientResults([]);
      setIngredientSearchError(null);
      setIsSearchingIngredients(false);
      setIsDropdownOpen(false);
    } else {
      setIsDropdownOpen(true);
    }
  }

  React.useEffect(() => {
    function handleOutsideClick(event: MouseEvent) {
      if (
        autocompleteBoxRef.current &&
        !autocompleteBoxRef.current.contains(event.target as Node)
      ) {
        setIsDropdownOpen(false);
      }
    }
    document.addEventListener("mousedown", handleOutsideClick);
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, []);

  React.useEffect(() => {
    const trimmed = ingredientQuery.trim();
    if (trimmed.length < 2) {
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setIsSearchingIngredients(true);
      setIngredientSearchError(null);

      try {
        const res = await fetch(
          `/api/drugs/search?mode=generic&q=${encodeURIComponent(trimmed)}&limit=10&expandRoutes=false`,
          { signal: controller.signal },
        );

        if (!res.ok) {
          setIngredientSearchError(
            "Gagal mencari daftar zat aktif padanan. Coba kembali.",
          );
          setIngredientResults([]);
          return;
        }

        const data = (await res.json()) as { items?: GenericSearchItem[] };
        setIngredientResults(Array.isArray(data.items) ? data.items : []);
        setHighlightedIndex(0);
        setIsDropdownOpen(true);
      } catch (error: unknown) {
        if (error instanceof DOMException && error.name === "AbortError") {
          return;
        }
        setIngredientSearchError(
          "Koneksi terputus saat mencari zat aktif padanan.",
        );
      } finally {
        setIsSearchingIngredients(false);
      }
    }, 220);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [ingredientQuery]);

  async function fetchQueue(targetStatus: ModerationFilterStatus) {
    setIsLoadingQueue(true);
    setQueueError(null);

    try {
      const response = await fetch(
        `/api/drugs/brand-requests?status=${encodeURIComponent(targetStatus)}&limit=50`,
        { cache: "no-store" },
      );

      const data = (await response.json().catch(() => ({}))) as {
        items?: DrugBrandRequestRecord[];
        total?: number;
        error?: string;
      };

      if (!response.ok) {
        setQueueError(
          data.error ?? "Gagal memuat daftar antrean usulan merek obat.",
        );
        return;
      }

      const nextItems = Array.isArray(data.items) ? data.items : [];
      setItems(nextItems);

      const keptSelection =
        selectedId !== null
          ? nextItems.find((item) => item.id === selectedId) ?? null
          : null;
      const nextSelected = keptSelection ?? nextItems[0] ?? null;

      setSelectedId(nextSelected?.id ?? null);
      applySelectedRequestForm(nextSelected);

      if (targetStatus === "pending" && typeof data.total === "number") {
        setCounts((prev) => ({ ...prev, pending: data.total! }));
      } else if (
        targetStatus === "approved" &&
        typeof data.total === "number"
      ) {
        setCounts((prev) => ({ ...prev, approved: data.total! }));
      } else if (
        targetStatus === "rejected" &&
        typeof data.total === "number"
      ) {
        setCounts((prev) => ({ ...prev, rejected: data.total! }));
      }
    } catch {
      setQueueError(
        "Koneksi terputus saat menyegarkan antrean usulan merek obat.",
      );
    } finally {
      setIsLoadingQueue(false);
    }
  }

  function handleFilterChange(next: string) {
    if (
      next !== "pending" &&
      next !== "approved" &&
      next !== "rejected" &&
      next !== "all"
    ) {
      return;
    }
    setStatusFilter(next);
    void fetchQueue(next);
  }

  function attachIngredient(candidate: {
    id: string;
    inn_name: string;
    usan_name: string | null;
    slug: string;
  }) {
    setFormError(null);
    setLinkedIngredients((prev) => {
      if (prev.some((item) => item.ingredient_id === candidate.id)) {
        return prev;
      }
      return [
        ...prev,
        {
          ingredient_id: candidate.id,
          inn_name: candidate.inn_name,
          usan_name: candidate.usan_name,
          slug: candidate.slug,
          strength_value_text: "",
          strength_unit: "",
        },
      ];
    });
    setIngredientQuery("");
    setIngredientResults([]);
    setIsDropdownOpen(false);
  }

  function removeLinkedIngredient(ingredientId: string) {
    setLinkedIngredients((prev) =>
      prev.filter((item) => item.ingredient_id !== ingredientId),
    );
  }

  function updateLinkedIngredientField(
    ingredientId: string,
    field: "strength_value_text" | "strength_unit",
    value: string,
  ) {
    setLinkedIngredients((prev) =>
      prev.map((item) =>
        item.ingredient_id === ingredientId
          ? { ...item, [field]: value }
          : item,
      ),
    );
  }

  async function handleDiscoverAndAttachIngredient() {
    const cleaned = ingredientQuery.trim();
    if (cleaned.length < 2) return;

    setIsDiscoveringIngredient(true);
    setIngredientSearchError(null);

    try {
      const response = await fetch("/api/drugs/discover", {
        method: "POST",
        headers: buildAiRequestHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ mode: "generic", q: cleaned }),
      });

      const payload = (await response.json().catch(() => ({}))) as
        | GenericDiscoveryResult
        | { error?: string };

      if (response.ok && "found" in payload && payload.found) {
        attachIngredient({
          id: payload.ingredient.id,
          inn_name: payload.ingredient.inn_name,
          usan_name: payload.ingredient.usan_name,
          slug: payload.ingredient.slug,
        });
        return;
      }

      setIngredientSearchError(
        "error" in payload && payload.error
          ? payload.error
          : `Zat aktif "${cleaned}" tidak ditemukan pada referensi internasional RxNorm / openFDA.`,
      );
    } catch {
      setIngredientSearchError(
        "Koneksi terputus saat menarik zat aktif dari referensi internasional.",
      );
    } finally {
      setIsDiscoveringIngredient(false);
    }
  }

  async function handleApprove() {
    if (!selectedRequest || selectedRequest.status !== "pending") return;

    setFormError(null);
    setActionBanner(null);

    const cleanBrand = brandName.trim();
    if (cleanBrand.length < 2) {
      setFormError("Nama merek obat minimal 2 karakter");
      return;
    }

    if (linkedIngredients.length === 0) {
      setFormError(
        "Pilih minimal satu zat aktif padanan sebelum menyetujui dan menerbitkan merek",
      );
      return;
    }

    const parsedLinks: Array<{
      ingredient_id: string;
      strength_value: number | null;
      strength_unit: string | null;
    }> = [];

    for (const draft of linkedIngredients) {
      const parsedStrength = parseOptionalStrengthValue(
        draft.strength_value_text,
      );
      if (!parsedStrength.ok) {
        setFormError(`${draft.inn_name}: ${parsedStrength.error}`);
        return;
      }

      parsedLinks.push({
        ingredient_id: draft.ingredient_id,
        strength_value: parsedStrength.value,
        strength_unit: draft.strength_unit.trim() || null,
      });
    }

    setSubmittingAction("approve");

    try {
      const response = await fetch(
        `/api/drugs/brand-requests/${encodeURIComponent(selectedRequest.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "approve",
            brand_name: cleanBrand,
            manufacturer: manufacturer.trim() || null,
            dosage_form: dosageForm.trim() || null,
            packaging: packaging.trim() || null,
            nie_bpom: nieBpom.trim() || null,
            admin_notes: adminNotes.trim() || null,
            ingredient_links: parsedLinks,
          }),
        },
      );

      const data = (await response.json().catch(() => ({}))) as {
        status?: string;
        slug?: string;
        linked_ingredients_count?: number;
        error?: string;
      };

      if (!response.ok) {
        setFormError(
          data.error ?? "Gagal menyetujui usulan merek obat. Coba kembali.",
        );
        return;
      }

      setActionBanner({
        tone: "safe",
        title: `Merek "${cleanBrand}" berhasil diterbitkan`,
        detail: `Status tercatat sebagai Terverifikasi Admin dengan ${data.linked_ingredients_count ?? parsedLinks.length} zat aktif tertaut.`,
        publishedSlug: data.slug,
      });

      setCounts((prev) => ({
        ...prev,
        pending: Math.max(0, prev.pending - 1),
        approved: prev.approved + 1,
      }));

      await fetchQueue(statusFilter);
    } catch {
      setFormError(
        "Koneksi terputus saat menyetujui usulan merek. Periksa jaringan lalu coba kembali.",
      );
    } finally {
      setSubmittingAction(null);
    }
  }

  async function handleReject() {
    if (!selectedRequest || selectedRequest.status !== "pending") return;

    setFormError(null);
    setActionBanner(null);
    setSubmittingAction("reject");

    try {
      const response = await fetch(
        `/api/drugs/brand-requests/${encodeURIComponent(selectedRequest.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "reject",
            admin_notes: adminNotes.trim() || null,
          }),
        },
      );

      const data = (await response.json().catch(() => ({}))) as {
        status?: string;
        error?: string;
      };

      if (!response.ok) {
        setFormError(
          data.error ?? "Gagal menolak usulan merek obat. Coba kembali.",
        );
        return;
      }

      setActionBanner({
        tone: "warning",
        title: `Usulan "${selectedRequest.brand_name}" ditolak`,
        detail: adminNotes.trim()
          ? `Catatan moderasi: ${adminNotes.trim()}`
          : "Usulan telah dipindahkan ke arsip ditolak.",
      });

      setCounts((prev) => ({
        ...prev,
        pending: Math.max(0, prev.pending - 1),
        rejected: prev.rejected + 1,
      }));

      await fetchQueue(statusFilter);
    } catch {
      setFormError(
        "Koneksi terputus saat menolak usulan merek. Periksa jaringan lalu coba kembali.",
      );
    } finally {
      setSubmittingAction(null);
    }
  }

  const ingredientHints = React.useMemo(
    () =>
      selectedRequest
        ? extractIngredientSearchHints(selectedRequest.active_ingredient_text)
        : [],
    [selectedRequest],
  );

  const totalAllCount = counts.pending + counts.approved + counts.rejected;

  return (
    <div className="flex w-full flex-1 flex-col gap-6">
      {/* Page Header & Filter */}
      <header className="flex flex-col gap-4 border-b border-border pb-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div className="flex flex-col gap-2">
            {adminEmail ? (
              <span className="font-mono text-xs text-muted-foreground">
                Admin · {adminEmail}
              </span>
            ) : null}
            <h1
              id="admin-drugs-heading"
              className="text-balance text-[28px] leading-[1.15] font-medium text-foreground md:text-[32px]"
            >
              Usulan merek obat lokal
            </h1>
            <p className="max-w-[68ch] text-sm leading-relaxed text-text-secondary">
              Verifikasi pengajuan merek dagang baru, tautkan zat aktif padanan,
              lalu terbitkan ke katalog publik
            </p>
          </div>

          <Button
            type="button"
            variant="outline"
            disabled={isLoadingQueue}
            onClick={() => void fetchQueue(statusFilter)}
            className="h-9 shrink-0 gap-2 px-4"
          >
            <RefreshCw
              className={cn(
                "size-4",
                isLoadingQueue && "animate-spin motion-reduce:animate-none",
              )}
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <span>Segarkan antrean</span>
          </Button>
        </div>

        <Tabs value={statusFilter} onValueChange={handleFilterChange}>
          <TabsList
            aria-label="Filter status antrean usulan merek"
            className="flex h-auto w-full flex-wrap justify-start gap-1 sm:w-fit"
          >
            <TabsTrigger value="pending" className="h-8 gap-2 px-3 text-xs sm:text-sm">
              <span>Menunggu</span>
              <span className="font-mono text-xs tabular-nums text-muted-foreground">
                {counts.pending}
              </span>
            </TabsTrigger>
            <TabsTrigger value="approved" className="h-8 gap-2 px-3 text-xs sm:text-sm">
              <span>Disetujui</span>
              <span className="font-mono text-xs tabular-nums text-muted-foreground">
                {counts.approved}
              </span>
            </TabsTrigger>
            <TabsTrigger value="rejected" className="h-8 gap-2 px-3 text-xs sm:text-sm">
              <span>Ditolak</span>
              <span className="font-mono text-xs tabular-nums text-muted-foreground">
                {counts.rejected}
              </span>
            </TabsTrigger>
            <TabsTrigger value="all" className="h-8 gap-2 px-3 text-xs sm:text-sm">
              <span>Semua</span>
              <span className="font-mono text-xs tabular-nums text-muted-foreground">
                {totalAllCount}
              </span>
            </TabsTrigger>
          </TabsList>
        </Tabs>
      </header>

      {/* Action Result Banner */}
      {actionBanner ? (
        <div
          role="status"
          aria-live="polite"
          className={cn(
            "flex flex-col gap-3 rounded-xl border p-4 sm:flex-row sm:items-center sm:justify-between",
            actionBanner.tone === "safe" &&
              "border-clinical-safe-border bg-clinical-safe-bg",
            actionBanner.tone === "warning" &&
              "border-clinical-warning-border bg-clinical-warning-bg",
            actionBanner.tone === "danger" &&
              "border-clinical-danger-border bg-clinical-danger-bg",
          )}
        >
          <div className="flex items-start gap-3">
            {actionBanner.tone === "safe" ? (
              <CheckCircle2
                className="mt-0.5 size-4 shrink-0 text-clinical-safe-foreground"
                strokeWidth={1.5}
                aria-hidden="true"
              />
            ) : (
              <AlertTriangle
                className="mt-0.5 size-4 shrink-0 text-clinical-warning-foreground"
                strokeWidth={1.5}
                aria-hidden="true"
              />
            )}
            <div className="flex flex-col gap-1">
              <p className="text-sm font-medium text-foreground">
                {actionBanner.title}
              </p>
              <p className="text-xs leading-relaxed text-text-secondary">
                {actionBanner.detail}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {actionBanner.publishedSlug ? (
              <Link
                href={`/obat/merek/${actionBanner.publishedSlug}`}
                className="inline-flex h-9 items-center gap-2 rounded-lg border border-border-strong bg-card px-3 text-xs font-medium text-foreground transition-colors duration-150 ease-unslop hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none dark:border-border dark:bg-muted"
              >
                <span>Buka halaman merek</span>
                <ArrowRight className="size-4" strokeWidth={1.5} aria-hidden="true" />
              </Link>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={() => setActionBanner(null)}
              aria-label="Tutup pemberitahuan"
              className="size-8"
            >
              <X className="size-4" strokeWidth={1.5} aria-hidden="true" />
            </Button>
          </div>
        </div>
      ) : null}

      {queueError ? (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-xl border border-clinical-danger-border bg-clinical-danger-bg px-4 py-3 text-sm text-clinical-danger-foreground"
        >
          <ShieldAlert
            className="mt-0.5 size-4 shrink-0"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <span>{queueError}</span>
        </div>
      ) : null}

      {/* Split Queue (5 col) + Verification Workspace (7 col) */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left: Queue List */}
        <section
          aria-label="Daftar antrean usulan merek"
          className="flex flex-col gap-3 lg:col-span-5"
        >
          <div className="flex items-baseline justify-between">
            <h2 className="text-sm font-medium text-foreground">
              Antrean usulan
            </h2>
            <span className="font-mono text-xs tabular-nums text-muted-foreground">
              {items.length} entri
            </span>
          </div>

          {isLoadingQueue ? (
            <div className="flex flex-col gap-3" aria-busy="true">
              <div
                role="status"
                className="flex items-center gap-2 rounded-xl border border-border bg-card px-4 py-3 text-xs text-text-secondary"
              >
                <Loader2
                  className="size-4 animate-spin text-brand-primary motion-reduce:animate-none"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
                <span>Memuat antrean usulan merek...</span>
              </div>
              {[0, 1, 2].map((slot) => (
                <div
                  key={slot}
                  aria-hidden="true"
                  className="flex flex-col gap-2 rounded-xl border border-border bg-card p-4"
                >
                  <div className="h-4 w-40 rounded bg-muted" />
                  <div className="h-3.5 w-56 rounded bg-muted" />
                  <div className="h-3 w-28 rounded bg-muted" />
                </div>
              ))}
            </div>
          ) : items.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-border bg-card px-5 py-12 text-center">
              <Inbox
                className="size-5 text-muted-foreground"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <p className="text-sm font-medium text-foreground">
                Antrean kosong
              </p>
              <p className="max-w-[38ch] text-xs leading-relaxed text-text-secondary">
                {statusFilter === "pending"
                  ? "Seluruh usulan merek lokal yang masuk sudah selesai ditinjau"
                  : "Tidak ada riwayat usulan merek pada kategori status ini"}
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card shadow-[0_1px_2px_rgba(0,0,0,0.04)] dark:shadow-none">
              {items.map((item) => {
                const isSelected = item.id === selectedId;
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedId(item.id);
                        applySelectedRequestForm(item);
                        setActionBanner(null);
                      }}
                      aria-pressed={isSelected}
                      className={cn(
                        "relative flex w-full flex-col gap-2 p-4 text-left transition-colors duration-150 ease-unslop outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                        isSelected
                          ? "bg-muted/70 before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:rounded-r-sm before:bg-brand-primary"
                          : "hover:bg-muted/40",
                      )}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="text-sm font-medium text-foreground">
                          {item.brand_name}
                        </span>
                        <StatusTag status={item.status} />
                      </div>

                      <p className="text-xs leading-relaxed text-text-secondary">
                        <span className="text-muted-foreground">Zat aktif </span>
                        {item.active_ingredient_text}
                      </p>

                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                        <span>
                          {[item.manufacturer, item.dosage_form]
                            .filter(Boolean)
                            .join(" · ") || "Detail tambahan kosong"}
                        </span>

                        <span className="font-mono tabular-nums">
                          {formatModerationTimestamp(item.created_at)}
                        </span>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* Right: Verification & Linking Panel */}
        <section
          aria-label="Panel tinjauan usulan merek"
          className="flex flex-col gap-3 lg:col-span-7"
        >
          <h2 className="text-sm font-medium text-foreground">
            Panel verifikasi &amp; penautan zat aktif
          </h2>

          {!selectedRequest ? (
            <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-border bg-card px-5 py-12 text-center">
              <p className="text-sm font-medium text-foreground">
                Pilih satu usulan di sebelah kiri untuk mulai meninjau
              </p>
              <p className="max-w-[46ch] text-xs leading-relaxed text-text-secondary">
                Setelah zat aktif padanan ditautkan, merek baru otomatis
                mewarisi monografi dosis, kehamilan TGA, dan menyusui LactMed
              </p>
            </div>
          ) : selectedRequest.status !== "pending" ? (
            <div className="flex flex-col gap-4 rounded-xl border border-border bg-card p-5 shadow-[0_1px_2px_rgba(0,0,0,0.04)] md:p-6 dark:shadow-none">
              <div className="flex flex-wrap items-start justify-between gap-2 border-b border-border pb-4">
                <div>
                  <h3 className="text-lg font-medium text-foreground">
                    {selectedRequest.brand_name}
                  </h3>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Diajukan{" "}
                    <span className="font-mono tabular-nums text-foreground">
                      {formatModerationTimestamp(selectedRequest.created_at)}
                    </span>
                  </p>
                </div>
                <StatusTag status={selectedRequest.status} />
              </div>

              <dl className="grid grid-cols-1 gap-4 text-sm sm:grid-cols-2">
                <div className="flex flex-col gap-1">
                  <dt className="text-xs text-muted-foreground">
                    Zat aktif dilaporkan
                  </dt>
                  <dd className="font-medium text-foreground">
                    {selectedRequest.active_ingredient_text}
                  </dd>
                </div>
                <div className="flex flex-col gap-1">
                  <dt className="text-xs text-muted-foreground">
                    Industri &amp; sediaan
                  </dt>
                  <dd className="text-foreground">
                    {[selectedRequest.manufacturer, selectedRequest.dosage_form]
                      .filter(Boolean)
                      .join(" · ") || "Tidak dicantumkan"}
                  </dd>
                </div>
              </dl>

              {selectedRequest.admin_notes ? (
                <div className="border-t border-border pt-4 text-xs">
                  <p className="font-medium text-muted-foreground">
                    Catatan moderasi admin
                  </p>
                  <p className="mt-1 leading-relaxed text-foreground">
                    {selectedRequest.admin_notes}
                  </p>
                </div>
              ) : null}
            </div>
          ) : (
            <div className="flex flex-col overflow-hidden rounded-xl border border-border bg-card shadow-[0_1px_2px_rgba(0,0,0,0.04)] dark:shadow-none">
              <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border px-5 py-4 md:px-6">
                <span className="truncate text-base font-medium text-foreground">
                  {selectedRequest.brand_name}
                </span>
                <span className="font-mono text-xs tabular-nums text-muted-foreground">
                  {formatModerationTimestamp(selectedRequest.created_at)}
                </span>
              </div>

              <div className="flex flex-col gap-6 p-5 md:p-6">
                {/* Original Packaging Report */}
                <div className="border-l-2 border-l-brand-primary pl-4">
                  <span className="text-xs text-muted-foreground">
                    Laporan kemasan dari pengguna
                  </span>
                  <p className="mt-1 text-sm font-medium text-foreground">
                    {selectedRequest.active_ingredient_text}
                  </p>
                </div>

                {formError ? (
                  <div
                    role="alert"
                    className="flex items-start gap-3 rounded-lg border border-clinical-danger-border bg-clinical-danger-bg px-4 py-3 text-xs leading-relaxed text-clinical-danger-foreground"
                  >
                    <ShieldAlert
                      className="mt-0.5 size-4 shrink-0"
                      strokeWidth={1.5}
                      aria-hidden="true"
                    />
                    <span>{formError}</span>
                  </div>
                ) : null}

                {/* Part 1: Ingredient Autocomplete */}
                <div className="flex flex-col gap-3">
                  <div className="flex flex-col gap-1">
                    <label
                      htmlFor={`${formId}-ingredient-search`}
                      className="text-sm font-medium text-foreground"
                    >
                      1. Tautkan zat aktif padanan{" "}
                      <span className="text-clinical-danger-foreground">*</span>
                    </label>
                    <p className="text-xs text-text-secondary">
                      Cari zat aktif generik dari katalog. Untuk obat kombinasi,
                      tambahkan lebih dari satu zat aktif.
                    </p>
                  </div>

                  {ingredientHints.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs text-muted-foreground">
                        Cari cepat
                      </span>
                      {ingredientHints.map((hint) => (
                        <button
                          key={hint}
                          type="button"
                          onClick={() => handleIngredientQueryChange(hint)}
                          className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-muted/60 px-2 text-xs font-medium text-foreground transition-colors duration-150 ease-unslop hover:border-border-strong hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
                        >
                          <Search
                            className="size-3.5 shrink-0 text-muted-foreground"
                            strokeWidth={1.5}
                            aria-hidden="true"
                          />
                          <span>{hint}</span>
                        </button>
                      ))}
                    </div>
                  ) : null}

                  <div ref={autocompleteBoxRef} className="relative">
                    <Search
                      className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
                      strokeWidth={1.5}
                      aria-hidden="true"
                    />
                    <Input
                      id={`${formId}-ingredient-search`}
                      type="search"
                      role="combobox"
                      aria-expanded={isDropdownOpen}
                      aria-controls={`${formId}-ingredient-listbox`}
                      aria-autocomplete="list"
                      autoComplete="off"
                      value={ingredientQuery}
                      onFocus={() => {
                        if (ingredientQuery.trim().length >= 2) {
                          setIsDropdownOpen(true);
                        }
                      }}
                      onChange={(e) =>
                        handleIngredientQueryChange(e.target.value)
                      }
                      onKeyDown={(e) => {
                        if (!isDropdownOpen || ingredientResults.length === 0) {
                          return;
                        }
                        if (e.key === "ArrowDown") {
                          e.preventDefault();
                          setHighlightedIndex(
                            (idx) => (idx + 1) % ingredientResults.length,
                          );
                        } else if (e.key === "ArrowUp") {
                          e.preventDefault();
                          setHighlightedIndex(
                            (idx) =>
                              (idx - 1 + ingredientResults.length) %
                              ingredientResults.length,
                          );
                        } else if (e.key === "Enter") {
                          e.preventDefault();
                          const chosen = ingredientResults[highlightedIndex];
                          if (chosen) {
                            attachIngredient({
                              id: chosen.id,
                              inn_name: chosen.inn_name,
                              usan_name: chosen.usan_name,
                              slug: chosen.slug,
                            });
                          }
                        } else if (e.key === "Escape") {
                          setIsDropdownOpen(false);
                        }
                      }}
                      placeholder="Cari zat aktif generik"
                      className="pr-9 pl-9"
                    />

                    {isSearchingIngredients ? (
                      <Loader2
                        className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 animate-spin text-brand-primary motion-reduce:animate-none"
                        strokeWidth={1.5}
                        aria-hidden="true"
                      />
                    ) : null}

                    {isDropdownOpen && ingredientQuery.trim().length >= 2 ? (
                      <div
                        id={`${formId}-ingredient-listbox`}
                        role="listbox"
                        className="absolute z-30 mt-1 max-h-72 w-full overflow-y-auto rounded-xl border border-border bg-popover p-2 shadow-[0_8px_24px_rgba(0,0,0,0.08)] dark:shadow-none"
                      >
                        {ingredientSearchError ? (
                          <p className="px-3 py-2 text-xs text-clinical-danger-foreground">
                            {ingredientSearchError}
                          </p>
                        ) : isSearchingIngredients ? (
                          <p className="px-3 py-2 text-xs text-muted-foreground">
                            Mencari padanan zat aktif...
                          </p>
                        ) : ingredientResults.length > 0 ? (
                          ingredientResults.map((item, idx) => {
                            const alreadyLinked = linkedIngredients.some(
                              (l) => l.ingredient_id === item.id,
                            );
                            const tga = extractPregnancyCategory(
                              item.pregnancy_profile,
                            );

                            return (
                              <button
                                key={item.id}
                                type="button"
                                role="option"
                                aria-selected={idx === highlightedIndex}
                                disabled={alreadyLinked}
                                onClick={() =>
                                  attachIngredient({
                                    id: item.id,
                                    inn_name: item.inn_name,
                                    usan_name: item.usan_name,
                                    slug: item.slug,
                                  })
                                }
                                className={cn(
                                  "flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-xs transition-colors duration-150 ease-unslop",
                                  idx === highlightedIndex && !alreadyLinked
                                    ? "bg-muted text-foreground"
                                    : "hover:bg-muted",
                                  alreadyLinked && "cursor-default opacity-60",
                                )}
                              >
                                <div className="min-w-0 flex-1">
                                  <p className="truncate font-medium text-foreground">
                                    {item.inn_name}
                                    {item.usan_name &&
                                    item.usan_name.toLowerCase() !==
                                      item.inn_name.toLowerCase() ? (
                                      <span className="ml-2 font-normal text-muted-foreground">
                                        ({item.usan_name})
                                      </span>
                                    ) : null}
                                  </p>
                                  <p className="truncate text-xs text-muted-foreground">
                                    {item.drug_class ?? "Zat aktif generik"}
                                    {item.matched_via === "synonym"
                                      ? ` · Sinonim: ${item.matched_term}`
                                      : ""}
                                  </p>
                                </div>

                                <div className="flex shrink-0 items-center gap-2">
                                  {tga ? (
                                    <span className="font-mono text-xs tabular-nums text-muted-foreground">
                                      TGA {tga}
                                    </span>
                                  ) : null}
                                  {alreadyLinked ? (
                                    <Check
                                      className="size-4 text-clinical-safe-foreground"
                                      strokeWidth={1.5}
                                      aria-hidden="true"
                                    />
                                  ) : (
                                    <Plus
                                      className="size-4 text-muted-foreground"
                                      strokeWidth={1.5}
                                      aria-hidden="true"
                                    />
                                  )}
                                </div>
                              </button>
                            );
                          })
                        ) : (
                          <div className="flex flex-col gap-3 p-2">
                            <p className="text-xs text-text-secondary">
                              Zat aktif &ldquo;{ingredientQuery.trim()}&rdquo;
                              belum ada di katalog lokal
                            </p>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={isDiscoveringIngredient}
                              onClick={() =>
                                void handleDiscoverAndAttachIngredient()
                              }
                              className="h-9 w-full justify-center gap-2 text-xs"
                            >
                              {isDiscoveringIngredient ? (
                                <>
                                  <Loader2
                                    className="size-4 animate-spin motion-reduce:animate-none"
                                    strokeWidth={1.5}
                                    aria-hidden="true"
                                  />
                                  <span>
                                    Memeriksa referensi openFDA &amp; LactMed...
                                  </span>
                                </>
                              ) : (
                                <>
                                  <Globe
                                    className="size-4 text-muted-foreground"
                                    strokeWidth={1.5}
                                    aria-hidden="true"
                                  />
                                  <span>
                                    Tarik dari referensi internasional &amp;
                                    tautkan
                                  </span>
                                </>
                              )}
                            </Button>
                          </div>
                        )}
                      </div>
                    ) : null}
                  </div>

                  {linkedIngredients.length > 0 ? (
                    <div className="flex flex-col gap-2">
                      {linkedIngredients.map((draft) => (
                        <div
                          key={draft.ingredient_id}
                          className="flex flex-col gap-3 rounded-lg border border-border bg-muted/40 p-3 sm:flex-row sm:items-center"
                        >
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium text-foreground">
                              {draft.inn_name}
                            </p>
                            {draft.usan_name &&
                            draft.usan_name.toLowerCase() !==
                              draft.inn_name.toLowerCase() ? (
                              <p className="truncate text-xs text-muted-foreground">
                                USAN: {draft.usan_name}
                              </p>
                            ) : null}
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            <Input
                              type="text"
                              inputMode="decimal"
                              value={draft.strength_value_text}
                              onChange={(e) =>
                                updateLinkedIngredientField(
                                  draft.ingredient_id,
                                  "strength_value_text",
                                  e.target.value,
                                )
                              }
                              placeholder="Kekuatan (500)"
                              aria-label={`Nilai kekuatan ${draft.inn_name}`}
                              className="h-9 w-32 font-mono text-xs tabular-nums"
                            />
                            <Input
                              type="text"
                              value={draft.strength_unit}
                              onChange={(e) =>
                                updateLinkedIngredientField(
                                  draft.ingredient_id,
                                  "strength_unit",
                                  e.target.value,
                                )
                              }
                              placeholder="Satuan (mg)"
                              aria-label={`Satuan kekuatan ${draft.inn_name}`}
                              className="h-9 w-28 font-mono text-xs"
                            />
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              onClick={() =>
                                removeLinkedIngredient(draft.ingredient_id)
                              }
                              aria-label={`Hapus tautan ${draft.inn_name}`}
                              className="size-8 text-muted-foreground hover:text-clinical-danger-foreground"
                            >
                              <X className="size-4" strokeWidth={1.5} aria-hidden="true" />
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="rounded-lg border border-dashed border-border px-4 py-3 text-xs text-muted-foreground">
                      Belum ada zat aktif ditautkan. Pilih minimal 1 zat aktif
                      di atas agar tombol Setujui aktif.
                    </p>
                  )}
                </div>

                {/* Part 2: Product Identity */}
                <div className="flex flex-col gap-4 border-t border-border pt-5">
                  <span className="text-sm font-medium text-foreground">
                    2. Verifikasi identitas produk merek
                  </span>

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div className="flex flex-col gap-2">
                      <label
                        htmlFor={`${formId}-brand-name`}
                        className="text-xs font-medium text-foreground"
                      >
                        Nama merek{" "}
                        <span className="text-clinical-danger-foreground">*</span>
                      </label>
                      <Input
                        id={`${formId}-brand-name`}
                        value={brandName}
                        onChange={(e) => setBrandName(e.target.value)}
                      />
                    </div>

                    <div className="flex flex-col gap-2">
                      <label
                        htmlFor={`${formId}-manufacturer`}
                        className="text-xs font-medium text-foreground"
                      >
                        Industri farmasi
                      </label>
                      <Input
                        id={`${formId}-manufacturer`}
                        value={manufacturer}
                        onChange={(e) => setManufacturer(e.target.value)}
                        placeholder="Nama industri farmasi"
                      />
                    </div>

                    <div className="flex flex-col gap-2">
                      <label
                        htmlFor={`${formId}-dosage-form`}
                        className="text-xs font-medium text-foreground"
                      >
                        Bentuk sediaan
                      </label>
                      <Input
                        id={`${formId}-dosage-form`}
                        value={dosageForm}
                        onChange={(e) => setDosageForm(e.target.value)}
                        placeholder="Tablet, kaplet, sirup"
                      />
                    </div>

                    <div className="flex flex-col gap-2">
                      <label
                        htmlFor={`${formId}-packaging`}
                        className="text-xs font-medium text-foreground"
                      >
                        Kemasan (opsional)
                      </label>
                      <Input
                        id={`${formId}-packaging`}
                        value={packaging}
                        onChange={(e) => setPackaging(e.target.value)}
                        placeholder="Strip 10 tablet, botol 60 mL"
                      />
                    </div>

                    <div className="flex flex-col gap-2 sm:col-span-2">
                      <label
                        htmlFor={`${formId}-nie-bpom`}
                        className="text-xs font-medium text-foreground"
                      >
                        Nomor izin edar / NIE BPOM (opsional)
                      </label>
                      <Input
                        id={`${formId}-nie-bpom`}
                        value={nieBpom}
                        onChange={(e) => setNieBpom(e.target.value)}
                        placeholder="DKL2100000010A1"
                        className="font-mono tabular-nums"
                      />
                    </div>

                    <div className="flex flex-col gap-2 sm:col-span-2">
                      <label
                        htmlFor={`${formId}-admin-notes`}
                        className="text-xs font-medium text-foreground"
                      >
                        Catatan moderasi atau alasan penolakan (opsional)
                      </label>
                      <Input
                        id={`${formId}-admin-notes`}
                        value={adminNotes}
                        onChange={(e) => setAdminNotes(e.target.value)}
                        placeholder="Catatan singkat verifikasi"
                      />
                    </div>
                  </div>
                </div>
              </div>

              <div className="flex flex-col-reverse gap-3 border-t border-border px-5 py-4 sm:flex-row sm:items-center sm:justify-between md:px-6">
                <Button
                  type="button"
                  variant="outline"
                  disabled={submittingAction !== null}
                  onClick={() => void handleReject()}
                  className="h-10 gap-2 border-clinical-danger-border px-4 text-clinical-danger-foreground hover:bg-clinical-danger-bg hover:text-clinical-danger-foreground"
                >
                  {submittingAction === "reject" ? (
                    <>
                      <Loader2
                        className="size-4 animate-spin motion-reduce:animate-none"
                        strokeWidth={1.5}
                        aria-hidden="true"
                      />
                      <span>Menolak usulan...</span>
                    </>
                  ) : (
                    <>
                      <XCircle className="size-4" strokeWidth={1.5} aria-hidden="true" />
                      <span>Tolak usulan</span>
                    </>
                  )}
                </Button>

                <Button
                  type="button"
                  disabled={
                    submittingAction !== null || linkedIngredients.length === 0
                  }
                  onClick={() => void handleApprove()}
                  className="h-10 gap-2 px-5"
                >
                  {submittingAction === "approve" ? (
                    <>
                      <Loader2
                        className="size-4 animate-spin motion-reduce:animate-none"
                        strokeWidth={1.5}
                        aria-hidden="true"
                      />
                      <span>Menerbitkan merek...</span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2
                        className="size-4"
                        strokeWidth={1.5}
                        aria-hidden="true"
                      />
                      <span>Setujui &amp; terbitkan</span>
                    </>
                  )}
                </Button>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
