"use client";

import * as React from "react";
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  BYOK_HEADER_NAME,
  isValidByokKeyFormat,
} from "@/lib/client/byok-storage";

export interface ByokSettingsModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  hasByokKey: boolean;
  maskedByokKey: string | null;
  reason?: string | null;
  onSaveVerifiedKey: (apiKey: string) => void;
  onRemoveKey: () => void;
}

export function ByokSettingsModal({
  open,
  onOpenChange,
  hasByokKey,
  maskedByokKey,
  reason,
  onSaveVerifiedKey,
  onRemoveKey,
}: ByokSettingsModalProps) {
  const inputId = React.useId();
  const errorId = React.useId();

  const [apiKeyInput, setApiKeyInput] = React.useState("");
  const [showKey, setShowKey] = React.useState(false);
  const [isVerifying, setIsVerifying] = React.useState(false);
  const [fieldError, setFieldError] = React.useState<string | null>(null);
  const [statusNotice, setStatusNotice] = React.useState<{
    tone: "safe" | "info";
    text: string;
  } | null>(null);

  const resetFormState = React.useCallback(() => {
    setApiKeyInput("");
    setShowKey(false);
    setFieldError(null);
    setStatusNotice(null);
    setIsVerifying(false);
  }, []);

  const handleOpenChange = React.useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen) {
        resetFormState();
      }
      onOpenChange(nextOpen);
    },
    [onOpenChange, resetFormState],
  );

  async function handleVerifyAndSave(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFieldError(null);
    setStatusNotice(null);

    const trimmed = apiKeyInput.trim();
    if (!trimmed) {
      setFieldError("Masukkan Gemini API key Anda terlebih dahulu");
      return;
    }

    if (!isValidByokKeyFormat(trimmed)) {
      setFieldError(
        "Format kunci tidak valid. Salin kunci lengkap dari Google AI Studio tanpa spasi tambahan.",
      );
      return;
    }

    setIsVerifying(true);

    try {
      const response = await fetch("/api/ai/byok/verify", {
        method: "POST",
        headers: {
          [BYOK_HEADER_NAME]: trimmed,
        },
        cache: "no-store",
      });

      const payload = (await response.json().catch(() => ({}))) as {
        valid?: boolean;
        message?: string;
        error?: string;
      };

      if (!response.ok || !payload.valid) {
        setFieldError(
          payload.error ??
            "Kunci API tidak dapat diverifikasi. Periksa kembali kunci Gemini Anda.",
        );
        return;
      }

      onSaveVerifiedKey(trimmed);
      setApiKeyInput("");
      setShowKey(false);
      setStatusNotice({
        tone: "safe",
        text:
          payload.message ??
          "Kunci API Gemini valid dan berhasil disimpan secara lokal di browser perangkat ini.",
      });
    } catch {
      setFieldError(
        "Koneksi terganggu saat menguji kunci API. Periksa jaringan internet lalu coba kembali.",
      );
    } finally {
      setIsVerifying(false);
    }
  }

  function handleRemove() {
    onRemoveKey();
    setApiKeyInput("");
    setFieldError(null);
    setStatusNotice({
      tone: "info",
      text: "Kunci API pribadi telah dihapus dari browser perangkat ini.",
    });
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent aria-describedby="byok-modal-description">
        <DialogHeader>
          <div className="flex flex-wrap items-baseline gap-2">
            <DialogTitle>Atur Gemini API key (BYOK)</DialogTitle>
            <span
              className={
                hasByokKey
                  ? "font-mono text-xs text-clinical-safe-foreground"
                  : "font-mono text-xs text-clinical-warning-foreground"
              }
            >
              {hasByokKey ? "BYOK aktif" : "Butuh API key"}
            </span>
          </div>
          <DialogDescription id="byok-modal-description">
            Akun Free memerlukan Gemini API key gratis pribadi dari Google AI
            Studio untuk fitur AI (kuota{" "}
            <span className="font-mono tabular-nums text-foreground">
              3x/fitur/hari
            </span>
            , reset{" "}
            <span className="font-mono tabular-nums text-foreground">
              00:00 WIB
            </span>
            )
          </DialogDescription>
        </DialogHeader>

        {reason ? (
          <div
            role="status"
            className="flex items-start gap-3 rounded-lg border border-clinical-warning-border border-l-2 border-l-clinical-warning bg-clinical-warning-bg px-4 py-3 text-xs leading-relaxed text-clinical-warning-foreground"
          >
            <AlertCircle
              className="mt-0.5 size-4 shrink-0"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <span>{reason}</span>
          </div>
        ) : null}

        {hasByokKey && maskedByokKey ? (
          <div className="flex items-center justify-between gap-3 rounded-lg border border-clinical-safe-border bg-clinical-safe-bg px-4 py-3 text-xs">
            <div className="flex min-w-0 items-center gap-2 text-clinical-safe-foreground">
              <CheckCircle2
                className="size-4 shrink-0"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <span className="font-medium">Tersimpan lokal di perangkat</span>
            </div>
            <span className="shrink-0 font-mono text-xs font-medium tabular-nums text-foreground">
              {maskedByokKey}
            </span>
          </div>
        ) : null}

        <form
          onSubmit={handleVerifyAndSave}
          className="flex flex-col gap-4"
          noValidate
        >
          <div className="flex flex-col gap-2">
            <label
              htmlFor={inputId}
              className="text-sm font-medium text-foreground"
            >
              {hasByokKey
                ? "Ganti Gemini API key"
                : "Gemini API key pribadi"}
            </label>

            <div className="relative flex items-center">
              <Input
                id={inputId}
                name="gemini-api-key"
                type={showKey ? "text" : "password"}
                value={apiKeyInput}
                onChange={(event) => {
                  setApiKeyInput(event.target.value);
                  if (fieldError) setFieldError(null);
                  if (statusNotice) setStatusNotice(null);
                }}
                placeholder="AIzaSy..."
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                disabled={isVerifying}
                aria-invalid={fieldError ? "true" : "false"}
                aria-describedby={fieldError ? errorId : undefined}
                className="h-10 pr-10 font-mono text-sm"
              />

              <button
                type="button"
                onClick={() => setShowKey((prev) => !prev)}
                aria-label={
                  showKey ? "Sembunyikan API Key" : "Tampilkan API Key"
                }
                title={showKey ? "Sembunyikan API Key" : "Tampilkan API Key"}
                disabled={isVerifying}
                className="absolute right-1 inline-flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 ease-unslop hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none disabled:opacity-50"
              >
                {showKey ? (
                  <EyeOff className="size-4" strokeWidth={1.5} aria-hidden="true" />
                ) : (
                  <Eye className="size-4" strokeWidth={1.5} aria-hidden="true" />
                )}
              </button>
            </div>

            {fieldError ? (
              <p
                id={errorId}
                role="alert"
                className="flex items-start gap-2 text-xs leading-relaxed text-clinical-danger-foreground"
              >
                <AlertCircle
                  className="mt-0.5 size-4 shrink-0"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
                <span>{fieldError}</span>
              </p>
            ) : null}

            {isVerifying ? (
              <p
                role="status"
                aria-live="polite"
                className="flex items-center gap-2 text-xs text-text-secondary"
              >
                <Loader2
                  className="size-4 animate-spin text-brand-primary motion-reduce:animate-none"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
                <span>Memeriksa keabsahan kunci ke Google Gemini...</span>
              </p>
            ) : null}

            {statusNotice ? (
              <p
                role="status"
                aria-live="polite"
                className={
                  statusNotice.tone === "safe"
                    ? "flex items-start gap-2 rounded-lg border border-clinical-safe-border bg-clinical-safe-bg px-3 py-2 text-xs leading-relaxed text-clinical-safe-foreground"
                    : "flex items-start gap-2 rounded-lg border border-border bg-muted px-3 py-2 text-xs leading-relaxed text-text-secondary"
                }
              >
                <CheckCircle2
                  className="mt-0.5 size-4 shrink-0"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
                <span>{statusNotice.text}</span>
              </p>
            ) : null}
          </div>

          {/* 3-Step Guide */}
          <div className="flex flex-col gap-3 rounded-lg border border-border bg-muted/40 p-4 text-xs leading-relaxed">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-medium text-foreground">
                Cara ambil kunci gratis
              </p>
              <a
                href="https://aistudio.google.com/apikey"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-medium text-brand-primary underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
              >
                <span>Buka Google AI Studio</span>
                <ExternalLink
                  className="size-3.5"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
              </a>
            </div>
            <ol className="flex flex-col gap-2 text-text-secondary">
              <li className="flex items-baseline gap-2">
                <span className="font-mono text-xs tabular-nums text-muted-foreground">
                  1.
                </span>
                <span>
                  Buka{" "}
                  <span className="font-medium text-foreground">
                    aistudio.google.com
                  </span>{" "}
                  lalu masuk memakai akun Google Anda
                </span>
              </li>
              <li className="flex items-baseline gap-2">
                <span className="font-mono text-xs tabular-nums text-muted-foreground">
                  2.
                </span>
                <span>
                  Buka menu{" "}
                  <span className="font-medium text-foreground">
                    Get API key
                  </span>
                  , klik{" "}
                  <span className="font-medium text-foreground">
                    Create API key
                  </span>
                  , lalu salin kuncinya
                </span>
              </li>
              <li className="flex items-baseline gap-2">
                <span className="font-mono text-xs tabular-nums text-muted-foreground">
                  3.
                </span>
                <span>
                  Tempel kunci di atas dan klik{" "}
                  <span className="font-medium text-foreground">
                    Uji &amp; simpan key
                  </span>
                </span>
              </li>
            </ol>
          </div>

          {/* Privacy Guarantee */}
          <div className="flex items-start gap-2 text-xs leading-relaxed text-text-secondary">
            <ShieldCheck
              className="mt-0.5 size-4 shrink-0 text-muted-foreground"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <p>
              Kunci API hanya tersimpan lokal di browser perangkat ini dan tidak
              pernah disimpan atau dicatat di server Appoteker.
            </p>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={handleRemove}
              disabled={!hasByokKey || isVerifying}
              className="h-10 w-full gap-2 px-4 sm:w-auto"
            >
              <Trash2 className="size-4" strokeWidth={1.5} aria-hidden="true" />
              <span>Hapus key</span>
            </Button>

            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
              <Button
                type="button"
                variant="ghost"
                onClick={() => handleOpenChange(false)}
                disabled={isVerifying}
                className="h-10 w-full px-4 sm:w-auto"
              >
                Tutup
              </Button>
              <Button
                type="submit"
                disabled={isVerifying}
                className="h-10 w-full gap-2 px-4 sm:w-auto"
              >
                {isVerifying ? (
                  <>
                    <Loader2
                      className="size-4 animate-spin motion-reduce:animate-none"
                      strokeWidth={1.5}
                      aria-hidden="true"
                    />
                    <span>Menguji kunci...</span>
                  </>
                ) : (
                  <>
                    <KeyRound
                      className="size-4"
                      strokeWidth={1.5}
                      aria-hidden="true"
                    />
                    <span>Uji &amp; simpan key</span>
                  </>
                )}
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
