# Desain Arsitektur: Multi-Pass Dosing Grounding, Sitasi Spesifik per Card, & Tata Letak Monografi Full-Width Dropdown

- **Tanggal:** 2026-12-25
- **Modul:** Pusat Informasi Obat (`/obat/merek/[slug]`, `/obat/generik/[slug]`, `/api/drugs/discover`, `AppShell`, `DrugCombinationTabs`, `IngredientMonographView`)
- **Status:** Disetujui secara Arah — Menunggu Tinjauan Dokumen Spesifikasi & Rencana Implementasi
- **Acuan Wajib:** `AGENTS.md`, `PRD.md`, keputusan desain pengguna sesi 2026-12-25

---

## 1. Latar Belakang & Masalah Nyata yang Diselesaikan

Audit langsung terhadap halaman detail merek obat kombinasi (**Triprolidine 1.25 mg Sirup**) mengungkap 4 masalah konkret sekaligus peluang peningkatan ergonomi klinis:

1. **Kebocoran Label Kombinasi OTC pada Dosis Zat Tunggal (Kritis Keselamatan Pasien):**
   - Di Amerika Serikat, beberapa zat aktif populer Indonesia (*Triprolidine*, *Ambroxol*, *Domperidone*, *Metamizole*, *Betahistine*, *Eperisone*, *Piracetam*) tidak memiliki label tunggal FDA yang lengkap.
   - Pipeline `openFDA` sebelumnya jatuh ke label kombinasi OTC (`Night Severe Cold & Flu` / `Day Cold & Flu`), sehingga dosis *"2 kaplet setiap 4 jam ... maks 8/12 kaplet"* bocor ke monografi tunggal **Triprolidine Sirup**.
   - Selain itu, teks `dosage_and_administration` dipotong di `4.000` karakter dan `dosage_and_administration_table` belum diekstrak, sehingga tabel dosis anak dan penyesuaian CrCl sering terpotong.
   - `pionas.pom.go.id` sering mengalami galat/timeout sehingga tidak layak dipakai sebagai ketergantungan *live runtime*.
2. **Sitasi Tidak Spesifik per Pernyataan / Card:**
   - Seluruh sitasi sebelumnya menumpuk di satu kotak bawah (`Referensi & sitasi klinis`). Apoteker tidak dapat langsung memverifikasi sumber spesifik untuk *Dosis dewasa*, *Dosis anak*, *Penyesuaian ginjal & hati*, atau *Efek samping* di kartu terkait.
3. **Tata Letak Monografi Belum Full-Width & Kolom Zig-Zag:**
   - `AppShell` membatasi konten pada `max-w-[1440px]`, meninggalkan ruang kosong kiri-kanan pada layar lebar.
   - Tab *Komposisi kombinasi* (`DrugCombinationTabs`) bertumpuk di sisi kiri (`flex-none`), tidak mengisi lebar bar.
   - Grid baris pertama (`5/12` vs `7/12`) tidak sejajar dengan baris kedua (`6/12` vs `6/12`), menciptakan garis tengah zig-zag.
4. **Kepadatan Baca Awal Terlalu Tinggi:**
   - Semua isi card terbuka sekaligus dari awal, memaksa apoteker menggulir panjang saat hanya ingin mengecek 1 bagian spesifik (mis. dosis anak atau keamanan menyusui).

---

## 2. Keputusan Desain yang Sudah Dikunci Pengguna

1. **Cakupan Full-Width:** Seluruh halaman workspace di dalam `AppShell` memakai lebar penuh (`w-full` tanpa `max-w-[1440px]`) dengan padding tepi sejajar antara top bar dan konten utama (`px-4 sm:px-6 md:px-8`), serta bar tab *Komposisi kombinasi* melebar penuh (`flex-1` merata untuk 2–4 zat aktif; *horizontal scroll* bila >4 zat aktif).
2. **Grid Sejajar & Sitasi Spesifik per Card:**
   - Semua pasangan card pendek yang berdampingan memakai **`lg:grid-cols-2` (50% / 50% sama lebar)** dengan `items-start` agar garis vertikal tengah lurus sempurna dan card yang tertutup tidak ikut melar kosong.
   - Card penuh (*Efek samping umum & serius*, *Keamanan kehamilan TGA & FDA*, *Bentuk sediaan & kekuatan lazim*) tetap lebar penuh 100%.
   - Setiap card memiliki **footer sitasi spesifik** yang dapat diklik langsung ke URL sumber primer terverifikasi (Citation Guardrail: 0% URL karangan LLM).
3. **Semua Deskripsi Card Default Tersembunyi (Dropdown) + 3 Pengaman UX:**
   - Seluruh card konten monografi dimulai dalam keadaan **tertutup** (`isOpen = false`, `aria-expanded="false"`, panel memakai atribut `hidden` agar SSR/SEO tetap utuh).
   - **Pengaman 1:** Header setiap card menampilkan **indikator status ringkas 1 baris** di kanan (mis. `3 indikasi · Drugs.com`, `Terverifikasi Apoteker`, `Tidak tersedia`, `3 umum · 1 serius`, `TGA: A · FDA: PLLR`, `Menyusui: Waspada`) untuk mencegah *blind clicking*.
   - **Pengaman 2:** Tombol **`Buka semua` / `Tutup semua`** tersedia di atas grid monografi.
   - **Pengaman 3:** **`ClinicalSafetyStrip`** (header) dan **banner peringatan `needs_review`** tetap selalu terbuka (tidak disembunyikan).
4. **Pembaruan Otomatis Cache Obat Lama (Skema v2):**
   - Obat yang sudah ter-cache dengan skema lama (`monograph_schema_version < 2`) memicu **auto lazy re-sync non-blokir** saat dibuka + tersedia tombol manual **`Perbarui referensi`**. Jika akun Free tidak memiliki BYOK atau kuota harian habis saat auto-upgrade, data cache v1 tetap ditampilkan secara utuh tanpa galat memblokir.

---

## 3. Arsitektur Backend: Multi-Pass Dosing Grounding & Verifiable Section Citations

### 3.1 Skema Database (`supabase/migrations/010_dosing_grounding_and_section_citations.sql`)

Menambahkan kolom non-destruktif pada 2 tabel yang sudah ada:

1. **`public.active_ingredients`:**
   - `dosing_profile jsonb` (nullable): struktur dosis per indikasi, sumber tier (`curated_local`, `openfda_dailymed`, `drugs_com`, `smpc_uk_ema`, `unavailable`), kelengkapan (`complete`, `partial`, `unavailable`), dan metadata verifikasi apoteker.
   - `section_citations jsonb NOT NULL DEFAULT '{}'::jsonb`: peta sitasi terverifikasi per section (`indications`, `adult_dosing`, `pediatric_dosing`, `renal_hepatic_adjustment`, `adverse_effects`, `pregnancy_tga`, `pregnancy_fda`, `lactation`).
   - `monograph_schema_version integer NOT NULL DEFAULT 1`: penanda versi skema monografi (baris lama otomatis `1`; pipeline baru menulis `2`).
   - Kolom teks lama (`adult_dosing`, `pediatric_dosing`, `renal_hepatic_adjustment`) **tetap diisi** untuk kompatibilitas penuh dengan seluruh konsumen & pengujian lama.

2. **`public.essential_dosing_rules`** (sudah ada dari `001_initial_schema.sql`, RLS `public_select` & `admin_all` sudah aktif):
   - `route_group text NOT NULL DEFAULT 'oral'`
   - `dosing_text_id text` (ringkasan dosis Bahasa Indonesia deterministik)
   - `regimens jsonb NOT NULL DEFAULT '[]'::jsonb` (array regimen per indikasi)
   - `renal_hepatic_note text`
   - `reference_url text` (URL rujukan primer resmi yang dapat diklik)
   - `verified_by text` (identitas/nama kurator apoteker)
   - `verified_at timestamptz`

### 3.2 Rantai Sumber Dosis Berlapis (`src/lib/services/dosing-grounding.ts`)

Modul terisolasi baru `src/lib/services/dosing-grounding.ts` mengeksekusi 4 lapis berurutan dengan prinsip **Zero Scraping**, **Zero LLM Math**, dan **Zero URL Hallucination**:

| Lapis | Sumber | Pemicu | Pagar Pengaman Khusus |
| :--- | :--- | :--- | :--- |
| **Lapis 0** | **Kurasi Lokal Supabase (`essential_dosing_rules` dengan `verified_at IS NOT NULL`)** | Selalu dicek pertama | Deterministik penuh (tidak ditulis ulang LLM); menjadi sumber utama untuk obat populer non-FDA/Indonesia & obat indeks terapi sempit. |
| **Pass 1** | **openFDA / DailyMed SPL API** (`dosage_and_administration` hingga `9.000` karakter + **`dosage_and_administration_table`** hasil parsing HTML-tabel ke teks terstruktur + `pediatric_use` + `geriatric_use` + `use_in_specific_populations`) | Bila Lapis 0 kosong | **Anti-OTC-Combination Guard (`isUsableSingleIngredientDosingLabel`)**: menolak label multi-zat (`substanceNames.length > 1`, `genericNames` multi-obat) dan boilerplate kaplet kombinasi flu (`Night Severe Cold & Flu`, `Day Cold & Flu`, `Multi-Symptom`) saat mencari zat aktif tunggal. |
| **Pass 2A** | **Tavily Search Grounding → `drugs.com`** (`include_domains: ["drugs.com"]`, `search_depth: "advanced"`, `include_raw_content: "markdown"`) | Bila Lapis 0 kosong **dan** Pass 1 kosong / ditolak sebagai kombinasi OTC / dosis anak atau ginjal tidak tersedia | **Filter URL Ketat (`isSpecificDrugsComDosageUrl`)**: hanya menerima `drugs.com/dosage/<slug>.html` atau `drugs.com/pro/<slug>.html` yang cocok nama obat; menolak `/international/`, `/mtm/`, `/cdi/`, `/sfx/`, `/answers/`. Ekstraksi chunk terarah (*Usual Adult Dose*, *Usual Pediatric Dose*, *Renal/Liver Dose Adjustments*, *Max Dose*). |
| **Pass 2B** | **Tavily Search Grounding → SmPC UK/EMA** (`include_domains: ["medicines.org.uk", "ema.europa.eu", "products.mhra.gov.uk"]`, `search_depth: "advanced"`, `include_raw_content: "markdown"`) | Bila Lapis 0, Pass 1, dan Pass 2A belum menghasilkan dosis valid (mis. *Ambroxol, Domperidone, Betahistine, Cinnarizine, Piracetam*) | **Filter URL Ketat (`isSpecificSmpcUrl`)**: menerima halaman SmPC/EPAR/MHRA yang cocok dengan nama obat INN; mengekstrak **Section 4.2 Posology and method of administration** (serta 4.1 & 4.8 jika openFDA kosong). Tidak memakai `pionas.pom.go.id` maupun `bnf.nice.org.uk` di runtime. |

### 3.3 Citation Guardrail Anti-Halusinasi URL (`Evidence Registry Pattern`)

Agar sitasi pada setiap card 100% akurat dan dapat diklik untuk diverifikasi tanpa celah halusinasi URL:
1. Sebelum memanggil Gemini, backend menyusun **Registry Bukti Deterministik** berindeks ID pendek (`E0` = Kurasi Lokal, `E1` = DailyMed US FDA, `E2` = Drugs.com Dosage, `E3` = SmPC UK/EMA, `E4` = NCBI LactMed, `E5` = TGA Australia), masing-masing berisi `{ id, source, sectionLabel, url, tier, quoteSnippet }`.
2. Di prompt Gemini (`temperature: 0`, Zod strict), LLM **TIDAK PERNAH** diminta mengeluarkan URL. LLM hanya memilih array ID bukti yang mendukung tiap bagian (`section_evidence_ids`: mis. `adult_dosing: ["E2"]`, `indications: ["E1"]`, `lactation: ["E4"]`).
3. Backend memetakan ID tersebut kembali ke URL asli melalui `verifySectionCitations(rawMap, allowedRegistry)` yang:
   - Membuang ID tidak dikenal dan URL yang gagal `isSafeHttpUrl`.
   - Memastikan setiap bagian yang memiliki teks klinis non-fallback mendapatkan minimal 1 sitasi terverifikasi (menggunakan sumber primer deterministik bagian tersebut jika LLM mengosongkan ID).
   - Mempertahankan `quoteSnippet` pendek verbatim (maks. 220 karakter) dari bukti yang benar-benar di-fetch bila tersedia.

### 3.4 Numeric Guardrail & Completeness Check

- `validateClinicalNumbers()` di `src/lib/ai/guardrails.ts` dijalankan pada gabungan teks sumber (termasuk tabel openFDA & konten dosis Pass 2A/2B) terhadap seluruh ringkasan termasuk regimen terstruktur `dosing_profile`.
- Jika Pass 2A/2B hanya memperoleh snippet pendek tanpa `raw_content` (sehingga rentan kehilangan batas maksimal harian), `dosing_profile.completeness` ditandai `"partial"`, dan UI menampilkan catatan jujur agar apoteker membuka tautan sumber asli.
- Jika `validateClinicalNumbers()` menemukan angka kritis hilang/selisih, `needs_review = true` tetap diset dan banner peringatan permanen tampil di atas kartu monografi.

### 3.5 Auto Lazy Re-Sync untuk Cache v1 & Manual Refresh

- `drugDiscoverInputSchema` pada `/api/drugs/discover` menerima 2 parameter opsional baru:
  - `upgradeIfOutdated?: boolean` — otomatis dikirim oleh `IngredientMonographView` saat `hasSyncedProfile && (current.monograph_schema_version ?? 1) < 2`.
  - `forceRefresh?: boolean` — dikirim ketika pengguna menekan tombol **`Perbarui referensi`**.
- Pada `discoverGenericDrug`:
  - Jika cache sudah ada dan `forceRefresh` atau (`upgradeIfOutdated && needsMonographSchemaUpgrade(existing)`), sistem mengambil lock `ingredient_fetch_locks`, menjalankan pipeline v2, dan mengembalikan `source: "upgraded"`.
  - **Degradasi Aman untuk Auto-Upgrade:** Bila `upgradeIfOutdated === true` gagal karena akun Free belum memasang BYOK (`BYOK_REQUIRED`) atau kuota harian habis (`DAILY_FEATURE_QUOTA_EXCEEDED`), `/api/drugs/discover` tetap mengembalikan data cache v1 (`status: 200`, `source: "cache"`, `upgradeSkippedReason: "byok_required" | "quota_exceeded"`) sehingga data obat yang sudah tersimpan tidak pernah terblokir.

---

## 4. Arsitektur Frontend & UX Monografi

### 4.1 Full-Width Layout (`AppShell` & `DrugCombinationTabs`)
- **`src/components/layout/AppShell.tsx`:** Menghapus `max-w-[1440px]` pada wrapper dalam top bar desktop (`<header>`) dan `<main>`, mempertahankan `w-full px-4 sm:px-6 md:px-8` agar garis kiri dan kanan top bar tetap sejajar tepat `0px` dengan isi halaman di seluruh ukuran monitor.
- **`src/components/clinical/DrugCombinationTabs.tsx`:** Mengubah daftar tab menjadi `w-full`:
  - Untuk `2..4` zat aktif: `grid` / `flex` dengan `flex-1 justify-center` per tab agar memenuhi lebar penuh layar tanpa celah kosong kiri/kanan.
  - Untuk `>4` zat aktif: `w-max min-w-full` dengan *horizontal scroll* bersih.

### 4.2 Grid 50/50 Sejajar & Komponen `MonographAccordionCard`
- **Komponen baru `src/components/clinical/MonographAccordionCard.tsx`:**
  - Props terfokus: `id`, `title`, `isOpen`, `onToggle`, `statusLabel`, `statusTone`, `accentTone`, `citations`, `empty`, `children`.
  - Header penuh dapat diklik (`<button type="button" aria-expanded={isOpen} aria-controls={panelId}>`), menampilkan judul di kiri + **status pill ringkas 1 baris** + ikon `ChevronDown` (`strokeWidth={1.5}`, rotasi halus GPU-accelerated `ease-unslop`) di kanan.
  - Konten dirender di dalam `<div id={panelId} role="region" aria-labelledby={headingId} hidden={!isOpen}>` (tersembunyi secara visual saat awal, namun tetap hadir pada HTML SSR untuk SEO & pengujian).
  - Footer dalam konten merender `SectionCitationFooter` khusus untuk sitasi card tersebut (tautan klikabel `target="_blank" rel="noopener noreferrer"` dengan label `Sumber · Bagian Spesifik ↗`).
- **Susunan Grid pada `IngredientMonographView.tsx`:**
  - **Selalu terbuka (di atas):** Sub-header zat aktif (bila obat kombinasi) + `ClinicalSafetyStrip` + banner peringatan `needs_review` (bila aktif).
  - **Control Strip Monografi:** Indikator jumlah bagian + status pembaruan skema (jika sedang upgrade v1 → v2) + tombol **`Perbarui referensi`** + tombol **`Buka semua` / `Tutup semua`**.
  - **Baris 1 & 2 (Equal 50/50):** `grid grid-cols-1 gap-4 lg:grid-cols-2 items-start`
    1. `Indikasi klinis` (50%) | `Dosis dewasa` (50%, merender regimen terstruktur per indikasi bila ada + `<ClinicalNumericText />`)
    2. `Dosis anak (pediatrik)` (50%) | `Penyesuaian ginjal & hati` (50%)
  - **Blok Full-Width (100%):**
    3. `Efek samping umum & serius` (dropdown, default tertutup, status pill e.g. `3 umum · 1 serius`)
    4. `Keamanan kehamilan (TGA Australia & US FDA)` (dropdown, default tertutup, status pill `TGA: A · FDA: PLLR`; di dalamnya tetap 2 kolom TGA | FDA masing-masing dengan sitasi spesifik)
    5. `Bentuk sediaan & kekuatan lazim` pada `GenericDetailView` (dropdown full-width, default tertutup, status pill `N kelompok sediaan`)
  - **Baris Bawah (Equal 50/50):** `grid grid-cols-1 gap-4 lg:grid-cols-2 items-start`
    6. `Keamanan Menyusui` (50%, status pill `Menyusui: Aman/Waspada/...`, sitasi LactMed/openFDA) | `Referensi & sitasi klinis` (50%, daftar seluruh sumber terverifikasi + tanggal pembaruan)

### 4.3 Tampilan Dosis Terstruktur di Dalam Card Dosis
Jika `dosing_profile` menyediakan `adultRegimens` atau `pediatricRegimens` (dari Lapis 0 Kurasi Lokal, Pass 1, Pass 2A, atau Pass 2B):
- Tampilkan badge asal dosis (`Terverifikasi Apoteker`, `US FDA / DailyMed`, `Drugs.com Dosage`, `SmPC UK/EMA`) dan peringatan ringkas bila `completeness === "partial"`.
- Tampilkan daftar regimen per indikasi dengan pembatas hairline: **Indikasi**, **Dosis & interval** (`font-mono tabular-nums`), **Batas maksimal** (jika ada), serta catatan klinis singkat.
- Jika regimen terstruktur kosong (mis. cache v1 atau narasi tunggal), fallback mulus ke `<ClinicalNumericText text={...} />`.

---

## 5. Rencana Pengujian & Kriteria Keberhasilan

1. **Unit Tests Backend (`vitest`):**
   - `monograph-dosing.test.ts`: validasi `verifySectionCitations` (memblokir URL tak dikenal & `javascript:`), `needsMonographSchemaUpgrade`, parser `dosing_profile`.
   - `dosing-grounding.test.ts`: regresi penolakan label kombinasi OTC pada *Triprolidine*, parsing `dosage_and_administration_table`, urutan Pass 0 → Pass 1 → Pass 2A (`drugs.com/dosage/`) → Pass 2B (SmPC UK/EMA), filter URL (`/international/` ditolak), deteksi `completeness: "partial"`, dan ketahanan galat Tavily.
   - `drug-lazy-cache.test.ts` & `drug-detail.test.ts`: integrasi pipeline v2, `section_citations` persisten, `upgradeIfOutdated` & `forceRefresh`, degradasi aman saat BYOK kosong pada cache v1.
   - `dosing-parser.test.ts`: validasi parser `data_master/essential_dosing.csv`.
2. **Unit Tests UI (`vitest`):**
   - `DrugSearchWorkspace.test.tsx` (tetap lulus 100% tanpa regresi) + `IngredientMonographView.test.tsx` baru: verifikasi semua card default tertutup (`aria-expanded="false"`, `hidden`), status pill per header, tombol `Buka semua`/`Tutup semua`, grid sejajar `lg:grid-cols-2 items-start`, sitasi klikabel per card (`target="_blank" rel="noopener noreferrer"`), full-width `AppShell` & `DrugCombinationTabs`, dan `needs_review` selalu tampak.
3. **Verifikasi Akhir:** `npm run typecheck`, `npm run lint`, `npm run test`, dan pemeriksaan visual langsung di browser (desktop lebar & mobile, Light & Dark Mode).
