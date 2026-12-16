import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CLIENT_ALLOWED_IMAGE_TYPES,
  CLIENT_MAX_RAW_IMAGE_BYTES,
  extractImageFileFromClipboardData,
  extractImageFileFromDataTransfer,
  preparePrescriptionImageForUpload,
  validateClientPrescriptionFile,
} from "@/lib/client/prescription-image";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("prescription-image client helpers", () => {
  it("extractImageFileFromClipboardData menangkap gambar dari clipboard dan mengabaikan paste teks biasa", () => {
    const imgFile = new File([new Uint8Array([1, 2, 3])], "screenshot.png", {
      type: "image/png",
    });

    const clipboardWithImage = {
      items: [
        {
          kind: "string",
          type: "text/plain",
          getAsFile: () => null,
        },
        {
          kind: "file",
          type: "image/png",
          getAsFile: () => imgFile,
        },
      ] as unknown as DataTransferItemList,
      files: [imgFile] as unknown as FileList,
    };

    expect(extractImageFileFromClipboardData(clipboardWithImage)).toBe(imgFile);

    const clipboardTextOnly = {
      items: [
        {
          kind: "string",
          type: "text/plain",
          getAsFile: () => null,
        },
      ] as unknown as DataTransferItemList,
      files: [] as unknown as FileList,
    };

    expect(extractImageFileFromClipboardData(clipboardTextOnly)).toBeNull();
    expect(extractImageFileFromClipboardData(null)).toBeNull();
    expect(extractImageFileFromClipboardData(undefined)).toBeNull();
  });

  it("extractImageFileFromDataTransfer mengembalikan gambar pertama dan menolak non-gambar", () => {
    const pdfFile = new File(["%PDF"], "resep.pdf", {
      type: "application/pdf",
    });
    const jpgFile = new File([new Uint8Array([0xff, 0xd8])], "resep.jpg", {
      type: "image/jpeg",
    });

    expect(
      extractImageFileFromDataTransfer({
        files: [pdfFile, jpgFile] as unknown as FileList,
        items: [] as unknown as DataTransferItemList,
      }),
    ).toBe(jpgFile);

    expect(
      extractImageFileFromDataTransfer({
        files: [pdfFile] as unknown as FileList,
        items: [] as unknown as DataTransferItemList,
      }),
    ).toBeNull();

    expect(extractImageFileFromDataTransfer(null)).toBeNull();
  });

  it("validateClientPrescriptionFile memvalidasi MIME (termasuk image/jpg), file kosong, dan batas ukuran 12 MB", () => {
    expect(CLIENT_ALLOWED_IMAGE_TYPES).toEqual([
      "image/png",
      "image/jpeg",
      "image/webp",
    ]);

    const validWebp = new File([new Uint8Array(100)], "ok.webp", {
      type: "image/webp",
    });
    expect(validateClientPrescriptionFile(validWebp)).toEqual({ ok: true });

    const validJpgAlias = new File([new Uint8Array(100)], "foto.jpg", {
      type: "image/jpg",
    });
    expect(validateClientPrescriptionFile(validJpgAlias)).toEqual({ ok: true });

    const unsupportedPdf = new File([new Uint8Array(100)], "doc.pdf", {
      type: "application/pdf",
    });
    const pdfResult = validateClientPrescriptionFile(unsupportedPdf);
    expect(pdfResult.ok).toBe(false);
    if (!pdfResult.ok) {
      expect(pdfResult.error).toContain("PNG, JPG, atau WebP");
    }

    const unsupportedText = new File(["amoxicillin"], "resep.txt", {
      type: "text/plain",
    });
    expect(validateClientPrescriptionFile(unsupportedText).ok).toBe(false);

    const emptyFile = new File([], "empty.png", {
      type: "image/png",
    });
    const emptyResult = validateClientPrescriptionFile(emptyFile);
    expect(emptyResult.ok).toBe(false);
    if (!emptyResult.ok) {
      expect(emptyResult.error).toContain("kosong");
    }

    const huge = new File(
      [new Uint8Array(CLIENT_MAX_RAW_IMAGE_BYTES + 1)],
      "huge.png",
      { type: "image/png" },
    );
    const hugeResult = validateClientPrescriptionFile(huge);
    expect(hugeResult.ok).toBe(false);
    if (!hugeResult.ok) {
      expect(hugeResult.error).toContain("12 MB");
    }
  });

  it("preparePrescriptionImageForUpload aman saat SSR dan tidak mengubah file ringkas", async () => {
    const largeButSsr = new File(
      [new Uint8Array(2 * 1024 * 1024)],
      "resep-besar.png",
      { type: "image/png" },
    );
    expect(typeof window).toBe("undefined");
    await expect(preparePrescriptionImageForUpload(largeButSsr)).resolves.toBe(
      largeButSsr,
    );

    const smallFile = new File([new Uint8Array(500_000)], "ringkas.png", {
      type: "image/png",
    });
    await expect(preparePrescriptionImageForUpload(smallFile)).resolves.toBe(
      smallFile,
    );
  });

  it("preparePrescriptionImageForUpload mengompresi gambar > 1.5 MB melalui canvas di browser dan melepas objectUrl", async () => {
    const largeFile = new File(
      [new Uint8Array(2 * 1024 * 1024)],
      "foto-resep.png",
      { type: "image/png" },
    );

    const drawImage = vi.fn();
    const fakeCanvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => ({ drawImage })),
      toBlob: vi.fn((cb: (b: Blob | null) => void) => {
        cb(new Blob([new Uint8Array(300_000)], { type: "image/jpeg" }));
      }),
    };

    const revokeObjectURL = vi.fn();
    const createObjectURL = vi.fn(() => "blob:prescription-preview");

    class MockImage {
      naturalWidth = 3600;
      naturalHeight = 2400;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        this.onload?.();
      }
    }

    vi.stubGlobal("window", {});
    vi.stubGlobal("document", {
      createElement: vi.fn(() => fakeCanvas),
    });
    vi.stubGlobal("Image", MockImage);
    vi.stubGlobal("URL", {
      createObjectURL,
      revokeObjectURL,
    });

    const compressed = await preparePrescriptionImageForUpload(largeFile);

    expect(createObjectURL).toHaveBeenCalledWith(largeFile);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:prescription-preview");
    expect(fakeCanvas.width).toBe(1800);
    expect(fakeCanvas.height).toBe(1200);
    expect(drawImage).toHaveBeenCalledTimes(1);
    expect(compressed.type).toBe("image/jpeg");
    expect(compressed.name).toBe("foto-resep.jpg");
    expect(compressed.size).toBe(300_000);
  });

  it("preparePrescriptionImageForUpload mengisi latar putih (#ffffff) sebelum drawImage bila fillRect tersedia agar PNG transparan tidak menghitam saat menjadi JPEG", async () => {
    const largeTransparentPng = new File(
      [new Uint8Array(2 * 1024 * 1024)],
      "resep-transparan.png",
      { type: "image/png" },
    );

    const callOrder: string[] = [];
    const ctx = {
      fillStyle: "",
      fillRect: vi.fn(() => {
        callOrder.push(`fillRect:${ctx.fillStyle}`);
      }),
      drawImage: vi.fn(() => {
        callOrder.push("drawImage");
      }),
    };
    const fakeCanvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => ctx),
      toBlob: vi.fn((cb: (b: Blob | null) => void) => {
        cb(new Blob([new Uint8Array(250_000)], { type: "image/jpeg" }));
      }),
    };

    class MockImage {
      naturalWidth = 1000;
      naturalHeight = 800;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        this.onload?.();
      }
    }

    vi.stubGlobal("window", {});
    vi.stubGlobal("document", {
      createElement: vi.fn(() => fakeCanvas),
    });
    vi.stubGlobal("Image", MockImage);
    vi.stubGlobal("URL", {
      createObjectURL: vi.fn(() => "blob:transparent-png"),
      revokeObjectURL: vi.fn(),
    });

    await preparePrescriptionImageForUpload(largeTransparentPng);

    expect(ctx.fillStyle).toBe("#ffffff");
    expect(ctx.fillRect).toHaveBeenCalledWith(0, 0, 1000, 800);
    expect(callOrder).toEqual(["fillRect:#ffffff", "drawImage"]);
  });
});
