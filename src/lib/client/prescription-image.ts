export const CLIENT_ALLOWED_IMAGE_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
] as const;

export const CLIENT_MAX_RAW_IMAGE_BYTES = 12 * 1024 * 1024;
const CLIENT_COMPRESS_THRESHOLD_BYTES = 1.5 * 1024 * 1024;
const CLIENT_MAX_DIMENSION_PX = 1800;

function isImageMime(mime: string | undefined): boolean {
  return (mime ?? "").trim().toLowerCase().startsWith("image/");
}

function findFirstImageInFileList(
  files: FileList | null | undefined,
): File | null {
  if (!files) return null;

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    if (file && isImageMime(file.type)) {
      return file;
    }
  }

  return null;
}

/**
 * Mengambil file gambar pertama dari event paste clipboard (Ctrl+V) dan mengabaikan teks biasa.
 */
export function extractImageFileFromClipboardData(
  clipboardData: Pick<DataTransfer, "items" | "files"> | null | undefined,
): File | null {
  if (!clipboardData) return null;

  if (clipboardData.items) {
    for (let i = 0; i < clipboardData.items.length; i++) {
      const item = clipboardData.items[i];
      if (item && item.kind === "file" && isImageMime(item.type)) {
        const file = item.getAsFile();
        if (file) return file;
      }
    }
  }

  return findFirstImageInFileList(clipboardData.files);
}

/**
 * Mengambil file gambar pertama dari event drag-and-drop dan mengabaikan file non-gambar.
 */
export function extractImageFileFromDataTransfer(
  dataTransfer: Pick<DataTransfer, "files" | "items"> | null | undefined,
): File | null {
  if (!dataTransfer) return null;

  const fromFiles = findFirstImageInFileList(dataTransfer.files);
  if (fromFiles) {
    return fromFiles;
  }

  return extractImageFileFromClipboardData(dataTransfer);
}

/**
 * Memvalidasi tipe MIME gambar dan batas ukuran mentah di browser sebelum pratinjau/kompresi.
 */
export function validateClientPrescriptionFile(
  file: File,
): { ok: true } | { ok: false; error: string } {
  const rawMime = (file.type.split(";")[0] ?? "").trim().toLowerCase();
  const normalizedMime = rawMime === "image/jpg" ? "image/jpeg" : rawMime;

  if (
    !CLIENT_ALLOWED_IMAGE_TYPES.includes(
      normalizedMime as (typeof CLIENT_ALLOWED_IMAGE_TYPES)[number],
    )
  ) {
    return {
      ok: false,
      error: "Format gambar harus berupa PNG, JPG, atau WebP.",
    };
  }

  if (file.size === 0) {
    return {
      ok: false,
      error: "File gambar kosong. Coba tempel atau pilih screenshot lain.",
    };
  }

  if (file.size > CLIENT_MAX_RAW_IMAGE_BYTES) {
    return {
      ok: false,
      error: "Ukuran gambar terlalu besar (maksimal 12 MB).",
    };
  }

  return { ok: true };
}

/**
 * Memperkecil foto/screenshot beresolusi sangat besar di sisi browser via Canvas
 * agar tetap di bawah batas payload server dan cepat dibaca OCR.
 * Screenshot e-resep berukuran ringkas (<= 1,5 MB) maupun pemanggilan SSR dikembalikan apa adanya.
 */
export async function preparePrescriptionImageForUpload(
  file: File,
): Promise<File> {
  if (
    typeof window === "undefined" ||
    typeof document === "undefined" ||
    file.size <= CLIENT_COMPRESS_THRESHOLD_BYTES
  ) {
    return file;
  }

  try {
    const objectUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error("Gagal memuat gambar"));
        el.src = objectUrl;
      });

      if (img.naturalWidth <= 0 || img.naturalHeight <= 0) {
        return file;
      }

      const maxSide = Math.max(img.naturalWidth, img.naturalHeight);
      const scale =
        maxSide > CLIENT_MAX_DIMENSION_PX ? CLIENT_MAX_DIMENSION_PX / maxSide : 1;
      const targetWidth = Math.max(1, Math.round(img.naturalWidth * scale));
      const targetHeight = Math.max(1, Math.round(img.naturalHeight * scale));

      const canvas = document.createElement("canvas");
      canvas.width = targetWidth;
      canvas.height = targetHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) return file;

      // Isi latar putih sebelum mengonversi ke JPEG agar PNG transparan tidak menghitam
      if (typeof ctx.fillRect === "function") {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, targetWidth, targetHeight);
      }
      ctx.drawImage(img, 0, 0, targetWidth, targetHeight);

      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((out) => resolve(out), "image/jpeg", 0.85),
      );
      if (!blob || blob.size >= file.size) {
        return file;
      }

      const baseName = file.name.replace(/\.[^.]+$/, "") || "resep";
      return new File([blob], `${baseName}.jpg`, { type: "image/jpeg" });
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  } catch {
    // Jika browser gagal mendekode/mengompresi lewat canvas, kirim file asli ke validasi server.
    return file;
  }
}
