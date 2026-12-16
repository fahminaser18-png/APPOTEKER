import { beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_PRESCRIPTION_IMAGE_BYTES } from "@/lib/services/prescription-ocr";

const mockGetAuthenticatedUser = vi.fn();
const mockResolveAiAccess = vi.fn();
const mockCreateSupabaseAdminClient = vi.fn();
const mockExtractPrescriptionDrugsFromImage = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  getAuthenticatedUser: (...args: unknown[]) => mockGetAuthenticatedUser(...args),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: (...args: unknown[]) =>
    mockCreateSupabaseAdminClient(...args),
}));

vi.mock("@/lib/auth/ai-access", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth/ai-access")>(
    "@/lib/auth/ai-access",
  );
  return {
    ...actual,
    resolveAiAccess: (...args: unknown[]) => mockResolveAiAccess(...args),
  };
});

vi.mock("@/lib/services/prescription-ocr", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/services/prescription-ocr")
  >("@/lib/services/prescription-ocr");
  return {
    ...actual,
    extractPrescriptionDrugsFromImage: (...args: unknown[]) =>
      mockExtractPrescriptionDrugsFromImage(...args),
  };
});

import { maxDuration, POST } from "@/app/api/ai/prescription-ocr/route";

const VALID_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01,
]);

function makeMultipartRequest(file?: File): Request {
  const form = new FormData();
  if (file) {
    form.append("image", file);
  }
  return new Request("https://appoteker.id/api/ai/prescription-ocr", {
    method: "POST",
    body: form,
  });
}

function makeGrantedAccess() {
  return {
    ok: true as const,
    source: "byok" as const,
    apiKey: "AIzaSyScanKey_123",
    userId: "user-1",
    role: "user" as const,
    tier: "free" as const,
    featureKey: "scan_resep" as const,
    quota: {
      featureKey: "scan_resep" as const,
      used: 1,
      remaining: 2,
      limit: 3,
      resetAt: "00:00 WIB",
      resetDate: "2026-12-15",
    },
  };
}

describe("POST /api/ai/prescription-ocr", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCreateSupabaseAdminClient.mockReturnValue({});
  });

  it("mengekspor maxDuration = 60", () => {
    expect(maxDuration).toBe(60);
  });

  it("mengembalikan 401 AUTH_REQUIRED bila pengguna belum login", async () => {
    mockGetAuthenticatedUser.mockResolvedValue(null);
    const file = new File([VALID_PNG], "resep.png", { type: "image/png" });
    const res = await POST(makeMultipartRequest(file));

    expect(res.status).toBe(401);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.code).toBe("AUTH_REQUIRED");
    expect(mockResolveAiAccess).not.toHaveBeenCalled();
  });

  it("mengembalikan 400 INVALID_IMAGE bila field image tidak ada sebelum memanggil resolveAiAccess", async () => {
    mockGetAuthenticatedUser.mockResolvedValue({ id: "user-1" });

    const res = await POST(makeMultipartRequest());
    expect(res.status).toBe(400);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.code).toBe("INVALID_IMAGE");
    expect(mockResolveAiAccess).not.toHaveBeenCalled();
    expect(mockExtractPrescriptionDrugsFromImage).not.toHaveBeenCalled();
  });

  it("menolak file gambar tidak valid (400 INVALID_IMAGE) SEBELUM memanggil resolveAiAccess agar tidak memotong kuota", async () => {
    mockGetAuthenticatedUser.mockResolvedValue({ id: "user-1" });
    const fakeFile = new File(["bukan gambar"], "resep.png", {
      type: "image/png",
    });

    const res = await POST(makeMultipartRequest(fakeFile));
    expect(res.status).toBe(400);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.code).toBe("INVALID_IMAGE");
    expect(mockResolveAiAccess).not.toHaveBeenCalled();
    expect(mockExtractPrescriptionDrugsFromImage).not.toHaveBeenCalled();
  });

  it("menolak file > 5 MB (413 IMAGE_TOO_LARGE) SEBELUM memanggil arrayBuffer() maupun resolveAiAccess", async () => {
    mockGetAuthenticatedUser.mockResolvedValue({ id: "user-1" });
    const oversizedFile = new File([VALID_PNG], "resep-besar.png", {
      type: "image/png",
    });
    Object.defineProperty(oversizedFile, "size", {
      value: MAX_PRESCRIPTION_IMAGE_BYTES + 1,
    });
    const arrayBufferSpy = vi.spyOn(oversizedFile, "arrayBuffer");
    const fakeFormData = {
      get: (key: string) => (key === "image" ? oversizedFile : null),
    } as unknown as FormData;
    const req = {
      formData: async () => fakeFormData,
    } as unknown as Request;

    const res = await POST(req);
    expect(res.status).toBe(413);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.code).toBe("IMAGE_TOO_LARGE");
    expect(arrayBufferSpy).not.toHaveBeenCalled();
    expect(mockResolveAiAccess).not.toHaveBeenCalled();
    expect(mockExtractPrescriptionDrugsFromImage).not.toHaveBeenCalled();
  });

  it("menolak file > 5 MB melalui multipart Request penuh (413 IMAGE_TOO_LARGE) SEBELUM memanggil resolveAiAccess", async () => {
    mockGetAuthenticatedUser.mockResolvedValue({ id: "user-1" });
    const oversized = new Uint8Array(MAX_PRESCRIPTION_IMAGE_BYTES + 1);
    oversized.set(VALID_PNG, 0);
    const largeFile = new File([oversized], "resep-besar.png", {
      type: "image/png",
    });

    const res = await POST(makeMultipartRequest(largeFile));
    expect(res.status).toBe(413);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.code).toBe("IMAGE_TOO_LARGE");
    expect(mockResolveAiAccess).not.toHaveBeenCalled();
    expect(mockExtractPrescriptionDrugsFromImage).not.toHaveBeenCalled();
  });

  it("meneruskan error akses AI dari resolveAiAccess (mis. 403 BYOK_REQUIRED) tanpa memanggil OCR", async () => {
    mockGetAuthenticatedUser.mockResolvedValue({ id: "user-1" });
    mockResolveAiAccess.mockResolvedValue({
      ok: false,
      status: 403,
      code: "BYOK_REQUIRED",
      action: "OPEN_BYOK_MODAL",
      featureKey: "scan_resep",
      error: "BYOK dibutuhkan.",
      quota: null,
    });

    const file = new File([VALID_PNG], "resep.png", { type: "image/png" });
    const res = await POST(makeMultipartRequest(file));

    expect(res.status).toBe(403);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.code).toBe("BYOK_REQUIRED");
    expect(body.featureKey).toBe("scan_resep");
    expect(mockExtractPrescriptionDrugsFromImage).not.toHaveBeenCalled();
  });

  it("mengembalikan 500 INTERNAL_ERROR dengan Cache-Control: no-store bila resolveAiAccess melempar error tak terduga", async () => {
    mockGetAuthenticatedUser.mockResolvedValue({ id: "user-1" });
    mockResolveAiAccess.mockRejectedValue(
      new Error("Supabase RPC consume_daily_feature_quota timeout"),
    );

    const file = new File([VALID_PNG], "resep.png", { type: "image/png" });
    const res = await POST(makeMultipartRequest(file));

    expect(res.status).toBe(500);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.code).toBe("INTERNAL_ERROR");
    expect(mockExtractPrescriptionDrugsFromImage).not.toHaveBeenCalled();
  });

  it("mengembalikan 403 INVALID_BYOK_KEY bila provider Gemini menolak API key BYOK", async () => {
    mockGetAuthenticatedUser.mockResolvedValue({ id: "user-1" });
    mockResolveAiAccess.mockResolvedValue(makeGrantedAccess());
    mockExtractPrescriptionDrugsFromImage.mockRejectedValue(
      Object.assign(new Error("API key not valid"), { statusCode: 401 }),
    );

    const file = new File([VALID_PNG], "resep.png", { type: "image/png" });
    const res = await POST(makeMultipartRequest(file));

    expect(res.status).toBe(403);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.code).toBe("INVALID_BYOK_KEY");
    expect(body.action).toBe("OPEN_BYOK_MODAL");
    expect(body.featureKey).toBe("scan_resep");
  });

  it("mengembalikan 500 INTERNAL_ERROR dengan Cache-Control: no-store bila ekstraksi OCR gagal tak terduga", async () => {
    mockGetAuthenticatedUser.mockResolvedValue({ id: "user-1" });
    mockResolveAiAccess.mockResolvedValue(makeGrantedAccess());
    mockExtractPrescriptionDrugsFromImage.mockRejectedValue(
      new Error("Unexpected upstream failure"),
    );

    const file = new File([VALID_PNG], "resep.png", { type: "image/png" });
    const res = await POST(makeMultipartRequest(file));

    expect(res.status).toBe(500);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.code).toBe("INTERNAL_ERROR");
  });

  it("memakai featureKey 'scan_resep' dan mengembalikan kandidat obat untuk ConfirmationDrugList", async () => {
    mockGetAuthenticatedUser.mockResolvedValue({ id: "user-1" });
    mockResolveAiAccess.mockResolvedValue(makeGrantedAccess());
    mockExtractPrescriptionDrugsFromImage.mockResolvedValue({
      isPrescription: true,
      items: [
        {
          id: "ocr-0",
          rawName: "Captopril 25 mg",
          suggestedName: "Captopril",
          strength: "25 mg",
          dosageForm: "Tablet",
          confidence: "high",
          matchedKind: "generic",
          productId: null,
          ingredientId: "22222222-2222-4222-8222-222222222222",
          brandManufacturer: null,
          brandIngredients: [],
          usanName: "Captopril",
          drugClass: "ACE Inhibitor",
        },
      ],
    });

    const file = new File([VALID_PNG], "resep.png", { type: "image/png" });
    const res = await POST(makeMultipartRequest(file));

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(mockResolveAiAccess).toHaveBeenCalledWith(
      expect.objectContaining({ featureKey: "scan_resep" }),
    );
    expect(mockExtractPrescriptionDrugsFromImage).toHaveBeenCalledWith(
      expect.objectContaining({
        mediaType: "image/png",
        apiKey: "AIzaSyScanKey_123",
      }),
      expect.objectContaining({ supabaseAdmin: expect.any(Object) }),
    );
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.isPrescription).toBe(true);
    expect(json.aiAccessUsed).toBe(true);
    expect(Array.isArray(json.items)).toBe(true);
    expect(json.quota).toEqual(makeGrantedAccess().quota);
  });
});
