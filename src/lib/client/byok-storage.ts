export const BYOK_STORAGE_KEY = "appoteker_gemini_key";
export const BYOK_HEADER_NAME = "x-byok-gemini-key";
export const BYOK_STORAGE_CHANGE_EVENT = "appoteker:byok-storage-changed";

const MIN_BYOK_KEY_LENGTH = 10;
const MAX_BYOK_KEY_LENGTH = 256;

export interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

function resolveBrowserStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage !== undefined) {
    return storage;
  }
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function emitByokChangeEvent(): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.dispatchEvent(new CustomEvent(BYOK_STORAGE_CHANGE_EVENT));
  } catch {
    // Abaikan bila lingkungan tidak mendukung CustomEvent
  }
}

export function isValidByokKeyFormat(rawKey: string): boolean {
  const trimmed = rawKey.trim();
  if (
    trimmed.length < MIN_BYOK_KEY_LENGTH ||
    trimmed.length > MAX_BYOK_KEY_LENGTH
  ) {
    return false;
  }
  return !/[\s\u0000-\u001f\u007f]/.test(trimmed);
}

/**
 * Membaca Gemini API Key pribadi HANYA dari localStorage perangkat pengguna.
 * Aman dipanggil saat SSR maupun pada mode browser privat yang memblokir storage.
 */
export function getStoredByokKey(storage?: StorageLike | null): string | null {
  const target = resolveBrowserStorage(storage);
  if (!target) {
    return null;
  }

  try {
    const raw = target.getItem(BYOK_STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const trimmed = raw.trim();
    if (!isValidByokKeyFormat(trimmed)) {
      return null;
    }
    return trimmed;
  } catch {
    return null;
  }
}

export function hasStoredByokKey(storage?: StorageLike | null): boolean {
  return getStoredByokKey(storage) !== null;
}

/**
 * Menyimpan Gemini API Key pribadi HANYA ke localStorage browser perangkat pengguna.
 */
export function setStoredByokKey(
  rawKey: string,
  storage?: StorageLike | null,
): string {
  const trimmed = rawKey.trim();
  if (!isValidByokKeyFormat(trimmed)) {
    throw new Error(
      "Format kunci API Gemini tidak valid. Pastikan Anda menyalin seluruh kunci tanpa spasi tambahan.",
    );
  }

  const target = resolveBrowserStorage(storage);
  if (!target) {
    throw new Error(
      "Penyimpanan lokal browser tidak tersedia pada perangkat ini.",
    );
  }

  target.setItem(BYOK_STORAGE_KEY, trimmed);
  emitByokChangeEvent();
  return trimmed;
}

/**
 * Menghapus Gemini API Key pribadi dari localStorage browser perangkat pengguna.
 */
export function clearStoredByokKey(storage?: StorageLike | null): void {
  const target = resolveBrowserStorage(storage);
  if (!target) {
    return;
  }

  try {
    target.removeItem(BYOK_STORAGE_KEY);
    emitByokChangeEvent();
  } catch {
    // Abaikan kegagalan akses storage saat browser memblokir localStorage
  }
}

/**
 * Membuat pratinjau kunci tersamar (contoh: `AIza••••••9xQ2`) untuk ditampilkan aman di antarmuka.
 */
export function maskByokKey(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (trimmed.length <= 8) {
    return "••••••••";
  }
  return `${trimmed.slice(0, 4)}••••••${trimmed.slice(-4)}`;
}

/**
 * Membangun header permintaan AI dengan menyisipkan `x-byok-gemini-key` secara otomatis
 * apabila kunci tersimpan di perangkat pengguna.
 */
export function buildAiRequestHeaders(
  init?: HeadersInit,
  storage?: StorageLike | null,
): Headers {
  const headers = new Headers(init);
  const storedKey = getStoredByokKey(storage);
  if (storedKey && !headers.has(BYOK_HEADER_NAME)) {
    headers.set(BYOK_HEADER_NAME, storedKey);
  }
  return headers;
}

/**
 * Berlangganan perubahan kunci BYOK baik di tab yang sama maupun lintas tab browser.
 */
export function subscribeByokStorage(onChange: () => void): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }

  const handleCustomEvent = () => {
    onChange();
  };

  const handleStorageEvent = (event: StorageEvent) => {
    if (event.key === null || event.key === BYOK_STORAGE_KEY) {
      onChange();
    }
  };

  window.addEventListener(BYOK_STORAGE_CHANGE_EVENT, handleCustomEvent);
  window.addEventListener("storage", handleStorageEvent);

  return () => {
    window.removeEventListener(BYOK_STORAGE_CHANGE_EVENT, handleCustomEvent);
    window.removeEventListener("storage", handleStorageEvent);
  };
}
