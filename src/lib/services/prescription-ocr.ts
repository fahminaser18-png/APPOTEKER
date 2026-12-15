import { createGoogleGenerativeAI } from "@ai-sdk/google";
import type { SupabaseClient } from "@supabase/supabase-js";
import { generateText } from "ai";
import { z } from "zod";
import { formatStrength } from "@/components/clinical/clinical-helpers";
import { runGeminiProfileWithFallback } from "@/lib/ai/gemini-models";
import {
  isRecognizedLocalDrugName,
  normalizeDrugIngredient,
} from "@/lib/clinical/drug-name-aliases";
import { normalizeWhitespace } from "@/lib/drugs/normalize";
import {
  evaluateClinicalMatch,
  searchDrugs,
} from "@/lib/services/drug-search";

export const ALLOWED_PRESCRIPTION_IMAGE_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
] as const;

export type AllowedPrescriptionImageType =
  (typeof ALLOWED_PRESCRIPTION_IMAGE_TYPES)[number];

export const MAX_PRESCRIPTION_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_EXTRACTED_ITEMS = 30;
const OCR_VISION_TIMEOUT_MS = 35_000;
const CATALOG_MATCH_CONCURRENCY = 4;

export interface ExtractedPrescriptionDrug {
  id: string;
  rawName: string;
  suggestedName: string;
  strength: string | null;
  dosageForm: string | null;
  confidence: "high" | "medium" | "low";
  matchedKind: "brand" | "generic" | "manual";
  productId: string | null;
  ingredientId: string | null;
  brandManufacturer: string | null;
  brandIngredients: Array<{
    id: string;
    innName: string;
    strengthText: string | null;
  }>;
  usanName: string | null;
  drugClass: string | null;
}

export interface PrescriptionOcrResult {
  isPrescription: boolean;
  items: ExtractedPrescriptionDrug[];
}

export interface CatalogMatchOutcome {
  matchedKind: "brand" | "generic";
  suggestedName: string;
  productId: string | null;
  ingredientId: string | null;
  brandManufacturer: string | null;
  brandIngredients: Array<{
    id: string;
    innName: string;
    strengthText: string | null;
  }>;
  usanName: string | null;
  drugClass: string | null;
}

export interface PrescriptionOcrDeps {
  supabaseAdmin?: SupabaseClient;
  matchCatalog?: (query: string) => Promise<CatalogMatchOutcome | null>;
}

const optionalShortString = z
  .union([z.string(), z.null(), z.undefined()])
  .transform((val) => {
    if (typeof val !== "string") return null;
    const cleaned = normalizeWhitespace(val);
    return cleaned.length > 0 ? cleaned.slice(0, 120) : null;
  });

const prescriptionOcrItemSchema = z
  .object({
    raw_name: z
      .string()
      .transform((val) => normalizeWhitespace(val))
      .pipe(z.string().min(2).max(160)),
    normalized_hint: optionalShortString,
    strength: optionalShortString,
    dosage_form: optionalShortString,
    confidence: z
      .union([z.string(), z.null(), z.undefined()])
      .transform((val) => {
        const lower = (val ?? "").trim().toLowerCase();
        if (lower === "high" || lower === "medium" || lower === "low") {
          return lower;
        }
        return "medium" as const;
      }),
  })
  .strip();

const prescriptionOcrLlmSchema = z
  .object({
    is_prescription: z.boolean(),
    items: z.array(prescriptionOcrItemSchema).max(MAX_EXTRACTED_ITEMS),
  })
  .strip();

export type ParsedPrescriptionOcrPayload = z.infer<
  typeof prescriptionOcrLlmSchema
>;

function detectImageTypeFromMagicBytes(
  bytes: Uint8Array,
): AllowedPrescriptionImageType | null {
  if (bytes.length < 4) return null;

  // PNG: 89 50 4E 47
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return "image/png";
  }

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }

  // WebP: RIFF....WEBP
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }

  return null;
}

/**
 * Memvalidasi buffer gambar resep secara ketat di memori memakai magic bytes
 * dan batas ukuran 5 MB sebelum diteruskan ke Gemini Vision.
 */
export function validatePrescriptionImageBuffer(
  bytes: Uint8Array,
  declaredMimeType: string,
):
  | { ok: true; mediaType: AllowedPrescriptionImageType }
  | { ok: false; code: "INVALID_IMAGE" | "IMAGE_TOO_LARGE"; error: string } {
  if (bytes.byteLength === 0) {
    return {
      ok: false,
      code: "INVALID_IMAGE",
      error: "File gambar kosong. Pilih atau tempel screenshot resep yang valid.",
    };
  }

  if (bytes.byteLength > MAX_PRESCRIPTION_IMAGE_BYTES) {
    return {
      ok: false,
      code: "IMAGE_TOO_LARGE",
      error:
        "Ukuran gambar melebihi batas 5 MB. Perkecil atau potong area daftar obat pada screenshot lalu coba kembali.",
    };
  }

  const rawMime = declaredMimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  const normalizedMime = rawMime === "image/jpg" ? "image/jpeg" : rawMime;
  const detectedType = detectImageTypeFromMagicBytes(bytes);

  if (!detectedType) {
    return {
      ok: false,
      code: "INVALID_IMAGE",
      error:
        "Format file tidak didukung. Gunakan gambar screenshot PNG, JPG, atau WebP.",
    };
  }

  if (
    normalizedMime &&
    !ALLOWED_PRESCRIPTION_IMAGE_TYPES.includes(
      normalizedMime as AllowedPrescriptionImageType,
    )
  ) {
    return {
      ok: false,
      code: "INVALID_IMAGE",
      error:
        "Format file tidak didukung. Gunakan gambar screenshot PNG, JPG, atau WebP.",
    };
  }

  return { ok: true, mediaType: detectedType };
}

function stripMarkdownCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

/**
 * Mem-parse keluaran JSON Gemini OCR dengan Zod `.strip()` sehingga field ekstra
 * atau potensi PII yang tidak diminta langsung dibuang sebelum menyentuh klien.
 */
export function parsePrescriptionOcrJson(
  rawText: string,
): ParsedPrescriptionOcrPayload | null {
  if (!rawText || !rawText.trim()) return null;

  const cleaned = stripMarkdownCodeFences(rawText);
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(cleaned);
  } catch {
    const firstBrace = cleaned.indexOf("{");
    const lastBrace = cleaned.lastIndexOf("}");
    if (firstBrace < 0 || lastBrace <= firstBrace) {
      return null;
    }
    try {
      parsedJson = JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
    } catch {
      return null;
    }
  }

  const validated = prescriptionOcrLlmSchema.safeParse(parsedJson);
  if (!validated.success) {
    return null;
  }

  return validated.data;
}

function buildPrescriptionOcrSystemPrompt(): string {
  return [
    "Anda adalah apoteker klinis senior yang mengekstrak daftar nama obat dari screenshot resep elektronik atau foto resep medis Indonesia.",
    "ATURAN KETAT KESELAMATAN & ANTI-HALUSINASI:",
    "1. Ekstrak HANYA nama obat/sediaan farmasi yang benar-benar terlihat pada gambar (baik nama merek lokal Indonesia maupun nama generik/zat aktif).",
    "2. ABAIKAN SEPENUHNYA dan JANGAN pernah menyertakan nama pasien, nomor RM/NIK, tanggal lahir, alamat, nama dokter, kop RS/klinik, aturan pakai (signa/3x1), jumlah tablet (No. X), atau harga.",
    "3. DILARANG mengarang atau menebak obat yang tidak tertulis di gambar. Jika tulisan buram/meragukan tetapi masih bisa dibaca sebagian, masukkan bacaan terdekat dan set `confidence: 'low'`.",
    "4. Jika gambar BUKAN resep/daftar obat atau tidak ada satu pun nama obat yang terbaca, kembalikan `is_prescription: false` dan `items: []`.",
    "5. Untuk obat kombinasi dalam satu baris resep (mis. 'Co-amoxiclav 625 mg' atau 'Antasida DOEN'), pertahankan sebagai 1 item resep; jangan pisahkan aturan pakai menjadi obat.",
    "6. Kembalikan HANYA JSON murni yang valid tanpa teks pembuka/penutup.",
  ].join("\n");
}

function buildPrescriptionOcrUserPrompt(): string {
  return [
    "Baca seluruh daftar obat pada gambar resep berikut dan kembalikan JSON persis dengan format ini:",
    "{",
    '  "is_prescription": true,',
    '  "items": [',
    "    {",
    '      "raw_name": "Nama obat persis seperti tertulis pada resep (tanpa aturan pakai/jumlah)",',
    '      "normalized_hint": "Nama merek atau generik inti yang bersih tanpa kekuatan/sediaan (atau null)",',
    '      "strength": "Kekuatan sediaan bila tertulis, mis. 500 mg (atau null)",',
    '      "dosage_form": "Bentuk sediaan bila tertulis, mis. Tablet/Kapsul/Sirup (atau null)",',
    '      "confidence": "high" | "medium" | "low"',
    "    }",
    "  ]",
    "}",
  ].join("\n");
}

function isConfidentCatalogMatch(
  query: string,
  candidateLabel: string,
  similarityScore: number,
  minFuzzySimilarity: number,
): boolean {
  const normalizedQuery = normalizeWhitespace(query);
  const metrics = evaluateClinicalMatch(normalizedQuery, candidateLabel);
  if (metrics.isExact || metrics.isWordExact) return true;
  if (
    metrics.isPrefix &&
    normalizedQuery.length >= 4 &&
    similarityScore >= 0.65
  ) {
    return true;
  }
  return (
    normalizedQuery.length >= 5 &&
    metrics.bestEditDist <= 1 &&
    similarityScore >= minFuzzySimilarity
  );
}

async function queryCatalogOnce(
  cleaned: string,
  supabaseAdmin: SupabaseClient,
): Promise<CatalogMatchOutcome | null> {
  const [brandSettled, genericSettled] = await Promise.allSettled([
    searchDrugs({ mode: "brand", q: cleaned, limit: 3 }, supabaseAdmin),
    searchDrugs({ mode: "generic", q: cleaned, limit: 3 }, supabaseAdmin),
  ]);

  // Prioritaskan generik bila kecocokan sangat tinggi (mis. "Captopril", "Paracetamol")
  if (
    genericSettled.status === "fulfilled" &&
    genericSettled.value.mode === "generic" &&
    genericSettled.value.items.length > 0
  ) {
    const top = genericSettled.value.items[0];
    const matched =
      isConfidentCatalogMatch(cleaned, top.inn_name, top.similarity_score, 0.72) ||
      isConfidentCatalogMatch(cleaned, top.matched_term, top.similarity_score, 0.72) ||
      (top.usan_name
        ? isConfidentCatalogMatch(cleaned, top.usan_name, top.similarity_score, 0.72)
        : false);

    if (matched) {
      return {
        matchedKind: "generic",
        suggestedName: top.inn_name,
        productId: null,
        ingredientId: top.id,
        brandManufacturer: null,
        brandIngredients: [],
        usanName: top.usan_name,
        drugClass: top.drug_class,
      };
    }
  }

  if (
    brandSettled.status === "fulfilled" &&
    brandSettled.value.mode === "brand" &&
    brandSettled.value.items.length > 0
  ) {
    const topBrand = brandSettled.value.items.find((item) => {
      if (item.ingredients.length === 0) return false;
      return isConfidentCatalogMatch(
        cleaned,
        item.brand_name,
        item.similarity_score,
        0.68,
      );
    });

    if (topBrand) {
      return {
        matchedKind: "brand",
        suggestedName: topBrand.brand_name,
        productId: topBrand.id,
        ingredientId: null,
        brandManufacturer: topBrand.manufacturer,
        brandIngredients: topBrand.ingredients.map((ing) => ({
          id: ing.id,
          innName: ing.inn_name,
          strengthText: formatStrength(ing.strength_value, ing.strength_unit),
        })),
        usanName: null,
        drugClass: null,
      };
    }
  }

  return null;
}

async function defaultMatchCatalog(
  query: string,
  supabaseAdmin?: SupabaseClient,
): Promise<CatalogMatchOutcome | null> {
  if (!supabaseAdmin) return null;

  const cleaned = normalizeWhitespace(query);
  if (cleaned.length < 2) return null;

  const direct = await queryCatalogOnce(cleaned, supabaseAdmin);
  if (direct) return direct;

  if (isRecognizedLocalDrugName(cleaned)) {
    const normalizedName = normalizeDrugIngredient(cleaned)?.displayName;
    if (
      normalizedName &&
      normalizedName.toLowerCase() !== cleaned.toLowerCase()
    ) {
      return queryCatalogOnce(normalizedName, supabaseAdmin);
    }
  }

  return null;
}

/**
 * Mengekstrak kandidat nama obat dari gambar resep secara 100% stateless di memori
 * melalui Gemini Vision (`temperature: 0`, `maxRetries: 0`, tanpa tools) lalu
 * mencocokkannya ke katalog generik/merek untuk ditinjau pada layar konfirmasi HITL.
 */
export async function extractPrescriptionDrugsFromImage(
  input: {
    bytes: Uint8Array;
    mediaType: AllowedPrescriptionImageType;
    apiKey: string;
  },
  deps: Partial<PrescriptionOcrDeps> = {},
): Promise<PrescriptionOcrResult> {
  const google = createGoogleGenerativeAI({ apiKey: input.apiKey });

  const rawText = await runGeminiProfileWithFallback(
    "monograph",
    async ({ modelId, thinkingConfig }) => {
      const response = await generateText({
        model: google(modelId),
        temperature: 0,
        maxRetries: 0,
        system: buildPrescriptionOcrSystemPrompt(),
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: buildPrescriptionOcrUserPrompt() },
              {
                type: "image",
                image: input.bytes,
                mediaType: input.mediaType,
              },
            ],
          },
        ],
        ...(thinkingConfig
          ? {
              providerOptions: {
                google: { thinkingConfig },
              },
            }
          : {}),
        abortSignal: AbortSignal.timeout(OCR_VISION_TIMEOUT_MS),
      });

      return response.text;
    },
    { logTag: "prescription-ocr" },
  );

  const parsed = parsePrescriptionOcrJson(rawText);
  if (!parsed || !parsed.is_prescription || parsed.items.length === 0) {
    return {
      isPrescription: parsed?.is_prescription ?? false,
      items: [],
    };
  }

  // Deduplikasi baris identik (nama inti + kekuatan + bentuk sediaan) case-insensitive
  const seenKeys = new Set<string>();
  const uniqueRawItems = parsed.items.filter((item) => {
    const nameKey = (item.normalized_hint ?? item.raw_name).toLowerCase();
    const strengthKey = item.strength?.toLowerCase() ?? "";
    const formKey = item.dosage_form?.toLowerCase() ?? "";
    const compositeKey = `${nameKey}::${strengthKey}::${formKey}`;
    if (seenKeys.has(compositeKey)) return false;
    seenKeys.add(compositeKey);
    return true;
  });

  const matcher =
    deps.matchCatalog ??
    ((query: string) => defaultMatchCatalog(query, deps.supabaseAdmin));

  const enriched: ExtractedPrescriptionDrug[] = [];

  for (let i = 0; i < uniqueRawItems.length; i += CATALOG_MATCH_CONCURRENCY) {
    const chunk = uniqueRawItems.slice(i, i + CATALOG_MATCH_CONCURRENCY);
    const resolvedChunk = await Promise.all(
      chunk.map(async (item, offset): Promise<ExtractedPrescriptionDrug> => {
        const lookupText = item.normalized_hint ?? item.raw_name;
        let matched: CatalogMatchOutcome | null = null;
        try {
          matched = await matcher(lookupText);
        } catch {
          matched = null;
        }

        const itemId = `ocr-${i + offset}`;

        if (matched) {
          return {
            id: itemId,
            rawName: item.raw_name,
            suggestedName: matched.suggestedName,
            strength: item.strength,
            dosageForm: item.dosage_form,
            confidence: item.confidence,
            matchedKind: matched.matchedKind,
            productId: matched.productId,
            ingredientId: matched.ingredientId,
            brandManufacturer: matched.brandManufacturer,
            brandIngredients: matched.brandIngredients,
            usanName: matched.usanName,
            drugClass: matched.drugClass,
          };
        }

        const localClean = isRecognizedLocalDrugName(lookupText)
          ? (normalizeDrugIngredient(lookupText)?.displayName ?? lookupText)
          : lookupText;

        return {
          id: itemId,
          rawName: item.raw_name,
          suggestedName: localClean,
          strength: item.strength,
          dosageForm: item.dosage_form,
          confidence: item.confidence,
          matchedKind: "manual",
          productId: null,
          ingredientId: null,
          brandManufacturer: null,
          brandIngredients: [],
          usanName: null,
          drugClass: null,
        };
      }),
    );
    enriched.push(...resolvedChunk);
  }

  return {
    isPrescription: true,
    items: enriched,
  };
}
