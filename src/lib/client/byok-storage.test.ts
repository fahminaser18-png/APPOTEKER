import { describe, expect, it } from "vitest";
import {
  buildAiRequestHeaders,
  BYOK_HEADER_NAME,
  BYOK_STORAGE_KEY,
  clearStoredByokKey,
  getStoredByokKey,
  hasStoredByokKey,
  isValidByokKeyFormat,
  maskByokKey,
  setStoredByokKey,
  type StorageLike,
} from "@/lib/client/byok-storage";

function createMemoryStorage(): StorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
    removeItem(key: string) {
      store.delete(key);
    },
  };
}

describe("byok-storage", () => {
  it("stores, reads, detects, and clears Gemini API key strictly in browser storage", () => {
    const storage = createMemoryStorage();
    const rawKey = "  AIzaSyLocalDeviceOnlyKey_424242  ";

    expect(getStoredByokKey(storage)).toBeNull();
    expect(hasStoredByokKey(storage)).toBe(false);

    const saved = setStoredByokKey(rawKey, storage);
    expect(saved).toBe("AIzaSyLocalDeviceOnlyKey_424242");
    expect(storage.store.get(BYOK_STORAGE_KEY)).toBe(
      "AIzaSyLocalDeviceOnlyKey_424242",
    );
    expect(getStoredByokKey(storage)).toBe("AIzaSyLocalDeviceOnlyKey_424242");
    expect(hasStoredByokKey(storage)).toBe(true);

    clearStoredByokKey(storage);
    expect(getStoredByokKey(storage)).toBeNull();
    expect(hasStoredByokKey(storage)).toBe(false);
    expect(storage.store.size).toBe(0);
  });

  it("rejects empty, too short, or whitespace-containing keys", () => {
    const storage = createMemoryStorage();

    expect(isValidByokKeyFormat("")).toBe(false);
    expect(isValidByokKeyFormat("short")).toBe(false);
    expect(isValidByokKeyFormat("AIzaSy key with space")).toBe(false);
    expect(isValidByokKeyFormat("AIzaSyValidKeyFormat_1234")).toBe(true);

    expect(() => setStoredByokKey("short", storage)).toThrow();
    expect(() => setStoredByokKey("AIzaSy with spaces", storage)).toThrow();
    expect(storage.store.size).toBe(0);
  });

  it("handles missing or blocked browser storage gracefully (SSR / private mode)", () => {
    const blockedStorage: StorageLike = {
      getItem() {
        throw new Error("SecurityError: storage denied");
      },
      setItem() {
        throw new Error("SecurityError: storage denied");
      },
      removeItem() {
        throw new Error("SecurityError: storage denied");
      },
    };

    expect(getStoredByokKey(null)).toBeNull();
    expect(hasStoredByokKey(null)).toBe(false);
    expect(getStoredByokKey(blockedStorage)).toBeNull();
    expect(hasStoredByokKey(blockedStorage)).toBe(false);
    expect(() => clearStoredByokKey(blockedStorage)).not.toThrow();
    expect(() =>
      setStoredByokKey("AIzaSyValidKeyFormat_1234", null),
    ).toThrow();
  });

  it("masks API keys safely for UI display", () => {
    expect(maskByokKey("AIzaSyLocalDeviceOnlyKey_9xQ2")).toBe(
      "AIza••••••9xQ2",
    );
    expect(maskByokKey("short")).toBe("••••••••");
  });

  it("attaches x-byok-gemini-key header only when a key is locally stored", () => {
    const storage = createMemoryStorage();

    const withoutKey = buildAiRequestHeaders(
      { "Content-Type": "application/json" },
      storage,
    );
    expect(withoutKey.get("Content-Type")).toBe("application/json");
    expect(withoutKey.has(BYOK_HEADER_NAME)).toBe(false);

    setStoredByokKey("AIzaSyHeaderAttachedKey_7788", storage);
    const withKey = buildAiRequestHeaders(
      { "Content-Type": "application/json" },
      storage,
    );
    expect(withKey.get(BYOK_HEADER_NAME)).toBe("AIzaSyHeaderAttachedKey_7788");

    const explicitOverride = buildAiRequestHeaders(
      { [BYOK_HEADER_NAME]: "AIzaSyExplicitOverride_9999" },
      storage,
    );
    expect(explicitOverride.get(BYOK_HEADER_NAME)).toBe(
      "AIzaSyExplicitOverride_9999",
    );
  });
});
