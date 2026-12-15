# Desain Fitur: Cek Interaksi Polifarmasi Tanpa Batas 6 Obat & Input Screenshot Resep Elektronik

- **Tanggal:** 2026-12-15
- **Modul:** Cek Interaksi Obat (`/interaksi`)
- **Status:** Disetujui Pengguna (Siap Masuk Tahap Rencana Implementasi)
- **Acuan Wajib:** `AGENTS.md`, `DESIGN.md`, `PRD.md`

---

## 1. Latar Belakang & Tujuan

Dalam praktik klinis harian di apotek, klinik, dan rumah sakit di Indonesia, resep polifarmasi sering memuat **10 hingga 13+ item obat** dalam satu lembar resep. Pembatasan 6 obat sebelumnya menghambat skrining resep utuh, sementara pengetikan manual satu per satu memakan waktu saat apoteker sudah memiliki tampilan resep elektronik (e-resep SIMRS/EMR/klinik) di layar komputer.

Spesifikasi ini merancang dua peningkatan terpadu pada ruang kerja `/interaksi`:
1. **Dukungan Polifarmasi Tanpa Batas 6 Obat (*Progressive Batch Engine*):** Menghapus batas 6 obat di antarmuka dan mengganti pemrosesan 1-request tunggal dengan eksekusi bertahap (*progressive batch*) anti-timeout Vercel (60 detik) yang tetap memotong kuota harian **1x per sesi pemeriksaan**.
2. **Input Cepat Screenshot Resep Elektronik (`Ctrl+V`, *Drag & Drop*, *Upload* Manual):** Memungkinkan apoteker menempel *screenshot* resep secara instan dari *clipboard* di mana saja pada halaman `/interaksi`, menyeret file gambar, atau memilih file secara manual — langsung diekstrak oleh **Gemini Vision (*stateless* di memori)** menuju tahap konfirmasi wajib **`ConfirmationDrugList`** (*Human-in-the-Loop*) sebelum skrining interaksi dijalankan.

---

## 2. Batasan Global & Aturan Keselamatan Klinis (Non-Negotiable)

1. **Mandatory Human-in-the-Loop (HITL):** `POST /api/ai/prescription-ocr` **HANYA** mengembalikan daftar kandidat obat hasil bacaan untuk ditinjau/diedit pada `ConfirmationDrugList`. Dilarang keras menjalankan skrining interaksi secara otomatis tepat setelah OCR selesai.
2. **Zero Persistent PII (Stateless di Memori):** Gambar resep diproses 100% di memori server selama request berlangsung dan langsung dibuang; dilarang mengunggah ke Supabase Storage/S3, dilarang menyimpan ke tabel database, dan dilarang mencatat byte gambar atau teks mentah identitas pasien ke `console.log`. Di antarmuka UI, *dropzone* tetap ringkas dan bersih tanpa kotak/teks legal "UU PDP" sesuai preferensi pengguna.
3. **Strict Structured Outputs & `temperature: 0`:** Seluruh panggilan Gemini Vision memakai `temperature: 0`, `maxRetries: 0`, dan skema Zod ketat `.strip()` via `runGeminiProfileWithFallback("monograph")`.
4. **Hybrid BYOK & Kuota Terpisah:**
   - OCR menggunakan `featureKey: "scan_resep"` (`3x/hari` untuk Free + Wajib BYOK; tanpa batas untuk Pro/Admin). Validasi tipe/ukuran/magic-bytes gambar dilakukan **sebelum** `resolveAiAccess` agar file rusak tidak memotong kuota pengguna.
   - Cek interaksi menggunakan `featureKey: "interaction_check"` (`3x/hari` untuk Free + Wajib BYOK; tanpa batas untuk Pro/Admin), dipotong **tepat 1 kali per sesi skrining** (tidak terpotong ulang pada setiap *chunk* batch lanjutan).
   - Validasi pasangan lanjutan di `/api/interactions/check/batch` tetap mewajibkan sesi login aktif dan header `x-byok-gemini-key` bagi akun Free (dilarang fallback ke kunci server).
5. **Kepatuhan `DESIGN.md`:** Border 1px solid/dashed, tanpa gradasi neon/ungu, tanpa emoji di label UI, angka klinis & jumlah obat memakai `font-mono tabular-nums`, target sentuh mobile minimal `44px` (`min-h-11`), dan maksimal **1 tombol primary** (`--brand-primary`) dalam satu viewport.
6. **Zero Database Migration:** Tidak ada perubahan skema SQL Supabase baru; seluruh keamanan sesi *progressive batch* memakai token HMAC-SHA256 *stateless*.

---

## 3. Arsitektur Bagian A — Skrining Polifarmasi *Progressive Batch* (Anti-Timeout Vercel)

### 3.1 Penghapusan Batas 6 Obat & Proteksi Query Supabase
- **UI (`/interaksi`):** Menghapus batas keras `MAX_INTERACTION_DRUGS = 6` pada `addInteractionBuilderItem`. Lencana penghitung di panel kiri berubah dari `x/6 obat` menjadi `x obat` (`font-mono tabular-nums`). Daftar obat memakai area *scroll* ergonomis saat item banyak (`max-h-[420px] overflow-y-auto` pada desktop) sehingga tombol **Periksa Interaksi** tetap mudah dijangkau.
- **Backend (`interactionCheckRequestSchema`):** Mengganti `.max(6)` menjadi batas keamanan memori server longgar `MAX_INTERACTION_ITEMS_SERVER_SAFETY_CAP = 30` (jauh di atas 10–13+ obat polifarmasi klinis, sekaligus melindungi memori serverless dari payload abnormal).
- **Anti `414 URI Too Long` pada Batch Cache Lookup:** `fetchCachedInteractionsBatch()` di `src/lib/clinical/interaction-engine.ts` diubah dari query `.or(and(...),and(...))` (yang bisa melebihi batas panjang URL HTTP saat pasangan mencapai 78–150 pasang) menjadi query indeks B-tree `.in("drug_a_norm", uniqueDrugA).in("drug_b_norm", uniqueDrugB)` (dipecah per 40 elemen bila zat aktif > 40), lalu disaring persis per `pairKey` di memori.

### 3.2 Alur 2-Fase *Progressive Batch* dengan Token HMAC-SHA256
- **Fase 1 — `POST /api/interactions/check` (`batchMode?: "full" | "progressive"`, default `"full"`):**
  - Default `"full"` menjaga kompatibilitas penuh 100% dengan pemanggil/tes lama (dan retry 1 pasangan).
  - Saat klien `/interaksi` mengirim `batchMode: "progressive"`:
    1. Memecah seluruh item (Merek, Generik, Manual) ke zat aktif kanonik, mendeteksi **Duplikasi Zat Aktif**, dan membangun pasangan lintas-obat (melewati pasangan intra-produk kombinasi).
    2. Mengambil seluruh pasangan segar yang sudah ada di *cache* `drug_interactions` dalam 1 batch SQL instan.
    3. Jika `missingPairs.length === 0`: mengembalikan respons lengkap instan (`< 1 detik`, `aiAccessUsed: false`, `pendingPairs: []`, `continuationToken: null`, **0 kuota terpotong**).
    4. Jika `missingPairs.length > 0`: memanggil `resolveAiAccess({ featureKey: "interaction_check" })` **tepat 1 kali**. Bila ditolak (`403 BYOK_REQUIRED` / `429 DAILY_FEATURE_QUOTA_EXCEEDED`), kembalikan respons error standar. Bila disetujui, server **tidak** menahan request untuk semua pasangan *cache miss*; server langsung mengembalikan:
       - Seluruh `duplications` + seluruh `interactions` dari *cache* instan.
       - `pendingPairs`: daftar `PendingInteractionPair[]` (kunci pasangan + sinonim USAN + `drugASourceBrands`/`drugBSourceBrands`).
       - `continuationToken`: token bertanda tangan HMAC-SHA256 (`base64url(payload).base64url(sig)`) berisi `{ v: 1, uid: authUser.id, exp: now + 10 menit, pairKeys: string[] }`.
       - `batchSize: 4`, `aiAccessUsed: true`, dan `quota`.
- **Fase 2 — `POST /api/interactions/check/batch` (`maxDuration = 60`):**
  - Menerima `{ continuationToken: string, pairs: PendingInteractionPair[] (1..4 pasangan) }`.
  - Memverifikasi:
    1. Sesi login aktif (`401 AUTH_REQUIRED`).
    2. Validasi body Zod (`400 VALIDATION_ERROR`).
    3. `verifyInteractionBatchToken(continuationToken, authUser.id, requestedPairKeys)`: tanda tangan cocok (`timingSafeEqual`), belum kedaluwarsa (`<= 10 menit`), `uid` identik dengan `authUser.id`, dan **setiap** `pairKey` yang diminta terdaftar dalam `payload.pairKeys` (`403 INVALID_BATCH_TOKEN` bila gagal).
    4. `resolveAiAccess({ featureKey: "interaction_check", request, skipQuotaConsumption: true })`: tetap memverifikasi BYOK untuk Free (atau server key untuk Pro/Admin) tanpa memotong kuota harian untuk kedua kalinya.
  - Menjalankan `resolveMissingPairsWithConcurrency(chunk, apiKey, groundingDeps, 2)` (4 pasangan dengan konkurensi 2 ≈ 6–12 detik per request → aman dari timeout 60 detik), menyimpan hasil terverifikasi ke cache Supabase, dan mengembalikan `{ interactions: InteractionPairOutcome[] }`.
- **Orkestrasi Klien di `/interaksi`:**
  - Segera setelah Fase 1 selesai (< 1 detik), UI langsung menampilkan **Duplikasi Zat Aktif** + seluruh interaksi dari *cache*.
  - Selama `pendingPairs` tersisa, tampil bar progres ringkas di atas panel hasil (`Memverifikasi pasangan baru: x/y selesai`, `font-mono tabular-nums`, bilah progres `bg-brand-primary`) beserta tombol sekunder **Hentikan** (`AbortController`).
  - Setiap selesai 1 *chunk* (4 pasangan), hasil langsung digabungkan via `mergeBatchResultsIntoInteractionResponse()` dan diurutkan ulang (`Major` -> `Moderate` -> `Minor` -> `Belum Terverifikasi` -> `Tidak Ditemukan Interaksi`) sehingga interaksi *Major* langsung naik ke bagian atas seketika ditemukan.

---

## 4. Arsitektur Bagian B — Input Screenshot Resep Elektronik & `ConfirmationDrugList`

### 4.1 Intake Gambar 3 Jalur di Panel Kiri `/interaksi`
1. **`Ctrl+V` Global (`window` `paste` listener):**
   - Aktif selama pengguna berada di halaman `/interaksi` (nonaktif bila modal BYOK sedang terbuka atau OCR sedang berjalan).
   - Memeriksa `event.clipboardData` melalui `extractImageFileFromClipboardData()`: jika terdapat file `image/*`, mencegah perilaku default dan langsung memicu pipeline ekstraksi gambar.
   - Jika *clipboard* hanya berisi teks biasa (bukan gambar), listener **tidak** memblokir event sehingga tempel teks di kolom pencarian obat berjalan normal.
2. **Drag & Drop + Upload Manual (`PrescriptionDropzone`):**
   - Strip ringkas 1px garis putus di bagian atas panel kiri (di atas `InteractionDrugPicker`).
   - Copy bersih: *"Tempel screenshot resep (`Ctrl+V`), seret gambar ke sini, atau pilih file"* + tombol sekunder *"Pilih Gambar"* (`accept="image/png,image/jpeg,image/webp"`).
   - Mendukung efek sorotan border halus saat file diseret di atas area unggah (*drag-over*).
3. **Persiapan Gambar Sisi Klien (`src/lib/client/prescription-image.ts`):**
   - Validasi cepat MIME (`image/png`, `image/jpeg`, `image/webp`) dan batas mentah awal (maks. 12 MB).
   - Jika ukuran file > 1,5 MB atau dimensi > 1800 px, browser memperkecil resolusi via Canvas ke maks. 1800 px (`image/jpeg`, kualitas `0.85`) agar payload tetap jauh di bawah batas 4,5 MB Vercel dan mempercepat latensi Gemini Vision. Screenshot e-resep berukuran kecil (< 1,5 MB) dikirim langsung apa adanya sebagai PNG tajam.

### 4.2 Backend Ekstraksi `POST /api/ai/prescription-ocr` (`maxDuration = 60`)
- **Validasi Pra-Kuota:**
  1. Wajib login (`401 AUTH_REQUIRED`).
  2. Baca `multipart/form-data` field `image`, validasi MIME, ukuran `1 byte .. 5 MB`, dan **magic bytes header** PNG (`89 50 4E 47`), JPEG (`FF D8 FF`), atau WebP (`RIFF....WEBP`). Kesalahan format mengembalikan `400 INVALID_IMAGE` / `413 IMAGE_TOO_LARGE` **sebelum** memanggil `resolveAiAccess`.
- **Gatekeeper Akses:** Memanggil `resolveAiAccess({ featureKey: "scan_resep", request })`.
- **Gemini Vision Stateless (`src/lib/services/prescription-ocr.ts`):**
  - Mengirim `Uint8Array` + `mediaType` via `generateText` (`temperature: 0`, `maxRetries: 0`, `runGeminiProfileWithFallback("monograph")`).
  - System prompt ketat:
    - Ekstrak **hanya** daftar nama obat yang terbaca jelas pada resep/daftar obat.
    - Abaikan seluruh data identitas pasien, nomor RM/NIK, nama dokter, kop rumah sakit, tanggal, harga, dan informasi non-obat lainnya.
    - Dilarang mengarang obat yang tidak terlihat pada gambar. Jika gambar bukan resep/daftar obat atau tidak terbaca sama sekali, set `is_prescription: false` dan `items: []`.
  - Validasi hasil menggunakan skema Zod `.strip()` (`prescriptionOcrLlmSchema`, maks. 30 item).
- **Auto-Matching Katalog Lokal (Deterministik):**
  - Setiap obat hasil bacaan dicocokkan secara paralel terbatas ke katalog Supabase (`searchDrugs` mode `brand` dan `generic` dengan ambang keyakinan `evaluateClinicalMatch`, ditambah kamus alias lokal) agar apoteker langsung mendapat pratinjau padanan `Merek` (beserta zat aktif penyusunnya) atau `Generik`, dan jatuh ke `Manual` jika belum terdaftar di katalog lokal.
- **Respons API:**
  ```json
  {
    "isPrescription": true,
    "items": [
      {
        "id": "ocr-0",
        "rawName": "Captopril 25 mg tab",
        "suggestedName": "Captopril",
        "strength": "25 mg",
        "dosageForm": "Tablet",
        "confidence": "high",
        "matchedKind": "generic",
        "productId": null,
        "ingredientId": "uuid",
        "brandManufacturer": null,
        "brandIngredients": [],
        "usanName": "Captopril",
        "drugClass": "ACE Inhibitor"
      }
    ],
    "aiAccessUsed": true,
    "quota": { "featureKey": "scan_resep", "used": 1, "remaining": 2, "limit": 3, "resetAt": "00:00 WIB", "resetDate": "2026-12-15" }
  }
  ```

### 4.3 Layar Konfirmasi Wajib (`ConfirmationDrugList`)
- Begitu OCR selesai dengan `items.length > 0`, panel konfirmasi *inline* muncul di panel kiri (tepat di bawah dropzone) sebelum item masuk ke daftar skrining utama:
  - Menampilkan setiap item obat dalam baris yang dapat diedit namanya (`<input>`), lengkap dengan lencana jenis padanan (`Merek` / `Generik` / `Manual`), keterangan kekuatan/sediaan bila terbaca, lencana amber tipis `Perlu cek` bila `confidence === "low"`, dan tombol hapus per item (`min-h-11` di mobile).
  - Bila pengguna menyunting teks nama obat pada suatu baris, ikatan otomatis `productId`/`ingredientId` direset aman menjadi `Manual` agar tidak terjadi ketidakcocokan antara teks yang diedit dan ID lama.
  - Tombol aksi:
    - Primary CTA: **`Tambahkan ke Daftar (N Obat)`** — menambahkan seluruh obat terpilih ke daftar obat utama (otomatis melewati item yang sudah identik, mendukung skenario e-resep 2 *screenshot*). Saat panel konfirmasi terbuka, tombol **Periksa Interaksi** turun menjadi `variant="outline"` agar tetap maksimal 1 tombol primary per viewport.
    - Secondary CTA (muncul bila daftar utama sudah berisi obat): **`Ganti Daftar`**.
    - Tombol batal: **`Batal`**.
- Jika `isPrescription === false` atau `items.length === 0`, tampilkan pesan Bahasa Indonesia ramah bahwa tidak ditemukan daftar obat yang terbaca jelas pada gambar dan sarankan mengambil *screenshot* lebih tajam atau mengetik manual.
- Jika OCR terkena `BYOK_REQUIRED` (`403`) atau `DAILY_FEATURE_QUOTA_EXCEEDED` (`429` untuk kuota `Scan Resep`), tampilkan notifikasi klinis ramah yang sama (tombol 1-klik membuka `ByokSettingsModal` untuk `403`, keterangan reset `00:00 WIB` untuk `429`) tanpa menghilangkan daftar obat yang sudah ada.

---

## 5. Penanganan Error & Pengujian

- **Pesan Error Profesional (Zero Developer Copy Leakage):** Seluruh kode (`INVALID_IMAGE`, `IMAGE_TOO_LARGE`, `INVALID_BATCH_TOKEN`, `BYOK_REQUIRED`, `DAILY_FEATURE_QUOTA_EXCEEDED`, `INVALID_BYOK_KEY`) dipetakan ke kalimat Bahasa Indonesia klinis yang ramah pengguna tanpa *stack trace* atau kode internal mentah.
- **Rencana Pengujian Otomatis (`vitest`):**
  1. `interaction-batch-token.test.ts`: pembuatan, verifikasi, penolakan token kedaluwarsa, salah pengguna, *signature* diubah, dan `pairKey` di luar daftar izin.
  2. `ai-access.test.ts`: memastikan `skipQuotaConsumption: true` tetap mewajibkan login & BYOK untuk akun Free tanpa memanggil `consumeDailyFeatureQuota`.
  3. `interaction-engine.test.ts`: menerima 13+ item obat, `batchMode: "progressive"` hanya memanggil `resolveAiAccess` 1x dan langsung mengembalikan duplikasi + cache hits + `pendingPairs`, serta `fetchCachedInteractionsBatch` menggunakan `.in()` tanpa `.or()` panjang.
  4. `api/interactions/check/route.test.ts` & `api/interactions/check/batch/route.test.ts`: alur lengkap Fase 1 -> token -> Fase 2 chunked batch & penolakan token ilegal.
  5. `prescription-ocr.test.ts` & `api/ai/prescription-ocr/route.test.ts`: validasi magic bytes & ukuran sebelum potong kuota, strict Zod parsing (`.strip()`), `temperature: 0`, auto-matching katalog lokal, dan penanganan gambar non-resep.
  6. `prescription-image.test.ts`: ekstraksi file gambar dari *clipboard* vs mengabaikan paste teks biasa, validasi tipe file.
  7. `interaction-ui.test.tsx`: daftar > 6 obat (13 obat) tanpa batas, `mergeBatchResultsIntoInteractionResponse`, render `PrescriptionDropzone` (bebas teks UU PDP), dan render `ConfirmationDrugList` (termasuk lencana `Perlu cek` dan tombol konfirmasi).
- **Verifikasi Wajib Akhir:** `npm run typecheck`, `npm run lint`, `npm run test -- --maxWorkers=4`, dan `npm run build` seluruhnya harus lulus 100%.
