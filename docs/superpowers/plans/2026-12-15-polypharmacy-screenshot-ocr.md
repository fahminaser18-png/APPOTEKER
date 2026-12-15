# Polypharmacy Progressive Batch & Screenshot E-Resep OCR Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Menghapus batas 6 obat pada Cek Interaksi (`/interaksi`) dengan mesin *progressive batch* anti-timeout Vercel (tetap 1x kuota per sesi) serta menambahkan input cepat *screenshot* resep elektronik (`Ctrl+V` global, *drag & drop*, *upload* manual) melalui Gemini Vision *stateless* dan layar konfirmasi wajib `ConfirmationDrugList`.

**Architecture:** Pemeriksaan polifarmasi menggunakan arsitektur 2-fase tanpa migrasi SQL: `POST /api/interactions/check` (`batchMode: "progressive"`) mengembalikan duplikasi + seluruh *cache hit* secara instan (< 1 detik) bersama token lanjutan bertanda tangan HMAC-SHA256 (`10 menit`, terkunci ke `userId` & `pairKeys`), lalu klien memproses sisa pasangan baru per 4 pasangan lewat `POST /api/interactions/check/batch` tanpa memotong kuota ulang. Ekstraksi *screenshot* resep berjalan di `POST /api/ai/prescription-ocr` (memori *stateless*, validasi *magic bytes* sebelum kuota `scan_resep`, auto-matching katalog lokal) dan wajib berhenti di `ConfirmationDrugList` sebelum apoteker menekan **Periksa Interaksi**.

**Tech Stack:** Next.js 16 (App Router, TypeScript `strict: true`), React 19, Tailwind CSS + `shadcn/ui` + `lucide-react`, Supabase Admin (`@supabase/supabase-js`), Vercel AI SDK (`ai@^7`, `@ai-sdk/google@^4`), Node `crypto` (`createHmac`, `timingSafeEqual`), `zod@^4`, `vitest@^5`.

## Global Constraints

- **Mandatory HITL (`AGENTS.md` §4.6):** `/api/ai/prescription-ocr` HANYA mengembalikan daftar kandidat obat ke `ConfirmationDrugList`; dilarang menjalankan analisis interaksi otomatis setelah OCR.
- **Zero Persistent PII (`AGENTS.md` §5.2):** Gambar resep diproses 100% *stateless* di memori server; dilarang menyimpan ke Supabase Storage/S3, database, atau `console.log`. UI dropzone dibuat bersih tanpa kotak/teks legal "UU PDP" sesuai arahan pengguna.
- **Strict AI Output (`AGENTS.md` §4.2):** Semua pemanggilan Gemini memakai `temperature: 0`, `maxRetries: 0`, dan skema Zod `.strip()` via `runGeminiProfileWithFallback`.
- **Hybrid BYOK & Kuota (`AGENTS.md` §5.1):** Akun Free WAJIB menyertakan header `x-byok-gemini-key` (tidak pernah fallback ke `GEMINI_API_KEY` server); kuota `scan_resep` dan `interaction_check` terpisah; `interaction_check` hanya dipotong 1x per sesi *progressive batch*.
- **Kepatuhan `DESIGN.md`:** Border 1px solid/dashed, tanpa gradasi neon/ungu, tanpa emoji pada label UI, angka & penghitung obat memakai `font-mono tabular-nums`, area sentuh mobile minimal `min-h-11`, dan maksimal 1 tombol Primary (`variant="default"`) dalam satu viewport.
- **Zero Database Migration:** Tidak membuat atau mengubah file migrasi SQL Supabase.
- **Verifikasi Wajib:** Setelah semua task selesai, jalankan `npm run typecheck`, `npm run lint`, `npm run test -- --maxWorkers=4`, dan `npm run build` — semua harus lulus tanpa error.

---

## File Structure Map

| File | Aksi | Tanggung Jawab |
| :--- | :--- | :--- |
| `src/lib/clinical/interaction-batch-token.ts` | Create | Pembuatan & verifikasi token lanjutan HMAC-SHA256 (*stateless*, 10 menit, terikat `userId` + `pairKeys`). |
| `src/lib/clinical/interaction-batch-token.test.ts` | Create | Unit test tanda tangan, expiry, lintas pengguna, dan `pairKey` ilegal. |
| `src/lib/auth/ai-access.ts` | Modify | Tambah opsi `skipQuotaConsumption?: boolean` (tetap enforce login + BYOK untuk Free). |
| `src/lib/auth/ai-access.test.ts` | Modify | Unit test `skipQuotaConsumption: true` untuk Free (tetap wajib BYOK) dan Pro. |
| `src/lib/clinical/interaction-engine.ts` | Modify | Naikkan cap schema ke 30, tambah `batchMode: "progressive"`, `PendingInteractionPair`, `computeInteractionStats`, `resolvePendingInteractionBatch`, dan ganti `.or()` cache query menjadi `.in()` anti-414. |
| `src/lib/clinical/interaction-engine.test.ts` | Modify | Unit test 13+ obat, `batchMode: "progressive"`, dan query cache `.in()`. |
| `src/app/api/interactions/check/route.ts` | Modify | Lampirkan `continuationToken` & `batchSize: 4` saat `pendingPairs.length > 0`. |
| `src/app/api/interactions/check/route.test.ts` | Modify | Perbarui batas validasi (> 30 bukan > 6) dan uji penerbitan `continuationToken`. |
| `src/app/api/interactions/check/batch/route.ts` | Create | Endpoint chunk lanjutan (1..4 pasangan) terverifikasi HMAC token + BYOK tanpa potong kuota ulang. |
| `src/app/api/interactions/check/batch/route.test.ts` | Create | Unit test `POST /api/interactions/check/batch` (401, 400, 403 token/BYOK, 200). |
| `src/lib/services/prescription-ocr.ts` | Create | Validasi magic bytes + ukuran gambar, ekstraksi Gemini Vision (`temperature: 0`, Zod `.strip()`), dan *auto-matching* katalog Supabase. |
| `src/lib/services/prescription-ocr.test.ts` | Create | Unit test validasi PNG/JPEG/WebP, parser JSON ketat, *stateless* Vision prompt, dan *auto-matching* katalog. |
| `src/app/api/ai/prescription-ocr/route.ts` | Create | Endpoint `multipart/form-data` OCR resep (validasi gambar sebelum kuota `scan_resep`, wajib HITL). |
| `src/app/api/ai/prescription-ocr/route.test.ts` | Create | Unit test endpoint OCR (401, 400/413 sebelum kuota, 403 BYOK, 429 kuota, 200). |
| `src/lib/client/prescription-image.ts` | Create | Helper clipboard `Ctrl+V`, Drag & Drop, validasi klien, dan kompresi Canvas otomatis (< 1800 px). |
| `src/lib/client/prescription-image.test.ts` | Create | Unit test ekstraksi file gambar clipboard/drop vs abaikan teks biasa. |
| `src/components/clinical/PrescriptionDropzone.tsx` | Create | Strip unggah 1px dashed bersih untuk `Ctrl+V` / Drag & Drop / Pilih Gambar (tanpa teks UU PDP). |
| `src/components/clinical/ConfirmationDrugList.tsx` | Create | Panel konfirmasi HITL *inline* dengan edit nama obat, lencana `Merek`/`Generik`/`Manual`/`Perlu cek`, hapus item, dan tombol konfirmasi. |
| `src/components/clinical/interaction-helpers.ts` | Modify | Hapus batas 6 obat di builder, tambah `addInteractionBuilderItemsBulk`, `toBuilderItemFromExtractedDrug`, `mergeBatchResultsIntoInteractionResponse`, dan pemetaan error OCR/batch. |
| `src/components/clinical/InteractionCheckerWorkspace.tsx` | Modify | Pasang listener `Ctrl+V` global, `PrescriptionDropzone`, `ConfirmationDrugList`, penghitung `x obat`, *progressive batch* loop + progress bar + tombol **Hentikan**. |
| `src/components/clinical/interaction-ui.test.tsx` | Modify | Perbarui tes batas 6 obat menjadi 13+ obat, tambah tes `mergeBatchResultsIntoInteractionResponse`, `PrescriptionDropzone`, dan `ConfirmationDrugList`. |

---

### Task 1: Token Lanjutan HMAC-SHA256 (`interaction-batch-token.ts`)

**Files:**
- Create: `src/lib/clinical/interaction-batch-token.ts`
- Test: `src/lib/clinical/interaction-batch-token.test.ts`

**Interfaces:**
- Consumes: Node built-in `node:crypto` (`createHmac`, `timingSafeEqual`).
- Produces:
  - `export const INTERACTION_BATCH_TOKEN_TTL_MS = 10 * 60 * 1000`
  - `export interface CreateInteractionBatchTokenInput { userId: string; pairKeys: readonly string[]; nowMs?: number; secret?: string }`
  - `export type InteractionBatchTokenVerifyResult = { ok: true; userId: string; expiresAt: number; allowedPairKeys: ReadonlySet<string> } | { ok: false; reason: "malformed" | "invalid_signature" | "expired" | "user_mismatch" | "pair_not_allowed" }`
  - `export function resolveInteractionBatchSecret(env?: Record<string, string | undefined>): string`
  - `export function createInteractionBatchToken(input: CreateInteractionBatchTokenInput): string`
  - `export function verifyInteractionBatchToken(params: { token: string; expectedUserId: string; requestedPairKeys: readonly string[]; nowMs?: number; secret?: string }): InteractionBatchTokenVerifyResult`

- [ ] **Step 1: Write the failing test**

Buat `src/lib/clinical/interaction-batch-token.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import {
  INTERACTION_BATCH_TOKEN_TTL_MS,
  createInteractionBatchToken,
  resolveInteractionBatchSecret,
  verifyInteractionBatchToken,
} from "@/lib/clinical/interaction-batch-token";

const TEST_SECRET = "test-hmac-secret-key-for-interaction-batch-32bytes";

describe("interaction-batch-token (HMAC-SHA256 stateless continuation)", () => {
  it("membuat dan memverifikasi token valid untuk userId dan subset pairKeys yang diizinkan", () => {
    const nowMs = Date.parse("2026-12-15T10:00:00.000Z");
    const token = createInteractionBatchToken({
      userId: "user-123",
      pairKeys: [
        "acetaminophen::warfarin",
        "captopril::spironolactone",
        "ciprofloxacin::magnesium hydroxide",
      ],
      nowMs,
      secret: TEST_SECRET,
    });

    const verified = verifyInteractionBatchToken({
      token,
      expectedUserId: "user-123",
      requestedPairKeys: ["captopril::spironolactone"],
      nowMs: nowMs + 60_000,
      secret: TEST_SECRET,
    });

    expect(verified.ok).toBe(true);
    if (verified.ok) {
      expect(verified.userId).toBe("user-123");
      expect(verified.expiresAt).toBe(nowMs + INTERACTION_BATCH_TOKEN_TTL_MS);
      expect(verified.allowedPairKeys.has("acetaminophen::warfarin")).toBe(true);
    }
  });

  it("menolak token yang kedaluwarsa, salah pengguna, signature dimanipulasi, atau pairKey di luar izin", () => {
    const nowMs = Date.parse("2026-12-15T10:00:00.000Z");
    const token = createInteractionBatchToken({
      userId: "user-123",
      pairKeys: ["acetaminophen::warfarin"],
      nowMs,
      secret: TEST_SECRET,
    });

    // Kedaluwarsa (> 10 menit)
    expect(
      verifyInteractionBatchToken({
        token,
        expectedUserId: "user-123",
        requestedPairKeys: ["acetaminophen::warfarin"],
        nowMs: nowMs + INTERACTION_BATCH_TOKEN_TTL_MS + 1,
        secret: TEST_SECRET,
      }),
    ).toEqual({ ok: false, reason: "expired" });

    // Salah user
    expect(
      verifyInteractionBatchToken({
        token,
        expectedUserId: "user-lain",
        requestedPairKeys: ["acetaminophen::warfarin"],
        nowMs: nowMs + 1_000,
        secret: TEST_SECRET,
      }),
    ).toEqual({ ok: false, reason: "user_mismatch" });

    // Pair tidak terdaftar di token
    expect(
      verifyInteractionBatchToken({
        token,
        expectedUserId: "user-123",
        requestedPairKeys: ["simvastatin::clarithromycin"],
        nowMs: nowMs + 1_000,
        secret: TEST_SECRET,
      }),
    ).toEqual({ ok: false, reason: "pair_not_allowed" });

    // Signature diubah
    const [payloadPart, sigPart] = token.split(".");
    const tamperedSig =
      (sigPart[0] === "A" ? "B" : "A") + sigPart.slice(1);
    expect(
      verifyInteractionBatchToken({
        token: `${payloadPart}.${tamperedSig}`,
        expectedUserId: "user-123",
        requestedPairKeys: ["acetaminophen::warfarin"],
        nowMs: nowMs + 1_000,
        secret: TEST_SECRET,
      }),
    ).toEqual({ ok: false, reason: "invalid_signature" });

    // Format rusak
    expect(
      verifyInteractionBatchToken({
        token: "bukan-token-valid",
        expectedUserId: "user-123",
        requestedPairKeys: ["acetaminophen::warfarin"],
        nowMs: nowMs + 1_000,
        secret: TEST_SECRET,
      }),
    ).toEqual({ ok: false, reason: "malformed" });
  });

  it("resolveInteractionBatchSecret memprioritaskan INTERACTION_BATCH_SECRET lalu SUPABASE_SERVICE_ROLE_KEY dan melempar error bila keduanya kosong", () => {
    expect(
      resolveInteractionBatchSecret({
        INTERACTION_BATCH_SECRET: "dedicated-secret",
        SUPABASE_SERVICE_ROLE_KEY: "service-role",
      }),
    ).toBe("dedicated-secret");

    expect(
      resolveInteractionBatchSecret({
        SUPABASE_SERVICE_ROLE_KEY: "service-role-fallback",
      }),
    ).toBe("service-role-fallback");

    expect(() => resolveInteractionBatchSecret({})).toThrow(
      /INTERACTION_BATCH_SECRET|SUPABASE_SERVICE_ROLE_KEY/,
    );
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/lib/clinical/interaction-batch-token.test.ts`
Expected: FAIL because `@/lib/clinical/interaction-batch-token` does not exist.

- [ ] **Step 3: Write minimal implementation**

Buat `src/lib/clinical/interaction-batch-token.ts`:

```ts
import { createHmac, timingSafeEqual } from "node:crypto";

export const INTERACTION_BATCH_TOKEN_TTL_MS = 10 * 60 * 1000;

interface InteractionBatchTokenPayload {
  v: 1;
  uid: string;
  exp: number;
  pairKeys: string[];
}

export interface CreateInteractionBatchTokenInput {
  userId: string;
  pairKeys: readonly string[];
  nowMs?: number;
  secret?: string;
}

export type InteractionBatchTokenVerifyResult =
  | {
      ok: true;
      userId: string;
      expiresAt: number;
      allowedPairKeys: ReadonlySet<string>;
    }
  | {
      ok: false;
      reason:
        | "malformed"
        | "invalid_signature"
        | "expired"
        | "user_mismatch"
        | "pair_not_allowed";
    };

export function resolveInteractionBatchSecret(
  env: Record<string, string | undefined> = process.env,
): string {
  const dedicated = env.INTERACTION_BATCH_SECRET?.trim();
  if (dedicated) return dedicated;

  const fallback = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (fallback) return fallback;

  throw new Error(
    "Konfigurasi server tidak lengkap: INTERACTION_BATCH_SECRET atau SUPABASE_SERVICE_ROLE_KEY wajib tersedia.",
  );
}

function signPayloadEncoded(payloadEncoded: string, secret: string): Buffer {
  return createHmac("sha256", secret)
    .update(`appoteker-interaction-batch-v1:${payloadEncoded}`)
    .digest();
}

export function createInteractionBatchToken(
  input: CreateInteractionBatchTokenInput,
): string {
  const secret = input.secret ?? resolveInteractionBatchSecret();
  const nowMs = input.nowMs ?? Date.now();
  const uniquePairKeys = Array.from(
    new Set(
      input.pairKeys
        .map((key) => key.trim().toLowerCase())
        .filter((key) => key.length > 0),
    ),
  );

  const payload: InteractionBatchTokenPayload = {
    v: 1,
    uid: input.userId,
    exp: nowMs + INTERACTION_BATCH_TOKEN_TTL_MS,
    pairKeys: uniquePairKeys,
  };

  const payloadEncoded = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  const sigEncoded = signPayloadEncoded(payloadEncoded, secret).toString(
    "base64url",
  );

  return `${payloadEncoded}.${sigEncoded}`;
}

export function verifyInteractionBatchToken(params: {
  token: string;
  expectedUserId: string;
  requestedPairKeys: readonly string[];
  nowMs?: number;
  secret?: string;
}): InteractionBatchTokenVerifyResult {
  const rawToken = params.token.trim();
  const dotIndex = rawToken.indexOf(".");
  if (
    dotIndex <= 0 ||
    dotIndex !== rawToken.lastIndexOf(".") ||
    dotIndex >= rawToken.length - 1
  ) {
    return { ok: false, reason: "malformed" };
  }

  const payloadEncoded = rawToken.slice(0, dotIndex);
  const sigEncoded = rawToken.slice(dotIndex + 1);

  const secret = params.secret ?? resolveInteractionBatchSecret();
  const expectedSig = signPayloadEncoded(payloadEncoded, secret);
  let actualSig: Buffer;
  try {
    actualSig = Buffer.from(sigEncoded, "base64url");
  } catch {
    return { ok: false, reason: "malformed" };
  }

  if (
    actualSig.length !== expectedSig.length ||
    !timingSafeEqual(actualSig, expectedSig)
  ) {
    return { ok: false, reason: "invalid_signature" };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(
      Buffer.from(payloadEncoded, "base64url").toString("utf8"),
    );
  } catch {
    return { ok: false, reason: "malformed" };
  }

  if (!parsed || typeof parsed !== "object") {
    return { ok: false, reason: "malformed" };
  }

  const record = parsed as Record<string, unknown>;
  if (
    record.v !== 1 ||
    typeof record.uid !== "string" ||
    typeof record.exp !== "number" ||
    !Array.isArray(record.pairKeys) ||
    !record.pairKeys.every((entry) => typeof entry === "string")
  ) {
    return { ok: false, reason: "malformed" };
  }

  const nowMs = params.nowMs ?? Date.now();
  if (nowMs > record.exp) {
    return { ok: false, reason: "expired" };
  }

  if (record.uid !== params.expectedUserId) {
    return { ok: false, reason: "user_mismatch" };
  }

  const allowedPairKeys = new Set(
    (record.pairKeys as string[]).map((key) => key.trim().toLowerCase()),
  );

  if (params.requestedPairKeys.length === 0) {
    return { ok: false, reason: "pair_not_allowed" };
  }

  for (const requested of params.requestedPairKeys) {
    if (!allowedPairKeys.has(requested.trim().toLowerCase())) {
      return { ok: false, reason: "pair_not_allowed" };
    }
  }

  return {
    ok: true,
    userId: record.uid,
    expiresAt: record.exp,
    allowedPairKeys,
  };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/lib/clinical/interaction-batch-token.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add src/lib/clinical/interaction-batch-token.ts src/lib/clinical/interaction-batch-token.test.ts
git commit -m "feat(interactions): add stateless HMAC continuation token for progressive batches"
```

---

### Task 2: Opsi `skipQuotaConsumption` pada Gatekeeper `resolveAiAccess`

**Files:**
- Modify: `src/lib/auth/ai-access.ts:83-88,339-381`
- Test: `src/lib/auth/ai-access.test.ts`

**Interfaces:**
- Consumes: `ResolveAiAccessParams` in `src/lib/auth/ai-access.ts`.
- Produces: `ResolveAiAccessParams.skipQuotaConsumption?: boolean` (defaults to `false`; when `true` on Free users with valid BYOK header, skips `consumeDailyFeatureQuota` and returns `ok: true, source: "byok", quota: null`).

- [ ] **Step 1: Write the failing test**

Tambahkan 2 test case di dalam `describe("resolveAiAccess()", ...)` pada `src/lib/auth/ai-access.test.ts` (di dekat akhir blok `resolveAiAccess`):

```ts
  it("skipQuotaConsumption: true untuk akun Free dengan BYOK valid TIDAK memotong kuota ulang tetapi tetap menolak jika BYOK kosong", async () => {
    const consumeDailyFeatureQuota = vi.fn();

    // 1. Tanpa header BYOK -> tetap ditolak 403 BYOK_REQUIRED (dilarang fallback server key)
    const denied = await resolveAiAccess(
      {
        featureKey: "interaction_check",
        request: makeRequest(),
        skipQuotaConsumption: true,
      },
      {
        getAuthenticatedUser: vi.fn(async () => ({
          id: "free-batch-1",
          email: "freebatch@apotek.id",
        })),
        getUserProfile: vi.fn(async () =>
          makeProfile({ id: "free-batch-1", tier: "free" }),
        ),
        consumeDailyFeatureQuota,
        getServerGeminiApiKey: () => "server-key-forbidden",
      },
    );

    expect(denied.ok).toBe(false);
    if (!denied.ok) {
      expect(denied.status).toBe(403);
      expect(denied.code).toBe("BYOK_REQUIRED");
    }
    expect(consumeDailyFeatureQuota).not.toHaveBeenCalled();

    // 2. Dengan header BYOK valid -> diizinkan tanpa memotong kuota harian lagi
    const allowed = await resolveAiAccess(
      {
        featureKey: "interaction_check",
        request: makeRequest({
          [BYOK_GEMINI_HEADER]: "AIzaSyFreeBatchValidKey_123",
        }),
        skipQuotaConsumption: true,
      },
      {
        getAuthenticatedUser: vi.fn(async () => ({
          id: "free-batch-1",
          email: "freebatch@apotek.id",
        })),
        getUserProfile: vi.fn(async () =>
          makeProfile({ id: "free-batch-1", tier: "free" }),
        ),
        consumeDailyFeatureQuota,
        getServerGeminiApiKey: () => "server-key-forbidden",
      },
    );

    expect(allowed).toEqual({
      ok: true,
      source: "byok",
      apiKey: "AIzaSyFreeBatchValidKey_123",
      userId: "free-batch-1",
      role: "user",
      tier: "free",
      featureKey: "interaction_check",
      quota: null,
    });
    expect(consumeDailyFeatureQuota).not.toHaveBeenCalled();
  });
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/lib/auth/ai-access.test.ts`
Expected: FAIL (`consumeDailyFeatureQuota` is called / TypeScript property `skipQuotaConsumption` does not exist).

- [ ] **Step 3: Write minimal implementation**

Edit `src/lib/auth/ai-access.ts`:
1. Tambah properti `skipQuotaConsumption?: boolean;` di `ResolveAiAccessParams`:

```ts
export interface ResolveAiAccessParams {
  featureKey: AiFeatureKey;
  request: Request;
  dailyLimit?: number;
  /**
   * Hanya boleh dipakai oleh endpoint batch lanjutan yang telah lolos verifikasi
   * HMAC continuation token agar 1 sesi pemeriksaan tidak memotong kuota berkali-kali.
   */
  skipQuotaConsumption?: boolean;
}
```

2. Sebelum langkah `#4` (`consumeDailyFeatureQuota`) di `resolveAiAccess`, tambahkan bypass kuota khusus saat `params.skipQuotaConsumption === true` (setelah login, profil, format BYOK, dan kewajiban BYOK untuk Free telah lulus 100%):

```ts
  if (params.skipQuotaConsumption) {
    return {
      ok: true,
      source: "byok",
      apiKey: byokKey,
      userId: user.id,
      role: profile.role,
      tier: "free",
      featureKey,
      quota: null,
    };
  }
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/lib/auth/ai-access.test.ts`
Expected: PASS (semua tes di `ai-access.test.ts` hijau).

- [ ] **Step 5: Commit**

```bash
git add src/lib/auth/ai-access.ts src/lib/auth/ai-access.test.ts
git commit -m "feat(auth): support skipQuotaConsumption on verified continuation batches"
```

---

### Task 3: Mesin Polifarmasi Tanpa Batas 6 Obat, Mode Progressive & Query Cache `.in()`

**Files:**
- Modify: `src/lib/clinical/interaction-engine.ts:55-150,470-605,880-905`
- Test: `src/lib/clinical/interaction-engine.test.ts`

**Interfaces:**
- Consumes: `CanonicalInteractionPair`, `resolveMissingPairsWithConcurrency`, `MAX_GROUNDING_CONCURRENCY`.
- Produces:
  - `export const MAX_INTERACTION_ITEMS_SERVER_SAFETY_CAP = 30`
  - `export const INTERACTION_PROGRESSIVE_BATCH_SIZE = 4`
  - `export const pendingInteractionPairSchema`
  - `export interface PendingInteractionPair extends CanonicalInteractionPair { drugASourceBrands: string[]; drugBSourceBrands: string[] }`
  - `interactionCheckRequestSchema` menerima `items` (min 2, max `30`) dan `batchMode?: "full" | "progressive"` (default `"full"`).
  - `InteractionCheckResponse` menambah properti opsional: `pendingPairs?: PendingInteractionPair[]; continuationToken?: string | null; batchSize?: number;`
  - `export function computeInteractionStats(params: { totalInputItems: number; totalActiveIngredients: number; totalPairsChecked: number; duplicationCount: number; interactions: readonly InteractionPairOutcome[]; cacheHits: number; cacheMisses: number }): InteractionCheckStats`
  - `export async function resolvePendingInteractionBatch(pairs: readonly PendingInteractionPair[], apiKey: string, groundingDeps: InteractionLazyCacheDeps, concurrency?: number): Promise<InteractionPairOutcome[]>`

- [ ] **Step 1: Write the failing test**

Tambahkan test baru di `src/lib/clinical/interaction-engine.test.ts`:

```ts
  it("mendukung polifarmasi 13 obat sekaligus dan batchMode='progressive' mengembalikan cache hits + duplikasi instan + pendingPairs dengan 1x resolveAiAccess", async () => {
    const thirteenDrugs = [
      { name: "Captopril" },
      { name: "Spironolactone" },
      { name: "Furosemide" },
      { name: "Amlodipine" },
      { name: "Metformin" },
      { name: "Glimepiride" },
      { name: "Simvastatin" },
      { name: "Aspirin" },
      { name: "Clopidogrel" },
      { name: "Omeprazole" },
      { name: "Paracetamol" },
      { name: "Ciprofloxacin" },
      { name: "Digoxin" },
    ];

    const parsed = interactionCheckRequestSchema.safeParse({
      items: thirteenDrugs,
      batchMode: "progressive",
    });
    expect(parsed.success).toBe(true);

    const resolveAiAccess = vi.fn(async () => ({
      apiKey: "AIzaSyProgressiveKey_123",
      quota: {
        featureKey: "interaction_check" as const,
        used: 1,
        remaining: 2,
        limit: 3,
        resetAt: "00:00 WIB",
        resetDate: "2026-12-15",
      },
    }));

    const searchTavilyDrugsCom = vi.fn(async () => ({
      status: "skipped" as const,
      results: [],
    }));

    const deps = makeEngineDeps({
      resolveAiAccess,
      fetchCachedInteractionsBatch: vi.fn(async (pairs) =>
        pairs
          .filter((p) => p.pairKey === "captopril::spironolactone")
          .map((p) =>
            makeCachedRow({
              id: 77,
              drug_a_norm: p.drugANorm,
              drug_b_norm: p.drugBNorm,
              drug_a_display: p.drugADisplay,
              drug_b_display: p.drugBDisplay,
              severity: "major",
            }),
          ),
      ),
      groundingDeps: {
        ...makeEngineDeps().groundingDeps,
        searchTavilyDrugsCom,
      },
    });

    const result = await runInteractionCheck(
      { items: thirteenDrugs, batchMode: "progressive" },
      deps,
    );

    // C(13, 2) = 78 pasangan unik: 1 cache hit, 77 pendingPairs
    expect(result.stats.totalInputItems).toBe(13);
    expect(result.stats.totalActiveIngredients).toBe(13);
    expect(result.stats.totalPairsChecked).toBe(78);
    expect(result.stats.cacheHits).toBe(1);
    expect(result.stats.cacheMisses).toBe(77);
    expect(result.interactions).toHaveLength(1);
    expect(result.interactions[0].pairKey).toBe("captopril::spironolactone");
    expect(result.pendingPairs).toHaveLength(77);
    expect(result.batchSize).toBe(INTERACTION_PROGRESSIVE_BATCH_SIZE);
    expect(result.aiAccessUsed).toBe(true);
    // Hanya 1x resolveAiAccess untuk seluruh 77 pasangan dan TIDAK mengeksekusi grounding di Fase 1
    expect(resolveAiAccess).toHaveBeenCalledTimes(1);
    expect(searchTavilyDrugsCom).not.toHaveBeenCalled();
  });

  it("fetchCachedInteractionsBatch default memakai filter .in() (bukan .or() panjang) agar polifarmasi 13+ obat tidak terkena 414 URI Too Long", async () => {
    const inCalls: Array<[string, string[]]> = [];
    const orMock = vi.fn();
    const fakeSupabase = {
      from: () => ({
        select: () => ({
          in: (col: string, vals: string[]) => {
            inCalls.push([col, vals]);
            return {
              in: (col2: string, vals2: string[]) => {
                inCalls.push([col2, vals2]);
                return Promise.resolve({ data: [], error: null });
              },
            };
          },
          or: orMock,
        }),
      }),
    };

    const defaultDeps = createDefaultInteractionEngineDeps(
      fakeSupabase as unknown as Parameters<typeof createDefaultInteractionEngineDeps>[0],
      {
        resolveAiAccess: async () => ({ apiKey: "AIzaSyTest", quota: null }),
      },
    );

    const pairs = [
      buildCanonicalInteractionPair("Captopril", "Spironolactone")!,
      buildCanonicalInteractionPair("Aspirin", "Warfarin")!,
    ];
    await defaultDeps.fetchCachedInteractionsBatch(pairs);

    expect(orMock).not.toHaveBeenCalled();
    expect(inCalls[0][0]).toBe("drug_a_norm");
    expect(inCalls[1][0]).toBe("drug_b_norm");
  });
```

Pastikan import di bagian atas `src/lib/clinical/interaction-engine.test.ts` menyertakan `INTERACTION_PROGRESSIVE_BATCH_SIZE`, `createDefaultInteractionEngineDeps`, dan `interactionCheckRequestSchema`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/lib/clinical/interaction-engine.test.ts`
Expected: FAIL (`interactionCheckRequestSchema` rejects 13 items, `INTERACTION_PROGRESSIVE_BATCH_SIZE` missing, `orMock` still called).

- [ ] **Step 3: Write minimal implementation**

Edit `src/lib/clinical/interaction-engine.ts`:
1. Tambah konstanta & schema:

```ts
export const MAX_INTERACTION_ITEMS_SERVER_SAFETY_CAP = 30;
export const INTERACTION_PROGRESSIVE_BATCH_SIZE = 4;

export const pendingInteractionPairSchema = z.object({
  drugANorm: z.string().min(2).max(160),
  drugBNorm: z.string().min(2).max(160),
  drugADisplay: z.string().min(2).max(160),
  drugBDisplay: z.string().min(2).max(160),
  drugAUsan: z.string().min(2).max(160),
  drugBUsan: z.string().min(2).max(160),
  drugASearchTerms: z.array(z.string().min(1).max(160)).min(1).max(12),
  drugBSearchTerms: z.array(z.string().min(1).max(160)).min(1).max(12),
  pairKey: z.string().min(5).max(325),
  drugASourceBrands: z.array(z.string().max(160)).max(20).default([]),
  drugBSourceBrands: z.array(z.string().max(160)).max(20).default([]),
});

export type PendingInteractionPair = z.infer<typeof pendingInteractionPairSchema>;

export const interactionCheckRequestSchema = z.object({
  items: z
    .array(interactionCheckItemSchema)
    .min(2, "Minimal 2 item obat diperlukan untuk cek interaksi.")
    .max(
      MAX_INTERACTION_ITEMS_SERVER_SAFETY_CAP,
      `Maksimal ${MAX_INTERACTION_ITEMS_SERVER_SAFETY_CAP} item obat dapat diperiksa dalam satu sesi.`,
    ),
  batchMode: z.enum(["full", "progressive"]).optional().default("full"),
});
```

2. Perluas `InteractionCheckResponse`:

```ts
export interface InteractionCheckResponse {
  resolvedIngredients: ResolvedActiveIngredientEntry[];
  unresolvedItems: UnresolvedDrugItem[];
  duplications: ActiveIngredientDuplication[];
  interactions: InteractionPairOutcome[];
  stats: InteractionCheckStats;
  aiAccessUsed: boolean;
  quota: DailyFeatureQuotaSnapshot | null;
  disclaimer: string;
  /** Diisi saat `batchMode: "progressive"` memiliki pasangan cache miss yang menunggu batch lanjutan. */
  pendingPairs?: PendingInteractionPair[];
  /** Token HMAC-SHA256 berbatas waktu untuk endpoint `/api/interactions/check/batch`. */
  continuationToken?: string | null;
  /** Ukuran batch disarankan untuk klien (default 4 pasangan per request). */
  batchSize?: number;
}
```

3. Ekstrak helper murni `computeInteractionStats()` dan `resolvePendingInteractionBatch()`:

```ts
export function computeInteractionStats(params: {
  totalInputItems: number;
  totalActiveIngredients: number;
  totalPairsChecked: number;
  duplicationCount: number;
  interactions: readonly InteractionPairOutcome[];
  cacheHits: number;
  cacheMisses: number;
}): InteractionCheckStats {
  let majorCount = 0;
  let moderateCount = 0;
  let minorCount = 0;
  let noneCount = 0;
  let unknownCount = 0;
  let unverifiedCount = 0;
  let drugsComGroundedCount = 0;
  let secondaryGroundedCount = 0;

  for (const item of params.interactions) {
    if (item.verificationStatus === "unverified") {
      unverifiedCount += 1;
      continue;
    }

    if (item.sourceTier === "drugs_com") {
      drugsComGroundedCount += 1;
    } else if (item.sourceTier === "secondary_clinical") {
      secondaryGroundedCount += 1;
    }

    switch (item.severity) {
      case "major":
        majorCount += 1;
        break;
      case "moderate":
        moderateCount += 1;
        break;
      case "minor":
        minorCount += 1;
        break;
      case "none":
        noneCount += 1;
        break;
      case "unknown":
        unknownCount += 1;
        break;
    }
  }

  return {
    totalInputItems: params.totalInputItems,
    totalActiveIngredients: params.totalActiveIngredients,
    totalPairsChecked: params.totalPairsChecked,
    duplicationCount: params.duplicationCount,
    majorCount,
    moderateCount,
    minorCount,
    noneCount,
    unknownCount,
    unverifiedCount,
    cacheHits: params.cacheHits,
    cacheMisses: params.cacheMisses,
    drugsComGroundedCount,
    secondaryGroundedCount,
  };
}

export async function resolvePendingInteractionBatch(
  pairs: readonly PendingInteractionPair[],
  apiKey: string,
  groundingDeps: InteractionLazyCacheDeps,
  concurrency: number = MAX_GROUNDING_CONCURRENCY,
): Promise<InteractionPairOutcome[]> {
  if (pairs.length === 0) return [];

  const canonicalPairs: CanonicalInteractionPair[] = pairs.map((p) => ({
    drugANorm: p.drugANorm,
    drugBNorm: p.drugBNorm,
    drugADisplay: p.drugADisplay,
    drugBDisplay: p.drugBDisplay,
    drugAUsan: p.drugAUsan,
    drugBUsan: p.drugBUsan,
    drugASearchTerms: p.drugASearchTerms,
    drugBSearchTerms: p.drugBSearchTerms,
    pairKey: p.pairKey,
  }));

  const sourceBrandsByKey = new Map(
    pairs.map((p) => [
      p.pairKey,
      { a: [...p.drugASourceBrands], b: [...p.drugBSourceBrands] },
    ]),
  );

  const grounded = await resolveMissingPairsWithConcurrency(
    canonicalPairs,
    apiKey,
    groundingDeps,
    concurrency,
  );

  return sortInteractionResults(
    grounded.map((item) => {
      const brands = sourceBrandsByKey.get(item.pairKey);
      return {
        ...item,
        drugASourceBrands: brands?.a ?? [],
        drugBSourceBrands: brands?.b ?? [],
      };
    }),
  );
}
```

4. Di `runInteractionCheck`, dukung `batchMode === "progressive"` (ketika `missingPairs.length > 0`, panggil `deps.resolveAiAccess()` 1x lalu kembalikan `pendingPairs` & `batchSize: INTERACTION_PROGRESSIVE_BATCH_SIZE` tanpa menjalankan grounding di Fase 1):

```ts
  const isProgressive = input.batchMode === "progressive";
  let aiAccessUsed = false;
  let quota: DailyFeatureQuotaSnapshot | null = null;
  let missResults: GroundedInteractionResult[] = [];
  let pendingPairs: PendingInteractionPair[] = [];

  if (missingPairs.length > 0) {
    const access = await deps.resolveAiAccess();
    aiAccessUsed = true;
    quota = access.quota;

    if (isProgressive) {
      pendingPairs = missingPairs.map((pair) => {
        const entryA = activeRegistry.get(pair.drugANorm);
        const entryB = activeRegistry.get(pair.drugBNorm);
        return {
          ...pair,
          drugASourceBrands: entryA ? [...entryA.sourceBrands] : [],
          drugBSourceBrands: entryB ? [...entryB.sourceBrands] : [],
        };
      });
    } else {
      missResults = await resolveMissingPairsWithConcurrency(
        missingPairs,
        access.apiKey,
        deps.groundingDeps,
        MAX_GROUNDING_CONCURRENCY,
      );
    }
  }
```

Lalu kembalikan `stats: computeInteractionStats(...)`, plus `...(isProgressive ? { pendingPairs, continuationToken: null, batchSize: INTERACTION_PROGRESSIVE_BATCH_SIZE } : {})`.

5. Di `createDefaultInteractionEngineDeps().fetchCachedInteractionsBatch`, ganti `.or(...)` dengan `.in("drug_a_norm", uniqueA).in("drug_b_norm", uniqueB)` (dipecah per 40 elemen agar selalu di bawah batas URL HTTP):

```ts
    async fetchCachedInteractionsBatch(pairs: CanonicalInteractionPair[]) {
      if (pairs.length === 0) return [];

      const uniqueA = Array.from(new Set(pairs.map((p) => p.drugANorm)));
      const uniqueB = Array.from(new Set(pairs.map((p) => p.drugBNorm)));
      const CHUNK_SIZE = 40;
      const rows: CachedDrugInteractionRow[] = [];

      for (let aIdx = 0; aIdx < uniqueA.length; aIdx += CHUNK_SIZE) {
        const sliceA = uniqueA.slice(aIdx, aIdx + CHUNK_SIZE);
        for (let bIdx = 0; bIdx < uniqueB.length; bIdx += CHUNK_SIZE) {
          const sliceB = uniqueB.slice(bIdx, bIdx + CHUNK_SIZE);
          const { data, error } = await supabaseAdmin
            .from("drug_interactions")
            .select(INTERACTION_CACHE_COLUMNS)
            .in("drug_a_norm", sliceA)
            .in("drug_b_norm", sliceB);

          if (error) {
            throw new Error(
              `Gagal membaca cache interaksi (drug_interactions): ${error.message}`,
            );
          }

          for (const raw of (data ?? []) as unknown as Array<Record<string, unknown>>) {
            rows.push(normalizeCachedInteractionRow(raw));
          }
        }
      }

      return rows;
    },
```

Hapus fungsi `quotePostgrestValue` jika sudah tidak dipakai agar `eslint` 0 warning.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/lib/clinical/interaction-engine.test.ts`
Expected: PASS (semua tes termasuk 13 obat & `.in()` cache lookup lulus).

- [ ] **Step 5: Commit**

```bash
git add src/lib/clinical/interaction-engine.ts src/lib/clinical/interaction-engine.test.ts
git commit -m "feat(interactions): remove 6-drug cap, add progressive mode, and use index-safe batch cache lookup"
```

---

### Task 4: Pembaruan `POST /api/interactions/check` & Endpoint Baru `POST /api/interactions/check/batch`

**Files:**
- Modify: `src/app/api/interactions/check/route.ts:100-108`
- Modify: `src/app/api/interactions/check/route.test.ts`
- Create: `src/app/api/interactions/check/batch/route.ts`
- Test: `src/app/api/interactions/check/batch/route.test.ts`

**Interfaces:**
- Consumes: `createInteractionBatchToken`, `verifyInteractionBatchToken`, `resolveAiAccess({ skipQuotaConsumption: true })`, `pendingInteractionPairSchema`, `resolvePendingInteractionBatch`, `INTERACTION_PROGRESSIVE_BATCH_SIZE`.
- Produces:
  - `POST /api/interactions/check` returns `continuationToken` & `batchSize` whenever `result.pendingPairs && result.pendingPairs.length > 0`.
  - `POST /api/interactions/check/batch` accepts `{ continuationToken: string, pairs: PendingInteractionPair[] (1..4) }` and returns `{ interactions: InteractionPairOutcome[] }`.

- [ ] **Step 1: Write the failing tests**

1. Perbarui `src/app/api/interactions/check/route.test.ts`:
   - Ubah tes batas maksimal agar menerima 13 obat dan menolak 31 obat (`MAX_INTERACTION_ITEMS_SERVER_SAFETY_CAP = 30`).
   - Tambah tes: saat `runInteractionCheck` mengembalikan `pendingPairs` (mode `progressive`), route menerbitkan `continuationToken` bertanda tangan yang valid untuk `authUser.id` dan `pairKeys` tersebut!

```ts
  it("menerbitkan continuationToken HMAC valid saat batchMode='progressive' mengembalikan pendingPairs", async () => {
    process.env.INTERACTION_BATCH_SECRET = "route-test-secret-key-32-chars";
    mockGetAuthenticatedUser.mockResolvedValue({ id: "user-progressive-1" });

    const pendingPair = {
      drugANorm: "acetaminophen",
      drugBNorm: "warfarin",
      drugADisplay: "Paracetamol",
      drugBDisplay: "Warfarin",
      drugAUsan: "Acetaminophen",
      drugBUsan: "Warfarin",
      drugASearchTerms: ["Acetaminophen", "Paracetamol"],
      drugBSearchTerms: ["Warfarin"],
      pairKey: "acetaminophen::warfarin",
      drugASourceBrands: [],
      drugBSourceBrands: [],
    };

    mockRunInteractionCheck.mockResolvedValue({
      resolvedIngredients: [],
      unresolvedItems: [],
      duplications: [],
      interactions: [],
      pendingPairs: [pendingPair],
      continuationToken: null,
      batchSize: 4,
      stats: {
        totalInputItems: 2,
        totalActiveIngredients: 2,
        totalPairsChecked: 1,
        duplicationCount: 0,
        majorCount: 0,
        moderateCount: 0,
        minorCount: 0,
        noneCount: 0,
        unknownCount: 0,
        unverifiedCount: 0,
        cacheHits: 0,
        cacheMisses: 1,
        drugsComGroundedCount: 0,
        secondaryGroundedCount: 0,
      },
      aiAccessUsed: true,
      quota: null,
      disclaimer: "Disclaimer",
    });

    const res = await POST(
      makePostRequest({
        items: [{ name: "Paracetamol" }, { name: "Warfarin" }],
        batchMode: "progressive",
      }),
    );

    expect(res.status).toBe(200);
    const json = (await res.json()) as InteractionCheckResponse;
    expect(typeof json.continuationToken).toBe("string");
    expect(json.pendingPairs).toHaveLength(1);
    expect(json.batchSize).toBe(4);
  });
```

2. Buat `src/app/api/interactions/check/batch/route.test.ts`:

```ts
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createInteractionBatchToken } from "@/lib/clinical/interaction-batch-token";
import type {
  InteractionPairOutcome,
  PendingInteractionPair,
} from "@/lib/clinical/interaction-engine";

const mockGetAuthenticatedUser = vi.fn();
const mockResolveAiAccess = vi.fn();
const mockCreateSupabaseAdminClient = vi.fn();
const mockResolvePendingInteractionBatch = vi.fn();
const mockCreateDefaultInteractionLazyCacheDeps = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  getAuthenticatedUser: (...args: unknown[]) => mockGetAuthenticatedUser(...args),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: (...args: unknown[]) =>
    mockCreateSupabaseAdminClient(...args),
}));

vi.mock("@/lib/auth/ai-access", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth/ai-access")>(
    "@/lib/auth/ai-access",
  );
  return {
    ...actual,
    resolveAiAccess: (...args: unknown[]) => mockResolveAiAccess(...args),
  };
});

vi.mock("@/lib/clinical/interaction-engine", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/clinical/interaction-engine")
  >("@/lib/clinical/interaction-engine");
  return {
    ...actual,
    resolvePendingInteractionBatch: (...args: unknown[]) =>
      mockResolvePendingInteractionBatch(...args),
  };
});

vi.mock("@/lib/services/interaction-lazy-cache", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/services/interaction-lazy-cache")
  >("@/lib/services/interaction-lazy-cache");
  return {
    ...actual,
    createDefaultInteractionLazyCacheDeps: (...args: unknown[]) =>
      mockCreateDefaultInteractionLazyCacheDeps(...args),
  };
});

import { maxDuration, POST } from "@/app/api/interactions/check/batch/route";

const SECRET = "batch-route-test-secret-32-chars!!";

const samplePendingPair: PendingInteractionPair = {
  drugANorm: "acetaminophen",
  drugBNorm: "warfarin",
  drugADisplay: "Paracetamol",
  drugBDisplay: "Warfarin",
  drugAUsan: "Acetaminophen",
  drugBUsan: "Warfarin",
  drugASearchTerms: ["Acetaminophen", "Paracetamol"],
  drugBSearchTerms: ["Warfarin"],
  pairKey: "acetaminophen::warfarin",
  drugASourceBrands: ["Sanmol"],
  drugBSourceBrands: ["Simarc-2"],
};

function makeBatchRequest(body: unknown): Request {
  return new Request("https://appoteker.id/api/interactions/check/batch", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/interactions/check/batch", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.INTERACTION_BATCH_SECRET = SECRET;
    mockCreateSupabaseAdminClient.mockReturnValue({});
    mockCreateDefaultInteractionLazyCacheDeps.mockReturnValue({});
  });

  it("mengekspor maxDuration = 60", () => {
    expect(maxDuration).toBe(60);
  });

  it("mengembalikan 401 bila belum login dan 403 INVALID_BATCH_TOKEN bila token dipalsukan/salah pasangan", async () => {
    mockGetAuthenticatedUser.mockResolvedValueOnce(null);
    const unauth = await POST(
      makeBatchRequest({
        continuationToken: "invalid.token",
        pairs: [samplePendingPair],
      }),
    );
    expect(unauth.status).toBe(401);

    mockGetAuthenticatedUser.mockResolvedValueOnce({ id: "user-1" });
    const badToken = await POST(
      makeBatchRequest({
        continuationToken: "tampered.signature",
        pairs: [samplePendingPair],
      }),
    );
    expect(badToken.status).toBe(403);
    const body = (await badToken.json()) as Record<string, unknown>;
    expect(body.code).toBe("INVALID_BATCH_TOKEN");
    expect(mockResolveAiAccess).not.toHaveBeenCalled();
  });

  it("menjalankan chunk pasangan valid dengan skipQuotaConsumption: true dan mengembalikan outcomes", async () => {
    mockGetAuthenticatedUser.mockResolvedValue({ id: "user-1" });
    const validToken = createInteractionBatchToken({
      userId: "user-1",
      pairKeys: [samplePendingPair.pairKey],
      secret: SECRET,
    });

    mockResolveAiAccess.mockResolvedValue({
      ok: true,
      source: "byok",
      apiKey: "AIzaSyFreeBatchKey_123",
      userId: "user-1",
      role: "user",
      tier: "free",
      featureKey: "interaction_check",
      quota: null,
    });

    const outcome: InteractionPairOutcome = {
      pairKey: samplePendingPair.pairKey,
      drugANorm: "acetaminophen",
      drugBNorm: "warfarin",
      drugADisplay: "Paracetamol",
      drugBDisplay: "Warfarin",
      drugASourceBrands: ["Sanmol"],
      drugBSourceBrands: ["Simarc-2"],
      severity: "moderate",
      verificationStatus: "verified",
      fromCache: false,
      summaryId: "Ringkasan uji.",
      mechanismId: "Mekanisme uji.",
      clinicalEffectId: "Dampak uji.",
      managementId: "Manajemen uji.",
      monitoringParameters: ["INR"],
      referenceLinks: [],
      primarySource: "Drugs.com",
      sourceTier: "drugs_com",
      verifiedAt: "2026-12-15T10:00:00.000Z",
    };

    mockResolvePendingInteractionBatch.mockResolvedValue([outcome]);

    const res = await POST(
      makeBatchRequest({
        continuationToken: validToken,
        pairs: [samplePendingPair],
      }),
    );

    expect(res.status).toBe(200);
    expect(mockResolveAiAccess).toHaveBeenCalledWith(
      expect.objectContaining({
        featureKey: "interaction_check",
        skipQuotaConsumption: true,
      }),
    );
    const json = (await res.json()) as { interactions: InteractionPairOutcome[] };
    expect(json.interactions).toHaveLength(1);
    expect(json.interactions[0].pairKey).toBe("acetaminophen::warfarin");
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run src/app/api/interactions/check/route.test.ts src/app/api/interactions/check/batch/route.test.ts`
Expected: FAIL (`batch/route.ts` does not exist; `route.ts` does not attach `continuationToken`).

- [ ] **Step 3: Write minimal implementation**

1. Edit `src/app/api/interactions/check/route.ts` — import `createInteractionBatchToken` dan `INTERACTION_PROGRESSIVE_BATCH_SIZE`, lalu tepat setelah `const result = await runInteractionCheck(parsed.data, deps);`:

```ts
    if (result.pendingPairs && result.pendingPairs.length > 0) {
      result.continuationToken = createInteractionBatchToken({
        userId: authUser.id,
        pairKeys: result.pendingPairs.map((pair) => pair.pairKey),
      });
      result.batchSize = INTERACTION_PROGRESSIVE_BATCH_SIZE;
    }
```

2. Buat `src/app/api/interactions/check/batch/route.ts`:

```ts
import { NextResponse } from "next/server";
import { z } from "zod";
import {
  createAiAccessErrorResponse,
  resolveAiAccess,
} from "@/lib/auth/ai-access";
import { verifyInteractionBatchToken } from "@/lib/clinical/interaction-batch-token";
import {
  INTERACTION_PROGRESSIVE_BATCH_SIZE,
  pendingInteractionPairSchema,
  resolvePendingInteractionBatch,
} from "@/lib/clinical/interaction-engine";
import {
  createDefaultInteractionLazyCacheDeps,
  isGeminiProviderAuthError,
} from "@/lib/services/interaction-lazy-cache";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getAuthenticatedUser } from "@/lib/supabase/server";

export const maxDuration = 60;

const batchCheckRequestSchema = z.object({
  continuationToken: z.string().min(10, "Token sesi batch tidak valid."),
  pairs: z
    .array(pendingInteractionPairSchema)
    .min(1, "Minimal 1 pasangan obat diperlukan.")
    .max(
      INTERACTION_PROGRESSIVE_BATCH_SIZE,
      `Maksimal ${INTERACTION_PROGRESSIVE_BATCH_SIZE} pasangan obat per batch.`,
    ),
});

export async function POST(request: Request) {
  const authUser = await getAuthenticatedUser(request);
  if (!authUser) {
    return NextResponse.json(
      {
        code: "AUTH_REQUIRED",
        action: "LOGIN",
        featureKey: "interaction_check",
        error:
          "Masuk ke akun Appoteker terlebih dahulu untuk melanjutkan pemeriksaan interaksi.",
      },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { code: "INVALID_JSON", error: "Format body JSON tidak valid." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const parsed = batchCheckRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        code: "VALIDATION_ERROR",
        error: "Permintaan batch pemeriksaan interaksi tidak valid.",
      },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const verified = verifyInteractionBatchToken({
    token: parsed.data.continuationToken,
    expectedUserId: authUser.id,
    requestedPairKeys: parsed.data.pairs.map((pair) => pair.pairKey),
  });

  if (!verified.ok) {
    return NextResponse.json(
      {
        code: "INVALID_BATCH_TOKEN",
        error:
          "Sesi pemeriksaan bertahap sudah kedaluwarsa atau tidak valid. Tekan Periksa Interaksi kembali untuk memulai sesi baru.",
      },
      { status: 403, headers: { "Cache-Control": "no-store" } },
    );
  }

  const access = await resolveAiAccess({
    featureKey: "interaction_check",
    request,
    skipQuotaConsumption: true,
  });

  if (!access.ok) {
    return createAiAccessErrorResponse(access);
  }

  try {
    const supabaseAdmin = createSupabaseAdminClient();
    const groundingDeps = createDefaultInteractionLazyCacheDeps(supabaseAdmin);

    const interactions = await resolvePendingInteractionBatch(
      parsed.data.pairs,
      access.apiKey,
      groundingDeps,
    );

    return NextResponse.json(
      { interactions },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error: unknown) {
    if (isGeminiProviderAuthError(error)) {
      return NextResponse.json(
        {
          code: "INVALID_BYOK_KEY",
          action: "OPEN_BYOK_MODAL",
          featureKey: "interaction_check",
          error:
            "Kunci API Gemini (BYOK) Anda tidak valid atau ditolak oleh Google. Perbarui kunci melalui Pengaturan API Key (BYOK).",
        },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      );
    }

    const message =
      error instanceof Error ? error.message : "Terjadi kesalahan internal.";
    console.error("[POST /api/interactions/check/batch] Error:", message);

    return NextResponse.json(
      {
        code: "INTERNAL_ERROR",
        error: "Gagal memverifikasi batch pasangan interaksi obat.",
      },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run src/app/api/interactions/check/route.test.ts src/app/api/interactions/check/batch/route.test.ts`
Expected: PASS (semua tes kedua berkas lulus).

- [ ] **Step 5: Commit**

```bash
git add src/app/api/interactions/check/route.ts src/app/api/interactions/check/route.test.ts src/app/api/interactions/check/batch/route.ts src/app/api/interactions/check/batch/route.test.ts
git commit -m "feat(interactions): add progressive continuation token and batch verification endpoint"
```

---

### Task 5: Layanan Ekstraksi Screenshot Resep Stateless & Auto-Matching (`prescription-ocr.ts`)

**Files:**
- Create: `src/lib/services/prescription-ocr.ts`
- Test: `src/lib/services/prescription-ocr.test.ts`

**Interfaces:**
- Consumes: `runGeminiProfileWithFallback`, `createGoogleGenerativeAI`, `generateText` (`ai`), `searchDrugs`, `evaluateClinicalMatch`, `normalizeDrugIngredient`, `isRecognizedLocalDrugName`, `formatStrength`.
- Produces:
  - `export const ALLOWED_PRESCRIPTION_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const`
  - `export const MAX_PRESCRIPTION_IMAGE_BYTES = 5 * 1024 * 1024`
  - `export type AllowedPrescriptionImageType = (typeof ALLOWED_PRESCRIPTION_IMAGE_TYPES)[number]`
  - `export interface ExtractedPrescriptionDrug { id: string; rawName: string; suggestedName: string; strength: string | null; dosageForm: string | null; confidence: "high" | "medium" | "low"; matchedKind: "brand" | "generic" | "manual"; productId: string | null; ingredientId: string | null; brandManufacturer: string | null; brandIngredients: Array<{ id: string; innName: string; strengthText: string | null }>; usanName: string | null; drugClass: string | null }`
  - `export interface PrescriptionOcrResult { isPrescription: boolean; items: ExtractedPrescriptionDrug[] }`
  - `export function validatePrescriptionImageBuffer(bytes: Uint8Array, declaredMimeType: string): { ok: true; mediaType: AllowedPrescriptionImageType } | { ok: false; code: "INVALID_IMAGE" | "IMAGE_TOO_LARGE"; error: string }`
  - `export function parsePrescriptionOcrJson(rawText: string): ParsedPrescriptionOcrPayload | null`
  - `export async function extractPrescriptionDrugsFromImage(input: { bytes: Uint8Array; mediaType: AllowedPrescriptionImageType; apiKey: string }, deps?: Partial<PrescriptionOcrDeps>): Promise<PrescriptionOcrResult>`

- [ ] **Step 1: Write the failing test**

Buat `src/lib/services/prescription-ocr.test.ts`:

```ts
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockGenerateText = vi.fn();

vi.mock("ai", async () => {
  const actual = await vi.importActual<typeof import("ai")>("ai");
  return {
    ...actual,
    generateText: (...args: unknown[]) => mockGenerateText(...args),
  };
});

import {
  MAX_PRESCRIPTION_IMAGE_BYTES,
  extractPrescriptionDrugsFromImage,
  parsePrescriptionOcrJson,
  validatePrescriptionImageBuffer,
} from "@/lib/services/prescription-ocr";

const PNG_HEADER = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
const JPEG_HEADER = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const WEBP_HEADER = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
]);

describe("prescription-ocr (Stateless Vision + Strict Zod + Catalog Auto-Match)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("validatePrescriptionImageBuffer memvalidasi magic bytes PNG/JPEG/WebP dan menolak file palsu atau melebihi 5 MB", () => {
    expect(validatePrescriptionImageBuffer(PNG_HEADER, "image/png")).toEqual({
      ok: true,
      mediaType: "image/png",
    });
    expect(validatePrescriptionImageBuffer(JPEG_HEADER, "image/jpeg")).toEqual({
      ok: true,
      mediaType: "image/jpeg",
    });
    expect(validatePrescriptionImageBuffer(WEBP_HEADER, "image/webp")).toEqual({
      ok: true,
      mediaType: "image/webp",
    });

    // MIME teks / file palsu dengan ekstensi png
    const fakePng = new TextEncoder().encode("<html>not an image</html>");
    const spoofed = validatePrescriptionImageBuffer(fakePng, "image/png");
    expect(spoofed.ok).toBe(false);
    if (!spoofed.ok) {
      expect(spoofed.code).toBe("INVALID_IMAGE");
    }

    // Melebihi 5 MB
    const oversized = new Uint8Array(MAX_PRESCRIPTION_IMAGE_BYTES + 1);
    oversized.set(PNG_HEADER, 0);
    const tooBig = validatePrescriptionImageBuffer(oversized, "image/png");
    expect(tooBig.ok).toBe(false);
    if (!tooBig.ok) {
      expect(tooBig.code).toBe("IMAGE_TOO_LARGE");
    }
  });

  it("parsePrescriptionOcrJson membersihkan code fence dan membuang field ekstra (.strip()) termasuk potensi PII", () => {
    const raw = `\`\`\`json
    {
      "is_prescription": true,
      "patient_name": "TIDAK BOLEH MASUK",
      "items": [
        {
          "raw_name": "Captopril 25 mg tab",
          "normalized_hint": "Captopril",
          "strength": "25 mg",
          "dosage_form": "Tablet",
          "confidence": "high",
          "extra_field": "discard"
        }
      ]
    }
    \`\`\``;

    const parsed = parsePrescriptionOcrJson(raw);
    expect(parsed).not.toBeNull();
    expect(parsed?.is_prescription).toBe(true);
    expect(parsed?.items).toHaveLength(1);
    expect(
      (parsed as Record<string, unknown> | null)?.patient_name,
    ).toBeUndefined();
    expect(
      (parsed?.items[0] as Record<string, unknown> | undefined)?.extra_field,
    ).toBeUndefined();
  });

  it("extractPrescriptionDrugsFromImage memanggil Gemini Vision dengan temperature 0 tanpa tools dan memetakan hasil ke Merek/Generik/Manual", async () => {
    mockGenerateText.mockResolvedValueOnce({
      text: JSON.stringify({
        is_prescription: true,
        items: [
          {
            raw_name: "Sanmol 500 mg",
            normalized_hint: "Sanmol",
            strength: "500 mg",
            dosage_form: "Tablet",
            confidence: "high",
          },
          {
            raw_name: "Captopril 25 mg",
            normalized_hint: "Captopril",
            strength: "25 mg",
            dosage_form: "Tablet",
            confidence: "high",
          },
          {
            raw_name: "Obat Racikan Khusus X",
            normalized_hint: null,
            strength: null,
            dosage_form: "Kapsul",
            confidence: "low",
          },
        ],
      }),
    });

    const matchCatalog = vi.fn(async (query: string) => {
      if (query.toLowerCase().includes("sanmol")) {
        return {
          matchedKind: "brand" as const,
          suggestedName: "Sanmol",
          productId: "11111111-1111-4111-8111-111111111111",
          ingredientId: null,
          brandManufacturer: "Sanbe Farma",
          brandIngredients: [
            { id: "ing-pct", innName: "Paracetamol", strengthText: "500 mg" },
          ],
          usanName: null,
          drugClass: null,
        };
      }
      if (query.toLowerCase().includes("captopril")) {
        return {
          matchedKind: "generic" as const,
          suggestedName: "Captopril",
          productId: null,
          ingredientId: "22222222-2222-4222-8222-222222222222",
          brandManufacturer: null,
          brandIngredients: [],
          usanName: "Captopril",
          drugClass: "ACE Inhibitor",
        };
      }
      return null;
    });

    const result = await extractPrescriptionDrugsFromImage(
      {
        bytes: PNG_HEADER,
        mediaType: "image/png",
        apiKey: "AIzaSyVisionKey_123",
      },
      { matchCatalog },
    );

    expect(mockGenerateText).toHaveBeenCalledTimes(1);
    const callArg = mockGenerateText.mock.calls[0][0] as Record<string, unknown>;
    expect(callArg.temperature).toBe(0);
    expect(callArg.maxRetries).toBe(0);
    expect(callArg.tools).toBeUndefined();

    expect(result.isPrescription).toBe(true);
    expect(result.items).toHaveLength(3);
    expect(result.items[0]).toMatchObject({
      matchedKind: "brand",
      suggestedName: "Sanmol",
      productId: "11111111-1111-4111-8111-111111111111",
      confidence: "high",
    });
    expect(result.items[1]).toMatchObject({
      matchedKind: "generic",
      suggestedName: "Captopril",
      ingredientId: "22222222-2222-4222-8222-222222222222",
    });
    expect(result.items[2]).toMatchObject({
      matchedKind: "manual",
      suggestedName: "Obat Racikan Khusus X",
      confidence: "low",
    });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/lib/services/prescription-ocr.test.ts`
Expected: FAIL because `@/lib/services/prescription-ocr` does not exist.

- [ ] **Step 3: Write minimal implementation**

Buat `src/lib/services/prescription-ocr.ts`:

```ts
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import type { SupabaseClient } from "@supabase/supabase-js";
import { generateText } from "ai";
import { z } from "zod";
import { formatStrength } from "@/components/clinical/clinical-helpers";
import { runGeminiProfileWithFallback } from "@/lib/ai/gemini-models";
import {
  isRecognizedLocalDrugName,
  normalizeDrugIngredient,
} from "@/lib/clinical/drug-name-aliases";
import { normalizeWhitespace } from "@/lib/drugs/normalize";
import {
  evaluateClinicalMatch,
  searchDrugs,
} from "@/lib/services/drug-search";

export const ALLOWED_PRESCRIPTION_IMAGE_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
] as const;

export type AllowedPrescriptionImageType =
  (typeof ALLOWED_PRESCRIPTION_IMAGE_TYPES)[number];

export const MAX_PRESCRIPTION_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_EXTRACTED_ITEMS = 30;
const OCR_VISION_TIMEOUT_MS = 35_000;

export interface ExtractedPrescriptionDrug {
  id: string;
  rawName: string;
  suggestedName: string;
  strength: string | null;
  dosageForm: string | null;
  confidence: "high" | "medium" | "low";
  matchedKind: "brand" | "generic" | "manual";
  productId: string | null;
  ingredientId: string | null;
  brandManufacturer: string | null;
  brandIngredients: Array<{
    id: string;
    innName: string;
    strengthText: string | null;
  }>;
  usanName: string | null;
  drugClass: string | null;
}

export interface PrescriptionOcrResult {
  isPrescription: boolean;
  items: ExtractedPrescriptionDrug[];
}

interface CatalogMatchOutcome {
  matchedKind: "brand" | "generic";
  suggestedName: string;
  productId: string | null;
  ingredientId: string | null;
  brandManufacturer: string | null;
  brandIngredients: Array<{
    id: string;
    innName: string;
    strengthText: string | null;
  }>;
  usanName: string | null;
  drugClass: string | null;
}

export interface PrescriptionOcrDeps {
  supabaseAdmin?: SupabaseClient;
  matchCatalog?: (query: string) => Promise<CatalogMatchOutcome | null>;
}

const optionalShortString = z
  .union([z.string(), z.null(), z.undefined()])
  .transform((val) => {
    if (typeof val !== "string") return null;
    const cleaned = normalizeWhitespace(val);
    return cleaned.length > 0 ? cleaned.slice(0, 120) : null;
  });

const prescriptionOcrItemSchema = z
  .object({
    raw_name: z
      .string()
      .transform((val) => normalizeWhitespace(val))
      .pipe(z.string().min(2).max(160)),
    normalized_hint: optionalShortString,
    strength: optionalShortString,
    dosage_form: optionalShortString,
    confidence: z
      .string()
      .optional()
      .transform((val) => {
        const lower = (val ?? "").trim().toLowerCase();
        if (lower === "high" || lower === "medium" || lower === "low") {
          return lower;
        }
        return "medium" as const;
      }),
  })
  .strip();

const prescriptionOcrLlmSchema = z
  .object({
    is_prescription: z.boolean(),
    items: z.array(prescriptionOcrItemSchema).max(MAX_EXTRACTED_ITEMS),
  })
  .strip();

export type ParsedPrescriptionOcrPayload = z.infer<
  typeof prescriptionOcrLlmSchema
>;

function detectImageTypeFromMagicBytes(
  bytes: Uint8Array,
): AllowedPrescriptionImageType | null {
  if (bytes.length < 4) return null;

  // PNG: 89 50 4E 47
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return "image/png";
  }

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }

  // WebP: RIFF....WEBP
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }

  return null;
}

export function validatePrescriptionImageBuffer(
  bytes: Uint8Array,
  declaredMimeType: string,
):
  | { ok: true; mediaType: AllowedPrescriptionImageType }
  | { ok: false; code: "INVALID_IMAGE" | "IMAGE_TOO_LARGE"; error: string } {
  if (bytes.byteLength === 0) {
    return {
      ok: false,
      code: "INVALID_IMAGE",
      error: "File gambar kosong. Pilih atau tempel screenshot resep yang valid.",
    };
  }

  if (bytes.byteLength > MAX_PRESCRIPTION_IMAGE_BYTES) {
    return {
      ok: false,
      code: "IMAGE_TOO_LARGE",
      error:
        "Ukuran gambar melebihi batas 5 MB. Perkecil atau potong area daftar obat pada screenshot lalu coba kembali.",
    };
  }

  const normalizedMime = declaredMimeType.trim().toLowerCase();
  const detectedType = detectImageTypeFromMagicBytes(bytes);

  if (!detectedType) {
    return {
      ok: false,
      code: "INVALID_IMAGE",
      error:
        "Format file tidak didukung. Gunakan gambar screenshot PNG, JPG, atau WebP.",
    };
  }

  if (
    normalizedMime &&
    !ALLOWED_PRESCRIPTION_IMAGE_TYPES.includes(
      normalizedMime as AllowedPrescriptionImageType,
    )
  ) {
    return {
      ok: false,
      code: "INVALID_IMAGE",
      error:
        "Format file tidak didukung. Gunakan gambar screenshot PNG, JPG, atau WebP.",
    };
  }

  return { ok: true, mediaType: detectedType };
}

function stripMarkdownCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

export function parsePrescriptionOcrJson(
  rawText: string,
): ParsedPrescriptionOcrPayload | null {
  if (!rawText || !rawText.trim()) return null;

  const cleaned = stripMarkdownCodeFences(rawText);
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(cleaned);
  } catch {
    const firstBrace = cleaned.indexOf("{");
    const lastBrace = cleaned.lastIndexOf("}");
    if (firstBrace < 0 || lastBrace <= firstBrace) {
      return null;
    }
    try {
      parsedJson = JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
    } catch {
      return null;
    }
  }

  const validated = prescriptionOcrLlmSchema.safeParse(parsedJson);
  if (!validated.success) {
    return null;
  }

  return validated.data;
}

function buildPrescriptionOcrSystemPrompt(): string {
  return [
    "Anda adalah apoteker klinis senior yang mengekstrak daftar nama obat dari screenshot resep elektronik atau foto resep medis Indonesia.",
    "ATURAN KETAT KESELAMATAN & ANTI-HALUSINASI:",
    "1. Ekstrak HANYA nama obat/sediaan farmasi yang benar-benar terlihat pada gambar (baik nama merek lokal Indonesia maupun nama generik/zat aktif).",
    "2. ABAIKAN SEPENUHNYA dan JANGAN pernah menyertakan nama pasien, nomor RM/NIK, tanggal lahir, alamat, nama dokter, kop RS/klinik, aturan pakai (signa/3x1), jumlah tablet (No. X), atau harga.",
    "3. DILARANG mengarang atau menebak obat yang tidak tertulis di gambar. Jika tulisan buram/meragukan tetapi masih bisa dibaca sebagian, masukkan bacaan terdekat dan set `confidence: 'low'`.",
    "4. Jika gambar BUKAN resep/daftar obat atau tidak ada satu pun nama obat yang terbaca, kembalikan `is_prescription: false` dan `items: []`.",
    "5. Untuk obat kombinasi dalam satu baris resep (mis. 'Co-amoxiclav 625 mg' atau 'Antasida DOEN'), pertahankan sebagai 1 item resep; jangan pisahkan aturan pakai menjadi obat.",
    "6. Kembalikan HANYA JSON murni yang valid tanpa teks pembuka/penutup.",
  ].join("\n");
}

function buildPrescriptionOcrUserPrompt(): string {
  return [
    "Baca seluruh daftar obat pada gambar resep berikut dan kembalikan JSON persis dengan format ini:",
    "{",
    '  "is_prescription": true,',
    '  "items": [',
    "    {",
    '      "raw_name": "Nama obat persis seperti tertulis pada resep (tanpa aturan pakai/jumlah)",',
    '      "normalized_hint": "Nama merek atau generik inti yang bersih tanpa kekuatan/sediaan (atau null)",',
    '      "strength": "Kekuatan sediaan bila tertulis, mis. 500 mg (atau null)",',
    '      "dosage_form": "Bentuk sediaan bila tertulis, mis. Tablet/Kapsul/Sirup (atau null)",',
    '      "confidence": "high" | "medium" | "low"',
    "    }",
    "  ]",
    "}",
  ].join("\n");
}

async function defaultMatchCatalog(
  query: string,
  supabaseAdmin?: SupabaseClient,
): Promise<CatalogMatchOutcome | null> {
  if (!supabaseAdmin) return null;

  const cleaned = normalizeWhitespace(query);
  if (cleaned.length < 2) return null;

  const [brandSettled, genericSettled] = await Promise.allSettled([
    searchDrugs(supabaseAdmin, { mode: "brand", q: cleaned, limit: 3 }),
    searchDrugs(supabaseAdmin, { mode: "generic", q: cleaned, limit: 3 }),
  ]);

  // Prioritaskan generik bila kecocokan sangat tinggi (mis. "Captopril", "Paracetamol")
  if (
    genericSettled.status === "fulfilled" &&
    genericSettled.value.mode === "generic" &&
    genericSettled.value.items.length > 0
  ) {
    const top = genericSettled.value.items[0];
    const match = evaluateClinicalMatch(
      cleaned,
      top.inn_name,
      top.similarity_score,
    );
    const matchTerm = evaluateClinicalMatch(
      cleaned,
      top.matched_term,
      top.similarity_score,
    );
    if (
      match.isStrongMatch ||
      matchTerm.isStrongMatch ||
      (top.similarity_score >= 0.72 &&
        cleaned.toLowerCase() === top.inn_name.toLowerCase())
    ) {
      return {
        matchedKind: "generic",
        suggestedName: top.inn_name,
        productId: null,
        ingredientId: top.id,
        brandManufacturer: null,
        brandIngredients: [],
        usanName: top.usan_name,
        drugClass: top.drug_class,
      };
    }
  }

  if (
    brandSettled.status === "fulfilled" &&
    brandSettled.value.mode === "brand" &&
    brandSettled.value.items.length > 0
  ) {
    const topBrand = brandSettled.value.items.find((item) => {
      if (item.ingredients.length === 0) return false;
      const evaluation = evaluateClinicalMatch(
        cleaned,
        item.brand_name,
        item.similarity_score,
      );
      return evaluation.isStrongMatch || item.similarity_score >= 0.68;
    });

    if (topBrand) {
      return {
        matchedKind: "brand",
        suggestedName: topBrand.brand_name,
        productId: topBrand.id,
        ingredientId: null,
        brandManufacturer: topBrand.manufacturer,
        brandIngredients: topBrand.ingredients.map((ing) => ({
          id: ing.id,
          innName: ing.inn_name,
          strengthText: formatStrength(ing.strength_value, ing.strength_unit),
        })),
        usanName: null,
        drugClass: null,
      };
    }
  }

  return null;
}

export async function extractPrescriptionDrugsFromImage(
  input: {
    bytes: Uint8Array;
    mediaType: AllowedPrescriptionImageType;
    apiKey: string;
  },
  deps: PrescriptionOcrDeps = {},
): Promise<PrescriptionOcrResult> {
  const google = createGoogleGenerativeAI({ apiKey: input.apiKey });

  const rawText = await runGeminiProfileWithFallback(
    "monograph",
    async ({ modelId, thinkingConfig }) => {
      const response = await generateText({
        model: google(modelId),
        temperature: 0,
        maxRetries: 0,
        system: buildPrescriptionOcrSystemPrompt(),
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: buildPrescriptionOcrUserPrompt() },
              {
                type: "image",
                image: input.bytes,
                mediaType: input.mediaType,
              },
            ],
          },
        ],
        ...(thinkingConfig
          ? {
              providerOptions: {
                google: { thinkingConfig },
              },
            }
          : {}),
        abortSignal: AbortSignal.timeout(OCR_VISION_TIMEOUT_MS),
      });

      return response.text;
    },
    { logTag: "prescription-ocr" },
  );

  const parsed = parsePrescriptionOcrJson(rawText);
  if (!parsed || !parsed.is_prescription || parsed.items.length === 0) {
    return {
      isPrescription: parsed?.is_prescription ?? false,
      items: [],
    };
  }

  // Deduplikasi baris identik case-insensitive
  const seenRaw = new Set<string>();
  const uniqueRawItems = parsed.items.filter((item) => {
    const key = (item.normalized_hint ?? item.raw_name).toLowerCase();
    if (seenRaw.has(key)) return false;
    seenRaw.add(key);
    return true;
  });

  const matcher =
    deps.matchCatalog ??
    ((query: string) => defaultMatchCatalog(query, deps.supabaseAdmin));

  const enriched: ExtractedPrescriptionDrug[] = [];
  const MATCH_CONCURRENCY = 4;

  for (let i = 0; i < uniqueRawItems.length; i += MATCH_CONCURRENCY) {
    const chunk = uniqueRawItems.slice(i, i + MATCH_CONCURRENCY);
    const resolvedChunk = await Promise.all(
      chunk.map(async (item, offset): Promise<ExtractedPrescriptionDrug> => {
        const lookupText = item.normalized_hint ?? item.raw_name;
        let matched: CatalogMatchOutcome | null = null;
        try {
          matched = await matcher(lookupText);
        } catch {
          matched = null;
        }

        if (matched) {
          return {
            id: `ocr-${i + offset}`,
            rawName: item.raw_name,
            suggestedName: matched.suggestedName,
            strength: item.strength,
            dosageForm: item.dosage_form,
            confidence: item.confidence,
            matchedKind: matched.matchedKind,
            productId: matched.productId,
            ingredientId: matched.ingredientId,
            brandManufacturer: matched.brandManufacturer,
            brandIngredients: matched.brandIngredients,
            usanName: matched.usanName,
            drugClass: matched.drugClass,
          };
        }

        const localClean = isRecognizedLocalDrugName(lookupText)
          ? (normalizeDrugIngredient(lookupText)?.displayName ?? lookupText)
          : lookupText;

        return {
          id: `ocr-${i + offset}`,
          rawName: item.raw_name,
          suggestedName: localClean,
          strength: item.strength,
          dosageForm: item.dosage_form,
          confidence: item.confidence,
          matchedKind: "manual",
          productId: null,
          ingredientId: null,
          brandManufacturer: null,
          brandIngredients: [],
          usanName: null,
          drugClass: null,
        };
      }),
    );
    enriched.push(...resolvedChunk);
  }

  return {
    isPrescription: true,
    items: enriched,
  };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/lib/services/prescription-ocr.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add src/lib/services/prescription-ocr.ts src/lib/services/prescription-ocr.test.ts
git commit -m "feat(ocr): add stateless Gemini Vision prescription extractor with catalog auto-matching"
```

---

### Task 6: Endpoint `POST /api/ai/prescription-ocr`

**Files:**
- Create: `src/app/api/ai/prescription-ocr/route.ts`
- Test: `src/app/api/ai/prescription-ocr/route.test.ts`

**Interfaces:**
- Consumes: `getAuthenticatedUser`, `validatePrescriptionImageBuffer`, `resolveAiAccess({ featureKey: "scan_resep", request })`, `extractPrescriptionDrugsFromImage`, `isGeminiProviderAuthError`.
- Produces: `POST /api/ai/prescription-ocr` (`maxDuration = 60`, `multipart/form-data` field `image`, returns `{ isPrescription, items, aiAccessUsed: true, quota }`).

- [ ] **Step 1: Write the failing test**

Buat `src/app/api/ai/prescription-ocr/route.test.ts`:

```ts
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockGetAuthenticatedUser = vi.fn();
const mockResolveAiAccess = vi.fn();
const mockCreateSupabaseAdminClient = vi.fn();
const mockExtractPrescriptionDrugsFromImage = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  getAuthenticatedUser: (...args: unknown[]) => mockGetAuthenticatedUser(...args),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: (...args: unknown[]) =>
    mockCreateSupabaseAdminClient(...args),
}));

vi.mock("@/lib/auth/ai-access", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth/ai-access")>(
    "@/lib/auth/ai-access",
  );
  return {
    ...actual,
    resolveAiAccess: (...args: unknown[]) => mockResolveAiAccess(...args),
  };
});

vi.mock("@/lib/services/prescription-ocr", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/services/prescription-ocr")
  >("@/lib/services/prescription-ocr");
  return {
    ...actual,
    extractPrescriptionDrugsFromImage: (...args: unknown[]) =>
      mockExtractPrescriptionDrugsFromImage(...args),
  };
});

import { maxDuration, POST } from "@/app/api/ai/prescription-ocr/route";

const VALID_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01]);

function makeMultipartRequest(file?: File): Request {
  const form = new FormData();
  if (file) {
    form.append("image", file);
  }
  return new Request("https://appoteker.id/api/ai/prescription-ocr", {
    method: "POST",
    body: form,
  });
}

describe("POST /api/ai/prescription-ocr", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCreateSupabaseAdminClient.mockReturnValue({});
  });

  it("mengekspor maxDuration = 60", () => {
    expect(maxDuration).toBe(60);
  });

  it("mengembalikan 401 AUTH_REQUIRED bila pengguna belum login", async () => {
    mockGetAuthenticatedUser.mockResolvedValue(null);
    const file = new File([VALID_PNG], "resep.png", { type: "image/png" });
    const res = await POST(makeMultipartRequest(file));
    expect(res.status).toBe(401);
    expect(mockResolveAiAccess).not.toHaveBeenCalled();
  });

  it("menolak file gambar tidak valid (400 INVALID_IMAGE) SEBELUM memanggil resolveAiAccess agar tidak memotong kuota", async () => {
    mockGetAuthenticatedUser.mockResolvedValue({ id: "user-1" });
    const fakeFile = new File(["bukan gambar"], "resep.png", {
      type: "image/png",
    });

    const res = await POST(makeMultipartRequest(fakeFile));
    expect(res.status).toBe(400);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.code).toBe("INVALID_IMAGE");
    expect(mockResolveAiAccess).not.toHaveBeenCalled();
    expect(mockExtractPrescriptionDrugsFromImage).not.toHaveBeenCalled();
  });

  it("memakai featureKey 'scan_resep' dan mengembalikan kandidat obat untuk ConfirmationDrugList", async () => {
    mockGetAuthenticatedUser.mockResolvedValue({ id: "user-1" });
    mockResolveAiAccess.mockResolvedValue({
      ok: true,
      source: "byok",
      apiKey: "AIzaSyScanKey_123",
      userId: "user-1",
      role: "user",
      tier: "free",
      featureKey: "scan_resep",
      quota: {
        featureKey: "scan_resep",
        used: 1,
        remaining: 2,
        limit: 3,
        resetAt: "00:00 WIB",
        resetDate: "2026-12-15",
      },
    });
    mockExtractPrescriptionDrugsFromImage.mockResolvedValue({
      isPrescription: true,
      items: [
        {
          id: "ocr-0",
          rawName: "Captopril 25 mg",
          suggestedName: "Captopril",
          strength: "25 mg",
          dosageForm: "Tablet",
          confidence: "high",
          matchedKind: "generic",
          productId: null,
          ingredientId: "22222222-2222-4222-8222-222222222222",
          brandManufacturer: null,
          brandIngredients: [],
          usanName: "Captopril",
          drugClass: "ACE Inhibitor",
        },
      ],
    });

    const file = new File([VALID_PNG], "resep.png", { type: "image/png" });
    const res = await POST(makeMultipartRequest(file));

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(mockResolveAiAccess).toHaveBeenCalledWith(
      expect.objectContaining({ featureKey: "scan_resep" }),
    );
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.isPrescription).toBe(true);
    expect(json.aiAccessUsed).toBe(true);
    expect(Array.isArray(json.items)).toBe(true);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/app/api/ai/prescription-ocr/route.test.ts`
Expected: FAIL because `src/app/api/ai/prescription-ocr/route.ts` does not exist.

- [ ] **Step 3: Write minimal implementation**

Buat `src/app/api/ai/prescription-ocr/route.ts`:

```ts
import { NextResponse } from "next/server";
import {
  createAiAccessErrorResponse,
  resolveAiAccess,
} from "@/lib/auth/ai-access";
import { isGeminiProviderAuthError } from "@/lib/services/interaction-lazy-cache";
import {
  extractPrescriptionDrugsFromImage,
  validatePrescriptionImageBuffer,
} from "@/lib/services/prescription-ocr";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getAuthenticatedUser } from "@/lib/supabase/server";

export const maxDuration = 60;

export async function POST(request: Request) {
  const authUser = await getAuthenticatedUser(request);
  if (!authUser) {
    return NextResponse.json(
      {
        code: "AUTH_REQUIRED",
        action: "LOGIN",
        featureKey: "scan_resep",
        error:
          "Masuk ke akun Appoteker terlebih dahulu untuk membaca screenshot resep.",
      },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return NextResponse.json(
      {
        code: "INVALID_IMAGE",
        error: "Permintaan unggah gambar tidak valid.",
      },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const entry = formData.get("image");
  if (!(entry instanceof File)) {
    return NextResponse.json(
      {
        code: "INVALID_IMAGE",
        error: "Tidak ada gambar resep yang diterima.",
      },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  // Validasi file 100% di memori SEBELUM resolveAiAccess agar file rusak tidak memotong kuota
  const bytes = new Uint8Array(await entry.arrayBuffer());
  const validation = validatePrescriptionImageBuffer(bytes, entry.type);
  if (!validation.ok) {
    return NextResponse.json(
      {
        code: validation.code,
        error: validation.error,
      },
      {
        status: validation.code === "IMAGE_TOO_LARGE" ? 413 : 400,
        headers: { "Cache-Control": "no-store" },
      },
    );
  }

  const access = await resolveAiAccess({
    featureKey: "scan_resep",
    request,
  });

  if (!access.ok) {
    return createAiAccessErrorResponse(access);
  }

  try {
    const supabaseAdmin = createSupabaseAdminClient();
    const extracted = await extractPrescriptionDrugsFromImage(
      {
        bytes,
        mediaType: validation.mediaType,
        apiKey: access.apiKey,
      },
      { supabaseAdmin },
    );

    // WAJIB HITL (AGENTS.md): kembalikan HANYA daftar kandidat obat untuk ConfirmationDrugList
    return NextResponse.json(
      {
        isPrescription: extracted.isPrescription,
        items: extracted.items,
        aiAccessUsed: true,
        quota: access.quota,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error: unknown) {
    if (isGeminiProviderAuthError(error)) {
      return NextResponse.json(
        {
          code: "INVALID_BYOK_KEY",
          action: "OPEN_BYOK_MODAL",
          featureKey: "scan_resep",
          error:
            "Kunci API Gemini (BYOK) Anda tidak valid atau ditolak oleh Google. Perbarui kunci melalui Pengaturan API Key (BYOK).",
        },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      );
    }

    const message =
      error instanceof Error ? error.message : "Terjadi kesalahan internal.";
    console.error("[POST /api/ai/prescription-ocr] Error:", message);

    return NextResponse.json(
      {
        code: "INTERNAL_ERROR",
        error:
          "Gagal membaca daftar obat dari screenshot resep. Coba ambil gambar lebih jelas atau tambahkan obat secara manual.",
      },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/app/api/ai/prescription-ocr/route.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/app/api/ai/prescription-ocr/route.ts src/app/api/ai/prescription-ocr/route.test.ts
git commit -m "feat(ocr): add stateless POST /api/ai/prescription-ocr endpoint with pre-quota image validation"
```

---

### Task 7: Helper Intake Gambar Browser (`Ctrl+V`, Drag & Drop, Kompresi) (`prescription-image.ts`)

**Files:**
- Create: `src/lib/client/prescription-image.ts`
- Test: `src/lib/client/prescription-image.test.ts`

**Interfaces:**
- Consumes: Web `File` / `DataTransfer` interfaces.
- Produces:
  - `export const CLIENT_ALLOWED_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const`
  - `export const CLIENT_MAX_RAW_IMAGE_BYTES = 12 * 1024 * 1024`
  - `export function extractImageFileFromClipboardData(clipboardData: Pick<DataTransfer, "items" | "files"> | null | undefined): File | null`
  - `export function extractImageFileFromDataTransfer(dataTransfer: Pick<DataTransfer, "files" | "items"> | null | undefined): File | null`
  - `export function validateClientPrescriptionFile(file: File): { ok: true } | { ok: false; error: string }`
  - `export async function preparePrescriptionImageForUpload(file: File): Promise<File>`

- [ ] **Step 1: Write the failing test**

Buat `src/lib/client/prescription-image.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import {
  CLIENT_MAX_RAW_IMAGE_BYTES,
  extractImageFileFromClipboardData,
  extractImageFileFromDataTransfer,
  validateClientPrescriptionFile,
} from "@/lib/client/prescription-image";

describe("prescription-image client helpers", () => {
  it("extractImageFileFromClipboardData menangkap gambar dari clipboard dan mengabaikan paste teks biasa", () => {
    const imgFile = new File([new Uint8Array([1, 2, 3])], "screenshot.png", {
      type: "image/png",
    });

    const clipboardWithImage = {
      items: [
        {
          kind: "string",
          type: "text/plain",
          getAsFile: () => null,
        },
        {
          kind: "file",
          type: "image/png",
          getAsFile: () => imgFile,
        },
      ] as unknown as DataTransferItemList,
      files: [imgFile] as unknown as FileList,
    };

    expect(extractImageFileFromClipboardData(clipboardWithImage)).toBe(imgFile);

    const clipboardTextOnly = {
      items: [
        {
          kind: "string",
          type: "text/plain",
          getAsFile: () => null,
        },
      ] as unknown as DataTransferItemList,
      files: [] as unknown as FileList,
    };

    expect(extractImageFileFromClipboardData(clipboardTextOnly)).toBeNull();
  });

  it("extractImageFileFromDataTransfer mengembalikan gambar pertama dan menolak non-gambar", () => {
    const pdfFile = new File(["%PDF"], "resep.pdf", {
      type: "application/pdf",
    });
    const jpgFile = new File([new Uint8Array([0xff, 0xd8])], "resep.jpg", {
      type: "image/jpeg",
    });

    expect(
      extractImageFileFromDataTransfer({
        files: [pdfFile, jpgFile] as unknown as FileList,
        items: [] as unknown as DataTransferItemList,
      }),
    ).toBe(jpgFile);

    expect(
      extractImageFileFromDataTransfer({
        files: [pdfFile] as unknown as FileList,
        items: [] as unknown as DataTransferItemList,
      }),
    ).toBeNull();
  });

  it("validateClientPrescriptionFile memvalidasi MIME dan batas ukuran mentah", () => {
    const valid = new File([new Uint8Array(100)], "ok.webp", {
      type: "image/webp",
    });
    expect(validateClientPrescriptionFile(valid)).toEqual({ ok: true });

    const unsupported = new File([new Uint8Array(100)], "doc.pdf", {
      type: "application/pdf",
    });
    expect(validateClientPrescriptionFile(unsupported).ok).toBe(false);

    const huge = new File(
      [new Uint8Array(CLIENT_MAX_RAW_IMAGE_BYTES + 1)],
      "huge.png",
      { type: "image/png" },
    );
    expect(validateClientPrescriptionFile(huge).ok).toBe(false);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/lib/client/prescription-image.test.ts`
Expected: FAIL because `@/lib/client/prescription-image` does not exist.

- [ ] **Step 3: Write minimal implementation**

Buat `src/lib/client/prescription-image.ts`:

```ts
export const CLIENT_ALLOWED_IMAGE_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
] as const;

export const CLIENT_MAX_RAW_IMAGE_BYTES = 12 * 1024 * 1024;
const CLIENT_COMPRESS_THRESHOLD_BYTES = 1.5 * 1024 * 1024;
const CLIENT_MAX_DIMENSION_PX = 1800;

export function extractImageFileFromClipboardData(
  clipboardData: Pick<DataTransfer, "items" | "files"> | null | undefined,
): File | null {
  if (!clipboardData) return null;

  if (clipboardData.items) {
    for (let i = 0; i < clipboardData.items.length; i++) {
      const item = clipboardData.items[i];
      if (item && item.kind === "file" && item.type.startsWith("image/")) {
        const file = item.getAsFile();
        if (file) return file;
      }
    }
  }

  if (clipboardData.files) {
    for (let i = 0; i < clipboardData.files.length; i++) {
      const file = clipboardData.files[i];
      if (file && file.type.startsWith("image/")) {
        return file;
      }
    }
  }

  return null;
}

export function extractImageFileFromDataTransfer(
  dataTransfer: Pick<DataTransfer, "files" | "items"> | null | undefined,
): File | null {
  if (!dataTransfer) return null;

  if (dataTransfer.files) {
    for (let i = 0; i < dataTransfer.files.length; i++) {
      const file = dataTransfer.files[i];
      if (file && file.type.startsWith("image/")) {
        return file;
      }
    }
  }

  return extractImageFileFromClipboardData(dataTransfer);
}

export function validateClientPrescriptionFile(
  file: File,
): { ok: true } | { ok: false; error: string } {
  const mime = file.type.trim().toLowerCase();
  if (
    !CLIENT_ALLOWED_IMAGE_TYPES.includes(
      mime as (typeof CLIENT_ALLOWED_IMAGE_TYPES)[number],
    )
  ) {
    return {
      ok: false,
      error: "Format gambar harus berupa PNG, JPG, atau WebP.",
    };
  }

  if (file.size === 0) {
    return {
      ok: false,
      error: "File gambar kosong. Coba tempel atau pilih screenshot lain.",
    };
  }

  if (file.size > CLIENT_MAX_RAW_IMAGE_BYTES) {
    return {
      ok: false,
      error: "Ukuran gambar terlalu besar (maksimal 12 MB).",
    };
  }

  return { ok: true };
}

/**
 * Memperkecil foto/screenshot beresolusi sangat besar di sisi browser via Canvas
 * agar tetap di bawah batas payload Vercel (4,5 MB) dan cepat dibaca Gemini Vision.
 * Screenshot e-resep berukuran ringkas (< 1,5 MB) dikirim langsung tanpa re-encode.
 */
export async function preparePrescriptionImageForUpload(
  file: File,
): Promise<File> {
  if (
    typeof window === "undefined" ||
    typeof document === "undefined" ||
    file.size <= CLIENT_COMPRESS_THRESHOLD_BYTES
  ) {
    return file;
  }

  try {
    const objectUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error("Gagal memuat gambar"));
        el.src = objectUrl;
      });

      const maxSide = Math.max(img.naturalWidth, img.naturalHeight);
      const scale =
        maxSide > CLIENT_MAX_DIMENSION_PX ? CLIENT_MAX_DIMENSION_PX / maxSide : 1;
      const targetWidth = Math.max(1, Math.round(img.naturalWidth * scale));
      const targetHeight = Math.max(1, Math.round(img.naturalHeight * scale));

      const canvas = document.createElement("canvas");
      canvas.width = targetWidth;
      canvas.height = targetHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) return file;

      ctx.drawImage(img, 0, 0, targetWidth, targetHeight);

      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((out) => resolve(out), "image/jpeg", 0.85),
      );
      if (!blob || blob.size >= file.size) {
        return file;
      }

      const baseName = file.name.replace(/\.[^.]+$/, "") || "resep";
      return new File([blob], `${baseName}.jpg`, { type: "image/jpeg" });
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  } catch {
    return file;
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/lib/client/prescription-image.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add src/lib/client/prescription-image.ts src/lib/client/prescription-image.test.ts
git commit -m "feat(ocr): add browser clipboard paste, drag-and-drop, and canvas compression helpers"
```

---

### Task 8: Helper Polifarmasi + Komponen `PrescriptionDropzone` & `ConfirmationDrugList` (HITL)

**Files:**
- Modify: `src/components/clinical/interaction-helpers.ts:20-235,510-796`
- Create: `src/components/clinical/PrescriptionDropzone.tsx`
- Create: `src/components/clinical/ConfirmationDrugList.tsx`
- Test: `src/components/clinical/interaction-ui.test.tsx`

**Interfaces:**
- Consumes: `ExtractedPrescriptionDrug`, `computeInteractionStats`, `sortInteractionResults`, `MAX_INTERACTION_ITEMS_SERVER_SAFETY_CAP`.
- Produces:
  - `interaction-helpers.ts`:
    - `addInteractionBuilderItem` tidak lagi menolak di angka 6 obat (menggunakan batas keamanan server `MAX_INTERACTION_ITEMS_SERVER_SAFETY_CAP = 30`).
    - `export function addInteractionBuilderItemsBulk(current: readonly InteractionBuilderItem[], candidates: readonly InteractionBuilderItem[], mode?: "append" | "replace"): { items: InteractionBuilderItem[]; addedCount: number; skippedDuplicateCount: number; truncatedByCapCount: number }`
    - `export function toBuilderItemFromExtractedDrug(drug: ExtractedPrescriptionDrug): InteractionBuilderItem | null`
    - `export function mergeBatchResultsIntoInteractionResponse(current: InteractionCheckResponse, batchOutcomes: readonly InteractionPairOutcome[]): InteractionCheckResponse`
  - `PrescriptionDropzone`: props `{ disabled?: boolean; isExtracting?: boolean; onFileSelected: (file: File) => void; errorMessage?: string | null }`
  - `ConfirmationDrugList`: props `{ items: ExtractedPrescriptionDrug[]; existingDrugCount: number; onConfirmAppend: (items: ExtractedPrescriptionDrug[]) => void; onConfirmReplace: (items: ExtractedPrescriptionDrug[]) => void; onCancel: () => void }`

- [ ] **Step 1: Write the failing tests**

Perbarui dan tambahkan test di `src/components/clinical/interaction-ui.test.tsx`:
1. Perbarui test batas 6 obat menjadi mendukung **13 obat polifarmasi** tanpa ditolak di obat ke-7.
2. Tambah test untuk `toBuilderItemFromExtractedDrug`, `addInteractionBuilderItemsBulk`, `mergeBatchResultsIntoInteractionResponse`, render `PrescriptionDropzone` (memastikan TIDAK memuat kata "UU PDP"), dan render `ConfirmationDrugList` (menampilkan lencana `Merek`/`Generik`/`Manual`, lencana `Perlu cek` pada confidence `low`, dan tombol `Tambahkan ke Daftar`).

```ts
  it("mendukung penambahan 13+ obat polifarmasi tanpa batas 6 obat serta menggabungkan hasil batch progresif secara akurat", () => {
    let list: InteractionBuilderItem[] = [];
    for (let i = 1; i <= 13; i++) {
      const added = addInteractionBuilderItem(
        list,
        buildManualBuilderItem(`Obat Polifarmasi ${i}`)!,
      );
      expect(added.ok).toBe(true);
      if (added.ok) list = added.items;
    }
    expect(list).toHaveLength(13);

    // Uji mergeBatchResultsIntoInteractionResponse
    const initial: InteractionCheckResponse = {
      resolvedIngredients: [],
      unresolvedItems: [],
      duplications: [],
      interactions: [sampleModerateSecondary],
      pendingPairs: [],
      stats: {
        totalInputItems: 3,
        totalActiveIngredients: 3,
        totalPairsChecked: 2,
        duplicationCount: 0,
        majorCount: 0,
        moderateCount: 1,
        minorCount: 0,
        noneCount: 0,
        unknownCount: 0,
        unverifiedCount: 0,
        cacheHits: 1,
        cacheMisses: 1,
        drugsComGroundedCount: 0,
        secondaryGroundedCount: 1,
      },
      aiAccessUsed: true,
      quota: null,
      disclaimer: "Disclaimer",
    };

    const merged = mergeBatchResultsIntoInteractionResponse(initial, [
      sampleMajorDrugsCom,
    ]);
    expect(merged.interactions).toHaveLength(2);
    // Major otomatis naik ke indeks 0 di atas Moderate
    expect(merged.interactions[0].severity).toBe("major");
    expect(merged.stats.majorCount).toBe(1);
    expect(merged.stats.moderateCount).toBe(1);
    expect(merged.stats.drugsComGroundedCount).toBe(1);
  });

  it("merender PrescriptionDropzone bersih (tanpa teks UU PDP) dan ConfirmationDrugList HITL dengan lencana 'Perlu cek'", () => {
    const dropzoneHtml = renderToStaticMarkup(
      React.createElement(PrescriptionDropzone, {
        onFileSelected: vi.fn(),
      }),
    );
    expect(dropzoneHtml).toContain("Ctrl+V");
    expect(dropzoneHtml).toContain("Pilih Gambar");
    expect(dropzoneHtml.toLowerCase()).not.toContain("uu pdp");

    const confirmHtml = renderToStaticMarkup(
      React.createElement(ConfirmationDrugList, {
        items: [
          {
            id: "ocr-0",
            rawName: "Sanmol 500 mg",
            suggestedName: "Sanmol",
            strength: "500 mg",
            dosageForm: "Tablet",
            confidence: "high",
            matchedKind: "brand",
            productId: "11111111-1111-4111-8111-111111111111",
            ingredientId: null,
            brandManufacturer: "Sanbe Farma",
            brandIngredients: [
              { id: "pct", innName: "Paracetamol", strengthText: "500 mg" },
            ],
            usanName: null,
            drugClass: null,
          },
          {
            id: "ocr-1",
            rawName: "Amoxilin?",
            suggestedName: "Amoxilin?",
            strength: null,
            dosageForm: null,
            confidence: "low",
            matchedKind: "manual",
            productId: null,
            ingredientId: null,
            brandManufacturer: null,
            brandIngredients: [],
            usanName: null,
            drugClass: null,
          },
        ],
        existingDrugCount: 2,
        onConfirmAppend: vi.fn(),
        onConfirmReplace: vi.fn(),
        onCancel: vi.fn(),
      }),
    );

    expect(confirmHtml).toContain("Konfirmasi Obat Hasil Bacaan");
    expect(confirmHtml).toContain("Sanmol");
    expect(confirmHtml).toContain("Perlu cek");
    expect(confirmHtml).toContain("Tambahkan ke Daftar");
    expect(confirmHtml).toContain("Ganti Daftar");
  });
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/components/clinical/interaction-ui.test.tsx`
Expected: FAIL (`PrescriptionDropzone`, `ConfirmationDrugList`, `mergeBatchResultsIntoInteractionResponse` not found; 7th drug rejected).

- [ ] **Step 3: Write minimal implementation**

1. Edit `src/components/clinical/interaction-helpers.ts`:
   - Ganti `export const MAX_INTERACTION_DRUGS = 6;` menjadi `export const MAX_INTERACTION_DRUGS = MAX_INTERACTION_ITEMS_SERVER_SAFETY_CAP;` (diimpor dari `@/lib/clinical/interaction-engine` = `30`, sekaligus menjaga ekspor kompatibel!).
   - Tambah `toBuilderItemFromExtractedDrug`, `addInteractionBuilderItemsBulk`, dan `mergeBatchResultsIntoInteractionResponse`:

```ts
export function toBuilderItemFromExtractedDrug(
  drug: ExtractedPrescriptionDrug,
): InteractionBuilderItem | null {
  const cleanedName = normalizeWhitespace(drug.suggestedName);
  if (cleanedName.length < 2) return null;

  if (drug.matchedKind === "brand" && drug.productId) {
    return {
      key: `brand:${drug.productId}`,
      kind: "brand",
      productId: drug.productId,
      label: cleanedName,
      manufacturer: drug.brandManufacturer,
      dosageForm: drug.dosageForm,
      ingredients: drug.brandIngredients,
    };
  }

  if (drug.matchedKind === "generic" && drug.ingredientId) {
    return {
      key: `generic:${drug.ingredientId}`,
      kind: "generic",
      ingredientId: drug.ingredientId,
      label: cleanedName,
      usanName: drug.usanName,
      drugClass: drug.drugClass,
    };
  }

  return buildManualBuilderItem(cleanedName);
}

export function addInteractionBuilderItemsBulk(
  current: readonly InteractionBuilderItem[],
  candidates: readonly InteractionBuilderItem[],
  mode: "append" | "replace" = "append",
): {
  items: InteractionBuilderItem[];
  addedCount: number;
  skippedDuplicateCount: number;
  truncatedByCapCount: number;
} {
  const next = mode === "replace" ? [] : [...current];
  const existing = new Set(next.map((item) => item.key));
  let addedCount = 0;
  let skippedDuplicateCount = 0;
  let truncatedByCapCount = 0;

  for (const candidate of candidates) {
    if (existing.has(candidate.key)) {
      skippedDuplicateCount += 1;
      continue;
    }
    if (next.length >= MAX_INTERACTION_DRUGS) {
      truncatedByCapCount += 1;
      continue;
    }
    existing.add(candidate.key);
    next.push(candidate);
    addedCount += 1;
  }

  return {
    items: next,
    addedCount,
    skippedDuplicateCount,
    truncatedByCapCount,
  };
}

export function mergeBatchResultsIntoInteractionResponse(
  current: InteractionCheckResponse,
  batchOutcomes: readonly InteractionPairOutcome[],
): InteractionCheckResponse {
  const byKey = new Map<string, InteractionPairOutcome>();
  for (const existing of current.interactions) {
    byKey.set(existing.pairKey, existing);
  }
  for (const incoming of batchOutcomes) {
    byKey.set(incoming.pairKey, incoming);
  }

  const mergedInteractions = sortInteractionResults(Array.from(byKey.values()));
  const completedKeys = new Set(byKey.keys());
  const remainingPending = (current.pendingPairs ?? []).filter(
    (pair) => !completedKeys.has(pair.pairKey),
  );

  return {
    ...current,
    interactions: mergedInteractions,
    pendingPairs: remainingPending,
    stats: computeInteractionStats({
      totalInputItems: current.stats.totalInputItems,
      totalActiveIngredients: current.stats.totalActiveIngredients,
      totalPairsChecked: current.stats.totalPairsChecked,
      duplicationCount: current.duplications.length,
      interactions: mergedInteractions,
      cacheHits: current.stats.cacheHits,
      cacheMisses: current.stats.cacheMisses,
    }),
  };
}
```

   - Perluas `mapInteractionApiError` agar kode `INVALID_IMAGE`, `IMAGE_TOO_LARGE`, `INVALID_BATCH_TOKEN`, dan `DAILY_FEATURE_QUOTA_EXCEEDED` (untuk `scan_resep` maupun `interaction_check`) menghasilkan pesan Bahasa Indonesia profesional tanpa kode teknis.

2. Buat `src/components/clinical/PrescriptionDropzone.tsx`:

```tsx
"use client";

import * as React from "react";
import { AlertCircle, ImageUp, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  extractImageFileFromDataTransfer,
  validateClientPrescriptionFile,
} from "@/lib/client/prescription-image";
import { cn } from "@/lib/utils";

export interface PrescriptionDropzoneProps {
  disabled?: boolean;
  isExtracting?: boolean;
  onFileSelected: (file: File) => void;
  errorMessage?: string | null;
}

export function PrescriptionDropzone({
  disabled = false,
  isExtracting = false,
  onFileSelected,
  errorMessage = null,
}: PrescriptionDropzoneProps) {
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const [isDragActive, setIsDragActive] = React.useState(false);
  const [localError, setLocalError] = React.useState<string | null>(null);

  const isBusy = disabled || isExtracting;

  function handleCandidateFile(file: File | null) {
    if (!file || isBusy) return;
    const validation = validateClientPrescriptionFile(file);
    if (!validation.ok) {
      setLocalError(validation.error);
      return;
    }
    setLocalError(null);
    onFileSelected(file);
  }

  function handleInputChange(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0] ?? null;
    event.target.value = "";
    handleCandidateFile(file);
  }

  function handleDragOver(event: React.DragEvent<HTMLDivElement>) {
    event.preventDefault();
    if (!isBusy) {
      setIsDragActive(true);
    }
  }

  function handleDragLeave(event: React.DragEvent<HTMLDivElement>) {
    event.preventDefault();
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setIsDragActive(false);
    }
  }

  function handleDrop(event: React.DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setIsDragActive(false);
    if (isBusy) return;
    const file = extractImageFileFromDataTransfer(event.dataTransfer);
    if (!file) {
      setLocalError("Seret file gambar screenshot resep (PNG, JPG, atau WebP).");
      return;
    }
    handleCandidateFile(file);
  }

  const displayedError = errorMessage ?? localError;

  return (
    <div className="flex flex-col gap-2">
      <div
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={cn(
          "flex flex-col gap-2.5 rounded-xl border border-dashed px-3.5 py-3 transition-colors sm:flex-row sm:items-center sm:justify-between",
          isDragActive
            ? "border-brand-primary bg-brand-primary/5"
            : "border-border bg-muted/25",
          isBusy && "opacity-75",
        )}
      >
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground">
            {isExtracting ? (
              <Loader2
                className="size-4 animate-spin text-brand-primary motion-reduce:animate-none"
                strokeWidth={1.75}
                aria-hidden="true"
              />
            ) : (
              <ImageUp className="size-4" strokeWidth={1.75} aria-hidden="true" />
            )}
          </span>
          <div className="flex flex-col gap-0.5">
            <p className="text-xs font-medium text-foreground">
              {isExtracting
                ? "Membaca daftar obat dari screenshot resep..."
                : "Impor dari Screenshot Resep Elektronik"}
            </p>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              {isExtracting
                ? "Daftar hasil bacaan akan ditampilkan untuk Anda konfirmasi terlebih dahulu."
                : (
                  <>
                    Tekan{" "}
                    <kbd className="rounded border border-border bg-card px-1 py-0.5 font-mono text-[10px] font-medium text-foreground">
                      Ctrl+V
                    </kbd>{" "}
                    di halaman ini, seret gambar ke sini, atau pilih file.
                  </>
                )}
            </p>
          </div>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          onChange={handleInputChange}
          disabled={isBusy}
          className="sr-only"
          aria-label="Pilih gambar screenshot resep"
        />

        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={isBusy}
          onClick={() => fileInputRef.current?.click()}
          className="min-h-11 shrink-0 px-3 text-xs font-medium sm:min-h-9"
        >
          Pilih Gambar
        </Button>
      </div>

      {displayedError ? (
        <p
          role="alert"
          className="flex items-start gap-1.5 rounded-lg border border-clinical-warning-border bg-clinical-warning-bg px-3 py-2 text-xs text-clinical-warning-foreground"
        >
          <AlertCircle
            className="mt-0.5 size-3.5 shrink-0"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span>{displayedError}</span>
        </p>
      ) : null}
    </div>
  );
}
```

3. Buat `src/components/clinical/ConfirmationDrugList.tsx`:

```tsx
"use client";

import * as React from "react";
import { AlertTriangle, Check, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { ExtractedPrescriptionDrug } from "@/lib/services/prescription-ocr";
import { cn } from "@/lib/utils";

export interface ConfirmationDrugListProps {
  items: readonly ExtractedPrescriptionDrug[];
  existingDrugCount: number;
  onConfirmAppend: (confirmed: ExtractedPrescriptionDrug[]) => void;
  onConfirmReplace: (confirmed: ExtractedPrescriptionDrug[]) => void;
  onCancel: () => void;
}

export function ConfirmationDrugList({
  items,
  existingDrugCount,
  onConfirmAppend,
  onConfirmReplace,
  onCancel,
}: ConfirmationDrugListProps) {
  const [draftItems, setDraftItems] = React.useState<ExtractedPrescriptionDrug[]>(
    () => items.map((item) => ({ ...item })),
  );

  function handleNameChange(id: string, nextValue: string) {
    setDraftItems((prev) =>
      prev.map((item) => {
        if (item.id !== id) return item;
        // Bila teks disunting manual, lepaskan ikatan ID katalog lama agar tidak terjadi ketidakcocokan zat aktif
        const changedFromMatched =
          nextValue.trim().toLowerCase() !==
          item.suggestedName.trim().toLowerCase();
        return {
          ...item,
          suggestedName: nextValue,
          ...(changedFromMatched
            ? {
                matchedKind: "manual" as const,
                productId: null,
                ingredientId: null,
                brandManufacturer: null,
                brandIngredients: [],
                usanName: null,
                drugClass: null,
              }
            : {}),
        };
      }),
    );
  }

  function handleRemoveRow(id: string) {
    setDraftItems((prev) => prev.filter((item) => item.id !== id));
  }

  const validDraftItems = draftItems.filter(
    (item) => item.suggestedName.trim().length >= 2,
  );

  return (
    <section
      aria-label="Konfirmasi daftar obat hasil pembacaan screenshot resep"
      className="flex flex-col gap-3 rounded-xl border border-brand-primary/40 bg-brand-primary/5 p-3.5"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <div className="flex items-center gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-foreground">
              Konfirmasi Obat Hasil Bacaan
            </h3>
            <span className="rounded-md border border-border bg-card px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-foreground">
              {validDraftItems.length} obat
            </span>
          </div>
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            Periksa ejaan nama obat sebelum dimasukkan ke daftar skrining
            interaksi.
          </p>
        </div>

        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={onCancel}
          aria-label="Batalkan hasil bacaan screenshot"
          className="size-8 shrink-0 text-muted-foreground hover:text-foreground"
        >
          <X className="size-4" strokeWidth={1.75} aria-hidden="true" />
        </Button>
      </div>

      {draftItems.length > 0 ? (
        <ul className="flex max-h-64 flex-col gap-2 overflow-y-auto pr-0.5">
          {draftItems.map((item, idx) => {
            const kindLabel =
              item.matchedKind === "brand"
                ? "Merek"
                : item.matchedKind === "generic"
                  ? "Generik"
                  : "Manual";

            return (
              <li
                key={item.id}
                className="flex flex-col gap-1.5 rounded-lg border border-border bg-card p-2.5"
              >
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[11px] font-medium tabular-nums text-muted-foreground">
                    {idx + 1}.
                  </span>

                  <Input
                    type="text"
                    value={item.suggestedName}
                    onChange={(e) => handleNameChange(item.id, e.target.value)}
                    aria-label={`Nama obat ke-${idx + 1}`}
                    className="h-9 flex-1 text-xs font-medium"
                  />

                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={() => handleRemoveRow(item.id)}
                    aria-label={`Hapus ${item.suggestedName || "obat"} dari hasil bacaan`}
                    className="min-h-11 min-w-11 shrink-0 text-muted-foreground hover:bg-clinical-danger-bg hover:text-clinical-danger-foreground md:min-h-8 md:min-w-8"
                  >
                    <X className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                  </Button>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 pl-5">
                  <span
                    className={cn(
                      "inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-semibold",
                      item.matchedKind === "brand"
                        ? "border-clinical-info-border bg-clinical-info-bg text-clinical-info-foreground"
                        : item.matchedKind === "generic"
                          ? "border-brand-primary/30 bg-brand-primary/10 text-brand-primary"
                          : "border-border bg-muted text-muted-foreground",
                    )}
                  >
                    {kindLabel}
                  </span>

                  {item.strength || item.dosageForm ? (
                    <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
                      {[item.strength, item.dosageForm].filter(Boolean).join(" · ")}
                    </span>
                  ) : null}

                  {item.confidence === "low" ? (
                    <span className="inline-flex items-center gap-1 rounded border border-clinical-warning-border bg-clinical-warning-bg px-1.5 py-0.5 text-[10px] font-semibold text-clinical-warning-foreground">
                      <AlertTriangle
                        className="size-3"
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                      Perlu cek
                    </span>
                  ) : null}

                  {item.matchedKind === "brand" &&
                  item.brandIngredients.length > 0 ? (
                    <span className="text-[10px] text-muted-foreground">
                      Zat aktif:{" "}
                      {item.brandIngredients.map((ing) => ing.innName).join(" + ")}
                    </span>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="rounded-lg border border-dashed border-border bg-card px-3 py-3 text-center text-xs text-muted-foreground">
          Seluruh baris hasil bacaan dihapus.
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2 pt-1">
        <Button
          type="button"
          disabled={validDraftItems.length === 0}
          onClick={() => onConfirmAppend(validDraftItems)}
          className="min-h-11 flex-1 gap-1.5 px-3 text-xs font-semibold md:min-h-9"
        >
          {existingDrugCount > 0 ? (
            <Plus className="size-3.5" strokeWidth={2} aria-hidden="true" />
          ) : (
            <Check className="size-3.5" strokeWidth={2} aria-hidden="true" />
          )}
          <span>
            Tambahkan ke Daftar (
            <span className="font-mono tabular-nums">{validDraftItems.length}</span>{" "}
            Obat)
          </span>
        </Button>

        {existingDrugCount > 0 && validDraftItems.length > 0 ? (
          <Button
            type="button"
            variant="outline"
            onClick={() => onConfirmReplace(validDraftItems)}
            className="min-h-11 px-3 text-xs font-medium md:min-h-9"
          >
            Ganti Daftar
          </Button>
        ) : null}

        <Button
          type="button"
          variant="ghost"
          onClick={onCancel}
          className="min-h-11 px-3 text-xs text-muted-foreground md:min-h-9"
        >
          Batal
        </Button>
      </div>
    </section>
  );
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/components/clinical/interaction-ui.test.tsx`
Expected: PASS (semua tes UI helper, dropzone, dan konfirmasi lulus).

- [ ] **Step 5: Commit**

```bash
git add src/components/clinical/interaction-helpers.ts src/components/clinical/PrescriptionDropzone.tsx src/components/clinical/ConfirmationDrugList.tsx src/components/clinical/interaction-ui.test.tsx
git commit -m "feat(ui): lift 6-drug cap and add PrescriptionDropzone & ConfirmationDrugList HITL components"
```

---

### Task 9: Integrasi Ruang Kerja `/interaksi` (`Ctrl+V` Global, *Progressive Batch* + Tombol Hentikan) & Verifikasi Akhir

**Files:**
- Modify: `src/components/clinical/InteractionCheckerWorkspace.tsx`
- Modify: `src/components/clinical/interaction-ui.test.tsx`

**Interfaces:**
- Consumes: `PrescriptionDropzone`, `ConfirmationDrugList`, `extractImageFileFromClipboardData`, `preparePrescriptionImageForUpload`, `validateClientPrescriptionFile`, `addInteractionBuilderItemsBulk`, `toBuilderItemFromExtractedDrug`, `mergeBatchResultsIntoInteractionResponse`, `POST /api/ai/prescription-ocr`, `POST /api/interactions/check` (`batchMode: "progressive"`), `POST /api/interactions/check/batch`.
- Produces: Halaman `/interaksi` utuh yang mendukung polifarmasi 10–13+ obat secara bertahap dengan progress bar & tombol **Hentikan**, serta *screenshot* resep via `Ctrl+V` global / *drag & drop* / *upload* menuju `ConfirmationDrugList`.

- [ ] **Step 1: Write the failing test**

Tambahkan test di `src/components/clinical/interaction-ui.test.tsx` untuk memverifikasi `InteractionCheckerWorkspace`:
- Tidak lagi merender teks kaku `"2 hingga 6 obat"` / `"/6 obat"`, melainkan menampilkan penghitung `0 obat` (`data-drug-count="0"`) dan `PrescriptionDropzone` (`Ctrl+V`).

```ts
  it("InteractionCheckerWorkspace merender penghitung tanpa batas 6 obat dan strip impor screenshot Ctrl+V", () => {
    const html = renderToStaticMarkup(
      React.createElement(InteractionCheckerWorkspace),
    );
    expect(html).toContain("0 obat");
    expect(html).not.toContain("/6 obat");
    expect(html).not.toContain("2 hingga 6 obat");
    expect(html).toContain("Ctrl+V");
    expect(html.toLowerCase()).not.toContain("uu pdp");
  });
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/components/clinical/interaction-ui.test.tsx`
Expected: FAIL (`html` still contains `0/6 obat` and `2 hingga 6 obat`, does not contain `Ctrl+V`).

- [ ] **Step 3: Write implementation in `src/components/clinical/InteractionCheckerWorkspace.tsx`**

Implementasikan perubahan berikut di `src/components/clinical/InteractionCheckerWorkspace.tsx`:

1. **State baru untuk OCR & *Progressive Batch*:**
   - `isExtractingOcr`, `ocrError`, `stagedOcrItems: ExtractedPrescriptionDrug[] | null`
   - `isBatching`, `batchProgress: { completed: number; total: number } | null`, `batchWasStopped: boolean`
   - `batchAbortControllerRef = React.useRef<AbortController | null>(null)`
2. **Handler `handlePrescriptionImageFile(rawFile: File)`:**
   - Validasi klien (`validateClientPrescriptionFile`), siapkan gambar (`preparePrescriptionImageForUpload`), kirim `FormData` (`image`) ke `POST /api/ai/prescription-ocr` dengan header `buildAiRequestHeaders()` (**tanpa** memaksa `Content-Type` agar browser otomatis menambahkan `multipart/form-data; boundary=...`).
   - Tangani error `401`, `403 BYOK_REQUIRED` / `INVALID_BYOK_KEY`, `429 DAILY_FEATURE_QUOTA_EXCEEDED` (perbarui kuota `scan_resep` via `updateFeatureQuota`), dan `400`/`413`.
   - Saat `200 OK`: perbarui kuota `scan_resep` bila `quota` ada; bila `!isPrescription || items.length === 0`, tampilkan pesan ramah di `ocrError`; bila ada item, set `stagedOcrItems(data.items)` untuk ditinjau di `ConfirmationDrugList` (**WAJIB HITL** — jangan memanggil `handleRunCheck` otomatis!).
3. **Listener `Ctrl+V` Global (`window` `paste`):**
   - `useEffect` mendaftarkan `window.addEventListener("paste", onWindowPaste)`.
   - Bila `byokModalOpen || isExtractingOcr || isChecking || isBatching` -> `return`.
   - Panggil `extractImageFileFromClipboardData(event.clipboardData)`. Jika mengembalikan `File`, panggil `event.preventDefault()` dan `void handlePrescriptionImageFile(file)`. Jika `null` (paste teks biasa), biarkan berjalan normal.
4. **Handler Konfirmasi HITL (`handleConfirmOcrAppend` / `handleConfirmOcrReplace`):**
   - Konversi tiap item via `toBuilderItemFromExtractedDrug`, gabungkan dengan `addInteractionBuilderItemsBulk(prev, mapped, mode)`, tutup `stagedOcrItems(null)`, dan tampilkan ringkasan informatif di `builderFeedback` (mis. `"11 obat dari screenshot ditambahkan ke daftar. Tekan Periksa Interaksi untuk memulai."`).
5. **Pembaruan `handleRunCheck()` dengan *Progressive Batch* & Tombol Hentikan:**
   - Panggil `POST /api/interactions/check` dengan `{ ...toInteractionCheckPayload(items), batchMode: "progressive" }`.
   - Segera set `result` dengan seluruh `duplications` + `interactions` dari *cache* instan, lalu panggil `syncQuotaAfterAiUse(sortedResponse)` (kuota hanya terpotong 1x di sini!).
   - Jika `pendingPairs.length > 0 && continuationToken`:
     - Keluar dari `isChecking` (agar hasil *cache* & duplikasi langsung terlihat tanpa tertutup skeleton!), lalu masuk `isBatching = true` dengan `batchProgress = { completed: 0, total: pendingPairs.length }`.
     - Buat `new AbortController()`, simpan di `batchAbortControllerRef.current`.
     - Loop `for (let i = 0; i < pendingPairs.length; i += chunkSize)` (dengan `chunkSize = data.batchSize ?? 4`):
       - Cek `controller.signal.aborted` sebelum tiap chunk.
       - `fetch("/api/interactions/check/batch", { method: "POST", headers: buildAiRequestHeaders({ "Content-Type": "application/json" }), body: JSON.stringify({ continuationToken, pairs: chunk }), signal: controller.signal, cache: "no-store" })`.
       - Bila `!batchRes.ok`: hentikan loop secara elegan dan tampilkan `accessNotice` ramah (atau `handleUnauthorized` bila `401`) sambil mempertahankan seluruh hasil yang sudah berhasil tampil.
       - Bila `200 OK`: gabungkan hasil ke `result` lewat `setResult((prev) => prev ? mergeBatchResultsIntoInteractionResponse(prev, batchData.interactions) : prev)` dan perbarui `batchProgress`.
     - Sediakan `handleStopBatch()` yang memanggil `batchAbortControllerRef.current?.abort()` dan menandai `batchWasStopped = true`.
     - Abort controller otomatis di-cleanup saat komponen unmount atau saat `handleClearList` / `handleApplyPreset` dipanggil.
6. **UI Panel Kiri & Panel Kanan (`DESIGN.md` compliant):**
   - Header: ganti copy `"2 hingga 6 obat"` -> `"daftar obat pasien (termasuk resep polifarmasi)"`; lencana penghitung: `{items.length} obat` (tanpa `/6`).
   - Pasang `<PrescriptionDropzone />` tepat di atas `<InteractionDrugPicker />`, dan `<ConfirmationDrugList key={ocrSessionId} ... />` tepat di bawahnya saat `stagedOcrItems !== null`.
   - Bungkus `<ul aria-label="Daftar obat terpilih untuk cek interaksi">` dengan `max-h-[420px] overflow-y-auto pr-1` agar 13+ obat tetap ergonomis pada sticky split-pane desktop.
   - Pastikan maksimal 1 tombol Primary per viewport: `const hasOtherPrimaryCta = hasByokPrimaryNotice || stagedOcrItems !== null;` -> tombol **Periksa Interaksi** memakai `variant={hasOtherPrimaryCta ? "outline" : "default"}` dan `disabled={items.length < MIN_INTERACTION_DRUGS || isChecking || isBatching || isExtractingOcr}`.
   - Di panel kanan (saat `result` sudah ada DAN `isBatching && batchProgress`): tampilkan kartu status progres 1px border dengan penghitung `font-mono tabular-nums` (`{batchProgress.completed}/{batchProgress.total} pasangan baru diverifikasi`), bilah progres (`bg-brand-primary`), dan tombol sekunder **Hentikan** (`min-h-11 md:min-h-9`). Bila dihentikan sebelum selesai (`batchWasStopped`), tampilkan catatan netral bahwa sisa pasangan yang belum dicek tidak ditampilkan dan pengguna dapat menekan **Periksa Interaksi** lagi kapan saja (pasangan yang sudah selesai telah tersimpan di cache!).

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run src/components/clinical/interaction-ui.test.tsx`
Expected: PASS (semua tes UI lulus).

- [ ] **Step 5: Run Full Verification Suite & Anti-Slop Audit**

Run:
1. `npm run typecheck` — Expected: exit code 0 (0 errors)
2. `npm run lint` — Expected: exit code 0 (0 errors, 0 warnings)
3. `npm run test -- --maxWorkers=4` — Expected: exit code 0 (seluruh suite tes lulus 100%)
4. `npm run build` — Expected: exit code 0 (semua rute Next.js termasuk `/api/interactions/check/batch` dan `/api/ai/prescription-ocr` terkompilasi)
5. **Anti-Slop Audit (`DESIGN.md` & `AGENTS.md`):**
   - Tidak ada gradasi neon/ungu, tidak ada emoji di label UI, border 1px, maksimal 1 tombol primary per viewport, angka memakai `font-mono tabular-nums`.
   - Tidak ada teks "UU PDP" pada dropzone UI.
   - Tidak ada penyimpanan gambar resep ke storage/DB/log.
   - OCR berhenti penuh di `ConfirmationDrugList` (tidak auto-run interaksi).

- [ ] **Step 6: Commit**

```bash
git add src/components/clinical/InteractionCheckerWorkspace.tsx src/components/clinical/interaction-ui.test.tsx
git commit -m "feat(interaksi): integrate global Ctrl+V screenshot OCR, HITL confirmation, and progressive polypharmacy batching"
```
