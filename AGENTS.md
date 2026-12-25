# AGENTS.md — Engineering Constitution & AI Coding Rules for Appoteker

Dokumen ini adalah hukum teknis wajib bagi setiap AI coding agent yang bekerja pada repositori **Appoteker**. Selalu baca `PRD.md`, `DESIGN.md`, dan `AGENTS.md` sebelum menulis atau memodifikasi kode apa pun.

---

## 1. Hierarki Otoritas & Protokol Trio Desain (WAJIB DIPATUHI)

Proyek ini menggunakan alur **Trio (`DESIGN.md` + Figcraft + AI IDE Skills yang fleksibel)**. Apabila terjadi pertentangan instruksi saat membangun antarmuka atau arsitektur, ikuti urutan pemenang mutlak berikut dari tertinggi ke terendah:

1. **Tingkat 1 — Hukum Mutlak (`AGENTS.md` & `DESIGN.md`):**
   - `AGENTS.md` mengunci keselamatan klinis, anti-halusinasi, privasi data (UU PDP), keamanan Hybrid BYOK, dan arsitektur database.
   - `DESIGN.md` mengunci token warna semantik klinis, tipografi `font-mono tabular-nums`, komponen klinis inti, dan seluruh *Negative Constraints* anti-AI slop.
   - **Tidak ada referensi visual maupun skill apa pun yang boleh melanggar Tingkat 1.**
2. **Tingkat 2 — Cetak Biru Visual (Figcraft):**
   - Saat pengguna memberikan referensi dari Figcraft (terutama untuk 3 layar patokan), gunakan Figcraft sebagai acuan **struktur tata letak, susunan blok, proporsi, dan hierarki visual**.
   - Implementasikan ulang secara bersih dengan komponen `shadcn/ui` dan Tailwind responsif—dilarang menempel kode ekspor mentah berdimensi piksel kaku, dan wajib mengoreksi elemen Figcraft yang menyimpang dari token `DESIGN.md`.
3. **Tingkat 3 — AI IDE Skills (Fleksibel):**
   - Agen bebas memanfaatkan **skill apa pun yang sedang aktif atau terpasang di IDE pengguna** (baik skill desain frontend, arsitektur Next.js/Supabase, aksesibilitas, refactoring, maupun testing—tanpa terkunci pada satu nama skill tertentu) untuk meningkatkan kualitas eksekusi, kerapian kode, responsivitas, dan audit mandiri.
   - Apabila sebuah skill memberikan saran gaya visual yang bertentangan dengan `DESIGN.md` (misalnya font dekoratif, gradasi neon, emoji di label UI, animasi berat, atau gaya *landing page* agensi), **abaikan saran gaya tersebut dan selalu menangkan `DESIGN.md`**.

---

## 2. Locked Tech Stack

- **Framework:** Next.js 15+ (App Router, TypeScript `strict: true`, SSR untuk rute publik SEO)
- **UI & Styling:** Tailwind CSS + `shadcn/ui` + `lucide-react` + `next-themes` (Light/Dark Mode)
- **Database & Auth:** Supabase (`@supabase/ssr`, PostgreSQL dengan ekstensi `pg_trgm`, Row Level Security aktif)
- **Validation:** `zod` (wajib untuk semua input Route Handler, env vars, dan AI Structured Outputs)
- **AI SDK:** Vercel AI SDK (`ai`, `@ai-sdk/google`) menggunakan model Google Gemini (`gemini-2.5-flash` untuk OCR/ETL/ringkasan cepat; `gemini-2.5-pro` opsional untuk penalaran DRP/PCNE kompleks)
- **Payment Gateway:** Midtrans Snap API (dengan verifikasi SHA-512 webhook signature)
- **Background Jobs (Farmagazine):** **Inngest** (opsi utama, *step functions* anti-timeout) atau **GitHub Actions Cron** yang memanggil endpoint per tahapan—untuk menghindari batas *timeout* paket gratis Vercel Hobby.
- **Testing:** `vitest` (wajib untuk kalkulator dosis, guardrails, parser katalog, dan radar interaksi)

---

## 3. Canonical Directory Structure

```text
/
├── PRD.md
├── DESIGN.md
├── AGENTS.md
├── data_master/                   # File lokal sumber seeding (gitignored untuk file besar)
│   ├── Indeks obat.md             # Katalog dasar (baseline 2021) merek obat lokal Indonesia
│   ├── tga_pregnancy.csv
│   ├── ddinter_interactions.csv
│   └── essential_dosing.csv
├── supabase/
│   └── migrations/                # File SQL bernomor urut (001_initial_schema.sql, dst.)
├── scripts/                       # Skrip CLI seeding & pre-warming (tsx)
│   ├── seed-indeks-obat.ts        # Parser & seeder idempotent untuk data_master/Indeks obat.md
│   ├── seed-tga.ts
│   ├── seed-ddinter.ts
│   ├── seed-dosing.ts
│   └── prewarm-top-drugs.ts
├── src/
│   ├── app/
│   │   ├── (public)/              # SSR Publik tanpa login: /obat/merek/[slug], /obat/generik/[slug], /farmagazine/...
│   │   ├── (app)/                 # Workspace ber-login: /scan-resep, /drp, /lit-review, /kalkulator, /billing
│   │   ├── admin/
│   │   │   ├── farmagazine/       # Admin-only 1-Click Approval Berita
│   │   │   └── drugs/             # Admin-only 1-Click Approval Usulan Merek Lokal Baru
│   │   └── api/
│   │       ├── drugs/
│   │       │   ├── search/        # Pencarian fuzzy PostgreSQL (pg_trgm)
│   │       │   ├── discover/      # Live API Auto-Discovery (RxNav + openFDA + LactMed) & openFDA Brand Fallback
│   │       │   └── brand-requests/# Submit usulan merek lokal baru (POST) & moderasi Admin
│   │       ├── ai/
│   │       ├── midtrans/
│   │       └── inngest/           # Atau cron/* untuk pipeline Farmagazine
│   ├── components/
│   │   ├── ui/                    # shadcn/ui primitives
│   │   ├── clinical/              # ClinicalSafetyStrip, DrugCombinationTabs, SuggestBrandEmptyState, ConfirmationDrugList, InteractionCard, SourceCitationBadge, DisclaimerBanner, AnonymizeConsentAlert
│   │   ├── byok/                  # ByokUpgradeModal, ApiKeySettings
│   │   └── layout/                # MobileBottomNav, DesktopSidebar, SplitPaneWorkspace
│   └── lib/
│       ├── ai/
│       │   ├── client.ts          # Resolver Hybrid BYOK (Pro -> 3x Tester -> Header BYOK)
│       │   ├── guardrails.ts      # Numeric Guardrail & Citation Guardrail
│       │   └── schemas.ts         # Seluruh Zod schema untuk generateObject
│       ├── calculators/           # PURE TypeScript math functions + *.test.ts
│       ├── constants/
│       │   └── pcne-v91.ts        # Kamus enum resmi PCNE Classification V9.1
│       ├── services/
│       │   ├── drug-lazy-cache.ts # Lazy Caching + Live Auto-Discovery + openFDA Brand Fallback + Refresh 180 hari + Request Lock
│       │   ├── interaction-radar.ts # Ekspansi merek -> zat aktif, deteksi duplikasi, query DDInter
│       │   ├── literature.ts      # PubMed E-utilities + OpenAlex + Cache TTL 14 hari
│       │   └── midtrans.ts        # Snap token generator & SHA-512 webhook verifier
│       ├── agents/farmagazine/    # 4 modul agen terpisah (finder, writer, reviewer, publisher)
│       ├── inngest/               # Definisi step functions background job Farmagazine
│       ├── config/quotas.ts       # Konfigurasi kuota Tester (3x) & batas harian Pro
│       └── supabase/              # server.ts, client.ts, admin.ts
```

---

## 4. Golden Rules of Medical AI Safety (NON-NEGOTIABLE)

Pelanggaran terhadap poin mana pun di bagian ini adalah **bug kritis**:

1. **NO LLM MATH:**
   - Dilarang menyuruh Gemini menghitung dosis, konversi puyer, CrCl, eGFR, BSA, IBW/AdjBW, atau kecepatan infus.
   - Seluruh perhitungan wajib ditulis sebagai *pure function* di `src/lib/calculators/` lengkap dengan *unit test* Vitest.
   - Pada mode *Smart Natural Language Input*, AI hanya mengekstrak JSON parameter via `generateObject`, lalu hasilnya diproses oleh fungsi TypeScript deterministik.

2. **STRICT STRUCTURED OUTPUTS & TEMPERATURE 0:**
   - Seluruh pemanggilan AI klinis wajib memakai `temperature: 0` dan `generateObject` berbasis skema Zod ketat.
   - System prompt wajib memerintahkan model mengembalikan `"Informasi tidak tersedia pada referensi"` daripada mengarang fakta di luar konteks sumber.

3. **NUMERIC GUARDRAIL PADA ETL LAZY CACHING & AUTO-DISCOVERY:**
   - Setiap terjemahan/ringkasan openFDA & LactMed wajib melewati `validateClinicalNumbers(sourceText, translatedJson)` di `src/lib/ai/guardrails.ts`.
   - Ekstrak angka + satuan klinis (`mg`, `mcg`, `g`, `mL`, `IU`, `jam`, `/kg`) dan bandingkan dengan sumber asli; tandai `needs_review = true` di `active_ingredients` jika ditemukan selisih atau kehilangan angka kritis.

4. **CITATION GUARDRAIL PADA MINI LITERATURE REVIEW:**
   - Dilarang mencari jurnal dari memori internal LLM.
   - Backend menarik abstrak asli dari PubMed & OpenAlex terlebih dahulu, lalu `verifyCitations(llmOutput, fetchedArticles)` wajib memverifikasi 100% kecocokan `doi` dan `url`. Baris yang gagal verifikasi langsung dihapus sebelum dikirim ke klien.

5. **STRICT ENUM PCNE V9.1:**
   - Fitur 6 wajib memvalidasi setiap kode masalah (`P1.1`–`P3.2`), penyebab (`C1.1`–`C9.2`), dan intervensi (`I0.1`–`I4.2`) menggunakan `z.enum(...)` dari `src/lib/constants/pcne-v91.ts`.

6. **MANDATORY HUMAN-IN-THE-LOOP (HITL):**
   - **Fitur 5 (Foto Resep):** `/api/ai/prescription-ocr` HANYA mengembalikan daftar obat terdeteksi ke layar `ConfirmationDrugList`. Dilarang keras menggabungkan OCR dan analisis interaksi tanpa konfirmasi edit pengguna.
   - **Fitur 4 (Farmagazine):** Agen Publisher HANYA boleh menyimpan artikel dengan `status = 'pending_review'`. Publikasi (`published`) hanya dapat dipicu oleh endpoint Admin terautentikasi.
   - **Fitur 1 (Usulan Merek Lokal Baru):** Pengajuan dari `SuggestBrandEmptyState` disimpan ke `drug_brand_requests` dengan `status = 'pending'` dan hanya boleh masuk ke `drug_products` setelah disetujui Admin melalui `/admin/drugs`.

---

## 5. Security, Hybrid BYOK & Privacy Rules (UU PDP)

1. **Hybrid BYOK Key Resolver (`src/lib/ai/client.ts`):**
   - Urutan resolusi API Key pada setiap endpoint AI ber-login:
     1. Jika user berstatus **Pro aktif** (`profiles.pro_expires_at > now()`) → cek kuota harian Pro di `user_usage_logs` → pakai `process.env.GEMINI_API_KEY`.
     2. Jika user memiliki **sisa kuota Free Tester** (`profiles.tester_credits_used < 3`) → increment `tester_credits_used` secara atomik via RPC PostgreSQL → pakai `process.env.GEMINI_API_KEY`.
     3. Jika kuota Tester habis → baca header HTTPS `x-gemini-api-key` milik pengguna. Jika kosong/tidak valid, kembalikan HTTP `402` dengan `{ code: "REQUIRE_BYOK_OR_PRO" }`.
   - **ZERO SERVER STORAGE FOR BYOK:** Dilarang keras menyimpan `x-gemini-api-key` ke Supabase, mencetaknya ke `console.log`, atau mengirimnya ke error tracker. Di sisi klien, simpan hanya di `localStorage` (`appoteker_gemini_key`).

2. **Zero Persistent PII (Kepatuhan UU PDP):**
   - Foto/screenshot resep (Fitur 5) dan teks klinis S/O pasien (Fitur 6) wajib diproses **100% di memori (*stateless*)**.
   - Dilarang mengunggah foto resep ke Supabase Storage/S3 dan dilarang menyimpan data S/O pasien ke tabel database maupun server log.

3. **Keamanan Midtrans Webhook:**
   - `/api/webhooks/midtrans` wajib memverifikasi `signature_key === SHA512(order_id + status_code + gross_amount + MIDTRANS_SERVER_KEY)`.
   - Pembaruan `payment_transactions` dan `profiles.pro_expires_at` wajib *idempotent* berdasarkan `order_id`.

---

## 6. Database Schema, Seeding, Auto-Discovery & Lazy Caching Rules

1. **Tabel Inti Supabase (Aktifkan `pg_trgm` & RLS):**
   - `profiles`: `id (FK auth.users)`, `role ('user' | 'admin')`, `tester_credits_used (int default 0)`, `pro_expires_at (timestamptz)`.
   - `active_ingredients`: `id`, `slug (unique)`, `inn_name (unique)`, `usan_name`, `rxcui (unique)`, `atc_code`, `drug_class`, `indications`, `adult_dosing`, `pediatric_dosing`, `renal_hepatic_adjustment`, `adverse_effects (jsonb)`, `pregnancy_profile (jsonb)`, `lactation_profile (jsonb)`, `raw_openfda_interactions (text)`, `source_citations (jsonb)`, `needs_review (boolean default false)`, `clinical_synced_at (timestamptz nullable)`, `updated_at`.
   - `drug_products`: `id`, `slug (unique)`, `source_key (unique)`, `source_type ('indeks_obat_2021' | 'openfda_global' | 'admin_verified' default 'indeks_obat_2021')`, `nie_bpom (nullable)`, `brand_name`, `is_generic_branded (boolean default false)`, `manufacturer (nullable)`, `dosage_form (nullable)`, `packaging (nullable)`, `registration_status (default 'Aktif')`. (Indeks GIN `pg_trgm` pada `brand_name`).
   - `product_ingredients`: `id`, `product_id (FK)`, `ingredient_id (FK)`, `strength_value (numeric nullable)`, `strength_unit (nullable)`.
   - `ingredient_synonyms`: `id`, `ingredient_id (FK)`, `synonym_term`. (Indeks GIN `pg_trgm`).
   - `drug_brand_requests` (**Antrean Usulan Merek Lokal Baru**): `id (uuid PK)`, `brand_name (text not null)`, `active_ingredient_text (text not null)`, `manufacturer (text nullable)`, `dosage_form (text nullable)`, `submitted_by (FK auth.users nullable)`, `status ('pending' | 'approved' | 'rejected' default 'pending')`, `admin_notes (text nullable)`, `created_at (timestamptz default now())`. (RLS: publik/user boleh `INSERT` dengan rate limit; hanya `role = 'admin'` yang boleh `SELECT` seluruh antrean dan `UPDATE` status).
   - `drug_interactions` (**Format 5 Kolom CSV DDInter**): `id`, `ddinter_id_a`, `drug_a_name (lowercase, indexed)`, `ddinter_id_b`, `drug_b_name (lowercase, indexed)`, `severity ('Major' | 'Moderate' | 'Minor' | 'Unknown')`. Pencarian selalu simetris `(A, B)` atau `(B, A)`.
   - `essential_dosing_rules`: `id`, `ingredient_id (FK)`, `population`, `min_mg_per_kg_day`, `max_mg_per_kg_day`, `max_single_dose_mg`, `max_daily_dose_mg`, `frequency_options (jsonb)`, `reference_source`.
   - `literature_cache`: `id`, `query_hash (unique)`, `query_text`, `result_json (jsonb)`, `expires_at`.
   - `farmagazine_articles`: `id`, `slug (unique)`, `title`, `summary`, `body_markdown`, `source_urls (jsonb)`, `agent_review_notes`, `status ('draft' | 'pending_review' | 'published' | 'rejected')`, `published_at`, `created_at`.
   - `ingredient_fetch_locks`: `lock_key (text PK — memakai ingredient_id atau normalized query key)`, `locked_at (timestamptz default now())`.
   - `user_usage_logs` & `payment_transactions`.

2. **Aturan Wajib Seeding `data_master/Indeks obat.md` (`scripts/seed-indeks-obat.ts`):**
   - **Peran Data:** `Indeks obat.md` adalah katalog dasar (*baseline*) 2021, bukan daftar tertutup. Set seluruh baris hasil seeding dengan `source_type = 'indeks_obat_2021'`.
   - **Inspeksi Struktur Dulu:** Sebelum menulis parser `scripts/seed-indeks-obat.ts`, agen WAJIB membaca minimal **50 baris pertama** `data_master/Indeks obat.md` untuk memetakan pola heading, daftar, tabel, pemisah obat kombinasi, dan format kekuatan sediaan secara presisi.
   - **Path Aman untuk Nama File Berspasi:** Wajib mengakses file menggunakan `path.join(process.cwd(), 'data_master', 'Indeks obat.md')`.
   - **Idempotent `source_key`:** Bangkitkan `source_key` deterministik dari kombinasi `brand_name + manufacturer + dosage_form` dan gunakan `upsert` agar aman dijalankan ulang tanpa duplikat. Kolom `nie_bpom` dan `packaging` boleh `null`; obat kombinasi wajib dipecah ke baris terpisah pada `product_ingredients`.

3. **Aturan Live API Auto-Discovery & openFDA Brand Fallback (`src/lib/services/drug-lazy-cache.ts`):**
   - **Mode Generik (Auto-Discovery):** Jika pencarian di PostgreSQL kosong dan user memicu `/api/drugs/discover?mode=generic&q=...`:
     1. Validasi keberadaan obat di **RxNav API** (`/REST/rxcui.json` atau `approximateTerm.json`) atau **openFDA** (`openfda.generic_name`).
     2. **ANTI-SPAM WAJIB:** Jika RxNav dan openFDA tidak menemukan kecocokan obat yang valid, **langsung hentikan proses dan kembalikan HTTP `404`**—DILARANG memanggil Gemini API untuk input tidak dikenal atau teks acak.
     3. Pasang lock pada `ingredient_fetch_locks` menggunakan `lock_key` yang dinormalisasi (`rxcui` atau `usan_name`) untuk mencegah duplikasi request.
     4. Tarik label klinis terbaru openFDA + NCBI LactMed, jalankan terjemahan Gemini (`temperature: 0`, Zod) + `validateClinicalNumbers()`, lalu simpan permanen ke `active_ingredients` dengan mengisi `clinical_synced_at = now()`, simpan `raw_openfda_interactions`, dan tambahkan sinonim pencarian ke `ingredient_synonyms`.
   - **Mode Merek (openFDA Brand Fallback):** Jika pencarian di `drug_products` kosong dan user memicu `/api/drugs/discover?mode=brand&q=...`:
     1. Cek `openfda.brand_name` pada openFDA Drug Label API.
     2. Jika ditemukan, buat/tautkan zat aktif ke `active_ingredients` (jalankan alur Lazy Caching di atas), lalu simpan produk ke `drug_products` dengan `source_type = 'openfda_global'` dan relasinya di `product_ingredients`.
     3. Jika tidak ditemukan (merek khusus pabrikan lokal pasca-2021), kembalikan status `{ found: false, suggestBrandFlow: true }` agar UI menampilkan komponen `SuggestBrandEmptyState`.
   - **Rate Limiting Discovery:** Terapkan batas wajar pada endpoint `/api/drugs/discover` (mis. maks 10 panggilan discovery per IP per menit) untuk melindungi kuota openFDA/NCBI dan token Gemini server.

4. **Anti-Thundering Herd & Refresh Cache 180 Hari:**
   - Sebelum memanggil RxNav/openFDA/LactMed, cek `ingredient_fetch_locks`. Jika lock aktif kurang dari 30 detik, lakukan *polling* singkat hingga data tersedia.
   - Jika suatu zat aktif sudah memiliki data klinis tetapi `clinical_synced_at` lebih tua dari **180 hari**, tetap sajikan data tersimpan agar respons cepat, lalu picu pembaruan ulang (*background refresh*) yang dilindungi lock agar informasi keamanan klinis selalu mutakhir.

5. **Aturan Moderasi Usulan Merek Lokal (`/admin/drugs`):**
   - Endpoint persetujuan merek wajib memverifikasi `profiles.role === 'admin'`.
   - Saat Admin menekan **Approve**, transaksi database wajib meng-upsert baris di `drug_products` dengan `source_type = 'admin_verified'`, menautkannya ke satu atau lebih `active_ingredients` via `product_ingredients`, dan mengubah status `drug_brand_requests` menjadi `'approved'`.

6. **Zero Runtime Scraping:**
   - Dilarang menulis kode *HTML scraping* di dalam Next.js Route Handler. Semua data eksternal hanya berasal dari seeding file lokal `/data_master/` (`Indeks obat.md` dan file CSV) atau REST API/RSS resmi.

---

## 7. Coding Discipline, Anti-Slop Audit & Phased Delivery

1. **No Mock Data & No Silent Failures:**
   - Dilarang menaruh data obat, interaksi, atau jurnal fiktif (*hardcoded mock*) di kode produksi.
   - Jika `data_master/Indeks obat.md` atau file CSV di `/data_master/` tidak ditemukan saat menjalankan skrip *seed*, hentikan eksekusi dengan pesan error eksplisit yang menampilkan path file yang dicari.
   - Dilarang membuat blok `catch {}` kosong.

2. **Checklist Wajib Sebelum Menyatakan Fase Selesai:**
   - Jalankan dan pastikan lulus:
     - `npm run typecheck` (`tsc --noEmit`)
     - `npm run lint`
     - `npm run test` (Vitest)
   - Lakukan **Anti-Slop Audit** terhadap seluruh komponen UI baru: pastikan tidak ada gradasi neon/ungu, tidak ada emoji di elemen UI, tidak ada bayangan kartu tebal, semua angka klinis/dosis memakai `font-mono tabular-nums`, dan `<DisclaimerBanner />` terpasang pada halaman hasil klinis.

3. **Protokol Eksekusi Bertahap (Satu Fase per Sesi):**
   - Kerjakan berurutan: **Fase 0 → Fase 1 → Fase 2 → Fase 3** sesuai `PRD.md`.
   - **Berhenti di akhir setiap fase**, laporkan daftar file yang dibuat/diubah, variabel `.env` yang dibutuhkan, dan langkah uji manual untuk disetujui pengguna sebelum melangkah ke fase berikutnya.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
