import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockGenerateText = vi.fn();

vi.mock("ai", async () => {
  const actual = await vi.importActual<typeof import("ai")>("ai");
  return {
    ...actual,
    generateText: (...args: unknown[]) => mockGenerateText(...args),
  };
});

import {
  ALLOWED_PRESCRIPTION_IMAGE_TYPES,
  MAX_PRESCRIPTION_IMAGE_BYTES,
  extractPrescriptionDrugsFromImage,
  parsePrescriptionOcrJson,
  validatePrescriptionImageBuffer,
} from "@/lib/services/prescription-ocr";

const PNG_HEADER = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01,
]);
const JPEG_HEADER = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const WEBP_HEADER = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
]);

describe("prescription-ocr (Stateless Vision + Strict Zod + Catalog Auto-Match)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("validatePrescriptionImageBuffer memvalidasi magic bytes PNG/JPEG/WebP dan menolak file kosong, palsu, MIME terlarang, atau > 5 MB", () => {
    expect(ALLOWED_PRESCRIPTION_IMAGE_TYPES).toEqual([
      "image/png",
      "image/jpeg",
      "image/webp",
    ]);

    expect(validatePrescriptionImageBuffer(PNG_HEADER, "image/png")).toEqual({
      ok: true,
      mediaType: "image/png",
    });
    expect(
      validatePrescriptionImageBuffer(JPEG_HEADER, "image/jpeg; charset=utf-8"),
    ).toEqual({
      ok: true,
      mediaType: "image/jpeg",
    });
    expect(validatePrescriptionImageBuffer(WEBP_HEADER, "")).toEqual({
      ok: true,
      mediaType: "image/webp",
    });

    // File kosong
    const empty = validatePrescriptionImageBuffer(new Uint8Array(0), "image/png");
    expect(empty.ok).toBe(false);
    if (!empty.ok) {
      expect(empty.code).toBe("INVALID_IMAGE");
    }

    // MIME teks / file palsu dengan ekstensi png
    const fakePng = new TextEncoder().encode("<html>not an image</html>");
    const spoofed = validatePrescriptionImageBuffer(fakePng, "image/png");
    expect(spoofed.ok).toBe(false);
    if (!spoofed.ok) {
      expect(spoofed.code).toBe("INVALID_IMAGE");
    }

    // Magic bytes valid tetapi MIME terlarang (mis. application/pdf)
    const disallowedMime = validatePrescriptionImageBuffer(
      PNG_HEADER,
      "application/pdf",
    );
    expect(disallowedMime.ok).toBe(false);
    if (!disallowedMime.ok) {
      expect(disallowedMime.code).toBe("INVALID_IMAGE");
    }

    // Melebihi 5 MB
    const oversized = new Uint8Array(MAX_PRESCRIPTION_IMAGE_BYTES + 1);
    oversized.set(PNG_HEADER, 0);
    const tooBig = validatePrescriptionImageBuffer(oversized, "image/png");
    expect(tooBig.ok).toBe(false);
    if (!tooBig.ok) {
      expect(tooBig.code).toBe("IMAGE_TOO_LARGE");
    }
  });

  it("parsePrescriptionOcrJson membersihkan code fence, teks pengantar, dan membuang field ekstra (.strip()) termasuk potensi PII", () => {
    const raw = `Berikut hasil ekstraksi:\n\`\`\`json
    {
      "is_prescription": true,
      "patient_name": "TIDAK BOLEH MASUK",
      "nik": "3201010101010001",
      "items": [
        {
          "raw_name": "  Captopril   25 mg tab ",
          "normalized_hint": "Captopril",
          "strength": "25 mg",
          "dosage_form": "Tablet",
          "confidence": "HIGH",
          "extra_field": "discard"
        }
      ]
    }
    \`\`\``;

    const parsed = parsePrescriptionOcrJson(raw);
    expect(parsed).not.toBeNull();
    expect(parsed?.is_prescription).toBe(true);
    expect(parsed?.items).toHaveLength(1);
    expect(parsed?.items[0]).toEqual({
      raw_name: "Captopril 25 mg tab",
      normalized_hint: "Captopril",
      strength: "25 mg",
      dosage_form: "Tablet",
      confidence: "high",
    });
    expect(
      (parsed as Record<string, unknown> | null)?.patient_name,
    ).toBeUndefined();
    expect(
      (parsed as Record<string, unknown> | null)?.nik,
    ).toBeUndefined();
    expect(
      (parsed?.items[0] as Record<string, unknown> | undefined)?.extra_field,
    ).toBeUndefined();

    expect(parsePrescriptionOcrJson("")).toBeNull();
    expect(parsePrescriptionOcrJson("bukan json valid")).toBeNull();
    expect(
      parsePrescriptionOcrJson(
        JSON.stringify({ is_prescription: true, items: [{ raw_name: "A" }] }),
      ),
    ).toBeNull();
  });

  it("extractPrescriptionDrugsFromImage memanggil Gemini Vision dengan temperature 0 tanpa tools dan memetakan hasil ke Merek/Generik/Manual", async () => {
    const consoleLogSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    mockGenerateText.mockResolvedValueOnce({
      text: JSON.stringify({
        is_prescription: true,
        items: [
          {
            raw_name: "Sanmol 500 mg",
            normalized_hint: "Sanmol",
            strength: "500 mg",
            dosage_form: "Tablet",
            confidence: "high",
          },
          {
            raw_name: "Captopril 25 mg",
            normalized_hint: "Captopril",
            strength: "25 mg",
            dosage_form: "Tablet",
            confidence: "high",
          },
          {
            raw_name: "Parasetamol 500 mg",
            normalized_hint: "Parasetamol",
            strength: "500 mg",
            dosage_form: "Tablet",
            confidence: "medium",
          },
          {
            raw_name: "Obat Racikan Khusus X",
            normalized_hint: null,
            strength: null,
            dosage_form: "Kapsul",
            confidence: "low",
          },
        ],
      }),
    });

    const matchCatalog = vi.fn(async (query: string) => {
      if (query.toLowerCase().includes("sanmol")) {
        return {
          matchedKind: "brand" as const,
          suggestedName: "Sanmol",
          productId: "11111111-1111-4111-8111-111111111111",
          ingredientId: null,
          brandManufacturer: "Sanbe Farma",
          brandIngredients: [
            { id: "ing-pct", innName: "Paracetamol", strengthText: "500 mg" },
          ],
          usanName: null,
          drugClass: null,
        };
      }
      if (query.toLowerCase().includes("captopril")) {
        return {
          matchedKind: "generic" as const,
          suggestedName: "Captopril",
          productId: null,
          ingredientId: "22222222-2222-4222-8222-222222222222",
          brandManufacturer: null,
          brandIngredients: [],
          usanName: "Captopril",
          drugClass: "ACE Inhibitor",
        };
      }
      return null;
    });

    const result = await extractPrescriptionDrugsFromImage(
      {
        bytes: PNG_HEADER,
        mediaType: "image/png",
        apiKey: "AIzaSyVisionKey_123",
      },
      { matchCatalog },
    );

    expect(mockGenerateText).toHaveBeenCalledTimes(1);
    const callArg = mockGenerateText.mock.calls[0][0] as Record<string, unknown>;
    expect(callArg.temperature).toBe(0);
    expect(callArg.maxRetries).toBe(0);
    expect(callArg.tools).toBeUndefined();
    expect(callArg.abortSignal).toBeInstanceOf(AbortSignal);

    const messages = callArg.messages as Array<{
      role: string;
      content: Array<{ type: string; image?: Uint8Array; mediaType?: string }>;
    }>;
    expect(messages[0]?.role).toBe("user");
    expect(messages[0]?.content[1]).toEqual({
      type: "image",
      image: PNG_HEADER,
      mediaType: "image/png",
    });

    expect(result.isPrescription).toBe(true);
    expect(result.items).toHaveLength(4);
    expect(result.items[0]).toMatchObject({
      matchedKind: "brand",
      suggestedName: "Sanmol",
      productId: "11111111-1111-4111-8111-111111111111",
      brandManufacturer: "Sanbe Farma",
      confidence: "high",
    });
    expect(result.items[1]).toMatchObject({
      matchedKind: "generic",
      suggestedName: "Captopril",
      ingredientId: "22222222-2222-4222-8222-222222222222",
      drugClass: "ACE Inhibitor",
    });
    expect(result.items[2]).toMatchObject({
      matchedKind: "manual",
      suggestedName: "Paracetamol",
      confidence: "medium",
    });
    expect(result.items[3]).toMatchObject({
      matchedKind: "manual",
      suggestedName: "Obat Racikan Khusus X",
      confidence: "low",
    });

    expect(consoleLogSpy).not.toHaveBeenCalled();
    consoleLogSpy.mockRestore();
  });

  it("extractPrescriptionDrugsFromImage memakai defaultMatchCatalog dengan searchDrugs(params, supabaseAdmin) dan memprioritaskan generik serta memformat kekuatan merek", async () => {
    mockGenerateText.mockResolvedValueOnce({
      text: JSON.stringify({
        is_prescription: true,
        items: [
          {
            raw_name: "Sanmol 500 mg",
            normalized_hint: "Sanmol",
            strength: "500 mg",
            dosage_form: "Tablet",
            confidence: "high",
          },
          {
            raw_name: "Parasetamol",
            normalized_hint: "Parasetamol",
            strength: "500 mg",
            dosage_form: "Tablet",
            confidence: "high",
          },
          {
            raw_name: "Racikan Misterius",
            normalized_hint: "Racikan Misterius",
            strength: null,
            dosage_form: null,
            confidence: "low",
          },
        ],
      }),
    });

    const rpc = vi.fn(async (fnName: string, args: { p_query: string; p_limit: number }) => {
      const q = args.p_query.toLowerCase();
      if (fnName === "search_drugs_by_generic") {
        if (q === "parasetamol") {
          return {
            data: [
              {
                id: "ing-pct",
                slug: "paracetamol",
                inn_name: "Paracetamol",
                usan_name: "Acetaminophen",
                rxcui: "161",
                atc_code: "N02BE01",
                drug_class: "Analgesic",
                pregnancy_profile: null,
                lactation_profile: null,
                clinical_synced_at: null,
                needs_review: false,
                matched_term: "Parasetamol",
                matched_via: "synonym",
                similarity_score: 0.92,
                synonyms: ["Parasetamol", "Acetaminophen"],
              },
            ],
            error: null,
          };
        }
        return { data: [], error: null };
      }

      if (fnName === "search_drugs_by_brand") {
        if (q === "sanmol") {
          return {
            data: [
              {
                id: "prod-sanmol",
                slug: "sanmol-500-mg-tablet",
                source_type: "indeks_obat_2021",
                brand_name: "Sanmol",
                is_generic_branded: false,
                manufacturer: "Sanbe Farma",
                dosage_form: "Tablet",
                packaging: "Strip 4 tablet",
                nie_bpom: null,
                registration_status: "Aktif",
                similarity_score: 0.96,
                ingredients: [
                  {
                    id: "ing-pct",
                    slug: "paracetamol",
                    inn_name: "Paracetamol",
                    usan_name: "Acetaminophen",
                    strength_value: 500,
                    strength_unit: "mg",
                    pregnancy_category: "A",
                    has_clinical_profile: true,
                  },
                ],
              },
            ],
            error: null,
          };
        }
        if (q === "parasetamol") {
          // Generik harus menang atas produk generik-bermerek
          return {
            data: [
              {
                id: "prod-pct-kf",
                slug: "paracetamol-kf",
                source_type: "indeks_obat_2021",
                brand_name: "Parasetamol KF",
                is_generic_branded: true,
                manufacturer: "Kimia Farma",
                dosage_form: "Tablet",
                packaging: null,
                nie_bpom: null,
                registration_status: "Aktif",
                similarity_score: 0.85,
                ingredients: [
                  {
                    id: "ing-pct",
                    slug: "paracetamol",
                    inn_name: "Paracetamol",
                    usan_name: "Acetaminophen",
                    strength_value: 500,
                    strength_unit: "mg",
                    pregnancy_category: "A",
                    has_clinical_profile: true,
                  },
                ],
              },
            ],
            error: null,
          };
        }
        return { data: [], error: null };
      }

      return { data: [], error: null };
    });

    const fakeSupabase = { rpc } as unknown as SupabaseClient;

    const result = await extractPrescriptionDrugsFromImage(
      {
        bytes: JPEG_HEADER,
        mediaType: "image/jpeg",
        apiKey: "AIzaSyVisionKey_123",
      },
      { supabaseAdmin: fakeSupabase },
    );

    expect(result.isPrescription).toBe(true);
    expect(result.items).toHaveLength(3);
    expect(result.items[0]).toMatchObject({
      matchedKind: "brand",
      suggestedName: "Sanmol",
      productId: "prod-sanmol",
      brandManufacturer: "Sanbe Farma",
      brandIngredients: [
        { id: "ing-pct", innName: "Paracetamol", strengthText: "500 mg" },
      ],
    });
    expect(result.items[1]).toMatchObject({
      matchedKind: "generic",
      suggestedName: "Paracetamol",
      ingredientId: "ing-pct",
      usanName: "Acetaminophen",
      drugClass: "Analgesic",
    });
    expect(result.items[2]).toMatchObject({
      matchedKind: "manual",
      suggestedName: "Racikan Misterius",
    });
  });

  it("menangani gambar non-resep, deduplikasi baris identik, dan kegagalan matchCatalog per item dengan aman", async () => {
    mockGenerateText.mockResolvedValueOnce({
      text: JSON.stringify({
        is_prescription: false,
        items: [],
      }),
    });

    const nonRx = await extractPrescriptionDrugsFromImage({
      bytes: WEBP_HEADER,
      mediaType: "image/webp",
      apiKey: "AIzaSyVisionKey_123",
    });
    expect(nonRx).toEqual({ isPrescription: false, items: [] });

    mockGenerateText.mockResolvedValueOnce({
      text: JSON.stringify({
        is_prescription: true,
        items: [
          {
            raw_name: "Amoxicillin 500 mg",
            normalized_hint: "Amoxicillin",
            strength: "500 mg",
            dosage_form: "Kapsul",
            confidence: "high",
          },
          {
            raw_name: "amoxicillin 500 mg",
            normalized_hint: "amoxicillin",
            strength: "500 mg",
            dosage_form: "Kapsul",
            confidence: "medium",
          },
        ],
      }),
    });

    const failingMatcher = vi.fn(async () => {
      throw new Error("DB temporary timeout");
    });

    const fallbackRes = await extractPrescriptionDrugsFromImage(
      {
        bytes: PNG_HEADER,
        mediaType: "image/png",
        apiKey: "AIzaSyVisionKey_123",
      },
      { matchCatalog: failingMatcher },
    );

    expect(failingMatcher).toHaveBeenCalledTimes(1);
    expect(fallbackRes.isPrescription).toBe(true);
    expect(fallbackRes.items).toHaveLength(1);
    expect(fallbackRes.items[0]).toMatchObject({
      matchedKind: "manual",
      suggestedName: "Amoxicillin",
      strength: "500 mg",
      dosageForm: "Kapsul",
    });
  });
});
