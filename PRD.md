# Product Requirements Document (PRD) — Appoteker

- **Nama Produk:** Appoteker
- **Kategori:** Clinical Decision Support System (CDSS) & Asisten Edukasi Kefarmasian Berbasis AI
- **Bahasa Utama:** Bahasa Indonesia (istilah klinis baku kefarmasian Indonesia)
- **Target Pasar:** Apoteker Praktisi (Apotek, Klinik, Puskesmas, RS) dan Mahasiswa Farmasi (S1 & Profesi Apoteker / PKPA) di Indonesia
- **Kanal Akuisisi Utama:** Konten edukasi *motion graphic* TikTok (konversi cepat *mobile-first*) dan trafik organik Google (SEO halaman monografi obat & artikel Farmagazine)
- **Dokumen Pendamping:** `DESIGN.md` (standar visual & anti-slop) dan `AGENTS.md` (aturan teknis, keamanan klinis, dan hierarki Trio)

---

## 1. Visi & 3 Pilar Tidak Dapat Ditawar

Appoteker memangkas waktu kerja harian apoteker dan mahasiswa farmasi—mulai dari pencarian cepat obat merek lokal, perhitungan dosis racikan/klinis, skrining interaksi resep polifarmasi, klasifikasi DRP berbasis PCNE V9.1, hingga penyusunan ringkasan literatur ilmiah.

1. **Zero Hallucination pada Fakta & Matematika Medis:** Data katalog obat, perhitungan dosis/farmakokinetik, dan radar pasangan interaksi bekerja secara **deterministik** (PostgreSQL + rumus kode murni). AI hanya bertugas sebagai pengekstrak teks/gambar, penerjemah, dan perangkum yang terikat ketat pada referensi resmi.
2. **Arsitektur 100% Tanpa Scraping & Terus Bertumbuh (*Self-Growing*):** File **`data_master/Indeks obat.md`** (indeks 2021) berperan sebagai **katalog dasar (*baseline*)** merek lokal Indonesia, dipadukan dengan dataset terbuka (`tga_pregnancy.csv`, `ddinter_interactions.csv`, `essential_dosing.csv`, dokumen resmi PCNE V9.1) serta **Live API Auto-Discovery** dari REST API pemerintah gratis (RxNav, openFDA, NCBI LactMed/PubMed, OpenAlex) agar obat baru dan pembaruan klinis pasca-2021 selalu tercakup secara otomatis.
3. **Akses Terkelola Berbasis Akun & BYOK Aman:** Seluruh ruang kerja Appoteker mewajibkan sesi login Supabase agar penggunaan fitur terkendali dan aman. Pengguna **Free** memakai Gemini API Key pribadi di browser (**Wajib BYOK**, tidak pernah menggunakan kuota server) dengan batas adil **3x per fitur per hari** (reset otomatis `00:00 WIB`), sedangkan pengguna **Pro** menikmati akses tanpa batas harian dengan kunci server Appoteker.

---

## 2. Model Akses, Wajib Login, Kuota Harian & Monetisasi (Midtrans)

Seluruh halaman aplikasi (`/`, `/obat/...`, `/admin/drugs`, dan seluruh modul fitur) serta endpoint API (`/api/drugs/...`, `/api/ai/...`) **wajib memiliki sesi login Supabase aktif** (tidak ada akses tamu). Hanya `/login`, `/register`, `/auth/callback`, `/robots.txt`, dan aset statis Next.js yang dapat diakses tanpa login.

| Tier Pengguna | Syarat Akses | Info Obat Tersimpan di Cache & Form Deterministik | Fitur AI (`drug_info` Auto-Discovery/Lazy Cache baru, Foto Resep, DRP/PCNE, Lit Review, Smart Kalkulator) | Sumber Gemini API Key |
| :--- | :--- | :--- | :--- | :--- |
| **Belum Login** | Tidak ada sesi | Diarahkan otomatis ke `/login?next=<path-asal>` (API mengembalikan HTTP `401`) | Ditolak (`401 AUTH_REQUIRED`) | — |
| **Free (`tier = 'free'`)** | Login Email & Password + **Wajib BYOK** | Akses penuh langsung dari database tanpa memotong kuota harian | **Maksimal 3x per fitur per hari** (reset otomatis `00:00 WIB` zona `Asia/Jakarta`). Tanpa kunci BYOK mengembalikan HTTP `403` (`BYOK_REQUIRED`); jika habis mengembalikan HTTP `429` (`DAILY_FEATURE_QUOTA_EXCEEDED`) | **Wajib Browser Pengguna (`localStorage` + Header `x-byok-gemini-key`)** — DILARANG memakai `GEMINI_API_KEY` server |
| **Pro (`tier = 'pro'`)** | Login + berlangganan via Midtrans Snap (QRIS, E-Wallet, VA) | Akses penuh tanpa batas | **Bebas batas 3x/fitur/hari**, langsung pakai tanpa wajib API Key pribadi | Server Appoteker (`GEMINI_API_KEY`) atau opsional BYOK jika dikirim |
| **Admin (`role = 'admin'`)** | Login + hak `role = 'admin'` | Akses penuh + panel moderasi `/admin/drugs` & `/admin/farmagazine` | **Bebas batas 3x/fitur/hari** | Server Appoteker (`GEMINI_API_KEY`) atau opsional BYOK jika dikirim |

### Alur Transisi Akun Free (Wajib BYOK) → Pro
- Saat pengguna **Free** belum memasang kunci BYOK dan memicu proses AI (termasuk pencarian obat baru yang belum tersimpan di cache Supabase), backend mengembalikan HTTP `403` (`BYOK_REQUIRED`) dan UI menampilkan tombol 1-klik untuk membuka **Modal Pengaturan API Key (BYOK)** lengkap dengan panduan singkat 3 langkah mengambil kunci gratis di Google AI Studio (`aistudio.google.com`).
- Saat kuota harian **3/3** pada sebuah fitur tercapai, backend mengembalikan HTTP `429` (`DAILY_FEATURE_QUOTA_EXCEEDED`, `resetAt: '00:00 WIB'`) sehingga pengguna mengetahui waktu reset otomatis atau dapat memilih **Upgrade Pro via Midtrans** untuk akses tanpa batas harian.
- Kunci BYOK pengguna **hanya tersimpan di `localStorage` browser perangkat pengguna** (`appoteker_gemini_key`), hanya hidup di memori selama request berjalan, dan tidak pernah disimpan di database maupun dicatat ke log server.

---

## 3. Spesifikasi Lengkap 6 Fitur Inti

### Fitur 1: Pusat Informasi Obat (Mode Merek & Mode Generik) — *Wajib Login*
- **Strategi Data Berlapis (Anti-Usang Pasca-2021):**
  - **Lapis 1 — Katalog Dasar Lokal:** File `data_master/Indeks obat.md` diimpor lewat `scripts/seed-indeks-obat.ts` sebagai fondasi merek lokal Indonesia (`source_type = 'indeks_obat_2021'`).
  - **Lapis 2 — Live API Auto-Discovery (2021–Sekarang):** Obat generik baru, pembaruan label klinis, dan merek paten global ditarik langsung dari **RxNav**, **openFDA**, dan **NCBI LactMed**, lalu disimpan permanen ke PostgreSQL (*efek bola salju*).
  - **Lapis 3 — Usulan Merek Lokal Baru (`/admin/drugs`):** Celah merek dagang baru khusus pabrikan lokal Indonesia pasca-2021 ditutup melalui formulir usulan cepat pengguna yang disetujui Admin dalam 1 klik.
- **Pencarian Fuzzy:** Berbasis PostgreSQL `pg_trgm` sehingga tetap akurat meski terdapat *typo* atau perbedaan ejaan INN vs USAN (*Parasetamol* / *Acetaminophen* / *PCT*).
- **Mode Generik + Live API Auto-Discovery:**
  - Cari di `active_ingredients` dan `ingredient_synonyms` terlebih dahulu (instan di bawah 50 ms).
  - Jika belum ada di database lokal, tampilkan aksi pencarian ke referensi internasional (atau *fallback* otomatis saat menekan Enter): backend memvalidasi nama zat aktif via **RxNav API** atau **openFDA** → menarik label klinis terbaru dari **openFDA** & **NCBI LactMed** (dipadukan `tga_pregnancy.csv` bila cocok) → meringkas & menerjemahkan via Gemini (`temperature: 0`, Zod + **Numeric Guardrail**) → **menyimpan permanen sebagai baris baru di `active_ingredients`**.
  - Menampilkan profil klinis lengkap (Indikasi, Dosis Dewasa, Dosis Anak, Penyesuaian Ginjal/Hati, Efek Samping Umum & Serius, Kategori Kehamilan TGA, Keamanan Menyusui LactMed, dan Tautan Sitasi) **tanpa nama pabrik**, disertai daftar bentuk sediaan & kekuatan lazim.
- **Mode Merek + openFDA Brand Fallback + Usulkan Merek Lokal Baru:**
  - **Lapis 1 (Lokal):** Cari di `drug_products` (`source_type`: `indeks_obat_2021` atau `admin_verified`). Menampilkan Nama Merek, Pabrik, Bentuk Sediaan, Kekuatan, Kemasan/NIE (jika tersedia), serta profil klinis seluruh zat aktif penyusunnya. Untuk **obat kombinasi**, tampilkan otomatis dalam **Tab per zat aktif**.
  - **Lapis 2 (openFDA Brand Fallback):** Jika merek tidak ditemukan di database lokal, backend mengecek field `openfda.brand_name` pada openFDA API. Jika ketemu (mis. merek global/paten keluaran 2021–2026), sistem menautkannya ke zat aktif terkait, menyimpannya ke `drug_products` dengan label **`openFDA Global`**, lalu menampilkannya.
  - **Lapis 3 (*Empty State* Merek Lokal Pasca-2021):** Jika tetap tidak ditemukan, tampilkan komponen `SuggestBrandEmptyState`:
    1. Tombol 1-klik untuk beralih mencari berdasarkan **nama zat aktif generik** yang tertera di kemasan.
    2. Form ringan **"Usulkan Merek Lokal Ini"** (Nama Merek, Zat Aktif di kemasan, Pabrik & Sediaan opsional) yang masuk ke antrean moderasi Admin.
- **Admin Katalog Obat (`/admin/drugs`):**
  - Halaman khusus `role = 'admin'` (berdampingan dengan `/admin/farmagazine`) untuk meninjau antrean `drug_brand_requests`.
  - Admin dapat memilih zat aktif padanan dan menekan **Approve (1-Klik)** sehingga merek lokal baru langsung masuk ke `drug_products` (`source_type = 'admin_verified'`) dan otomatis mewarisi profil klinis openFDA/LactMed.
- **Proteksi Trafik, Anti-Spam, Otorisasi AI & Refresh Cache 180 Hari:**
  - Pasang *request lock* (`ingredient_fetch_locks`) untuk mencegah *thundering herd*.
  - **Otorisasi Lazy Caching Berbasis Cache-Miss:** `/api/drugs/discover` hanya memanggil `resolveAiAccess({ featureKey: 'drug_info' })` apabila zat aktif belum ada di cache (`clinical_synced_at` null / *auto-discovery* baru). Obat yang sudah tersimpan di cache dilayani langsung dari Supabase tanpa membebani kunci BYOK maupun memotong kuota harian 3x/hari.
  - **Anti-Spam AI:** Pada *Auto-Discovery*, Gemini dilarang dipanggil sebelum RxNav atau openFDA mengonfirmasi bahwa kata kunci benar-benar obat valid.
  - **Refresh Berkala:** Jika data klinis suatu zat aktif berumur lebih dari **180 hari** (`clinical_synced_at`), sistem menyajikan data tersimpan sambil memicu pembaruan latar belakang dari openFDA & LactMed.
  - Sertakan skrip `scripts/prewarm-top-drugs.ts` untuk mengisi 100–200 zat aktif terpopuler sebelum rilis publik.
- **Acceptance Criteria:**
  - Seluruh entri valid dari `data_master/Indeks obat.md` terpetakan rapi ke database.
  - Pencarian zat aktif baru pasca-2021 yang belum ada di `Indeks obat.md` berhasil ditemukan via *Auto-Discovery* dan pada pencarian kedua dilayani instan dari Supabase.
  - Kata kunci acak/non-obat ditolak di tahap validasi RxNav/openFDA dengan 0 panggilan token Gemini.
  - Usulan merek lokal baru dapat dikirim dari *empty state*, muncul di `/admin/drugs`, dan langsung bisa dicari publik begitu di-approve Admin.
  - Halaman detail memakai URL ramah SEO (`/obat/merek/[slug]` & `/obat/generik/[slug]`) dengan SSR serta menampilkan `ClinicalSafetyStrip` dan label asal katalog (`Indeks Obat (2021)`, `openFDA Global`, atau `Terverifikasi Admin`).

### Fitur 2: Kalkulator Dosis & Farmakokinetik Deterministik
- **Daftar Kalkulator Inti:**
  1. Dosis Pediatrik (`mg/kgBB/hari`) dengan peringatan otomatis apabila melebihi batas dosis tunggal/harian dari tabel `essential_dosing_rules`.
  2. Konversi Peracikan Puyer/Kapsul (menghitung jumlah tablet gerus dari kekuatan sediaan tersedia di apotek).
  3. Klirens Kreatinin (**Cockcroft-Gault**) & Estimasi GFR (**CKD-EPI**).
  4. Luas Permukaan Tubuh (**BSA Mosteller**) & Berat Badan Ideal/Terkoreksi (**IBW / AdjBW**).
  5. Kecepatan Infus (tetes/menit makro & mikro, serta mL/jam).
- **2 Mode Penggunaan:**
  - **Form Terstruktur (Gratis):** Dihitung 100% deterministik tanpa memanggil AI.
  - **Smart Natural Language Input (Kuota AI / BYOK):** Pengguna mengetik kasus bebas (mis. *"Anak 14 kg, mau buat puyer parasetamol 10 bungkus dari tablet 500 mg"*). Gemini hanya mengekstrak angka parameter JSON terstruktur, lalu fungsi TypeScript murni melakukan perhitungan dan menampilkan **rumus + langkah kerja step-by-step**.
- **Acceptance Criteria:** Seluruh fungsi hitung memiliki cakupan *unit test* Vitest 100% termasuk kasus batas ekstrem.

### Fitur 3: Mini Literature Review (Anti Sitasi Palsu)
- **Alur Kerja:**
  1. User memasukkan topik penelitian atau pertanyaan klinis.
  2. Cek `literature_cache` (TTL 14 hari) berdasarkan hash query yang dinormalisasi.
  3. Jika belum di-cache, backend menarik 5–8 artikel paling relevan secara paralel dari **PubMed (NCBI E-utilities)** dan **OpenAlex** lengkap dengan abstrak, penulis, tahun, jurnal, DOI, dan URL asli.
  4. Gemini (`temperature: 0`, Zod) hanya memproses abstrak tersebut menjadi:
     - **Tabel Komparasi:** Penulis & Tahun | Populasi / Metode | Temuan Utama | Keterbatasan | Link Sumber Asli.
     - **Sintesis & Kesimpulan Akhir** dalam Bahasa Indonesia akademik.
  5. **Citation Guardrail:** Backend memverifikasi 100% kecocokan `doi` dan `url` hasil AI terhadap data mentah API. Baris yang tidak cocok langsung dibuang sebelum ditampilkan.
- **Acceptance Criteria:** 0% sitasi fiktif; query identik dalam 14 hari dilayani instan dari cache.

### Fitur 4: Farmagazine (Multi-Agent News + Human-in-the-Loop)
- **Alur Background Job (Anti-Timeout Vercel):** Dijalankan terjadwal setiap hari menggunakan **Inngest** atau **GitHub Actions Cron** yang mengeksekusi 4 agen berurutan secara terpisah:
  1. **Agen Pencari:** Memantau daftar RSS resmi (FDA Drug Safety Communications, EMA News, WHO News, rilis resmi BPOM) dan menyaring berita baru.
  2. **Agen Penulis:** Menyusun draf artikel berita kefarmasian Bahasa Indonesia yang ringkas beserta relevansi praktis untuk apoteker Indonesia dan URL sumber asli.
  3. **Agen Reviewer:** Memverifikasi kesesuaian fakta dan angka draf terhadap sumber asli, menghasilkan catatan audit (`agent_review_notes`).
  4. **Agen Publisher:** Menyimpan draf dengan status **`pending_review`** dan mengirim notifikasi ke Admin (Telegram Bot / Email Resend).
- **Admin Dashboard (`/admin/farmagazine`):** Khusus pengguna ber-role `admin` untuk membaca draf, menyunting cepat, dan klik **Approve & Publish (1-Klik)** agar tampil di halaman publik SEO `/farmagazine`.
- **Acceptance Criteria:** Artikel dari pipeline otomatis tidak pernah langsung tayang publik tanpa persetujuan manual Admin.

### Fitur 5: Interaction Checker via Foto/Screenshot Resep (DDInter + openFDA Hybrid)
- **Alur 3 Langkah Wajib (*Patient Safety*):**
  1. **Unggah & Ekstrak (Stateless):** User mengunggah foto/screenshot resep (atau mengetik manual) disertai pengingat menutup nama/identitas pasien. **Gemini Vision** mengekstrak daftar nama obat di memori, lalu gambar langsung dibuang (tidak disimpan ke *storage*).
  2. **Layar Konfirmasi Obat (Human-in-the-Loop — WAJIB):** Hasil baca OCR tidak boleh langsung dianalisis. Tampilkan daftar obat dalam form yang bisa diedit, ditambah, atau dihapus oleh apoteker (dengan *autocomplete* ke database katalog & `active_ingredients`) untuk mencegat salah baca tulisan tangan dokter.
  3. **Radar Interaksi Deterministik + Penjelasan AI:**
     - Ekspansi setiap merek lokal menjadi seluruh zat aktif penyusunnya (termasuk obat kombinasi).
     - **Deteksi Duplikasi Zat Aktif:** Jika dua merek berbeda mengandung zat aktif identik, tampilkan peringatan merah kritis paling atas.
     - **Radar Pasangan DDInter:** Hitung seluruh kombinasi pasangan `n * (n - 1) / 2` dan cocokkan simetris pada tabel `drug_interactions` (5 kolom CSV DDInter: `DDInterID_A`, `Drug_A`, `DDInterID_B`, `Drug_B`, `Level`).
     - **Penjelasan Terarah:** Untuk setiap pasangan yang terdeteksi (`Major`, `Moderate`, `Minor`), ambil konteks `raw_openfda_interactions` dari cache `active_ingredients`, lalu minta Gemini (`temperature: 0`, Zod) menyusun **Mekanisme Klinis** dan **Saran Tindak Lanjut Praktis** dalam Bahasa Indonesia.
- **Acceptance Criteria:** Resep polifarmasi 8 obat mengecek penuh seluruh 28 pasangan tanpa ada yang terlewat; duplikasi zat aktif selalu tertangkap.

### Fitur 6: Pengecek DRP / Klasifikasi PCNE V9.1
- **Kepatuhan Privasi (UU PDP):** Banner peringatan jelas + *checkbox* wajib sebelum analisis: *"Saya memastikan data tidak mencantumkan Nama Pasien, NIK, atau Nomor Rekam Medis."* Data Subjektif (S) dan Objektif (O) diproses *stateless* tanpa disimpan ke database.
- **Input & Output:**
  - Form input terstruktur: Subjektif (S), Objektif/Lab (O — termasuk SCr/eGFR, TD, HbA1c, dll.), dan Daftar Obat beserta dosis/frekuensi.
  - Output terikat enum ketat **PCNE Classification V9.1** (`P1–P3`, `C1–C9`, `I0–I4`) lengkap dengan alasan klinis berbasis data S/O, prioritas intervensi, dan saran komunikasi ke dokter/pasien.
  - Tombol **1-Klik Salin Format SOAP** untuk dokumentasi laporan PKPA atau visite apoteker.

---

## 4. Roadmap Eksekusi Bertahap

- **Fase 0 — Fondasi & Data Seeding:** Setup proyek Next.js + Tailwind/`shadcn/ui`, implementasi token `DESIGN.md`, migrasi SQL Supabase lengkap (termasuk `drug_brand_requests`, `source_type`, `clinical_synced_at`), autentikasi Google + resolver Hybrid BYOK (3x Tester + BYOK Header), serta skrip *seeding* (`data_master/Indeks obat.md`, `tga_pregnancy.csv`, `ddinter_interactions.csv`, `essential_dosing.csv`).
- **Fase 1 — MVP Inti & Monetisasi:** Fitur 1 (Pusat Info Obat Mode Merek/Generik + Lazy Caching + Live API Auto-Discovery + openFDA Brand Fallback + `/admin/drugs` + Pre-warm 200 obat), Fitur 5 (Foto Resep → Layar Konfirmasi → DDInter + openFDA Interaction Checker), serta integrasi pembayaran **Midtrans Snap + Webhook**.
- **Fase 2 — Paket Mahasiswa:** Fitur 6 (Pengecek DRP/PCNE V9.1 + Export SOAP) dan Fitur 3 (Mini Literature Review + Citation Guardrail + Cache TTL).
- **Fase 3 — Utilitas & Retensi:** Fitur 2 (Kalkulator Dosis Deterministik + Smart NL Input + Unit Tests) dan Fitur 4 (Farmagazine Multi-Agent via Inngest/GitHub Actions + Admin Approval Dashboard).