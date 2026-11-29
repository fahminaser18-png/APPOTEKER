/**
 * Sanitasi target redirect `?next=...` agar aman dari open redirect dan loop login/register.
 */
export function sanitizeNextPath(
  rawNext: string | null | undefined,
  fallback = "/",
): string {
  if (!rawNext || typeof rawNext !== "string") {
    return fallback;
  }

  const trimmed = rawNext.trim();
  if (!trimmed.startsWith("/")) {
    return fallback;
  }

  // Tolak protocol-relative URL (//evil.com), backslash, atau karakter kontrol
  if (
    trimmed.startsWith("//") ||
    trimmed.startsWith("/\\") ||
    trimmed.includes("://") ||
    /[\u0000-\u001f\u007f]/.test(trimmed)
  ) {
    return fallback;
  }

  // Hindari redirect berulang ke halaman auth
  const pathnameOnly = trimmed.split(/[?#]/)[0] ?? trimmed;
  if (
    pathnameOnly === "/login" ||
    pathnameOnly === "/register" ||
    pathnameOnly === "/auth/callback"
  ) {
    return fallback;
  }

  return trimmed;
}

/**
 * Terjemahkan pesan kesalahan autentikasi ke Bahasa Indonesia yang ramah bagi apoteker & mahasiswa,
 * tanpa membocorkan istilah teknis backend/database.
 */
export function mapSupabaseAuthError(
  rawMessage: string | null | undefined,
  mode: "login" | "register",
): string {
  const msg = (rawMessage ?? "").toLowerCase();

  if (msg.includes("invalid login credentials")) {
    return "Email atau kata sandi tidak cocok. Periksa kembali lalu coba lagi.";
  }

  if (msg.includes("email not confirmed")) {
    return "Alamat email belum dikonfirmasi. Buka tautan verifikasi pada kotak masuk email Anda terlebih dahulu.";
  }

  if (
    msg.includes("user already registered") ||
    msg.includes("already been registered") ||
    msg.includes("email address is already")
  ) {
    return "Alamat email ini sudah terdaftar. Silakan masuk menggunakan akun yang sudah ada.";
  }

  if (msg.includes("password should be at least") || msg.includes("weak password")) {
    return "Kata sandi minimal 8 karakter dengan kombinasi yang lebih kuat.";
  }

  if (msg.includes("invalid email") || msg.includes("unable to validate email")) {
    return "Format alamat email tidak valid. Periksa kembali penulisan email Anda.";
  }

  if (
    msg.includes("rate limit") ||
    msg.includes("too many requests") ||
    msg.includes("for security purposes")
  ) {
    return "Terlalu banyak percobaan dalam waktu singkat. Tunggu sebentar lalu coba kembali.";
  }

  if (msg.includes("network") || msg.includes("failed to fetch")) {
    return "Koneksi ke layanan autentikasi terganggu. Periksa jaringan internet lalu coba kembali.";
  }

  return mode === "login"
    ? "Gagal masuk ke akun Anda. Periksa kembali email dan kata sandi lalu coba lagi."
    : "Pendaftaran akun belum berhasil diproses. Silakan periksa data Anda lalu coba kembali.";
}
