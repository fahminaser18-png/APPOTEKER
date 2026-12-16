# DESIGN.md — Sistem Desain & Aturan Anti-AI Slop Appoteker

- **Arah Visual:** *Modern Clinical Minimalism* (inspirasi ergonomi: kerapatan fungsional Linear/Notion dipadukan kejelasan standar referensi klinis modern)
- **Prinsip Utama (Aturan 3 Detik):** Apoteker yang sedang berdiri di depan pasien harus mampu memindai **nama obat, kategori kehamilan/menyusui, atau peringatan interaksi mayor** dalam waktu kurang dari 3 detik tanpa harus menggulir layar panjang atau membaca teks promosi.

---

## 1. Palet Warna Semantik (Light & Dark Mode)

Warna di Appoteker bukan hiasan, melainkan **kode keselamatan pasien**. Dilarang mengubah makna warna risiko klinis di halaman mana pun.

### A. Brand & Permukaan (*Surface*)
| Token | Light Mode | Dark Mode | Penggunaan |
| :--- | :--- | :--- | :--- |
| `--brand-primary` | `#0F766E` (`teal-700`) | `#14B8A6` (`teal-500`) | Tombol aksi utama (maks. 1 per layar), tab aktif, fokus input, aksen logo |
| `--brand-hover` | `#0D9488` (`teal-600`) | `#2DD4BF` (`teal-400`) | Hover tombol utama dan tautan aktif |
| `--bg-canvas` | `#F8FAFC` (`slate-50`) | `#0F172A` (`slate-900`) | Latar belakang utama halaman |
| `--bg-surface` | `#FFFFFF` | `#1E293B` (`slate-800`) | Kartu monografi, panel input, modal, sidebar |
| `--bg-subtle` | `#F1F5F9` (`slate-100`) | `#0F172A` (`slate-900`) | Baris tabel bergantian, area kode/rumus, latar tab tidak aktif |
| `--border-default` | `#E2E8F0` (`slate-200`) | `#334155` (`slate-700`) | Garis tepi 1px seluruh kartu dan pemisah antarbagian |
| `--text-primary` | `#0F172A` (`slate-900`) | `#F8FAFC` (`slate-50`) | Judul, nama obat, teks utama |
| `--text-muted` | `#475569` (`slate-600`) | `#94A3B8` (`slate-400`) | Label kolom, metadata pabrik/kemasan, teks bantu |

### B. Warna Risiko Klinis (Wajib Konsisten di Semua Fitur)
| Level Risiko | Teks / Garis Aksen | Latar Belakang (Light) | Latar Belakang (Dark) | Penggunaan Wajib |
| :--- | :--- | :--- | :--- | :--- |
| **Danger / Kritis** | `#DC2626` (`red-600`) | `#FEF2F2` (`red-50`) | `#450A0A` (`red-950/60`) | Interaksi **Mayor**, **Duplikasi Zat Aktif**, Kehamilan **TGA D / X**, Dosis melebihi batas maksimal |
| **Warning / Waspada** | `#D97706` (`amber-600`) | `#FFFBEB` (`amber-50`) | `#451A03` (`amber-950/60`) | Interaksi **Moderat**, Kehamilan **TGA C**, Penyesuaian Ginjal/Hati, Status `Perlu Verifikasi` |
| **Safe / Aman** | `#16A34A` (`green-600`) | `#F0FDF4` (`green-50`) | `#052E16` (`green-950/60`) | Kehamilan **TGA A / B1-B3**, LactMed **Aman**, Dosis dalam rentang terapeutik |
| **Info / Referensi** | `#2563EB` (`blue-600`) | `#EFF6FF` (`blue-50`) | `#172554` (`blue-950/60`) | Interaksi **Minor**, lencana sitasi (`openFDA`, `LactMed`, `TGA`, `PubMed`, `DDInter`, label katalog obat) |

---

## 2. Tipografi & Keamanan Baca Angka

- **Font UI & Teks Klinis:** `Plus Jakarta Sans` (fallback: `Inter`, `sans-serif`).
- **Font Angka Klinis & Kode (WAJIB):** `JetBrains Mono` dengan kelas Tailwind `font-mono tabular-nums`.
  - **Wajib diterapkan pada:** seluruh kekuatan sediaan (`500 mg`, `125 mg/5 mL`), angka dosis (`10–15 mg/kgBB`), hasil kalkulasi, parameter lab (`SCr 1.4 mg/dL`), nomor registrasi (bila tersedia), dan kode PCNE V9.1 (`P1.2`, `C3.1`, `I1.3`).
  - Tujuan: mencegah kesalahan baca visual antara `50 mg` dan `500 mg` atau `0.5 mL` dan `5 mL`.
- **Skala Tipografi Terkendali:**
  - Judul Halaman / Nama Obat: `text-2xl md:text-3xl font-semibold tracking-tight`
  - Judul Bagian Monografi: `text-sm font-semibold uppercase tracking-wider text-muted-foreground`
  - Teks Isi Monografi: `text-sm md:text-[15px] leading-relaxed` (lebar kolom baca maksimal `68ch` hanya untuk paragraf teks panjang di dalam kartu, bukan untuk menyempitkan keseluruhan halaman).

---

## 3. Bentuk Permukaan, Ikon & Kepadatan Informasi

- **Flat Surface, 1px Border:** Gunakan `border border-slate-200 dark:border-slate-700 rounded-xl` tanpa bayangan berat (*drop shadow* tebal dilarang; maksimal `shadow-xs` hanya untuk elemen mengambang seperti *dropdown*, *popover*, dan *modal*).
- **Ikonografi:** Hanya gunakan **`lucide-react`** dengan ketebalan garis seragam `strokeWidth={1.75}` dan ukuran standar `16px` (inline/tombol) atau `20px` (navigasi).
- **Kepadatan Utilitas:** Padding kartu standar `p-4 md:p-5`, jarak antarkartu `gap-3 md:gap-4`. Hindari ruang kosong (*whitespace*) dekoratif berlebihan seperti *hero section* tinggi satu layar penuh sebelum pengguna bisa mengetik nama obat.

---

## 4. Ergonomi Dual-Device & Full-Width App Shell

### A. Mobile (Viewport kurang dari 768px — Apoteker di Apotek / Trafik TikTok)
- **Bottom Navigation Bar** tetap di bawah layar (`h-16`, `border-t`, latar solid/translusen ringan) berisi tepat 5 item:
  1. `Obat` (Cari Obat)
  2. `Dosis` (Kalkulator)
  3. **`Scan`** (Tombol tengah sedikit menonjol dengan aksen `--brand-primary` untuk Foto Resep)
  4. `DRP` (PCNE V9.1)
  5. `Berita` (Farmagazine)
- Di halaman beranda, **Kotak Pencarian + Segmented Control (`Mode Merek` | `Mode Generik`)** wajib tampil langsung di paruh atas layar (*above the fold*) tanpa *banner* pemasaran panjang di atasnya.

### B. Desktop (Viewport 768px ke atas — Mahasiswa PKPA / Skripsi & Apoteker Klinis)
- **Collapsible Left Sidebar** (lebar `240px`) menempel penuh di sisi kiri, memuat 6 fitur utama, indikator status akun (`Free Tester: x/3`, `BYOK Aktif`, atau `Pro`), serta tombol ganti Light/Dark Mode.
- **Alur Proses per Halaman (*Step-by-Step Multi-Page Workspace*):** Untuk modul kerja multi-tahap (seperti **Cek Interaksi**, **Fitur 6 Pengecek DRP/PCNE**, dan **Fitur 3 Mini Literature Review**), pisahkan setiap proses utama (Input/Susun Data → Konfirmasi HITL bila ada → Halaman Hasil Penuh) ke halaman terpisah penuh (*full-width*) disertai indikator langkah dan tombol kembali yang menjaga data input—hindari menumpuk form input dan hasil dalam satu layar *split-pane* sempit.

### C. Aturan Lebar Layar (Full-Width App Shell)
- Pada viewport desktop (`768px` ke atas), Appoteker wajib menggunakan tata letak **Full-Width App Shell** (`w-full min-h-screen`): `DesktopSidebar` menempel di sisi kiri, *top bar* (bila ada) membentang penuh dari ujung ke ujung, dan area kerja utama mengisi penuh sisa lebar layar (`flex-1 w-full px-6 lg:px-8`).
- **DILARANG** membungkus seluruh aplikasi atau halaman utama ke dalam kotak sempit mengambang di tengah (`max-w-2xl mx-auto`, `max-w-3xl mx-auto`, atau `max-w-4xl mx-auto`) yang menyisakan ruang kosong lebar di kiri dan kanan layar desktop.
- Batas lebar baca `max-w-[68ch]` hanya boleh diterapkan pada elemen paragraf teks monografi panjang di dalam kartu, bukan pada *container* utama halaman.

---

## 5. Spesifikasi Komponen Klinis Inti

1. **`ClinicalSafetyStrip`** (Fitur 1 — tepat di bawah nama obat):
   - Deretan *pill badge* horizontal (`flex-wrap gap-2`) berisi: `[TGA Hamil: B1]`, `[Menyusui: Aman]`, `[Sediaan & Kekuatan]`, serta `[Sumber Terverifikasi]`. Tiap badge mewarisi warna risiko klinis.
2. **`DrugCombinationTabs`** (Fitur 1 — Mode Merek kombinasi):
   - Tab horizontal bersih di bawah informasi merek/pabrik yang memisahkan profil klinis tiap zat aktif penyusun beserta kekuatannya dalam `font-mono`.
3. **`SuggestBrandEmptyState`** (Fitur 1 — Mode Merek pasca-2021 tidak ditemukan):
   - Tampilan *empty state* bersih (tanpa emoji, border tipis 1px, maksimal 1 tombol primary) saat merek tidak ada di katalog lokal maupun openFDA Global.
   - Memuat: (a) tautan cepat pindah ke pencarian **Mode Generik**, dan (b) form ringkas **"Usulkan Merek Lokal Ini"** (Nama Merek, Zat Aktif di kemasan, Pabrik & Sediaan opsional) yang mengirim ke `/api/drugs/brand-requests`.
4. **`ConfirmationDrugList`** (Fitur 5 — Langkah 2 Wajib):
   - Daftar obat hasil OCR dengan *badge* kecocokan database (`Terdaftar di Katalog` / `Perlu Cek Manual`), input *autocomplete* langsung edit, tombol tambah obat, dan tombol hapus—sebelum tombol CTA *"Konfirmasi & Cek Interaksi"*.
5. **`InteractionCard`** (Fitur 5 — Langkah 3):
   - Urutan terkunci: **Duplikasi Zat Aktif** → **Interaksi Mayor** → **Moderat** → **Minor**.
   - Kartu Duplikasi dan Mayor selalu terbuka (*expanded*) dengan garis tepi kiri tebal `border-l-4 border-l-red-600`. Kartu Moderat dan Minor berbentuk *accordion* ringkas agar layar tetap bersih pada resep polifarmasi.
6. **`SourceCitationBadge`:**
   - Lencana kecil dapat diklik di pojok kartu untuk referensi eksternal (`openFDA`, `LactMed`, `TGA`, `DDInter`, `PubMed`, `OpenAlex`) lengkap dengan ikon `ExternalLink` 12px.
   - Untuk transparansi asal katalog pada halaman detail Mode Merek, tampilkan label status non-tautan sesuai `source_type`: **`Indeks Obat (2021)`**, **`openFDA Global`**, atau **`Terverifikasi Admin`**.
7. **`DisclaimerBanner` & `AnonymizeConsentAlert`:**
   - Kompak, bergaris tepi tipis, mudah terbaca tanpa memblokir pandangan utama.

---

## 6. Negative Constraints (Daftar Larangan Anti-AI Slop — WAJIB DIPATUHI)

Setiap kode UI yang melanggar daftar ini wajib ditolak dan ditulis ulang:

1. **DILARANG** memakai gradasi warna ungu, biru-cyan neon, *mesh gradient*, efek *glow* bercahaya, atau *glassmorphism* berlebihan (`backdrop-blur-xl` di semua kartu).
2. **DILARANG** menempatkan **emoji** (`💊`, `🚀`, `✨`, `🔥`, `⚠️`, `✅`) pada judul halaman, label tab, tombol aksi, menu navigasi, atau status klinis. Selalu gunakan ikon `lucide-react`.
3. **DILARANG** memakai animasi berkedip (`animate-pulse` / `animate-bounce`) pada peringatan interaksi Mayor atau tombol CTA (cukup gunakan warna semantik tegas dan garis tepi kiri 4px).
4. **DILARANG** menulis *copywriting* klise AI (*"Revolusi Farmasi Berbasis AI"*, *"Cepat, Cerdas, Akurat"*, *"Masa Depan Kesehatan di Tangan Anda"*) atau menampilkan angka testimoni/statistik palsu (*"Dipercaya 50.000+ Apoteker"*). Gunakan bahasa langsung, faktual, dan fungsional (contoh: *"Cari merek lokal, cek interaksi resep, dan analisis DRP PCNE V9.1 dalam satu ruang kerja."*).
5. **DILARANG** menaruh lebih dari **1 tombol Primary (`--brand-primary`)** yang saling bersaing dalam satu *viewport*. Aksi sekunder wajib memakai varian `outline` atau `ghost`.
6. **DILARANG** menampilkan *loading spinner* kosong tanpa konteks pada proses AI, Lazy Caching, atau Live Auto-Discovery; gunakan *skeleton loader* yang sesuai bentuk kartu disertai keterangan status bertahap (mis. *"Memeriksa referensi openFDA & LactMed..."*).
7. **DILARANG (Zero Developer Copy Leakage):** Dilarang keras menampilkan istilah teknis *engineering*, nama file proyek, nama teknologi, nama font, atau status *development* di tampilan pengguna—seperti `pg_trgm`, `DESIGN.md`, `PRD.md`, `seeding`, `endpoint`, `Auto-Discovery API`, `JetBrains Mono`, `token warna`, atau kartu pamer (*showcase*) sistem desain. Seluruh label dan teks bantu di layar wajib ditulis murni dari sudut pandang **Apoteker dan Mahasiswa Farmasi** sebagai pengguna akhir.
8. **DILARANG (Anti-Centered Narrow Wrapper):** Dilarang membungkus keseluruhan *layout* aplikasi desktop ke dalam kontainer sempit di tengah (`max-w-2xl/3xl/4xl mx-auto`). Aplikasi harus terasa seperti ruang kerja klinis penuh (*full-width workspace*), bukan halaman artikel tunggal.

---

## 7. Protokol Integrasi Figcraft (Cetak Biru 3 Layar Patokan)

Jika pengguna melampirkan referensi desain dari **Figcraft** (berupa *screenshot*, spesifikasi blok, atau kode ekspor):

1. **Batasi Ruang Lingkup Figcraft:** Figcraft digunakan sebagai cetak biru tata letak dan proporsi untuk **3 layar patokan**:
   - Beranda Pencarian Obat (Mobile + Desktop)
   - Halaman Detail Profil Obat (Mode Merek dengan `ClinicalSafetyStrip` & `DrugCombinationTabs`)
   - Halaman Hasil *Interaction Checker* (`InteractionCard` Duplikasi + Mayor + Moderat)
2. **Aturan Terjemahan ke Kode:**
   - **DILARANG** menyalin-tempel mentah CSS/HTML *fixed-pixel* hasil ekspor Figcraft ke proyek.
   - Ekstrak hanya **struktur tata letak, proporsi kolom, dan hierarki visualnya**, lalu bangun ulang secara bersih memakai komponen `shadcn/ui` dan token Tailwind dari `DESIGN.md`.
   - Jika ada elemen di referensi Figcraft yang melanggar `DESIGN.md` (mis. bayangan tebal, warna merah melenceng, font dosis bukan monospasi, atau ada emoji), **koreksi otomatis mengikuti `DESIGN.md`**.
3. **Konsistensi Layar Lainnya:** Fitur 2, 3, 4, dan 6 mewarisi pola komponen dari 3 layar patokan tersebut tanpa perlu desain Figcraft terpisah.