# Desain Arsitektur UI: Alur Multi-Halaman Cek Interaksi Obat & Pedoman Proses per Halaman

- **Tanggal:** 2026-12-16
- **Modul:** Cek Interaksi Obat (`/interaksi`, `/interaksi/konfirmasi`, `/interaksi/hasil`) & Pembaruan `DESIGN.md`
- **Status:** Menunggu Peninjauan Akhir Spesifikasi (Siap Masuk Tahap Rencana Implementasi)
- **Acuan Wajib:** `AGENTS.md`, `DESIGN.md`, `PRD.md`, `docs/superpowers/specs/2026-12-15-polypharmacy-screenshot-ocr-design.md`

---

## 1. Latar Belakang & Tujuan

Implementasi `/interaksi` sebelumnya menyatukan seluruh alur kerja — unggah/`Ctrl+V` *screenshot* resep, pencarian katalog, layar konfirmasi HITL (`ConfirmationDrugList`), daftar obat polifarmasi hingga 30 item, hingga hasil skrining interaksi — di dalam satu layar *split-pane* (40% kiri / 60% kanan). Dalam praktik klinis, susunan ini membuat kolom input terasa sempit dan penuh, sementara panel hasil yang memuat mekanisme klinis, manajemen apoteker, dan tautan referensi tidak dapat memanfaatkan lebar penuh layar.

Spesifikasi ini merancang dua pembaruan terpadu:
1. **Memecah Cek Interaksi Menjadi 3 Halaman Proses Terpisah** di bawah segmen `/interaksi` dengan *state* sesi *stateless* di memori melalui Next.js nested layout (`src/app/interaksi/layout.tsx`):
   - **Halaman 1 (`/interaksi`):** Susun Daftar Obat (pencarian katalog, input manual, contoh cepat, dan impor *screenshot* resep).
   - **Halaman 2 (`/interaksi/konfirmasi`):** Layar penuh verifikasi & sunting hasil bacaan OCR resep (*Mandatory Human-in-the-Loop*).
   - **Halaman 3 (`/interaksi/hasil`):** Layar penuh hasil skrining interaksi, progres *batch* polifarmasi, peringatan duplikasi, dan salin ringkasan klinis.
2. **Memperbarui Pedoman Tata Letak di `DESIGN.md` (§4B):** Mengganti aturan wajib *split-pane* untuk fitur mendatang (Fitur 6 DRP/PCNE dan Fitur 3 Mini Literature Review) menjadi pola **Proses per Halaman (*Step-by-Step Multi-Page Workspace*)** agar seluruh modul klinis ke depan memiliki ruang baca penuh yang konsisten.

---

## 2. Batasan Global & Aturan Keselamatan Klinis (Non-Negotiable)

1. **Zero Visual Drift (Warna, Font, & Token `DESIGN.md` Terkunci):**
   - Seluruh token warna (`--brand-primary` `#0F766E` / `#14B8A6`, slate surfaces, warna risiko klinis Danger/Warning/Safe/Info), font (`Plus Jakarta Sans` + `JetBrains Mono` `font-mono tabular-nums`), permukaan datar `border 1px`, dan aturan *Anti-AI Slop* dipertahankan 100%.
2. **Full-Width App Shell:**
   - Ketiga halaman tetap berada di dalam `AppShell` penuh (`DesktopSidebar` + `DesktopContextBar` + `MobileBottomNav`) tanpa membungkus keseluruhan halaman ke kontainer sempit di tengah (`max-w-2xl/3xl/4xl mx-auto`). Batas `max-w-[68ch]` tetap hanya untuk paragraf teks panjang.
3. **Mandatory Human-in-the-Loop (HITL — `AGENTS.md §4.6`):**
   - Selesai membaca *screenshot* resep di `/api/ai/prescription-ocr`, sistem **selalu** menavigasi ke `/interaksi/konfirmasi` dan tidak pernah langsung menjalankan `/api/interactions/check` sebelum apoteker menekan tombol konfirmasi eksplisit.
4. **Zero Persistent PII (`AGENTS.md §5.2`):**
   - Seluruh *state* daftar obat, hasil OCR sementara (`stagedOcrItems`), dan hasil skrining hanya hidup di memori React (`InteractionSessionProvider`). Tidak ada penulisan data resep ke database, `localStorage`, maupun `sessionStorage`.
   - Tidak ada kotak atau istilah legal "UU PDP" pada komponen *dropzone* maupun konfirmasi.
5. **Maksimal 1 Tombol Primary (`variant="default"`) per Viewport (`DESIGN.md §6.5`):**
   - Setiap halaman hanya boleh merender tepat 1 tombol Primary aktif secara bersamaan. Saat banner gatekeeper BYOK tampil dengan CTA Primary, tombol aksi utama lain di halaman yang sama otomatis diturunkan menjadi `variant="outline"`.
6. **Zero API & Backend Breaking Changes:**
   - Seluruh endpoint API (`/api/ai/prescription-ocr`, `/api/interactions/check`, `/api/interactions/check/batch`), middleware autentikasi (`src/lib/supabase/proxy.ts`), dan pemetaan kuota (`resolveFeatureKeyFromPathname("/interaksi/...") -> "interaction_check"`) sudah kompatibel tanpa migrasi database maupun perubahan kontrak API.

---

## 3. Arsitektur Routing, State Sesi, & Modul Komponen

### 3.1 Struktur Rute Next.js App Router
```text
src/app/interaksi/
├── layout.tsx              # AppShell + InteractionSessionProvider + InteractionStepBar + DisclaimerBanner
├── page.tsx                # Halaman 1: Susun Daftar Obat (InteractionInputView)
├── konfirmasi/
│   └── page.tsx            # Halaman 2: Verifikasi Hasil OCR (InteractionConfirmView)
└── hasil/
    └── page.tsx            # Halaman 3: Hasil Skrining Interaksi (InteractionResultsView)
```

### 3.2 `InteractionSessionProvider` (`src/components/clinical/interaction-session-context.tsx`)
Layout `src/app/interaksi/layout.tsx` membungkus seluruh sub-rute `/interaksi/*` sehingga *provider* tetap terpasang (*mounted*) selama pengguna berpindah antar-halaman 1, 2, dan 3:
- **State yang Dikelola:**
  - `items: InteractionBuilderItem[]` — daftar obat aktif (`0..30` item).
  - `builderFeedback: { tone: "info" | "warning"; message: string } | null` — pesan status penambahan/penggantian obat.
  - `isExtractingOcr: boolean`, `ocrError: string | null`, `stagedOcrItems: ExtractedPrescriptionDrug[] | null`, `ocrSessionId: number` — alur *screenshot* OCR.
  - `isChecking: boolean`, `loadingStageIndex: number`, `result: InteractionCheckResponse | null`, `hasUnsyncedListChange: boolean` — alur skrining utama.
  - `isBatching: boolean`, `batchProgress: { completed: number; total: number } | null`, `batchWasStopped: boolean` — loop *progressive batch* dengan `AbortController` internal yang tidak terputus saat navigasi dari `/interaksi` atau `/interaksi/konfirmasi` menuju `/interaksi/hasil`.
  - `accessNotice: MappedInteractionApiError | null`, `byokMaskedAtError: string | null`, `byokNoticeSource: "interaction" | "ocr" | null` — penanganan gatekeeper BYOK & kuota harian.
  - `retryingPairKey: string | null`, `copiedSummary: boolean` — aksi pada hasil skrining.
- **Orkestrasi Navigasi:**
  - **`handlePrescriptionImageFile(file)`:** Setelah `/api/ai/prescription-ocr` sukses dan mengembalikan `items.length > 0`, simpan `stagedOcrItems`, naikkan `ocrSessionId`, lalu panggil `router.push("/interaksi/konfirmasi")`.
  - **`runCheckWithItems(targetItems)`:** Mengunci `items` bila dikirim langsung (dipakai tombol *Konfirmasi & Periksa Interaksi*), langsung menavigasi ke `router.push("/interaksi/hasil")` agar layar *loading skeleton* langsung tampil penuh di halaman hasil, lalu menjalankan Fase 1 (`/api/interactions/check` `batchMode: "progressive"`) dan Fase 2 (`runProgressiveInteractionBatchLoop`).
  - **`handleConfirmOcrAndCheck(confirmed)`:** Khusus saat daftar sebelumnya kosong (`items.length === 0`) dan `confirmed.length >= MIN_INTERACTION_DRUGS` (`2`): memetakan hasil konfirmasi ke `InteractionBuilderItem[]`, membersihkan `stagedOcrItems`, menyimpan ke `items`, lalu memanggil `runCheckWithItems(nextItems)` menuju `/interaksi/hasil`.
  - **`handleConfirmOcrToList(confirmed, mode: "append" | "replace")`:** Memetakan hasil konfirmasi via `addInteractionBuilderItemsBulk()`, membersihkan `stagedOcrItems`, menetapkan pesan `builderFeedback`, lalu memanggil `router.push("/interaksi")`.
  - **`handleCancelOcr()`:** Membersihkan `stagedOcrItems`, lalu `router.push("/interaksi")`.
- **Listener `Ctrl+V` Global:** Hanya aktif saat `pathname === "/interaksi"` (dan tidak sedang membuka modal BYOK, mengekstrak OCR, atau memproses skrining) agar menempel teks saat menyunting nama obat di `/interaksi/konfirmasi` tidak pernah terganggu.

### 3.3 Komponen UI Terfokus
Pemecahan dari monolit `InteractionCheckerWorkspace.tsx` (2.200+ baris) menjadi modul kecil yang jelas batas tanggung jawabnya:
1. **`src/components/clinical/InteractionStepBar.tsx`** — Indikator 3 langkah horizontal ringkas (`01 Susun Obat` → `02 Konfirmasi Resep` → `03 Hasil Skrining`) di bagian atas ruang kerja `/interaksi/*`. Langkah `01` selalu dapat diklik; langkah `02` aktif/dapat diklik saat `stagedOcrItems !== null`; langkah `03` aktif/dapat diklik saat `result !== null || isChecking || isBatching`.
2. **`src/components/clinical/InteractionInputView.tsx`** — Tampilan Halaman 1 (`/interaksi`).
3. **`src/components/clinical/InteractionConfirmView.tsx`** — Tampilan Halaman 2 (`/interaksi/konfirmasi`) yang memanfaatkan `ConfirmationDrugList` dengan properti opsional `onConfirmAndCheck` dan `fullPage` agar perilaku komponen lama tetap kompatibel 100% sekaligus mendukung tombol fleksibel saat daftar kosong (`Konfirmasi & Periksa Interaksi` + `Simpan ke Daftar Dulu`) maupun sudah terisi (`Tambahkan ke Daftar` + `Ganti Daftar`).
4. **`src/components/clinical/InteractionResultsView.tsx`** — Tampilan Halaman 3 (`/interaksi/hasil`) yang merender strip obat yang diperiksa, `InteractionMetricBar`, `ProgressiveBatchStatusCard`, `DuplicationAlertCard`, `InteractionCard`, serta guard akses langsung.
5. **`src/components/clinical/InteractionSharedCards.tsx`** — Komponen pendukung terpakai ulang (`InteractionMetricBar`, `ProgressiveBatchStatusCard`, `InteractionByokGateNotice`, `InteractionQuotaExceededNotice`, `ScreeningLoadingSkeleton`, `SelectedDrugRow`, serta utilitas `mapPrescriptionOcrApiError`, `shouldShowAllClearInteractionBanner`, `runProgressiveInteractionBatchLoop`).
6. **`src/components/clinical/InteractionCheckerWorkspace.tsx`** — Disederhanakan menjadi *compatibility barrel* yang me-re-export komponen & fungsi dari `InteractionSharedCards.tsx` (dan menyediakan *wrapper* tipis bila masih diimpor), sedangkan pengujian UI di `interaction-ui.test.tsx` diarahkan langsung untuk memverifikasi ketiga tampilan multi-halaman baru beserta helper-nya.
7. **`src/components/layout/DesktopContextBar.tsx`** — Menambahkan pemetaan breadcrumb spesifik untuk `/interaksi/konfirmasi` (`Cek Interaksi > Konfirmasi Resep`) dan `/interaksi/hasil` (`Cek Interaksi > Hasil Skrining`).

---

## 4. Rincian Tata Letak & Alur Tiap Halaman

### 4.1 Halaman 1 — `/interaksi` (`InteractionInputView`)
1. **Header Halaman:** Judul `Cek Interaksi Obat`, deskripsi singkat, dan lencana kuota harian (`Free: x/3 hari ini` / `Pro Aktif` / `Akses Admin`).
2. **Banner Gatekeeper OCR (jika terjadi BYOK/Kuota/Error saat unggah screenshot):** Tampil bersih di atas kartu input; bila `byok_required` OCR aktif dengan tombol Primary `Atur API Key (BYOK)`, tombol `Periksa Interaksi` otomatis turun ke `variant="outline"`.
3. **Kartu 1 — Tambah Obat (Full-Width, 1 kolom vertikal bersih):**
   - *Header strip:* `Tambah Obat ke Daftar` + petunjuk ringkas.
   - *Body:*
     - `InteractionDrugPicker` (pencarian merek lokal, zat aktif generik, atau input manual `Enter`).
     - `PrescriptionDropzone` di bawahnya sebagai jalur cepat impor *screenshot* e-resep (`Ctrl+V`, seret gambar, atau pilih file).
4. **Kartu 2 — Daftar Obat Terpilih (Full-Width):**
   - *Header strip:* `Daftar Obat` + lencana jumlah (`data-drug-count={items.length}`, format `{n} obat` dalam `font-mono tabular-nums`) + tombol *ghost* `Bersihkan Daftar`.
   - *Body:*
     - Pesan `builderFeedback` bila ada (mis. obat dari konfirmasi baru saja ditambahkan).
     - **Jika `items.length === 0`:** *Empty state* ringkas + **3 kartu Contoh Cepat (Preset)** dalam grid `grid-cols-1 md:grid-cols-3` agar pengguna langsung bisa mencoba dalam 1 klik.
     - **Jika `items.length > 0`:** Daftar obat terpilih dirender dalam **grid responsif lega** (`grid-cols-1 md:grid-cols-2 2xl:grid-cols-3`) dengan kontainer *scroll* ergonomis saat daftar sangat panjang (`max-h-[420px] overflow-y-auto`), sehingga resep 10–30 obat tampil lapang tanpa terasa sempit.
   - *Footer strip kartu:*
     - Kiri: teks bantu kontekstual (mis. *"Tambahkan minimal 1 obat lagi..."*, atau *"Daftar obat berubah — periksa ulang untuk memperbarui hasil"*).
     - Kanan: bila sudah ada hasil sebelumnya dan daftar belum berubah, tautan sekunder `outline` **`Lihat Hasil Terakhir`** (`/interaksi/hasil`); dan tombol utama **`Periksa Interaksi`** (`variant="default"`, atau `outline` bila gatekeeper BYOK tampil).

### 4.2 Halaman 2 — `/interaksi/konfirmasi` (`InteractionConfirmView`)
1. **Guard Akses Langsung (`stagedOcrItems === null`):**
   - Menampilkan kartu *empty state* bersih: *"Belum ada hasil bacaan screenshot resep"* disertai tombol Primary **`Kembali ke Susun Obat`** menuju `/interaksi`.
2. **Saat `stagedOcrItems !== null` (Layar Penuh):**
   - **Header Halaman:** Tautan kembali ke `/interaksi`, judul `Konfirmasi Obat Hasil Bacaan`, jumlah obat valid (`font-mono tabular-nums`), dan pengingat singkat memeriksa ejaan sebelum melanjutkan.
   - **Kartu Daftar Konfirmasi Penuh (`ConfirmationDrugList`):**
     - Setiap baris obat memiliki ruang horizontal lega (`input` sunting nama obat, lencana `Merek / Generik / Manual`, kekuatan & sediaan monospasi, lencana `Perlu cek` bila *confidence* rendah, uraian zat aktif penyusun untuk merek kombinasi, dan tombol hapus baris).
   - **Footer Aksi Fleksibel (Maks. 1 Tombol Primary):**
     - **Kondisi A — Daftar obat sebelumnya kosong (`existingDrugCount === 0`):**
       - Jika obat valid `>= 2`:
         - Primary (`default`): **`Konfirmasi & Periksa Interaksi (n Obat)`** → simpan daftar & langsung pindah ke `/interaksi/hasil` menjalankan skrining.
         - Sekunder (`outline`): **`Simpan ke Daftar Dulu`** → simpan ke daftar & kembali ke `/interaksi` (bila pengguna masih ingin menambah obat manual).
         - Tersier (`ghost`): **`Batal`** → buang hasil OCR & kembali ke `/interaksi`.
       - Jika obat valid `=== 1` (belum cukup 2 obat untuk cek interaksi):
         - Primary (`default`): **`Simpan ke Daftar (1 Obat)`** → simpan ke daftar & kembali ke `/interaksi` agar pengguna bisa menambahkan minimal 1 obat lagi.
         - Tersier (`ghost`): **`Batal`**.
     - **Kondisi B — Daftar obat sebelumnya sudah ada isinya (`existingDrugCount > 0`):**
       - Primary (`default`): **`Tambahkan ke Daftar (n Obat)`** → gabungkan dengan daftar lama & kembali ke `/interaksi`.
       - Sekunder (`outline`): **`Ganti Daftar`** → ganti seluruh daftar lama dengan hasil bacaan & kembali ke `/interaksi`.
       - Tersier (`ghost`): **`Batal`**.

### 4.3 Halaman 3 — `/interaksi/hasil` (`InteractionResultsView`)
1. **Guard Akses Langsung (`!isChecking && !isBatching && !result && !accessNotice`):**
   - Jika `items.length >= 2`: menampilkan ringkasan bahwa ada `n` obat siap diperiksa + tombol Primary **`Periksa Interaksi Sekarang`** + tombol `outline` **`Ubah Daftar Obat`** (`/interaksi`).
   - Jika `items.length < 2`: menampilkan *empty state* ramah *"Belum ada hasil skrining interaksi"* + tombol Primary **`Susun Daftar Obat`** (`/interaksi`).
2. **Header & Bar Navigasi Hasil:**
   - Kiri: tombol `outline` **`Ubah Daftar Obat`** (kembali ke `/interaksi` dengan daftar utuh) + judul `Hasil Skrining Interaksi`.
   - Kanan: jika `hasUnsyncedListChange && !isChecking && !isBatching`, tombol **`Periksa Ulang`** (Primary jika tidak ada banner BYOK); jika tidak, lencana status jumlah obat diperiksa.
3. **Strip Ringkasan Obat yang Diperiksa:**
   - Kartu tipis 1 baris (`flex-wrap gap-1.5`) menampilkan *chip* obat-obat dalam sesi pemeriksaan (nama merek/generik + jumlah total dalam `font-mono tabular-nums`) agar apoteker selalu melihat daftar obat rujukan di bagian atas hasil.
4. **Konten Utama Penuh (`100%` lebar workspace):**
   - Gatekeeper BYOK / Kuota Harian / Error / Pemberitahuan BYOK pulih (dengan tombol `Periksa Ulang` langsung saat kunci BYOK baru disimpan).
   - Saat `isChecking`: `ScreeningLoadingSkeleton` penuh.
   - Saat `result` tersedia:
     1. `InteractionMetricBar` (5 ubin metrik penuh + tombol *Salin Ringkasan Interaksi* + bar efisiensi cache).
     2. `ProgressiveBatchStatusCard` (saat `isBatching && batchProgress`) atau catatan netral saat dihentikan lebih awal dengan `pendingPairs > 0`.
     3. Daftar `unresolvedItems` (bila ada).
     4. Seksi **Peringatan Duplikasi Zat Aktif** (`DuplicationAlertCard`, selalu paling atas).
     5. Banner Aman Hijau (`shouldShowAllClearInteractionBanner === true`).
     6. Seksi **Interaksi & Verifikasi Klinis** (`InteractionCard` urutan terkunci: `Major` selalu terbuka → `Moderate` → `Minor` → `Unverified` → `Unknown`).
     7. Seksi *collapsible* **Tidak Ditemukan Interaksi**.

---

## 5. Penanganan Edge Case & Error

1. **Pengguna kembali ke `/interaksi` saat *batch* polifarmasi sedang berjalan:**
   - Karena `InteractionSessionProvider` berada di `layout.tsx`, *progressive batch* tetap berjalan aman di latar belakang dan pengguna dapat mengklik langkah `03 Hasil Skrining` kapan saja untuk melihat progres terkini. Jika pengguna menekan *Bersihkan Daftar* atau *Periksa Interaksi* baru, `AbortController` otomatis membatalkan *batch* lama secara bersih.
2. **Pengguna menyunting/menambah obat setelah melihat hasil:**
   - `hasUnsyncedListChange` diset `true`. Di `/interaksi`, tombol `Periksa Interaksi` siap menjalankan skrining baru dan pesan bantuan memberi tahu daftar telah berubah.
3. **Kunci BYOK belum dipasang / tidak valid saat klik `Periksa Interaksi`:**
   - Navigasi ke `/interaksi/hasil` tetap aman menampilkan `InteractionByokGateNotice` dengan tombol 1-klik membuka `ByokSettingsModal`. Begitu kunci valid disimpan, banner hijau *"Kunci API pribadi tersimpan..."* muncul lengkap dengan tombol **`Periksa Interaksi Sekarang`** agar tidak perlu bolak-balik halaman.
4. **Hard-refresh (`F5`) di `/interaksi/konfirmasi` atau `/interaksi/hasil`:**
   - Tidak pernah *crash* atau menampilkan layar kosong; selalu menampilkan *guard state* yang jelas dengan tombol kembali ke `/interaksi`.

---

## 6. Pembaruan Dokumen `DESIGN.md`

Pada `DESIGN.md` §4B (**Desktop**), baris *Split-Pane Workspace* diperbarui menjadi:
- **Alur Proses per Halaman (*Step-by-Step Multi-Page Workspace*):** Untuk modul kerja multi-tahap (seperti **Cek Interaksi**, **Fitur 6 Pengecek DRP/PCNE**, dan **Fitur 3 Mini Literature Review**), pisahkan setiap proses utama (Input/Susun Data → Konfirmasi HITL bila ada → Halaman Hasil Penuh) ke halaman terpisah penuh (*full-width*) disertai indikator langkah dan tombol kembali yang menjaga data input—hindari menumpuk form input dan hasil dalam satu layar *split-pane* sempit.

---

## 7. Strategi Verifikasi & Pengujian

1. **Pertahankan 100% Tes Eksisting:** Seluruh 28 file tes (329 tes) tetap lulus tanpa regresi, termasuk semua uji unit logika *builder*, *progressive batch*, *HITL edit/remove*, *guardrails*, dan pemetaan error.
2. **Pengujian UI Baru pada `interaction-ui.test.tsx`:**
   - Render `InteractionInputView` (kosong dengan 3 preset, terisi polifarmasi 13 obat dengan `max-h-[420px]`, maks. 1 tombol Primary, tanpa teks `uu pdp`, tidak ada panel hasil/split-pane di halaman input).
   - Render `InteractionConfirmView` (guard saat `stagedOcrItems === null`; mode daftar kosong menampilkan `Konfirmasi & Periksa Interaksi` + `Simpan ke Daftar Dulu`; mode daftar sudah terisi menampilkan `Tambahkan ke Daftar` + `Ganti Daftar`; mode 1 obat valid menampilkan `Simpan ke Daftar (1 Obat)`; maks. 1 tombol Primary).
   - Render `InteractionResultsView` (guard akses langsung saat kosong; tampilan penuh `InteractionMetricBar`, `ProgressiveBatchStatusCard`, urutan `Duplication -> Major -> Moderate -> Unverified -> None`, tombol `Ubah Daftar Obat`, dan banner BYOK).
   - Render `InteractionStepBar` & `DesktopContextBar` untuk ketiga rute (`/interaksi`, `/interaksi/konfirmasi`, `/interaksi/hasil`).
3. **Verifikasi Wajib Akhir:** `npm run typecheck`, `npm run lint`, `npm run test`, dan *Anti-Slop Audit* sesuai `AGENTS.md §7.2`.
