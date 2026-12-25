import { z } from "zod";
import { dosingRegimenEntrySchema } from "@/lib/clinical/monograph-dosing";

export const MISSING_REFERENCE_FALLBACK = "Informasi tidak tersedia pada referensi";

export const sectionEvidenceIdsSchema = z
  .object({
    indications: z.array(z.string().min(1)).default([]),
    adult_dosing: z.array(z.string().min(1)).default([]),
    pediatric_dosing: z.array(z.string().min(1)).default([]),
    renal_hepatic_adjustment: z.array(z.string().min(1)).default([]),
    adverse_effects: z.array(z.string().min(1)).default([]),
    pregnancy_fda: z.array(z.string().min(1)).default([]),
    lactation: z.array(z.string().min(1)).default([]),
  })
  .optional();

export const clinicalAdverseEffectsSchema = z.object({
  common: z
    .array(z.string().min(1))
    .describe("Daftar efek samping umum berdasarkan referensi openFDA."),
  serious: z
    .array(z.string().min(1))
    .describe("Daftar efek samping serius/peringatan penting berdasarkan referensi openFDA."),
  summary: z
    .string()
    .min(1)
    .describe(
      `Ringkasan efek samping dalam Bahasa Indonesia klinis, atau "${MISSING_REFERENCE_FALLBACK}".`,
    ),
});

export const clinicalLactationProfileSchema = z.object({
  safety_level: z
    .enum([
      "Aman",
      "Waspada",
      "Hindari",
      "Lihat Ringkasan FDA",
      "Data Terbatas",
      "Data tidak tersedia",
    ])
    .describe(
      "Klasifikasi ringkas keamanan menyusui berbasis NCBI LactMed sebagai sumber utama atau fallback label resmi openFDA. Jangan menandai Aman bila data pada ASI belum tersedia/belum diketahui.",
    ),
  summary: z
    .string()
    .min(1)
    .describe(
      `Ringkasan keamanan menyusui dalam Bahasa Indonesia dari LactMed atau openFDA, atau "${MISSING_REFERENCE_FALLBACK}".`,
    ),
  infant_monitoring: z
    .string()
    .nullable()
    .describe("Hal yang perlu dipantau pada bayi menyusu bila disebutkan referensi, atau null."),
});

export const clinicalMonographSummarySchema = z.object({
  drug_class: z
    .string()
    .nullable()
    .describe("Kelas terapi farmakologi dalam Bahasa Indonesia sesuai referensi, atau null."),
  indications: z
    .string()
    .min(1)
    .describe(
      `Ringkasan indikasi klinis dalam Bahasa Indonesia, atau "${MISSING_REFERENCE_FALLBACK}".`,
    ),
  adult_dosing: z
    .string()
    .min(1)
    .describe(
      `Ringkasan dosis dewasa termasuk interval dan dosis maksimal persis seperti referensi, atau "${MISSING_REFERENCE_FALLBACK}".`,
    ),
  pediatric_dosing: z
    .string()
    .min(1)
    .describe(
      `Ringkasan dosis pediatrik termasuk mg/kg dan dosis maksimal persis seperti referensi, atau "${MISSING_REFERENCE_FALLBACK}".`,
    ),
  renal_hepatic_adjustment: z
    .string()
    .min(1)
    .describe(
      `Ringkasan penyesuaian dosis gangguan ginjal/hati sesuai referensi, atau "${MISSING_REFERENCE_FALLBACK}".`,
    ),
  adverse_effects: clinicalAdverseEffectsSchema,
  lactation_profile: clinicalLactationProfileSchema,
  pregnancy_summary_openfda: z
    .string()
    .nullable()
    .describe(
      "Ringkasan profil risiko kehamilan dari teks label resmi openFDA dalam Bahasa Indonesia bila tersedia, atau null. DILARANG mengarang, menebak, atau mengonversi narasi PLLR menjadi huruf kategori kehamilan US FDA (A/B/C/D/X) maupun TGA Australia (A/B1/B2/B3/C/D/X).",
    ),
  adult_regimens: z
    .array(dosingRegimenEntrySchema)
    .optional()
    .describe(
      "Daftar LENGKAP seluruh regimen dosis dewasa terstruktur dari referensi klinis. Muat SEMUA indikasi yang tercantum tanpa membatasi jumlahnya dan tanpa menghilangkan atau menggabungkan indikasi berbeda.",
    ),
  pediatric_regimens: z
    .array(dosingRegimenEntrySchema)
    .optional()
    .describe(
      "Daftar LENGKAP seluruh regimen dosis pediatrik terstruktur dari referensi klinis (termasuk pengayaan Drugs.com/SmPC bila openFDA tidak memuat dosis anak). Muat SEMUA indikasi tanpa membatasi jumlahnya.",
    ),
  section_evidence_ids: sectionEvidenceIdsSchema.describe(
    "Pemetaan ID bukti referensi (E0..E5) yang mendukung setiap bagian monografi; dilarang menulis URL.",
  ),
});

export type ClinicalMonographSummary = z.infer<typeof clinicalMonographSummarySchema>;
