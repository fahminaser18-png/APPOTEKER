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
  KeyRound,
  Loader2,
  Lock,
  LogOut,
  ShieldCheck,
  Stethoscope,
} from "lucide-react";
import { ThemeToggle } from "@/components/layout/theme-toggle";
import { useAccount } from "@/components/providers/account-provider";
import { Badge } from "@/components/ui/badge";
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
        errors.fullName = "Nama lengkap maksimal 100 karakter.";
      }
    }

    if (!trimmedEmail) {
      errors.email = "Alamat email wajib diisi.";
    } else if (!EMAIL_PATTERN.test(trimmedEmail)) {
      errors.email =
        "Masukkan alamat email yang valid (contoh: nama@apotek.id).";
    }

    if (!password) {
      errors.password = "Kata sandi wajib diisi.";
    } else if (mode === "register" && password.length < 8) {
      errors.password = "Kata sandi minimal terdiri dari 8 karakter.";
    }

    if (mode === "register") {
      if (!confirmPassword) {
        errors.confirmPassword = "Konfirmasi kata sandi wajib diisi.";
      } else if (confirmPassword !== password) {
        errors.confirmPassword = "Konfirmasi kata sandi belum sama.";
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
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-lg focus:border focus:border-brand-primary focus:bg-card focus:px-3.5 focus:py-2 focus:text-sm focus:font-medium focus:text-foreground"
      >
        Langsung ke formulir autentikasi
      </a>

      {/* Full-Width Top Bar */}
      <header className="sticky top-0 z-30 flex h-14 w-full items-center justify-between border-b border-border bg-card px-4 sm:px-6 lg:px-8">
        <div className="flex items-center gap-2.5">
          <span className="flex size-8 items-center justify-center rounded-lg bg-brand-primary text-primary-foreground">
            <Stethoscope
              className="size-4"
              strokeWidth={1.75}
              aria-hidden="true"
            />
          </span>
          <div className="flex flex-col">
            <span className="text-sm font-semibold tracking-tight text-foreground">
              Appoteker
            </span>
            <span className="text-[11px] leading-none text-muted-foreground">
              Ruang Kerja Klinis Kefarmasian
            </span>
          </div>
        </div>

        <ThemeToggle />
      </header>

      {/* Full-Width Workspace Auth Grid */}
      <main
        id="auth-main-content"
        tabIndex={-1}
        className="flex w-full flex-1 flex-col px-4 py-6 outline-none sm:px-6 md:py-8 lg:px-8"
      >
        <div className="grid w-full grid-cols-1 items-start gap-5 lg:grid-cols-12">
          {/* Kolom Kiri: Formulir Masuk / Daftar */}
          <section
            aria-labelledby={`${formId}-heading`}
            className="flex flex-col gap-5 rounded-xl border border-border bg-card p-5 md:p-6 lg:col-span-7"
          >
            <div className="flex flex-col gap-1.5">
              <h1
                id={`${formId}-heading`}
                className="text-2xl font-semibold tracking-tight text-foreground md:text-3xl"
              >
                {mode === "login"
                  ? "Masuk ke Appoteker"
                  : "Buat Akun Appoteker"}
              </h1>
              <p className="max-w-[68ch] text-sm leading-relaxed text-muted-foreground">
                {mode === "login"
                  ? "Masuk menggunakan akun terdaftar Anda untuk mengakses katalog obat, monografi klinis, dan seluruh ruang kerja kefarmasian."
                  : "Daftarkan akun Anda dengan email dan kata sandi untuk mulai mengakses katalog obat serta fitur klinis Appoteker."}
              </p>
            </div>

            {isAdminDestination ? (
              <div
                role="status"
                className="flex items-start gap-2.5 rounded-xl border border-clinical-info-border bg-clinical-info-bg px-3.5 py-3 text-xs leading-relaxed text-clinical-info-foreground"
              >
                <ShieldCheck
                  className="mt-0.5 size-4 shrink-0"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <span>
                  Anda akan diarahkan ke panel{" "}
                  <strong className="font-semibold">Moderasi Obat Admin</strong>{" "}
                  setelah masuk dengan akun berizin Admin.
                </span>
              </div>
            ) : null}

            {/* Kondisi sesi sudah aktif */}
            {!isAccountLoading && user ? (
              <div className="flex flex-col gap-4 rounded-xl border border-clinical-safe-border bg-clinical-safe-bg p-4">
                <div className="flex items-start gap-2.5">
                  <CheckCircle2
                    className="mt-0.5 size-5 shrink-0 text-clinical-safe-foreground"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <div className="flex min-w-0 flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-sm font-semibold text-foreground">
                        Sesi akun sudah aktif
                      </p>
                      {user.role === "admin" ? (
                        <Badge variant="info" className="rounded-full px-2.5">
                          Admin
                        </Badge>
                      ) : user.isProActive ? (
                        <Badge
                          variant="outline"
                          className="rounded-full border-brand-primary/30 bg-brand-primary/10 px-2.5 text-brand-primary"
                        >
                          Pro Aktif
                        </Badge>
                      ) : (
                        <Badge variant="outline" className="rounded-full px-2.5">
                          Akun Free
                        </Badge>
                      )}
                    </div>
                    <p className="truncate text-xs text-muted-foreground">
                      {user.fullName
                        ? `${user.fullName} (${user.email ?? "-"})`
                        : (user.email ?? "Akun terdaftar")}
                    </p>
                  </div>
                </div>

                <div className="flex flex-col gap-2 border-t border-clinical-safe-border/70 pt-3 sm:flex-row sm:items-center">
                  <Button asChild className="h-11 gap-2 px-4 sm:h-10">
                    <Link href={safeNext}>
                      <span>Masuk ke Ruang Kerja</span>
                      <ArrowRight
                        className="size-4"
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                    </Link>
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => void signOut()}
                    disabled={isSigningOut}
                    className="h-11 gap-2 px-4 sm:h-10"
                  >
                    <LogOut
                      className="size-4"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                    <span>
                      {isSigningOut
                        ? "Mengakhiri Sesi..."
                        : "Keluar & Ganti Akun"}
                    </span>
                  </Button>
                </div>
              </div>
            ) : pendingEmailConfirmation ? (
              <div
                role="status"
                aria-live="polite"
                className="flex flex-col gap-4 rounded-xl border border-clinical-safe-border bg-clinical-safe-bg p-4 md:p-5"
              >
                <div className="flex items-start gap-2.5">
                  <CheckCircle2
                    className="mt-0.5 size-5 shrink-0 text-clinical-safe-foreground"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <div className="flex flex-col gap-1">
                    <p className="text-sm font-semibold text-foreground">
                      Periksa kotak masuk email Anda
                    </p>
                    <p className="text-sm leading-relaxed text-muted-foreground">
                      Tautan konfirmasi pendaftaran telah dikirim ke{" "}
                      <strong className="font-medium text-foreground">
                        {pendingEmailConfirmation}
                      </strong>
                      . Buka tautan tersebut untuk mengaktifkan akun dan masuk
                      ke ruang kerja Appoteker.
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 border-t border-clinical-safe-border/70 pt-3">
                  <Button asChild className="h-11 gap-2 px-4 sm:h-10">
                    <Link href={switchHref}>
                      <span>Ke Halaman Masuk</span>
                      <ArrowRight
                        className="size-4"
                        strokeWidth={1.75}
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
                    className="flex items-start gap-2.5 rounded-xl border border-clinical-danger-border bg-clinical-danger-bg px-3.5 py-3 text-xs leading-relaxed text-clinical-danger-foreground"
                  >
                    <AlertCircle
                      className="mt-0.5 size-4 shrink-0"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                    <span>{submitError}</span>
                  </div>
                ) : null}

                {mode === "register" ? (
                  <div className="flex flex-col gap-1.5">
                    <label
                      htmlFor={`${formId}-full-name`}
                      className="text-sm font-medium text-foreground"
                    >
                      Nama Lengkap{" "}
                      <span className="font-normal text-muted-foreground">
                        (Opsional)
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
                      className="h-11 text-sm"
                    />
                    {fieldErrors.fullName ? (
                      <p
                        id={`${formId}-full-name-error`}
                        role="alert"
                        className="flex items-start gap-1.5 text-xs text-clinical-danger-foreground"
                      >
                        <AlertCircle
                          className="mt-0.5 size-3.5 shrink-0"
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />
                        <span>{fieldErrors.fullName}</span>
                      </p>
                    ) : null}
                  </div>
                ) : null}

                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor={`${formId}-email`}
                    className="text-sm font-medium text-foreground"
                  >
                    Alamat Email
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
                    className="h-11 text-sm"
                  />
                  {fieldErrors.email ? (
                    <p
                      id={`${formId}-email-error`}
                      role="alert"
                      className="flex items-start gap-1.5 text-xs text-clinical-danger-foreground"
                    >
                      <AlertCircle
                        className="mt-0.5 size-3.5 shrink-0"
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                      <span>{fieldErrors.email}</span>
                    </p>
                  ) : null}
                </div>

                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor={`${formId}-password`}
                    className="text-sm font-medium text-foreground"
                  >
                    Kata Sandi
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
                        mode === "register"
                          ? "Minimal 8 karakter"
                          : "Masukkan kata sandi Anda"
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
                      className="h-11 pr-11 text-sm"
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
                      className="absolute right-1.5 inline-flex size-9 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50"
                    >
                      {showPassword ? (
                        <EyeOff
                          className="size-4"
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />
                      ) : (
                        <Eye
                          className="size-4"
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />
                      )}
                    </button>
                  </div>
                  {fieldErrors.password ? (
                    <p
                      id={`${formId}-password-error`}
                      role="alert"
                      className="flex items-start gap-1.5 text-xs text-clinical-danger-foreground"
                    >
                      <AlertCircle
                        className="mt-0.5 size-3.5 shrink-0"
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                      <span>{fieldErrors.password}</span>
                    </p>
                  ) : mode === "register" ? (
                    <p className="text-xs text-muted-foreground">
                      Gunakan minimal{" "}
                      <span className="font-mono tabular-nums">8</span> karakter
                      agar akun Anda terlindungi.
                    </p>
                  ) : null}
                </div>

                {mode === "register" ? (
                  <div className="flex flex-col gap-1.5">
                    <label
                      htmlFor={`${formId}-confirm-password`}
                      className="text-sm font-medium text-foreground"
                    >
                      Konfirmasi Kata Sandi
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
                        placeholder="Ulangi kata sandi Anda"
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
                        className="h-11 pr-11 text-sm"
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
                        className="absolute right-1.5 inline-flex size-9 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50"
                      >
                        {showConfirmPassword ? (
                          <EyeOff
                            className="size-4"
                            strokeWidth={1.75}
                            aria-hidden="true"
                          />
                        ) : (
                          <Eye
                            className="size-4"
                            strokeWidth={1.75}
                            aria-hidden="true"
                          />
                        )}
                      </button>
                    </div>
                    {fieldErrors.confirmPassword ? (
                      <p
                        id={`${formId}-confirm-password-error`}
                        role="alert"
                        className="flex items-start gap-1.5 text-xs text-clinical-danger-foreground"
                      >
                        <AlertCircle
                          className="mt-0.5 size-3.5 shrink-0"
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />
                        <span>{fieldErrors.confirmPassword}</span>
                      </p>
                    ) : null}
                  </div>
                ) : null}

                <div className="pt-1">
                  <Button
                    type="submit"
                    disabled={isSubmitting}
                    className="h-11 w-full gap-2 px-4 text-sm font-medium"
                  >
                    {isSubmitting ? (
                      <>
                        <Loader2
                          className="size-4 animate-spin motion-reduce:animate-none"
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />
                        <span>
                          {mode === "login"
                            ? "Memverifikasi sesi akun..."
                            : "Menyiapkan akun baru..."}
                        </span>
                      </>
                    ) : (
                      <>
                        <span>
                          {mode === "login"
                            ? "Masuk ke Akun"
                            : "Buat Akun Gratis"}
                        </span>
                        <ArrowRight
                          className="size-4"
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />
                      </>
                    )}
                  </Button>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4 text-sm text-muted-foreground">
                  <span>
                    {mode === "login"
                      ? "Belum memiliki akun Appoteker?"
                      : "Sudah memiliki akun terdaftar?"}
                  </span>
                  <Link
                    href={switchHref}
                    className="font-medium text-brand-primary underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                  >
                    {mode === "login" ? "Daftar akun baru" : "Masuk di sini"}
                  </Link>
                </div>
              </form>
            )}
          </section>

          {/* Kolom Kanan: Kebijakan Akses Ruang Kerja */}
          <aside
            aria-label="Kebijakan akses akun Appoteker"
            className="flex flex-col overflow-hidden rounded-xl border border-border bg-card lg:col-span-5"
          >
            <div className="flex flex-col gap-1 border-b border-border bg-muted/25 px-5 py-4 md:px-6">
              <h2 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
                Kebijakan Akses Akun
              </h2>
              <p className="text-sm leading-relaxed text-muted-foreground">
                Seluruh modul klinis Appoteker memerlukan akun terdaftar agar
                kuota pemakaian dan keamanan sesi terjaga.
              </p>
            </div>

            <ul className="flex flex-col gap-3 p-5 md:p-6">
              <li className="flex items-start gap-3 rounded-xl border border-border bg-muted/40 p-3.5">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-card text-brand-primary">
                  <Lock
                    className="size-4"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                </span>
                <div className="flex flex-col gap-0.5">
                  <p className="text-sm font-semibold text-foreground">
                    Katalog Obat Tersimpan Bebas Kuota
                  </p>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    Setelah masuk, pencarian merek lokal dan monografi zat aktif
                    yang sudah tersedia di basis data dilayani langsung tanpa
                    memotong kuota harian.
                  </p>
                </div>
              </li>

              <li className="flex items-start gap-3 rounded-xl border border-border bg-muted/40 p-3.5">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-clinical-safe-border bg-clinical-safe-bg text-clinical-safe-foreground">
                  <KeyRound
                    className="size-4"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                </span>
                <div className="flex flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-sm font-semibold text-foreground">
                      Akun Free (Wajib BYOK)
                    </p>
                    <span className="rounded-md border border-clinical-info-border bg-clinical-info-bg px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums text-clinical-info-foreground">
                      3x/fitur/hari
                    </span>
                  </div>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    Gunakan Gemini API Key gratis pribadi dari Google AI Studio
                    langsung di browser Anda hingga{" "}
                    <span className="font-mono font-medium tabular-nums text-foreground">
                      3x
                    </span>{" "}
                    per fitur setiap hari (reset otomatis{" "}
                    <span className="font-mono font-medium tabular-nums text-foreground">
                      00:00 WIB
                    </span>
                    ). Kunci tidak pernah disimpan di server Appoteker.
                  </p>
                </div>
              </li>

              <li className="flex items-start gap-3 rounded-xl border border-border bg-muted/40 p-3.5">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-brand-primary/30 bg-brand-primary/10 text-brand-primary">
                  <ShieldCheck
                    className="size-4"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                </span>
                <div className="flex flex-col gap-0.5">
                  <p className="text-sm font-semibold text-foreground">
                    Akun Pro
                  </p>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    Bebas batas harian{" "}
                    <span className="font-mono font-medium tabular-nums text-foreground">
                      3x/fitur/hari
                    </span>{" "}
                    dan langsung siap pakai tanpa perlu menyiapkan kunci API
                    pribadi.
                  </p>
                </div>
              </li>
            </ul>
          </aside>
        </div>
      </main>
    </div>
  );
}
