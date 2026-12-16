# Alur Multi-Halaman Cek Interaksi Obat & Pedoman Proses per Halaman Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Mengubah alur Cek Interaksi Obat dari satu halaman *split-pane* menjadi 3 halaman proses layar penuh terpisah (`/interaksi` → `/interaksi/konfirmasi` → `/interaksi/hasil`) yang berbagi *state* sesi *stateless* di memori melalui `src/app/interaksi/layout.tsx`, sekaligus memperbarui `DESIGN.md` §4B agar seluruh modul multi-tahap ke depan memakai pola proses per halaman.

**Architecture:** `src/app/interaksi/layout.tsx` membungkus seluruh sub-rute `/interaksi/*` dengan `AppShell`, `InteractionSessionProvider` (memori React murni, nol penyimpanan resep ke DB/`localStorage`/`sessionStorage`), `InteractionStepBar`, dan `DisclaimerBanner`. Karena nested layout Next.js App Router tetap terpasang (*mounted*) selama navigasi antar-subrute, daftar obat (hingga 30 item polifarmasi), hasil OCR sementara (`stagedOcrItems`), hasil skrining, dan loop *progressive batch* (`AbortController`) tetap hidup mulus saat berpindah halaman.

**Tech Stack:** Next.js 16 (App Router, TypeScript `strict: true`), React 19, Tailwind CSS + `shadcn/ui` + `lucide-react`, `vitest@^5`.

## Global Constraints

- **Zero Visual Drift (`DESIGN.md` §1–§3):** Dilarang mengubah palet warna semantik (`--brand-primary` `#0F766E` / `#14B8A6`, slate surfaces, Danger/Warning/Safe/Info), tipografi (`Plus Jakarta Sans` + `JetBrains Mono` `font-mono tabular-nums`), permukaan datar `border 1px`, maupun aturan *Anti-AI Slop* (0 warna ungu/neon, 0 emoji di label UI, 0 bayangan berat).
- **Full-Width App Shell (`DESIGN.md` §4C):** Seluruh 3 halaman memanfaatkan lebar penuh workspace tanpa wrapper sempit terpusat (`max-w-2xl/3xl/4xl mx-auto`). Batas `max-w-[68ch]` hanya pada paragraf teks panjang.
- **Mandatory HITL (`AGENTS.md` §4.6):** Selesai OCR `/api/ai/prescription-ocr`, navigasi WAJIB ke `/interaksi/konfirmasi`; dilarang menjalankan `/api/interactions/check` sebelum apoteker menekan tombol konfirmasi eksplisit.
- **Zero Persistent PII (`AGENTS.md` §5.2):** Seluruh *state* sesi hanya di memori React; dilarang menulis daftar obat/resep ke Supabase Storage, DB, `localStorage`, atau `sessionStorage`. Tidak ada teks/kotak legal "UU PDP" pada komponen UI.
- **Maksimal 1 Tombol Primary (`variant="default"`) per Viewport (`DESIGN.md` §6.5):** Setiap halaman merender paling banyak 1 tombol Primary aktif secara bersamaan.
- **Zero Backend/SQL Breaking Changes:** Tidak ada perubahan endpoint API maupun migrasi SQL.
- **Verifikasi Wajib:** `npm run typecheck`, `npm run lint`, `npm run test`, dan `npm run build` lulus 100% dengan 0 error & 0 warning.

---

## File Structure Map

| File | Aksi | Tanggung Jawab |
| :--- | :--- | :--- |
| `DESIGN.md` | Modify | Ubah §4B dari wajib *Split-Pane Workspace* menjadi *Alur Proses per Halaman (Step-by-Step Multi-Page Workspace)*. |
| `src/components/layout/DesktopContextBar.tsx` | Modify | Ekspor fungsi murni `resolveDesktopContextTrail(pathname)` dan dukung `/interaksi/konfirmasi` & `/interaksi/hasil`. |
| `src/components/layout/navigation.test.ts` | Modify | Tambah unit test `resolveDesktopContextTrail` untuk ketiga rute `/interaksi/*`. |
| `src/components/clinical/InteractionSharedCards.tsx` | Create | Ekstrak sub-komponen & utilitas bersama (`InteractionMetricBar`, `ProgressiveBatchStatusCard`, `InteractionByokGateNotice`, `InteractionQuotaExceededNotice`, `ScreeningLoadingSkeleton`, `SelectedDrugRow`, `mapPrescriptionOcrApiError`, `shouldShowAllClearInteractionBanner`, `runProgressiveInteractionBatchLoop`). |
| `src/components/clinical/ConfirmationDrugList.tsx` | Modify | Tambah prop opsional `onConfirmAndCheck` & `fullPage` agar mendukung tampilan layar penuh & tombol fleksibel (daftar kosong vs terisi) tanpa mematahkan kompatibilitas lama. |
| `src/components/clinical/interaction-session-context.tsx` | Create | `InteractionSessionProvider` & hook `useInteractionSession` (state memori + OCR + `Ctrl+V` khusus `/interaksi` + progressive batch + navigasi antar-3 halaman). |
| `src/components/clinical/InteractionStepBar.tsx` | Create | Indikator 3 langkah horizontal (`01 Susun Obat`, `02 Konfirmasi Resep`, `03 Hasil Skrining`). |
| `src/components/clinical/InteractionInputView.tsx` | Create | Halaman 1 (`/interaksi`): Tambah Obat (`InteractionDrugPicker` + `PrescriptionDropzone`) & Daftar Obat Terpilih (grid lega / empty state + 3 preset + CTA `Periksa Interaksi`). |
| `src/components/clinical/InteractionConfirmView.tsx` | Create | Halaman 2 (`/interaksi/konfirmasi`): Guard akses langsung + layar penuh `ConfirmationDrugList`. |
| `src/components/clinical/InteractionResultsView.tsx` | Create | Halaman 3 (`/interaksi/hasil`): Guard akses langsung + bar `Ubah Daftar Obat` + strip chip obat diperiksa + area hasil penuh. |
| `src/components/clinical/InteractionCheckerWorkspace.tsx` | Modify | Rampingkan menjadi *compatibility wrapper* & re-export dari modul baru agar impor lama tetap bersih. |
| `src/app/interaksi/layout.tsx` | Create | Nested layout `AppShell` + `InteractionSessionProvider` + `InteractionStepBar` + `{children}` + `DisclaimerBanner`. |
| `src/app/interaksi/page.tsx` | Modify | Render `<InteractionInputView />` di dalam nested layout. |
| `src/app/interaksi/konfirmasi/page.tsx` | Create | Rute Halaman 2 render `<InteractionConfirmView />`. |
| `src/app/interaksi/hasil/page.tsx` | Create | Rute Halaman 3 render `<InteractionResultsView />`. |
| `src/components/clinical/interaction-ui.test.tsx` | Modify | Tambah suite pengujian 3 halaman baru, `InteractionStepBar`, `ConfirmationDrugList` `fullPage`, guard akses langsung, dan aturan maks. 1 Primary CTA per halaman. |

---

### Task 1: Perbarui Pedoman `DESIGN.md` & Breadcrumb `DesktopContextBar.tsx`

**Files:**
- Modify: `DESIGN.md` (§4B baris 66–69)
- Modify: `src/components/layout/DesktopContextBar.tsx`
- Test: `src/components/layout/navigation.test.ts`

**Interfaces:**
- Produces:
  - `export function resolveDesktopContextTrail(pathname: string): ContextTrail` dari `src/components/layout/DesktopContextBar.tsx`.

- [ ] **Step 1: Tulis unit test yang gagal terlebih dahulu di `src/components/layout/navigation.test.ts`**
  Tambahkan uji untuk `resolveDesktopContextTrail`:
  - `"/interaksi"` → `{ section: "Cek Interaksi" }`
  - `"/interaksi/konfirmasi"` → `{ section: "Cek Interaksi", detail: "Konfirmasi Resep" }`
  - `"/interaksi/hasil"` → `{ section: "Cek Interaksi", detail: "Hasil Skrining" }`

- [ ] **Step 2: Jalankan Vitest pada `navigation.test.ts` untuk memastikan gagal sebelum diubah**
  Run: `npx vitest run src/components/layout/navigation.test.ts`
  Expected: FAIL (`resolveDesktopContextTrail` belum diekspor / detail belum dipetakan).

- [ ] **Step 3: Perbarui `DesktopContextBar.tsx` dan `DESIGN.md` §4B**
  - Ekspor `resolveDesktopContextTrail` dan petakan `/interaksi/konfirmasi` & `/interaksi/hasil`.
  - Perbarui `DESIGN.md` §4B dari wajib *Split-Pane Workspace* menjadi *Alur Proses per Halaman (Step-by-Step Multi-Page Workspace)*.

- [ ] **Step 4: Jalankan tes dan pastikan lulus**
  Run: `npx vitest run src/components/layout/navigation.test.ts`
  Expected: PASS.

---

### Task 2: Ekstrak `InteractionSharedCards.tsx` & Perluas `ConfirmationDrugList.tsx` (`fullPage` + `onConfirmAndCheck`)

**Files:**
- Create: `src/components/clinical/InteractionSharedCards.tsx`
- Modify: `src/components/clinical/ConfirmationDrugList.tsx`
- Test: `src/components/clinical/interaction-ui.test.tsx`

**Interfaces:**
- Produces (`InteractionSharedCards.tsx`):
  - `SCREENING_LOADING_STAGES`, `OCR_GENERIC_ERROR_MESSAGE`, `mapPrescriptionOcrApiError`, `shouldShowAllClearInteractionBanner`, `runProgressiveInteractionBatchLoop`, `ProgressiveBatchLoopOutcome`
  - `ProgressiveBatchStatusCard`, `InteractionByokGateNotice`, `InteractionQuotaExceededNotice`, `InteractionMetricBar`, `ScreeningLoadingSkeleton`, `SelectedDrugRow`
- Produces (`ConfirmationDrugList.tsx`):
  - Prop opsional tambahan: `onConfirmAndCheck?: (confirmed: ExtractedPrescriptionDrug[]) => void` dan `fullPage?: boolean`.

- [ ] **Step 1: Ekstrak `InteractionSharedCards.tsx` secara utuh tanpa kehilangan satu pun atribut data/ARIA**
- [ ] **Step 2: Perluas `ConfirmationDrugList.tsx` dengan mode `fullPage` & aksi fleksibel `onConfirmAndCheck`**
  - Saat `existingDrugCount === 0 && onConfirmAndCheck`:
    - `validDraftItems.length >= 2`: Primary `Konfirmasi & Periksa Interaksi (n Obat)`, Outline `Simpan ke Daftar Dulu`, Ghost `Batal`.
    - `validDraftItems.length === 1`: Primary `Simpan ke Daftar (1 Obat)`, Ghost `Batal`.
  - Saat `existingDrugCount > 0` atau tanpa `onConfirmAndCheck`: perilaku tetap 100% identik (`Tambahkan ke Daftar (n Obat)`, `Ganti Daftar` bila `existingDrugCount > 0`, `Batal`).
- [ ] **Step 3: Tambah uji `ConfirmationDrugList` mode `fullPage` + `onConfirmAndCheck` di `interaction-ui.test.tsx` dan jalankan tes**
  Run: `npx vitest run src/components/clinical/interaction-ui.test.tsx`
  Expected: PASS.

---

### Task 3: Buat `InteractionSessionProvider` (`interaction-session-context.tsx`) & `InteractionStepBar.tsx`

**Files:**
- Create: `src/components/clinical/interaction-session-context.tsx`
- Create: `src/components/clinical/InteractionStepBar.tsx`
- Test: `src/components/clinical/interaction-ui.test.tsx`

**Interfaces:**
- Consumes: `InteractionSharedCards.tsx`, `interaction-helpers.ts`, `account-provider.tsx`, `prescription-image.ts`, `next/navigation`.
- Produces:
  - `export interface InteractionSessionInitialState`
  - `export function InteractionSessionProvider({ children, ...initial }: InteractionSessionProviderProps)`
  - `export function useInteractionSession(): InteractionSessionContextValue`
  - `export function InteractionStepBar({ className }: { className?: string })`

- [ ] **Step 1: Implementasi `src/components/clinical/interaction-session-context.tsx`**
  - Simpan seluruh *state* interaksi & OCR murni di memori React.
  - Pasang global `Ctrl+V` listener **hanya** saat `pathname === "/interaksi"`.
  - Selesai OCR → simpan `stagedOcrItems` & `router.push("/interaksi/konfirmasi")`.
  - `handleConfirmOcrAndCheck(confirmed)` → bangun daftar baru, kosongkan `stagedOcrItems`, lalu jalankan `executeInteractionCheck(nextItems)` + `router.push("/interaksi/hasil")`.
  - `handleConfirmOcrAppend` / `handleConfirmOcrReplace` / `handleCancelOcr` → mutasi daftar & `router.push("/interaksi")`.
  - `handleRunCheck()` → langsung `router.push("/interaksi/hasil")` & jalankan Fase 1 + Fase 2 *progressive batch*.
- [ ] **Step 2: Implementasi `src/components/clinical/InteractionStepBar.tsx`**
  - Menampilkan 3 langkah horizontal (`01 Susun Obat`, `02 Konfirmasi Resep`, `03 Hasil Skrining`) dengan `aria-current="step"`, nomor `font-mono tabular-nums`, dan navigasi klik yang aman sesuai kesiapan state.

---

### Task 4: Buat 3 Tampilan Layar Penuh (`InteractionInputView`, `InteractionConfirmView`, `InteractionResultsView`) & Rampingkan `InteractionCheckerWorkspace`

**Files:**
- Create: `src/components/clinical/InteractionInputView.tsx`
- Create: `src/components/clinical/InteractionConfirmView.tsx`
- Create: `src/components/clinical/InteractionResultsView.tsx`
- Modify: `src/components/clinical/InteractionCheckerWorkspace.tsx`

**Interfaces:**
- Consumes: `useInteractionSession`, `InteractionSharedCards`, `InteractionDrugPicker`, `PrescriptionDropzone`, `ConfirmationDrugList`, `DuplicationAlertCard`, `InteractionCard`.
- Produces:
  - `export function InteractionInputView()`
  - `export function InteractionConfirmView()`
  - `export function InteractionResultsView()`
  - `InteractionCheckerWorkspace.tsx` me-re-export seluruh komponen/fungsi bersama dan menyediakan wrapper kompatibilitas penuh.

- [ ] **Step 1: Implementasi `InteractionInputView.tsx`** (Full-Width, tanpa split-pane, kartu Tambah Obat + kartu Daftar Obat Terpilih dengan grid responsif `md:grid-cols-2 2xl:grid-cols-3`, `max-h-[420px] overflow-y-auto`, 3 contoh cepat preset, dan maksimal 1 tombol Primary).
- [ ] **Step 2: Implementasi `InteractionConfirmView.tsx`** (Guard akses langsung saat `stagedOcrItems === null` + layar penuh `ConfirmationDrugList` `fullPage` + navigasi kembali ke `/interaksi`).
- [ ] **Step 3: Implementasi `InteractionResultsView.tsx`** (Guard akses langsung + bar aksi `Ubah Daftar Obat` / `Periksa Ulang` + strip chip obat diperiksa + gatekeeper BYOK/kuota/error/BYOK pulih + `ScreeningLoadingSkeleton` + `InteractionMetricBar` + `ProgressiveBatchStatusCard` + `DuplicationAlertCard` + banner aman hijau + daftar `InteractionCard` layar penuh + seksi collapsible `Tidak Ditemukan Interaksi`).
- [ ] **Step 4: Rampingkan `InteractionCheckerWorkspace.tsx`** agar bersih tanpa duplikasi kode dan tetap menjaga ekspor publik yang digunakan impor lain.

---

### Task 5: Sambungkan Rute Next.js App Router (`layout.tsx`, `page.tsx`, `konfirmasi/page.tsx`, `hasil/page.tsx`) & Verifikasi Menyeluruh

**Files:**
- Create: `src/app/interaksi/layout.tsx`
- Modify: `src/app/interaksi/page.tsx`
- Create: `src/app/interaksi/konfirmasi/page.tsx`
- Create: `src/app/interaksi/hasil/page.tsx`
- Modify: `src/components/clinical/interaction-ui.test.tsx`

- [ ] **Step 1: Buat `src/app/interaksi/layout.tsx`**, perbarui `src/app/interaksi/page.tsx`, dan buat `src/app/interaksi/konfirmasi/page.tsx` serta `src/app/interaksi/hasil/page.tsx`.
- [ ] **Step 2: Perbarui dan lengkapi `src/components/clinical/interaction-ui.test.tsx`**
  - Uji `InteractionInputView` (kosong + 3 preset, 13 obat polifarmasi, maks. 1 Primary CTA, tanpa panel hasil split-pane, tanpa `uu pdp`).
  - Uji `InteractionConfirmView` (guard saat kosong, mode daftar kosong >=2 obat `Konfirmasi & Periksa Interaksi` + `Simpan ke Daftar Dulu`, mode 1 obat `Simpan ke Daftar`, mode daftar sudah terisi `Tambahkan ke Daftar` + `Ganti Daftar`, maks. 1 Primary CTA).
  - Uji `InteractionResultsView` (guard saat kosong, hasil lengkap `Duplikasi -> Major -> Moderate -> Unverified -> None`, progres batch + tahan banner hijau, tombol `Ubah Daftar Obat`, banner BYOK).
  - Uji `InteractionStepBar` pada 3 pathname berbeda.
- [ ] **Step 3: Jalankan verifikasi penuh (`typecheck`, `lint`, `test`, `build`, dan audit anti-slop)**
  - Run: `npm run typecheck`
  - Run: `npm run lint`
  - Run: `npm run test`
  - Run: `npm run build`
  - Expected: Semua exit code `0`, `0` error, `0` warning, seluruh tes lulus.
