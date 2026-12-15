import { NextResponse } from "next/server";
import {
  createAiAccessErrorResponse,
  resolveAiAccess,
} from "@/lib/auth/ai-access";
import { isGeminiProviderAuthError } from "@/lib/services/interaction-lazy-cache";
import {
  MAX_PRESCRIPTION_IMAGE_BYTES,
  extractPrescriptionDrugsFromImage,
  validatePrescriptionImageBuffer,
} from "@/lib/services/prescription-ocr";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getAuthenticatedUser } from "@/lib/supabase/server";

export const maxDuration = 60;

export async function POST(request: Request) {
  const authUser = await getAuthenticatedUser(request);
  if (!authUser) {
    return NextResponse.json(
      {
        code: "AUTH_REQUIRED",
        action: "LOGIN",
        featureKey: "scan_resep",
        error:
          "Masuk ke akun Appoteker terlebih dahulu untuk membaca screenshot resep.",
      },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return NextResponse.json(
      {
        code: "INVALID_IMAGE",
        error: "Permintaan unggah gambar tidak valid.",
      },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const entry = formData.get("image");
  if (!(entry instanceof File)) {
    return NextResponse.json(
      {
        code: "INVALID_IMAGE",
        error: "Tidak ada gambar resep yang diterima.",
      },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  // Tolak payload > 5 MB sebelum membaca seluruh buffer ke memori (hindari spike memori)
  if (entry.size > MAX_PRESCRIPTION_IMAGE_BYTES) {
    return NextResponse.json(
      {
        code: "IMAGE_TOO_LARGE",
        error:
          "Ukuran gambar melebihi batas 5 MB. Perkecil atau potong area daftar obat pada screenshot lalu coba kembali.",
      },
      {
        status: 413,
        headers: { "Cache-Control": "no-store" },
      },
    );
  }

  // Validasi file 100% di memori SEBELUM resolveAiAccess agar file rusak tidak memotong kuota
  const bytes = new Uint8Array(await entry.arrayBuffer());
  const validation = validatePrescriptionImageBuffer(bytes, entry.type);
  if (!validation.ok) {
    return NextResponse.json(
      {
        code: validation.code,
        error: validation.error,
      },
      {
        status: validation.code === "IMAGE_TOO_LARGE" ? 413 : 400,
        headers: { "Cache-Control": "no-store" },
      },
    );
  }

  try {
    const access = await resolveAiAccess({
      featureKey: "scan_resep",
      request,
    });

    if (!access.ok) {
      return createAiAccessErrorResponse(access);
    }

    const supabaseAdmin = createSupabaseAdminClient();
    const extracted = await extractPrescriptionDrugsFromImage(
      {
        bytes,
        mediaType: validation.mediaType,
        apiKey: access.apiKey,
      },
      { supabaseAdmin },
    );

    // WAJIB HITL (AGENTS.md): kembalikan HANYA daftar kandidat obat untuk ConfirmationDrugList
    return NextResponse.json(
      {
        isPrescription: extracted.isPrescription,
        items: extracted.items,
        aiAccessUsed: true,
        quota: access.quota,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error: unknown) {
    if (isGeminiProviderAuthError(error)) {
      return NextResponse.json(
        {
          code: "INVALID_BYOK_KEY",
          action: "OPEN_BYOK_MODAL",
          featureKey: "scan_resep",
          error:
            "Kunci API Gemini (BYOK) Anda tidak valid atau ditolak oleh Google. Perbarui kunci melalui Pengaturan API Key (BYOK).",
        },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      );
    }

    const message =
      error instanceof Error ? error.message : "Terjadi kesalahan internal.";
    console.error("[POST /api/ai/prescription-ocr] Error:", message);

    return NextResponse.json(
      {
        code: "INTERNAL_ERROR",
        error:
          "Gagal membaca daftar obat dari screenshot resep. Coba ambil gambar lebih jelas atau tambahkan obat secara manual.",
      },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
