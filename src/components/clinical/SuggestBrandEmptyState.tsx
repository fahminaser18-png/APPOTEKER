"use client";

import * as React from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Loader2,
  Send,
  ShieldAlert,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

export interface BrandRequestPayload {
  brand_name: string;
  active_ingredient_text: string;
  manufacturer: string | null;
  dosage_form: string | null;
}

export interface BrandRequestSuccessData {
  id: string;
  brand_name: string;
  active_ingredient_text: string;
  manufacturer: string | null;
  dosage_form: string | null;
  status: "pending" | "approved" | "rejected";
}

export interface SuggestBrandEmptyStateProps {
  initialBrandName?: string;
  onSwitchToGeneric?: (suggestedGenericTerm?: string) => void;
  genericSearchHref?: string;
  onSubmitRequest?: (
    payload: BrandRequestPayload,
  ) => Promise<{
    ok: boolean;
    message?: string;
    error?: string;
    retryAfterSeconds?: number;
    fieldErrors?: Partial<Record<keyof BrandRequestPayload, string>>;
    request?: BrandRequestSuccessData;
  }>;
  className?: string;
}

type FieldErrors = Partial<Record<keyof BrandRequestPayload, string>>;

async function postBrandRequest(payload: BrandRequestPayload) {
  const response = await fetch("/api/drugs/brand-requests", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  const data = (await response.json().catch(() => ({}))) as {
    message?: string;
    error?: string;
    retryAfterSeconds?: number;
    details?: Array<{ field?: string; message?: string }>;
    request?: BrandRequestSuccessData;
  };

  if (response.ok) {
    return {
      ok: true as const,
      message:
        data.message ??
        "Usulan merek obat berhasil dikirim dan menunggu verifikasi apoteker admin.",
      request: data.request,
    };
  }

  const fieldErrors: FieldErrors = {};
  if (Array.isArray(data.details)) {
    for (const issue of data.details) {
      if (
        issue.field &&
        issue.message &&
        (issue.field === "brand_name" ||
          issue.field === "active_ingredient_text" ||
          issue.field === "manufacturer" ||
          issue.field === "dosage_form")
      ) {
        fieldErrors[issue.field] = issue.message;
      }
    }
  }

  return {
    ok: false as const,
    error:
      data.error ?? "Gagal mengirim usulan merek obat. Silakan coba kembali.",
    retryAfterSeconds: data.retryAfterSeconds,
    fieldErrors,
  };
}

export function SuggestBrandEmptyState({
  initialBrandName = "",
  onSwitchToGeneric,
  genericSearchHref,
  onSubmitRequest,
  className,
}: SuggestBrandEmptyStateProps) {
  const formId = React.useId();
  const brandInputRef = React.useRef<HTMLInputElement>(null);
  const ingredientInputRef = React.useRef<HTMLInputElement>(null);

  const [prevInitialBrandName, setPrevInitialBrandName] =
    React.useState(initialBrandName);
  const [brandName, setBrandName] = React.useState(initialBrandName);
  const [activeIngredientText, setActiveIngredientText] = React.useState("");
  const [manufacturer, setManufacturer] = React.useState("");
  const [dosageForm, setDosageForm] = React.useState("");

  const [fieldErrors, setFieldErrors] = React.useState<FieldErrors>({});
  const [submitError, setSubmitError] = React.useState<string | null>(null);
  const [retryAfterSeconds, setRetryAfterSeconds] = React.useState<
    number | null
  >(null);
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [submittedRecord, setSubmittedRecord] = React.useState<{
    brand_name: string;
    active_ingredient_text: string;
    message: string;
  } | null>(null);

  if (prevInitialBrandName !== initialBrandName) {
    setPrevInitialBrandName(initialBrandName);
    setBrandName(initialBrandName);
    setSubmittedRecord(null);
    setSubmitError(null);
    setRetryAfterSeconds(null);
    setFieldErrors({});
  }

  function validateLocally(): FieldErrors {
    const errors: FieldErrors = {};
    const cleanBrand = brandName.trim();
    const cleanIngredient = activeIngredientText.trim();

    if (cleanBrand.length < 2) {
      errors.brand_name = "Nama merek minimal 2 karakter";
    } else if (cleanBrand.length > 150) {
      errors.brand_name = "Nama merek maksimal 150 karakter";
    }

    if (cleanIngredient.length < 2) {
      errors.active_ingredient_text =
        "Tuliskan minimal satu zat aktif yang tertera di kemasan";
    } else if (cleanIngredient.length > 300) {
      errors.active_ingredient_text = "Zat aktif maksimal 300 karakter";
    }

    if (manufacturer.trim().length > 150) {
      errors.manufacturer = "Nama pabrik maksimal 150 karakter";
    }

    if (dosageForm.trim().length > 100) {
      errors.dosage_form = "Bentuk sediaan maksimal 100 karakter";
    }

    return errors;
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitError(null);
    setRetryAfterSeconds(null);

    const localErrors = validateLocally();
    if (Object.keys(localErrors).length > 0) {
      setFieldErrors(localErrors);
      if (localErrors.brand_name) {
        brandInputRef.current?.focus();
      } else if (localErrors.active_ingredient_text) {
        ingredientInputRef.current?.focus();
      }
      return;
    }

    setFieldErrors({});
    setIsSubmitting(true);

    const payload: BrandRequestPayload = {
      brand_name: brandName.trim(),
      active_ingredient_text: activeIngredientText.trim(),
      manufacturer: manufacturer.trim() || null,
      dosage_form: dosageForm.trim() || null,
    };

    try {
      const submitter = onSubmitRequest ?? postBrandRequest;
      const result = await submitter(payload);

      if (!result.ok) {
        if (result.fieldErrors && Object.keys(result.fieldErrors).length > 0) {
          setFieldErrors(result.fieldErrors);
        }
        setSubmitError(
          result.error ?? "Gagal mengirim usulan merek obat. Coba lagi nanti.",
        );
        setRetryAfterSeconds(result.retryAfterSeconds ?? null);
        return;
      }

      setSubmittedRecord({
        brand_name: result.request?.brand_name ?? payload.brand_name,
        active_ingredient_text:
          result.request?.active_ingredient_text ??
          payload.active_ingredient_text,
        message:
          result.message ??
          "Usulan merek lokal berhasil dikirim dan menunggu verifikasi admin.",
      });
      setActiveIngredientText("");
      setManufacturer("");
      setDosageForm("");
    } catch (error: unknown) {
      const message =
        error instanceof Error && error.message
          ? "Koneksi terputus saat mengirim usulan merek. Periksa jaringan lalu coba kembali."
          : "Terjadi kesalahan jaringan saat mengirim usulan merek.";
      setSubmitError(message);
    } finally {
      setIsSubmitting(false);
    }
  }

  const cleanInitialBrand = initialBrandName.trim();
  const suggestedGenericTerm =
    activeIngredientText.trim() || cleanInitialBrand || undefined;

  return (
    <section
      aria-labelledby={`${formId}-heading`}
      className={cn(
        "rounded-xl border border-border bg-card p-5 shadow-[0_1px_2px_rgba(0,0,0,0.04)] md:p-6 dark:shadow-none",
        className,
      )}
    >
      {/* Part 1: Empty explanation + quick switch to generic */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex flex-col gap-1">
          <h2
            id={`${formId}-heading`}
            className="text-base font-medium text-foreground"
          >
            {cleanInitialBrand
              ? `Merek "${cleanInitialBrand}" belum terdaftar di katalog`
              : "Merek obat belum ditemukan di katalog"}
          </h2>
          <p className="max-w-[68ch] text-sm leading-relaxed text-text-secondary">
            Merek dagang lokal terbaru mungkin belum tercatat. Cari profil
            klinisnya lewat{" "}
            <span className="font-medium text-foreground">Mode Generik</span>{" "}
            menggunakan nama zat aktif di kemasan, atau usulkan merek ini di
            bawah.
          </p>
        </div>

        {onSwitchToGeneric ? (
          <Button
            type="button"
            variant="outline"
            onClick={() => onSwitchToGeneric(suggestedGenericTerm)}
            className="h-9 shrink-0 gap-2 px-4"
          >
            <span>Pindah ke Mode Generik</span>
            <ArrowRight className="size-4" strokeWidth={1.5} aria-hidden="true" />
          </Button>
        ) : genericSearchHref ? (
          <Button
            asChild
            variant="outline"
            className="h-9 shrink-0 gap-2 px-4"
          >
            <Link href={genericSearchHref}>
              <span>Pindah ke Mode Generik</span>
              <ArrowRight className="size-4" strokeWidth={1.5} aria-hidden="true" />
            </Link>
          </Button>
        ) : null}
      </div>

      {/* Part 2: Compact local brand proposal form */}
      <div className="mt-6 border-t border-border pt-6">
        <div className="mb-4 flex flex-col gap-1">
          <h3 className="text-sm font-medium text-foreground">
            Usulkan merek lokal ini
          </h3>
          <p className="max-w-[68ch] text-xs leading-relaxed text-text-secondary">
            Setelah diverifikasi apoteker admin, merek ini otomatis terhubung ke
            profil dosis dan keamanan zat aktifnya.
          </p>
        </div>

        {submittedRecord ? (
          <div
            role="status"
            aria-live="polite"
            className="flex flex-col gap-3 rounded-lg border border-clinical-safe-border bg-clinical-safe-bg p-4 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="flex items-start gap-3">
              <CheckCircle2
                className="mt-0.5 size-4 shrink-0 text-clinical-safe-foreground"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <div className="flex flex-col gap-1">
                <p className="text-sm font-medium text-clinical-safe-foreground">
                  Usulan merek berhasil dikirim
                </p>
                <p className="max-w-[68ch] text-xs leading-relaxed text-foreground">
                  <span className="font-medium">
                    {submittedRecord.brand_name}
                  </span>{" "}
                  ({submittedRecord.active_ingredient_text}) masuk antrean
                  verifikasi. {submittedRecord.message}
                </p>
              </div>
            </div>

            <Button
              type="button"
              variant="outline"
              onClick={() => setSubmittedRecord(null)}
              className="h-9 shrink-0 px-3 text-xs"
            >
              Usulkan merek lain
            </Button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-4">
            {submitError ? (
              <div
                role="alert"
                className={cn(
                  "flex items-start gap-2 rounded-lg border px-3 py-3 text-xs leading-relaxed",
                  retryAfterSeconds
                    ? "border-clinical-warning-border bg-clinical-warning-bg text-clinical-warning-foreground"
                    : "border-clinical-danger-border bg-clinical-danger-bg text-clinical-danger-foreground",
                )}
              >
                {retryAfterSeconds ? (
                  <AlertTriangle
                    className="mt-0.5 size-4 shrink-0"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                ) : (
                  <ShieldAlert
                    className="mt-0.5 size-4 shrink-0"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                )}
                <span>
                  {submitError}
                  {retryAfterSeconds ? (
                    <>
                      {" "}
                      Coba kembali dalam{" "}
                      <span className="font-mono font-medium tabular-nums">
                        {retryAfterSeconds} detik
                      </span>
                      .
                    </>
                  ) : null}
                </span>
              </div>
            ) : null}

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="flex flex-col gap-2">
                <label
                  htmlFor={`${formId}-brand-name`}
                  className="text-xs font-medium text-foreground"
                >
                  Nama merek obat{" "}
                  <span className="text-clinical-danger-foreground">*</span>
                </label>
                <Input
                  ref={brandInputRef}
                  id={`${formId}-brand-name`}
                  name="brand_name"
                  type="text"
                  required
                  value={brandName}
                  onChange={(e) => {
                    setBrandName(e.target.value);
                    if (fieldErrors.brand_name) {
                      setFieldErrors((prev) => ({
                        ...prev,
                        brand_name: undefined,
                      }));
                    }
                  }}
                  placeholder="Nama merek sesuai kemasan"
                  aria-invalid={Boolean(fieldErrors.brand_name)}
                  aria-describedby={
                    fieldErrors.brand_name
                      ? `${formId}-brand-name-error`
                      : undefined
                  }
                />
                {fieldErrors.brand_name ? (
                  <p
                    id={`${formId}-brand-name-error`}
                    className="text-xs text-clinical-danger-foreground"
                  >
                    {fieldErrors.brand_name}
                  </p>
                ) : null}
              </div>

              <div className="flex flex-col gap-2">
                <label
                  htmlFor={`${formId}-active-ingredient`}
                  className="text-xs font-medium text-foreground"
                >
                  Zat aktif pada kemasan{" "}
                  <span className="text-clinical-danger-foreground">*</span>
                </label>
                <Input
                  ref={ingredientInputRef}
                  id={`${formId}-active-ingredient`}
                  name="active_ingredient_text"
                  type="text"
                  required
                  value={activeIngredientText}
                  onChange={(e) => {
                    setActiveIngredientText(e.target.value);
                    if (fieldErrors.active_ingredient_text) {
                      setFieldErrors((prev) => ({
                        ...prev,
                        active_ingredient_text: undefined,
                      }));
                    }
                  }}
                  placeholder="Nama zat aktif dan kekuatan"
                  aria-invalid={Boolean(fieldErrors.active_ingredient_text)}
                  aria-describedby={
                    fieldErrors.active_ingredient_text
                      ? `${formId}-active-ingredient-error`
                      : undefined
                  }
                />
                {fieldErrors.active_ingredient_text ? (
                  <p
                    id={`${formId}-active-ingredient-error`}
                    className="text-xs text-clinical-danger-foreground"
                  >
                    {fieldErrors.active_ingredient_text}
                  </p>
                ) : null}
              </div>

              <div className="flex flex-col gap-2">
                <label
                  htmlFor={`${formId}-manufacturer`}
                  className="text-xs font-medium text-foreground"
                >
                  Industri farmasi{" "}
                  <span className="font-normal text-muted-foreground">
                    (opsional)
                  </span>
                </label>
                <Input
                  id={`${formId}-manufacturer`}
                  name="manufacturer"
                  type="text"
                  value={manufacturer}
                  onChange={(e) => setManufacturer(e.target.value)}
                  placeholder="Nama pabrik"
                  aria-invalid={Boolean(fieldErrors.manufacturer)}
                  aria-describedby={
                    fieldErrors.manufacturer
                      ? `${formId}-manufacturer-error`
                      : undefined
                  }
                />
                {fieldErrors.manufacturer ? (
                  <p
                    id={`${formId}-manufacturer-error`}
                    className="text-xs text-clinical-danger-foreground"
                  >
                    {fieldErrors.manufacturer}
                  </p>
                ) : null}
              </div>

              <div className="flex flex-col gap-2">
                <label
                  htmlFor={`${formId}-dosage-form`}
                  className="text-xs font-medium text-foreground"
                >
                  Bentuk sediaan{" "}
                  <span className="font-normal text-muted-foreground">
                    (opsional)
                  </span>
                </label>
                <Input
                  id={`${formId}-dosage-form`}
                  name="dosage_form"
                  type="text"
                  value={dosageForm}
                  onChange={(e) => setDosageForm(e.target.value)}
                  placeholder="Tablet, sirup, kapsul"
                  aria-invalid={Boolean(fieldErrors.dosage_form)}
                  aria-describedby={
                    fieldErrors.dosage_form
                      ? `${formId}-dosage-form-error`
                      : undefined
                  }
                />
                {fieldErrors.dosage_form ? (
                  <p
                    id={`${formId}-dosage-form-error`}
                    className="text-xs text-clinical-danger-foreground"
                  >
                    {fieldErrors.dosage_form}
                  </p>
                ) : null}
              </div>
            </div>

            <div className="flex flex-col gap-3 pt-2 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-xs text-muted-foreground">
                Kolom bertanda <span className="text-clinical-danger-foreground">*</span> wajib diisi
              </p>

              <Button
                type="submit"
                disabled={isSubmitting}
                className="h-10 gap-2 px-4 sm:w-auto"
              >
                {isSubmitting ? (
                  <>
                    <Loader2
                      className="size-4 animate-spin motion-reduce:animate-none"
                      strokeWidth={1.5}
                      aria-hidden="true"
                    />
                    <span>Mengirim usulan...</span>
                  </>
                ) : (
                  <>
                    <Send className="size-4" strokeWidth={1.5} aria-hidden="true" />
                    <span>Kirim usulan merek</span>
                  </>
                )}
              </Button>
            </div>
          </form>
        )}
      </div>
    </section>
  );
}
