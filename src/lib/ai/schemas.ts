import { z } from "zod";

export const MISSING_REFERENCE_FALLBACK = "Informasi tidak tersedia pada referensi";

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
    .enum(["Aman", "Waspada", "Hindari", "Data Terbatas"])
    .describe("Klasifikasi ringkas keamanan menyusui berbasis NCBI LactMed dan openFDA."),
  summary: z
    .string()
    .min(1)
    .describe(
      `Ringkasan keamanan menyusui dalam Bahasa Indonesia dari LactMed/openFDA, atau "${MISSING_REFERENCE_FALLBACK}".`,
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
      "Ringkasan profil kehamilan dari label openFDA dalam Bahasa Indonesia bila tersedia, atau null.",
    ),
});

export type ClinicalMonographSummary = z.infer<typeof clinicalMonographSummarySchema>;
