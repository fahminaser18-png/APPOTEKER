/**
 * Mengekstrak kandidat kata kunci zat aktif bersih dari teks kemasan yang dikirim pengguna
 * (mis. "Paracetamol 500 mg + Kafein 65 mg" -> ["Paracetamol", "Kafein"])
 * untuk membantu autocomplete cepat pada halaman moderasi Admin.
 */
export function extractIngredientSearchHints(rawText: string): string[] {
  if (!rawText || !rawText.trim()) return [];

  const parts = rawText.split(/\s*(?:\+|,|;|\/|\bdan\b|\band\b)\s*/i);
  const seen = new Set<string>();
  const hints: string[] = [];

  for (const part of parts) {
    // Buang angka kekuatan & satuan di belakang/tengah frasa
    const cleaned = part
      .replace(
        /\b\d+(?:[.,]\d+)?\s*(?:mg|mcg|µg|ug|gram|g|ml|mL|l|L|iu|IU|ui|UI|%|mEq|mmol)(?:\s*\/\s*\d*(?:[.,]\d+)?\s*(?:ml|mL|g|kg|dosis))?/gi,
        " ",
      )
      .replace(/[()[\]]/g, " ")
      .replace(/\s+/g, " ")
      .trim();

    if (cleaned.length < 2) continue;
    const key = cleaned.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      hints.push(cleaned);
    }
  }

  return hints.slice(0, 6);
}

/**
 * Mem-parse input angka kekuatan sediaan pada form moderasi Admin.
 * String kosong -> null (opsional); angka <= 0 atau tidak valid -> error.
 */
export function parseOptionalStrengthValue(
  raw: string,
): { ok: true; value: number | null } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, value: null };
  }
  const normalized = trimmed.replace(",", ".");
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return {
      ok: false,
      error: "Nilai kekuatan sediaan harus berupa angka lebih besar dari 0.",
    };
  }
  return { ok: true, value: parsed };
}

export function formatModerationTimestamp(isoString: string): string {
  const parsed = new Date(isoString);
  if (Number.isNaN(parsed.getTime())) return isoString;
  return new Intl.DateTimeFormat("id-ID", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(parsed);
}
