# Desain Sub-Fitur Interaksi Obat–Makanan & Obat–Penyakit

**Tanggal:** 2026-12-26  
**Status:** Disetujui untuk Perencanaan Implementasi  
**Ruang Lingkup:** Perluasan modul Cek Interaksi Obat (`/interaksi` & `/interaksi/hasil`) dengan 2 sub-fitur baru — **Interaksi Obat–Makanan** (`food`) dan **Interaksi Obat–Penyakit** (`disease`) — berbasis cache Supabase per zat aktif, grounding Drugs.com-First + fallback openFDA/SmPC, serta UI 3 tab dengan lazy loading per tab.

---

## 1. Tujuan & Keputusan Produk Terkunci

1. **Alur Input Tetap Ringkas:** Halaman input `/interaksi` tidak berubah — tetap mensyaratkan **minimal 2 obat** (maksimal 30 obat polifarmasi, mendukung pencarian katalog, ketik manual, dan impor screenshot resep). Tidak ada form input penyakit/makanan terpisah.
2. **3 Tab di Halaman Hasil (`/interaksi/hasil`):** Dari daftar obat yang diperiksa, halaman hasil menampilkan 3 tab terpisah yang menganalisis seluruh zat aktif unik hasil pemecahan resep:
   - **Tab 1 — Obat–Obat:** Interaksi antar-pasangan zat aktif + Peringatan Duplikasi Zat Aktif (aktif default, perilaku tetap sama).
   - **Tab 2 — Obat–Makanan:** Interaksi tiap zat aktif terhadap makanan, minuman (mis. jus jeruk bali/grapefruit, susu/kalsium, kafein), alkohol, dan suplemen nutrisi.
   - **Tab 3 — Obat–Penyakit:** Kontraindikasi dan perhatian klinis tiap zat aktif terhadap kondisi/penyakit pasien (mis. gangguan ginjal, gangguan hati, tukak lambung, asma, QT prolongation, epilepsi).
3. **Strategi Pemuatan Lazy per Tab:** Tab Obat–Obat tetap berjalan langsung seperti sekarang. Tab Obat–Makanan dan Obat–Penyakit baru memicu permintaan ke server **saat tab diklik pertama kali** dalam sesi tersebut, kemudian hasilnya disimpan permanen di cache Supabase (TTL 180 hari per zat aktif) dan di state sesi klien sehingga perpindahan antar-tab sesudahnya instan.
4. **Kebijakan Kuota & BYOK Adil (1 Sesi = Maks. 1 Kuota):**
   - Pengecekan Obat–Makanan & Obat–Penyakit dari sesi skrining yang sama **tidak memotong kuota harian tambahan** bila Tab Obat–Obat sudah mengotorisasi kuota, atau bila semua obat sudah cache hit.
   - Jika Tab Obat–Obat 100% cache hit (`quotaConsumed: false`) **dan** Tab Makanan/Penyakit menemukan minimal 1 zat aktif belum ter-cache, server memanggil `resolveAiAccess({ featureKey: "interaction_check" })` **tepat 1 kali** lalu menerbitkan token sesi terbarui (`quotaConsumed: true`) agar tab berikutnya tidak terpotong lagi.
   - Pengguna BYOK tetap mengirim header HTTPS `x-gemini-api-key` tanpa penyimpanan di server (`AGENTS.md` §5.1).
5. **Tampilan Konsisten & Aturan 3 Detik (`DESIGN.md`):**
   - Semua hasil di Tab Obat–Makanan dan Obat–Penyakit ditampilkan sebagai **kartu dropdown tertutup secara default** (`defaultExpanded={false}`), diurutkan lintas seluruh obat berdasarkan keparahan: **Major → Moderate → Minor → Bukti Terbatas (`unknown`) → Belum Terverifikasi (`unverified`)**.
   - Obat yang terbukti tidak memiliki interaksi makanan/penyakit dikelompokkan dalam bagian lipat di bawah (**`"Tidak Ditemukan Interaksi Makanan"`** / **`"Tidak Ditemukan Interaksi Penyakit"`**).
   - Saat loading memakai komponen bersama `ClinicalLoadingCard` + `ClinicalCardSkeleton` (zero teks teknis cache).

---

## 2. Batasan Global (Global Constraints)

Aturan wajib dari `AGENTS.md` dan `DESIGN.md` yang mengikat seluruh implementasi:
- **Zero LLM Math & Zero Hallucination:** Seluruh pemanggilan Gemini memakai `temperature: 0` dan output JSON tervalidasi Zod ketat. Jika bukti tidak memuat interaksi langsung obat–makanan atau obat–penyakit, WAJIB mengembalikan `overall_status: "unknown"` (Bukti Terbatas) atau `entries: []`, bukan mengarang.
- **Citation Guardrail (Zero URL Hallucination):** Seluruh `reference_links` disuntik deterministik di server dari URL bukti yang diambil (Tavily / openFDA / SmPC); LLM dilarang mengeluarkan URL di JSON.
- **Strict URL Gates:**
  - Tipe `food` hanya menerima URL `drugs.com/food-interactions/<slug>.html` yang cocok dengan zat aktif target.
  - Tipe `disease` hanya menerima URL `drugs.com/disease-interactions/<slug>.html` yang cocok dengan zat aktif target.
- **Zero Server Storage for BYOK:** Header `x-gemini-api-key` tidak pernah disimpan di Supabase atau dicetak ke log.
- **Anti-Timeout Vercel Hobby (`maxDuration = 60`):** Konkurensi grounding dibatasi `2` obat paralel; bila zat aktif cache miss > `3` obat, server mengembalikan cache hits + `pendingDrugs` agar klien melakukan batch progresif `3` obat per request dengan tombol `Hentikan`.
- **Anti-AI Slop UI:** Tanpa gradasi neon/ungu, tanpa emoji pada label UI, tanpa `animate-pulse`/`animate-bounce`, seluruh angka klinis (`2 jam`, `CrCl < 30 mL/min`, `4/10`) memakai `ClinicalNumericText` / `font-mono tabular-nums`, dan `<DisclaimerBanner />` tetap terpasang di layout `/interaksi`.

---

## 3. Arsitektur Database (`supabase/migrations/012_drug_contextual_interactions.sql`)

Tabel baru terdedikasi `public.drug_contextual_interactions`:

```sql
CREATE TABLE IF NOT EXISTS public.drug_contextual_interactions (
  id bigserial PRIMARY KEY,
  drug_norm text NOT NULL
    CHECK (drug_norm = lower(trim(drug_norm)) AND char_length(drug_norm) > 0),
  drug_display text NOT NULL CHECK (char_length(trim(drug_display)) > 0),
  interaction_type text NOT NULL
    CHECK (interaction_type IN ('food', 'disease')),
  overall_status text NOT NULL
    CHECK (overall_status IN ('has_interactions', 'none', 'unknown')),
  entries jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(entries) = 'array'),
  reference_links jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(reference_links) = 'array'),
  primary_source text NOT NULL CHECK (char_length(trim(primary_source)) > 0),
  source_tier text NOT NULL
    CHECK (source_tier IN ('drugs_com', 'secondary_clinical')),
  verified_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_drug_contextual_interactions_norm_type UNIQUE (drug_norm, interaction_type)
);
```

- **Indeks:** `idx_drug_contextual_interactions_type_norm (interaction_type, drug_norm)` dan `idx_drug_contextual_interactions_verified_at (verified_at)`.
- **Trigger:** `trg_drug_contextual_interactions_updated_at` memakai fungsi `public.set_updated_at()`.
- **RLS & Grant:** `authenticated` hanya `SELECT`; seluruh operasi tulis (`INSERT`/`UPDATE`/`DELETE`) hanya lewat `service_role`.

### Struktur Item JSONB `entries`
```ts
export interface ContextualInteractionEntry {
  entryKey: string; // "<drugNorm>::<type>::<slugTarget>"
  targetLabelId: string; // mis. "Makanan Tinggi Vitamin K (Sayuran Hijau)" atau "Gangguan Ginjal Berat"
  category: "food" | "beverage" | "alcohol" | "supplement" | "disease";
  severity: "major" | "moderate" | "minor" | "none" | "unknown";
  summaryId: string;
  mechanismId: string | null;
  clinicalEffectId: string | null;
  managementId: string;
  monitoringParameters: string[];
}
```

---

## 4. Pipeline Grounding 2-Pass (`src/lib/services/contextual-interaction-lazy-cache.ts`)

1. **Pass 1 — Drugs.com-First (maks. 1 kredit Tavily per zat aktif per tipe):**
   - Memakai `search_depth: "advanced"`, `include_raw_content: "markdown"`, `include_domains: ["drugs.com"]`, `max_results: 4`.
   - Query tipe `food`: `"${drugUsan}" food alcohol interactions` → strict URL gate hanya menerima `/food-interactions/<slug>.html` yang slug-nya cocok dengan obat target (menolak `/drug-interactions/`, `/disease-interactions/`, `/mtm/`, atau obat berbeda).
   - Query tipe `disease`: `"${drugUsan}" disease interactions` → strict URL gate hanya menerima `/disease-interactions/<slug>.html` yang slug-nya cocok dengan obat target.
   - Ekstrak teks terarah (maks. 14.000 karakter) agar daftar lengkap interaksi makanan/penyakit tidak terpotong.
   - Jika halaman resmi Drugs.com memuat frasa eksplisit ketiadaan interaksi (mis. `"No food interactions were found"` / `"No disease interactions were found"`), hasil disintesis jujur sebagai `overall_status: "none"`, `entries: []`.
2. **Pass 2 — Fallback Resmi Gratis (US FDA / DailyMed openFDA + SmPC UK/EMA opsional):**
   - Aktif otomatis bila Pass 1 tidak menemukan halaman valid, kunci Tavily kosong, atau Tavily error/limit.
   - **openFDA Drug Label API (Gratis):**
     - Mengambil label Rx obat tunggal (`openfda.generic_name:"<usan>" AND openfda.product_type:"HUMAN PRESCRIPTION DRUG"`), fallback broad jika tidak ada.
     - Tipe `food`: mengekstrak paragraf/kalimat yang menyebut makanan, minuman, alkohol, kafein, grapefruit, susu/kalsium, atau waktu minum terhadap makan dari `drug_interactions`, `dosage_and_administration`, dan `information_for_patients`.
     - Tipe `disease`: mengekstrak `contraindications`, `warnings_and_precautions`, `warnings`, dan `use_in_specific_populations`.
   - **SmPC UK/EMA Fallback (khusus bila openFDA juga kosong dan Tavily aktif, mis. obat non-AS seperti Cinnarizine/Flunarizine):** query terbatas `medicines.org.uk` / `ema.europa.eu` untuk section 4.3/4.4/4.5.
   - Jika seluruh sumber gagal diakses sementara (jaringan/timeout/Gemini error) → kembalikan `verificationStatus: "unverified"` (**tidak disimpan ke cache**, sehingga tombol Coba Verifikasi Ulang dapat dicoba lagi).
   - Jika sumber berhasil diakses tetapi tidak memuat bukti interaksi langsung → kembalikan `overall_status: "unknown"`, `entries: []` (disimpan ke cache sebagai **Bukti Terbatas**).
3. **Sintesis Gemini (`temperature: 0`, `runGeminiProfileWithFallback("interaction")`, Zod strict):**
   - Memecah semua interaksi bermakna pada halaman bukti menjadi array `entries` berbahasa Indonesia profesional untuk apoteker, mempertahankan angka/rentang/jeda jam secara persis, dan tidak menulis URL apa pun di output JSON.
   - `reference_links` disusun 100% di server dari URL bukti yang lolos gate.

---

## 5. Keamanan Sesi & Kontrak API

### 5.1 Token Sesi Kontekstual (`src/lib/clinical/interaction-batch-token.ts`)
Menambahkan pasangan fungsi stateless HMAC-SHA256 baru (memakai domain separation prefix terpisah `appoteker-contextual-session-v1:`):
- `createContextualSessionToken({ userId, drugNorms, quotaConsumed, nowMs?, secret? })` — TTL **15 menit** (`CONTEXTUAL_SESSION_TOKEN_TTL_MS = 15 * 60 * 1000`).
- `verifyContextualSessionToken({ token, expectedUserId, requestedDrugNorms, nowMs?, secret? })` — verifikasi constant-time `timingSafeEqual`, validasi `userId`, masa berlaku, dan memastikan setiap `drugNorm` yang diminta ada dalam `allowedDrugNorms`. Mengembalikan `{ ok: true, userId, expiresAt, allowedDrugNorms, quotaConsumed }`.

### 5.2 Pembaruan `POST /api/interactions/check`
Respons `InteractionCheckResponse` menambahkan field opsional:
- `contextualSessionToken?: string | null` — selalu diterbitkan bila `resolvedIngredients.length > 0`, membawa `allowedDrugNorms = resolvedIngredients.map(i => i.norm)` dan `quotaConsumed = result.aiAccessUsed`.

### 5.3 Endpoint Baru `POST /api/interactions/contextual` (`maxDuration = 60`)
- **Request Schema (Zod):**
  ```ts
  {
    type: "food" | "disease",
    sessionToken: string,
    drugs: Array<{
      drugNorm: string,
      displayName: string,
      usanName: string,
      searchTerms: string[],
      sourceBrands: string[],
    }>, // min 1, max 30
    batchMode?: "full" | "progressive", // default "progressive"
  }
  ```
- **Rekonstruksi Kanonik Server:** Server menormalisasi ulang setiap `drugNorm` via `normalizeDrugIngredient` agar klien tidak bisa memanipulasi `usanName`/`searchTerms` di balik token valid.
- **Otorisasi AI & Kuota:**
  1. Baca cache Supabase untuk seluruh `drugNorm` pada `interaction_type = type`.
  2. Jika 0 cache miss (semua cache hit segar <180 hari) → **langsung kembalikan HTTP 200 tanpa memanggil `resolveAiAccess`**.
  3. Jika ≥1 cache miss:
     - Bila `verified.quotaConsumed === true` → panggil `resolveAiAccess({ featureKey: "interaction_check", request, skipQuotaConsumption: true })`.
     - Bila `verified.quotaConsumed === false` → panggil `resolveAiAccess({ featureKey: "interaction_check", request })` **tepat 1 kali**, lalu terbitkan `refreshedSessionToken` baru dengan `quotaConsumed: true` (dan kirim `quota` terbaru ke klien untuk menyinkronkan badge kuota sidebar!).
- **Progressive Chunking (`CONTEXTUAL_BATCH_SIZE = 3`):**
  - Jika `missingDrugs.length <= 3` atau `batchMode === "full"`: langsung proses seluruh `missingDrugs` dalam 1 request (konkurensi 2) dan kembalikan `pendingDrugs: []`.
  - Jika `missingDrugs.length > 3` dan `batchMode === "progressive"`: kembalikan hasil cache hits + `pendingDrugs` + `batchSize: 3` + `refreshedSessionToken` agar klien memproses sisanya per chunk 3 obat menggunakan endpoint yang sama (`batchMode: "full"` per chunk).
- **Response Shape (`ContextualInteractionResponse`):**
  ```ts
  {
    type: "food" | "disease",
    drugResults: ContextualDrugOutcome[], // 1 hasil per zat aktif (memuat entries[], overallStatus, verificationStatus, sourceBrands, referenceLinks, primarySource, sourceTier, fromCache)
    pendingDrugs: PendingContextualDrug[],
    batchSize: number,
    aiAccessUsed: boolean,
    quota: DailyFeatureQuotaSnapshot | null,
    refreshedSessionToken?: string | null,
    disclaimer: string,
  }
  ```

---

## 6. Desain UI & Integrasi Sesi

1. **State Sesi (`src/components/clinical/interaction-session-context.tsx`):**
   - Menambah `activeResultTab: "drug" | "food" | "disease"` (default `"drug"`), `contextualSessionToken: string | null`, serta state mandiri `foodState` dan `diseaseState` (`status: "idle" | "loading" | "batching" | "ready" | "error"`, `drugResults`, `pendingDrugs`, `batchProgress`, `batchWasStopped`, `accessNotice`, `retryingDrugNorm`, `showNoneSection`).
   - `handleSelectResultTab(tab)`: saat memilih `"food"` atau `"disease"` dan state tab tersebut masih `"idle"` (serta `result` sudah tersedia), otomatis memicu `loadContextualTab(tab)`.
   - `handleRetryUnverifiedContextualDrug(type, drugNorm)` dan `handleStopContextualBatch(type)`.
   - Saat `handleRunCheck` dipanggil untuk daftar obat baru, `activeResultTab` di-reset ke `"drug"` dan `foodState`/`diseaseState` dibersihkan (dan request aktif di-abort via `AbortController`).
2. **Navigasi 3 Tab di `InteractionResultsView.tsx`:**
   - Memakai `shadcn/ui` `Tabs` (`Obat–Obat`, `Obat–Makanan`, `Obat–Penyakit`) tepat di bawah `<header>`.
   - Lencana angka ringkas (`font-mono tabular-nums`) pada Tab 2 & 3 muncul setelah status `"ready"`.
   - Tombol `"Salin Ringkasan Interaksi"` tetap tersembunyi selama tab aktif sedang loading/batching, dan menggunakan `formatInteractionSummaryForClipboard(items, result, { foodResults, diseaseResults })` sehingga catatan SOAP ikut menyertakan bagian `INTERAKSI OBAT–MAKANAN` dan `INTERAKSI OBAT–PENYAKIT` bila sudah dimuat.
3. **Komponen Baru `ContextualInteractionCard.tsx`:**
   - Satu kartu dropdown tertutup default (`defaultExpanded={false}`) per item interaksi (`ContextualFlattenedItem`), memakai warna risiko semantik & garis kiri 4px persis seperti `InteractionCard`.
   - Format judul ringkas: **`{drugDisplay} × {targetLabelId}`** (atau untuk kartu status `unknown` / `unverified` tingkat obat: **`{drugDisplay}`** dengan badge `Bukti Terbatas` / `Belum Terverifikasi`).
   - Saat dibuka: Ringkasan Klinis (`ClinicalNumericText`), Rekomendasi Manajemen Apoteker (`border-l-2 border-l-brand-primary pl-4`), Mekanisme & Dampak Klinis, Parameter Monitoring, dan Tautan Referensi Primer terverifikasi (atau tombol **Coba Verifikasi Ulang** bila `unverified`).
   - Bagian lipat di bawah untuk daftar obat berstatus `none`: `"Tidak Ditemukan Interaksi Makanan"` / `"Tidak Ditemukan Interaksi Penyakit"`, serta banner hijau aman bila seluruh obat berstatus `none` dan tidak ada pending/stop.

---

## 7. Daftar File yang Dibuat & Diubah

- **Baru:**
  - `supabase/migrations/012_drug_contextual_interactions.sql`
  - `src/lib/services/contextual-interaction-lazy-cache.ts`
  - `src/lib/services/contextual-interaction-lazy-cache.test.ts`
  - `src/app/api/interactions/contextual/route.ts`
  - `src/app/api/interactions/contextual/route.test.ts`
  - `src/components/clinical/ContextualInteractionCard.tsx`
- **Diubah:**
  - `src/lib/clinical/interaction-batch-token.ts` & `src/lib/clinical/interaction-batch-token.test.ts`
  - `src/lib/clinical/interaction-engine.ts`
  - `src/app/api/interactions/check/route.ts` & `src/app/api/interactions/check/route.test.ts`
  - `src/components/clinical/interaction-helpers.ts`
  - `src/components/clinical/interaction-session-context.tsx`
  - `src/components/clinical/InteractionResultsView.tsx`
  - `src/components/clinical/index.ts`
  - `src/components/clinical/interaction-ui.test.tsx`
