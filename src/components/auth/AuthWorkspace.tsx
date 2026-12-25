"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  LogOut,
  ShieldCheck,
} from "lucide-react";
import { BrandMark } from "@/components/layout/BrandMark";
import { ThemeToggle } from "@/components/layout/theme-toggle";
import { useAccount } from "@/components/providers/account-provider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { mapSupabaseAuthError, sanitizeNextPath } from "@/lib/auth/redirect";
import { createBrowserSupabaseClient } from "@/lib/supabase/client";

export interface AuthWorkspaceProps {
  mode: "login" | "register";
  nextPath?: string | null;
  initialErrorCode?: string | null;
}

interface FieldErrors {
  fullName?: string;
  email?: string;
  password?: string;
  confirmPassword?: string;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function AuthWorkspace({
  mode,
  nextPath,
  initialErrorCode,
}: AuthWorkspaceProps) {
  const router = useRouter();
  const formId = React.useId();
  const {
    user,
    isLoading: isAccountLoading,
    isSigningOut,
    refreshAccount,
    signOut,
  } = useAccount();

  const safeNext = React.useMemo(
    () => sanitizeNextPath(nextPath, "/"),
    [nextPath],
  );
  const isAdminDestination = safeNext.startsWith("/admin");

  const [fullName, setFullName] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [confirmPassword, setConfirmPassword] = React.useState("");
  const [showPassword, setShowPassword] = React.useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = React.useState(false);

  const [fieldErrors, setFieldErrors] = React.useState<FieldErrors>({});
  const [submitError, setSubmitError] = React.useState<string | null>(
    initialErrorCode === "auth_callback_failed"
      ? "Tautan verifikasi akun sudah kedaluwarsa atau tidak valid. Silakan masuk kembali atau ulangi pendaftaran."
      : null,
  );
  const [pendingEmailConfirmation, setPendingEmailConfirmation] =
    React.useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = React.useState(false);

  function clearFieldError(field: keyof FieldErrors) {
    setFieldErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  }

  function validateForm(): FieldErrors {
    const errors: FieldErrors = {};
    const trimmedEmail = email.trim();

    if (mode === "register") {
      const trimmedName = fullName.trim();
      if (trimmedName.length > 100) {
        errors.fullName = "Nama lengkap maksimal 100 karakter";
      }
    }

    if (!trimmedEmail) {
      errors.email = "Alamat email wajib diisi";
    } else if (!EMAIL_PATTERN.test(trimmedEmail)) {
      errors.email = "Masukkan alamat email yang valid (contoh: nama@apotek.id)";
    }

    if (!password) {
      errors.password = "Kata sandi wajib diisi";
    } else if (mode === "register" && password.length < 8) {
      errors.password = "Kata sandi minimal terdiri dari 8 karakter";
    }

    if (mode === "register") {
      if (!confirmPassword) {
        errors.confirmPassword = "Konfirmasi kata sandi wajib diisi";
      } else if (confirmPassword !== password) {
        errors.confirmPassword = "Konfirmasi kata sandi belum sama";
      }
    }

    return errors;
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitError(null);
    setPendingEmailConfirmation(null);

    const errors = validateForm();
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) {
      return;
    }

    setIsSubmitting(true);

    try {
      const supabase = createBrowserSupabaseClient();
      const trimmedEmail = email.trim().toLowerCase();

      if (mode === "login") {
        const { error } = await supabase.auth.signInWithPassword({
          email: trimmedEmail,
          password,
        });

        if (error) {
          setSubmitError(mapSupabaseAuthError(error.message, "login"));
          return;
        }

        await refreshAccount();
        router.push(safeNext);
        router.refresh();
        return;
      }

      const trimmedName = fullName.trim();
      const callbackUrl = new URL("/auth/callback", window.location.origin);
      if (safeNext !== "/") {
        callbackUrl.searchParams.set("next", safeNext);
      }

      const { data, error } = await supabase.auth.signUp({
        email: trimmedEmail,
        password,
        options: {
          emailRedirectTo: callbackUrl.toString(),
          data: trimmedName ? { full_name: trimmedName } : undefined,
        },
      });

      if (error) {
        setSubmitError(mapSupabaseAuthError(error.message, "register"));
        return;
      }

      if (
        data.user &&
        Array.isArray(data.user.identities) &&
        data.user.identities.length === 0
      ) {
        setFieldErrors({
          email:
            "Alamat email ini sudah terdaftar. Silakan masuk menggunakan akun yang sudah ada.",
        });
        return;
      }

      if (data.session) {
        await refreshAccount();
        router.push(safeNext);
        router.refresh();
        return;
      }

      setPendingEmailConfirmation(trimmedEmail);
    } catch (error: unknown) {
      const rawMessage = error instanceof Error ? error.message : null;
      setSubmitError(mapSupabaseAuthError(rawMessage, mode));
    } finally {
      setIsSubmitting(false);
    }
  }

  const switchHref =
    mode === "login"
      ? safeNext !== "/"
        ? `/register?next=${encodeURIComponent(safeNext)}`
        : "/register"
      : safeNext !== "/"
        ? `/login?next=${encodeURIComponent(safeNext)}`
        : "/login";

  return (
    <div className="flex min-h-screen w-full flex-col bg-background text-foreground">
      <a
        href="#auth-main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-lg focus:border focus:border-brand-primary focus:bg-card focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-foreground"
      >
        Langsung ke formulir autentikasi
      </a>

      {/* Quiet Top Bar */}
      <header className="sticky top-0 z-30 flex h-14 w-full items-center border-b border-border bg-background">
        <div className="mx-auto flex w-full max-w-[1040px] items-center justify-between px-4 sm:px-6 lg:px-8">
          <div className="flex items-center gap-2">
            <BrandMark className="size-5" />
            <span className="text-base leading-none font-medium text-foreground">
              Appoteker
            </span>
          </div>

          <ThemeToggle />
        </div>
      </header>

      {/* Proportioned Split Auth Layout */}
      <main
        id="auth-main-content"
        tabIndex={-1}
        className="mx-auto flex w-full max-w-[1040px] flex-1 flex-col justify-center px-4 py-8 outline-none sm:px-6 md:py-10 lg:px-8"
      >
        <div className="grid w-full grid-cols-1 items-center gap-8 lg:grid-cols-12 lg:gap-12">
          {/* Left: Focused Form Card */}
          <section
            aria-labelledby={`${formId}-heading`}
            className="flex flex-col gap-6 rounded-2xl border border-border bg-card p-6 shadow-[0_1px_2px_rgba(0,0,0,0.04)] md:p-8 lg:col-span-6 dark:shadow-none"
          >
            <div className="flex flex-col gap-2">
              <h1
                id={`${formId}-heading`}
                className="text-[28px] leading-[1.15] font-medium text-foreground"
              >
                {mode === "login" ? "Masuk ke Appoteker" : "Buat akun Appoteker"}
              </h1>
              <p className="text-sm leading-relaxed text-text-secondary">
                {mode === "login"
                  ? "Akses katalog merek lokal, monografi dosis, dan skrining interaksi resep"
                  : "Daftarkan email untuk mengakses monografi obat dan ruang kerja klinis"}
              </p>
            </div>

            {isAdminDestination ? (
              <div
                role="status"
                className="flex items-start gap-2 rounded-lg border border-border border-l-2 border-l-brand-primary bg-muted/60 px-4 py-3 text-xs leading-relaxed text-text-secondary"
              >
                <ShieldCheck
                  className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
                <span>
                  Anda akan diarahkan ke panel{" "}
                  <span className="font-medium text-foreground">
                    Moderasi obat admin
                  </span>{" "}
                  setelah masuk dengan akun berizin admin
                </span>
              </div>
            ) : null}

            {!isAccountLoading && user ? (
              <div className="flex flex-col gap-4 rounded-xl border border-clinical-safe-border bg-clinical-safe-bg p-4">
                <div className="flex items-start gap-3">
                  <CheckCircle2
                    className="mt-0.5 size-4 shrink-0 text-clinical-safe-foreground"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                  <div className="flex min-w-0 flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-sm font-medium text-foreground">
                        Sesi akun sudah aktif
                      </p>
                      <span className="font-mono text-xs text-text-secondary">
                        {user.role === "admin"
                          ? "Admin"
                          : user.isProActive
                            ? "Pro"
                            : "Free"}
                      </span>
                    </div>
                    <p className="truncate text-xs text-text-secondary">
                      {user.fullName
                        ? `${user.fullName} (${user.email ?? "-"})`
                        : (user.email ?? "Akun terdaftar")}
                    </p>
                  </div>
                </div>

                <div className="flex flex-col gap-2 border-t border-clinical-safe-border pt-3 sm:flex-row sm:items-center">
                  <Button asChild className="h-10 gap-2 px-4">
                    <Link href={safeNext}>
                      <span>Masuk ke ruang kerja</span>
                      <ArrowRight
                        className="size-4"
                        strokeWidth={1.5}
                        aria-hidden="true"
                      />
                    </Link>
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => void signOut()}
                    disabled={isSigningOut}
                    className="h-10 gap-2 px-4"
                  >
                    <LogOut
                      className="size-4"
                      strokeWidth={1.5}
                      aria-hidden="true"
                    />
                    <span>
                      {isSigningOut ? "Mengakhiri sesi..." : "Ganti akun"}
                    </span>
                  </Button>
                </div>
              </div>
            ) : pendingEmailConfirmation ? (
              <div
                role="status"
                aria-live="polite"
                className="flex flex-col gap-4 rounded-xl border border-clinical-safe-border bg-clinical-safe-bg p-4"
              >
                <div className="flex items-start gap-3">
                  <CheckCircle2
                    className="mt-0.5 size-4 shrink-0 text-clinical-safe-foreground"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                  <div className="flex flex-col gap-1">
                    <p className="text-sm font-medium text-foreground">
                      Periksa kotak masuk email Anda
                    </p>
                    <p className="text-sm leading-relaxed text-text-secondary">
                      Tautan konfirmasi pendaftaran telah dikirim ke{" "}
                      <span className="font-medium text-foreground">
                        {pendingEmailConfirmation}
                      </span>
                      . Buka tautan tersebut untuk mengaktifkan akun dan masuk ke
                      ruang kerja Appoteker.
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 border-t border-clinical-safe-border pt-3">
                  <Button asChild className="h-10 gap-2 px-4">
                    <Link href={switchHref}>
                      <span>Ke halaman masuk</span>
                      <ArrowRight
                        className="size-4"
                        strokeWidth={1.5}
                        aria-hidden="true"
                      />
                    </Link>
                  </Button>
                </div>
              </div>
            ) : (
              <form
                onSubmit={handleSubmit}
                className="flex flex-col gap-4"
                noValidate
              >
                {submitError ? (
                  <div
                    role="alert"
                    className="flex items-start gap-2 rounded-lg border border-clinical-danger-border bg-clinical-danger-bg px-3 py-3 text-xs leading-relaxed text-clinical-danger-foreground"
                  >
                    <AlertCircle
                      className="mt-0.5 size-4 shrink-0"
                      strokeWidth={1.5}
                      aria-hidden="true"
                    />
                    <span>{submitError}</span>
                  </div>
                ) : null}

                {mode === "register" ? (
                  <div className="flex flex-col gap-2">
                    <label
                      htmlFor={`${formId}-full-name`}
                      className="text-sm font-medium text-foreground"
                    >
                      Nama lengkap{" "}
                      <span className="font-normal text-muted-foreground">
                        (opsional)
                      </span>
                    </label>
                    <Input
                      id={`${formId}-full-name`}
                      name="full_name"
                      type="text"
                      value={fullName}
                      onChange={(event) => {
                        setFullName(event.target.value);
                        clearFieldError("fullName");
                      }}
                      placeholder="apt. Nadya Pratama"
                      autoComplete="name"
                      disabled={isSubmitting}
                      aria-invalid={fieldErrors.fullName ? "true" : "false"}
                      aria-describedby={
                        fieldErrors.fullName
                          ? `${formId}-full-name-error`
                          : undefined
                      }
                      className="h-10"
                    />
                    {fieldErrors.fullName ? (
                      <p
                        id={`${formId}-full-name-error`}
                        role="alert"
                        className="flex items-center gap-2 text-xs text-clinical-danger-foreground"
                      >
                        <AlertCircle
                          className="size-4 shrink-0"
                          strokeWidth={1.5}
                          aria-hidden="true"
                        />
                        <span>{fieldErrors.fullName}</span>
                      </p>
                    ) : null}
                  </div>
                ) : null}

                <div className="flex flex-col gap-2">
                  <label
                    htmlFor={`${formId}-email`}
                    className="text-sm font-medium text-foreground"
                  >
                    Alamat email
                  </label>
                  <Input
                    id={`${formId}-email`}
                    name="email"
                    type="email"
                    value={email}
                    onChange={(event) => {
                      setEmail(event.target.value);
                      clearFieldError("email");
                      if (submitError) setSubmitError(null);
                    }}
                    placeholder="nama@apotek.id"
                    autoComplete="email"
                    inputMode="email"
                    disabled={isSubmitting}
                    aria-invalid={fieldErrors.email ? "true" : "false"}
                    aria-describedby={
                      fieldErrors.email ? `${formId}-email-error` : undefined
                    }
                    className="h-10"
                  />
                  {fieldErrors.email ? (
                    <p
                      id={`${formId}-email-error`}
                      role="alert"
                      className="flex items-center gap-2 text-xs text-clinical-danger-foreground"
                    >
                      <AlertCircle
                        className="size-4 shrink-0"
                        strokeWidth={1.5}
                        aria-hidden="true"
                      />
                      <span>{fieldErrors.email}</span>
                    </p>
                  ) : null}
                </div>

                <div className="flex flex-col gap-2">
                  <label
                    htmlFor={`${formId}-password`}
                    className="text-sm font-medium text-foreground"
                  >
                    Kata sandi
                  </label>
                  <div className="relative flex items-center">
                    <Input
                      id={`${formId}-password`}
                      name="password"
                      type={showPassword ? "text" : "password"}
                      value={password}
                      onChange={(event) => {
                        setPassword(event.target.value);
                        clearFieldError("password");
                        if (submitError) setSubmitError(null);
                      }}
                      placeholder={
                        mode === "register" ? "Minimal 8 karakter" : "Kata sandi"
                      }
                      autoComplete={
                        mode === "register"
                          ? "new-password"
                          : "current-password"
                      }
                      disabled={isSubmitting}
                      aria-invalid={fieldErrors.password ? "true" : "false"}
                      aria-describedby={
                        fieldErrors.password
                          ? `${formId}-password-error`
                          : undefined
                      }
                      className="h-10 pr-10"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={
                        showPassword
                          ? "Sembunyikan kata sandi"
                          : "Tampilkan kata sandi"
                      }
                      disabled={isSubmitting}
                      className="absolute right-1 inline-flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 ease-unslop hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none disabled:opacity-50"
                    >
                      {showPassword ? (
                        <EyeOff className="size-4" strokeWidth={1.5} aria-hidden="true" />
                      ) : (
                        <Eye className="size-4" strokeWidth={1.5} aria-hidden="true" />
                      )}
                    </button>
                  </div>
                  {fieldErrors.password ? (
                    <p
                      id={`${formId}-password-error`}
                      role="alert"
                      className="flex items-center gap-2 text-xs text-clinical-danger-foreground"
                    >
                      <AlertCircle
                        className="size-4 shrink-0"
                        strokeWidth={1.5}
                        aria-hidden="true"
                      />
                      <span>{fieldErrors.password}</span>
                    </p>
                  ) : null}
                </div>

                {mode === "register" ? (
                  <div className="flex flex-col gap-2">
                    <label
                      htmlFor={`${formId}-confirm-password`}
                      className="text-sm font-medium text-foreground"
                    >
                      Konfirmasi kata sandi
                    </label>
                    <div className="relative flex items-center">
                      <Input
                        id={`${formId}-confirm-password`}
                        name="confirm_password"
                        type={showConfirmPassword ? "text" : "password"}
                        value={confirmPassword}
                        onChange={(event) => {
                          setConfirmPassword(event.target.value);
                          clearFieldError("confirmPassword");
                        }}
                        placeholder="Ulangi kata sandi"
                        autoComplete="new-password"
                        disabled={isSubmitting}
                        aria-invalid={
                          fieldErrors.confirmPassword ? "true" : "false"
                        }
                        aria-describedby={
                          fieldErrors.confirmPassword
                            ? `${formId}-confirm-password-error`
                            : undefined
                        }
                        className="h-10 pr-10"
                      />
                      <button
                        type="button"
                        onClick={() => setShowConfirmPassword((prev) => !prev)}
                        aria-label={
                          showConfirmPassword
                            ? "Sembunyikan konfirmasi kata sandi"
                            : "Tampilkan konfirmasi kata sandi"
                        }
                        disabled={isSubmitting}
                        className="absolute right-1 inline-flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 ease-unslop hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none disabled:opacity-50"
                      >
                        {showConfirmPassword ? (
                          <EyeOff className="size-4" strokeWidth={1.5} aria-hidden="true" />
                        ) : (
                          <Eye className="size-4" strokeWidth={1.5} aria-hidden="true" />
                        )}
                      </button>
                    </div>
                    {fieldErrors.confirmPassword ? (
                      <p
                        id={`${formId}-confirm-password-error`}
                        role="alert"
                        className="flex items-center gap-2 text-xs text-clinical-danger-foreground"
                      >
                        <AlertCircle
                          className="size-4 shrink-0"
                          strokeWidth={1.5}
                          aria-hidden="true"
                        />
                        <span>{fieldErrors.confirmPassword}</span>
                      </p>
                    ) : null}
                  </div>
                ) : null}

                <div className="pt-2">
                  <Button
                    type="submit"
                    disabled={isSubmitting}
                    className="h-10 w-full gap-2 px-4 text-sm font-medium"
                  >
                    {isSubmitting ? (
                      <>
                        <Loader2
                          className="size-4 animate-spin motion-reduce:animate-none"
                          strokeWidth={1.5}
                          aria-hidden="true"
                        />
                        <span>
                          {mode === "login"
                            ? "Memverifikasi sesi..."
                            : "Menyiapkan akun..."}
                        </span>
                      </>
                    ) : (
                      <>
                        <span>
                          {mode === "login" ? "Masuk" : "Buat akun"}
                        </span>
                        <ArrowRight
                          className="size-4"
                          strokeWidth={1.5}
                          aria-hidden="true"
                        />
                      </>
                    )}
                  </Button>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4 text-sm text-text-secondary">
                  <span>
                    {mode === "login"
                      ? "Belum punya akun?"
                      : "Sudah punya akun?"}
                  </span>
                  <Link
                    href={switchHref}
                    className="font-medium text-brand-primary underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
                  >
                    {mode === "login" ? "Daftar akun baru" : "Masuk di sini"}
                  </Link>
                </div>
              </form>
            )}
          </section>

          {/* Right: Pharmacopoeia Preview + Quiet Access Ledger */}
          <aside
            aria-label="Ringkasan ruang kerja dan kebijakan akses Appoteker"
            className="flex flex-col gap-6 lg:col-span-6"
          >
            {/* Product Moment: Authentic Monograph Specimen */}
            <div
              aria-hidden="true"
              className="flex flex-col gap-4 rounded-2xl border border-border bg-card p-6 shadow-[0_1px_2px_rgba(0,0,0,0.04)] dark:shadow-none"
            >
              <div className="flex items-start justify-between gap-4">
                <div className="flex flex-col gap-1">
                  <span className="font-mono text-xs text-muted-foreground">
                    Monografi generik · Oral
                  </span>
                  <span className="text-lg font-medium text-foreground">
                    Paracetamol
                  </span>
                </div>
                <span className="font-mono text-xs tabular-nums text-muted-foreground">
                  ATC N02BE01
                </span>
              </div>

              <div className="grid grid-cols-3 divide-x divide-border rounded-lg border border-border bg-muted/40">
                <div className="flex flex-col gap-1 px-3 py-2">
                  <span className="text-xs text-muted-foreground">TGA hamil</span>
                  <span className="font-mono text-xs font-medium tabular-nums text-clinical-safe-foreground">
                    Kategori A
                  </span>
                </div>
                <div className="flex flex-col gap-1 px-3 py-2">
                  <span className="text-xs text-muted-foreground">US FDA</span>
                  <span className="font-mono text-xs font-medium text-foreground">
                    PLLR
                  </span>
                </div>
                <div className="flex flex-col gap-1 px-3 py-2">
                  <span className="text-xs text-muted-foreground">Menyusui</span>
                  <span className="text-xs font-medium text-clinical-safe-foreground">
                    Aman
                  </span>
                </div>
              </div>

              <div className="flex flex-col gap-1 border-l-2 border-l-brand-primary pl-3">
                <span className="text-xs text-muted-foreground">
                  Dosis dewasa
                </span>
                <p className="text-sm leading-relaxed text-text-secondary">
                  <span className="font-mono tabular-nums text-foreground">
                    500–1000 mg
                  </span>{" "}
                  tiap{" "}
                  <span className="font-mono tabular-nums text-foreground">
                    4–6 jam
                  </span>
                  , maksimal{" "}
                  <span className="font-mono tabular-nums text-foreground">
                    4000 mg/hari
                  </span>
                </p>
              </div>
            </div>

            {/* Quiet Hairline Access Ledger (no boxed cards, no icon squares) */}
            <div className="flex flex-col gap-3 px-1">
              <h2 className="text-sm font-medium text-foreground">
                Kebijakan akses akun
              </h2>

              <ul className="divide-y divide-border border-t border-border">
                <li className="flex flex-col gap-1 py-3">
                  <div className="flex items-baseline justify-between gap-4">
                    <span className="text-sm font-medium text-foreground">
                      Katalog tersimpan bebas kuota
                    </span>
                    <span className="font-mono text-xs text-muted-foreground">
                      Tak terbatas
                    </span>
                  </div>
                  <p className="text-xs leading-relaxed text-text-secondary">
                    Pencarian merek lokal dan monografi yang sudah tersedia di
                    basis data dilayani langsung tanpa memotong kuota harian.
                  </p>
                </li>

                <li className="flex flex-col gap-1 py-3">
                  <div className="flex items-baseline justify-between gap-4">
                    <span className="text-sm font-medium text-foreground">
                      Akun Free dengan BYOK pribadi
                    </span>
                    <span className="font-mono text-xs tabular-nums text-text-secondary">
                      3x/fitur/hari
                    </span>
                  </div>
                  <p className="text-xs leading-relaxed text-text-secondary">
                    Gunakan Gemini API key gratis dari Google AI Studio lokal di
                    browser Anda dengan reset otomatis pukul{" "}
                    <span className="font-mono tabular-nums text-foreground">
                      00:00 WIB
                    </span>
                    . Kunci tidak pernah disimpan di server.
                  </p>
                </li>

                <li className="flex flex-col gap-1 py-3">
                  <div className="flex items-baseline justify-between gap-4">
                    <span className="text-sm font-medium text-foreground">
                      Akun Pro
                    </span>
                    <span className="font-mono text-xs text-brand-primary">
                      Siap pakai
                    </span>
                  </div>
                  <p className="text-xs leading-relaxed text-text-secondary">
                    Akses penuh fitur AI klinis tanpa batas harian dan tanpa
                    perlu menyiapkan kunci API pribadi.
                  </p>
                </li>
              </ul>
            </div>
          </aside>
        </div>
      </main>
    </div>
  );
}
