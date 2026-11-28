export type ClinicalUnitFamily =
  | "mass"
  | "volume"
  | "iu"
  | "hours"
  | "mass_per_kg"
  | "volume_per_kg"
  | "mass_per_volume";

export interface ExtractedClinicalNumber {
  raw: string;
  value: number;
  unit: string;
  unitFamily: ClinicalUnitFamily;
  canonicalValue: number;
  canonicalUnit: string;
  isCriticalContext: boolean;
}

export interface NumericGuardrailResult {
  isValid: boolean;
  needsReview: boolean;
  sourceNumbers: ExtractedClinicalNumber[];
  translatedNumbers: ExtractedClinicalNumber[];
  unexpectedInTranslation: ExtractedClinicalNumber[];
  missingCriticalNumbers: ExtractedClinicalNumber[];
}

const CRITICAL_CONTEXT_REGEX =
  /\b(?:max(?:imum)?|exceed|not\s+exceed|limit|maks(?:imal|imum)?|batas|tidak\s+melebihi|overdose|overdosis|fatal|toxic|hepatotox|single\s+dose|daily\s+dose|dosis\s+tunggal|dosis\s+harian|crcl|egfr|renal|ginjal|hepatic|hati)\b/i;

const NUMBER_TOKEN_PATTERN = String.raw`[1-9]\d{0,2}(?:[.,]\d{3})+|\d+(?:[.,]\d+)?`;
const RANGE_SEP_PATTERN = String.raw`(?:\s*(?:-|–|—)\s*|\s+(?:to|sampai|hingga)\s+)`;

const CONCENTRATION_REGEX = new RegExp(
  `(${NUMBER_TOKEN_PATTERN})\\s*(mg|mcg|µg|ug|grams?|g)(?:\\s*\\/\\s*|\\s+per\\s+)(${NUMBER_TOKEN_PATTERN})?\\s*(mL|ml|L|liters?|litres?)\\b`,
  "gi",
);

const WEIGHT_BASED_REGEX = new RegExp(
  `(${NUMBER_TOKEN_PATTERN})(?:${RANGE_SEP_PATTERN}(${NUMBER_TOKEN_PATTERN}))?\\s*(mg|mcg|µg|ug|grams?|g|mL|ml)\\s*\\/\\s*kg(?:bb)?(?:\\s*\\/\\s*(?:day|hari|dose|dosis))?\\b`,
  "gi",
);

const STANDALONE_UNIT_REGEX = new RegExp(
  `(${NUMBER_TOKEN_PATTERN})(?:${RANGE_SEP_PATTERN}(${NUMBER_TOKEN_PATTERN}))?\\s*(mg|mcg|µg|ug|grams?|g|mL|ml|liters?|litres?|L|IU|UI|units?|jam|hours?|hrs?|hr)\\b`,
  "gi",
);

function roundCanonical(value: number): number {
  return Number(value.toPrecision(10));
}

export function parseClinicalNumericToken(rawToken: string): number | null {
  const cleaned = rawToken.trim();
  if (!cleaned) return null;

  let normalized = cleaned;
  if (/^[1-9]\d{0,2}(?:,\d{3})+$/.test(cleaned)) {
    normalized = cleaned.replace(/,/g, "");
  } else if (/^[1-9]\d{0,2}(?:\.\d{3})+$/.test(cleaned)) {
    normalized = cleaned.replace(/\./g, "");
  } else {
    normalized = cleaned.replace(",", ".");
  }

  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeMassToMg(value: number, unitRaw: string): { value: number; unit: string } {
  const u = unitRaw.toLowerCase();
  if (u === "g" || u === "gram" || u === "grams") {
    return { value: roundCanonical(value * 1000), unit: "mg" };
  }
  if (u === "mcg" || u === "µg" || u === "ug") {
    return { value: roundCanonical(value / 1000), unit: "mg" };
  }
  return { value: roundCanonical(value), unit: "mg" };
}

function normalizeVolumeToMl(value: number, unitRaw: string): { value: number; unit: string } {
  const u = unitRaw.toLowerCase();
  if (u === "l" || u === "liter" || u === "liters" || u === "litre" || u === "litres") {
    return { value: roundCanonical(value * 1000), unit: "mL" };
  }
  return { value: roundCanonical(value), unit: "mL" };
}

function hasCriticalContext(text: string, start: number, end: number): boolean {
  const windowStart = Math.max(0, start - 75);
  const windowEnd = Math.min(text.length, end + 75);
  const snippet = text.slice(windowStart, windowEnd);
  return CRITICAL_CONTEXT_REGEX.test(snippet);
}

interface Span {
  start: number;
  end: number;
}

function overlapsAny(span: Span, occupied: Span[]): boolean {
  return occupied.some((other) => span.start < other.end && span.end > other.start);
}

export function extractClinicalNumbers(text: string): ExtractedClinicalNumber[] {
  if (!text) return [];

  const extracted: ExtractedClinicalNumber[] = [];
  const occupied: Span[] = [];

  // 1. Compound concentrations: e.g., 125 mg/5 mL, 10 mg/mL
  for (const match of text.matchAll(CONCENTRATION_REGEX)) {
    const full = match[0];
    const start = match.index ?? 0;
    const end = start + full.length;
    if (overlapsAny({ start, end }, occupied)) continue;

    const massVal = parseClinicalNumericToken(match[1]);
    const massUnit = match[2];
    const denomVal = match[3] ? parseClinicalNumericToken(match[3]) : 1;
    const volUnit = match[4];

    if (massVal === null || denomVal === null || denomVal === 0) continue;

    const mg = normalizeMassToMg(massVal, massUnit).value;
    const ml = normalizeVolumeToMl(denomVal, volUnit).value;
    const ratio = roundCanonical(mg / ml);

    occupied.push({ start, end });
    extracted.push({
      raw: full.trim(),
      value: massVal,
      unit: `${massUnit}/${match[3] ? `${match[3]} ` : ""}${volUnit}`,
      unitFamily: "mass_per_volume",
      canonicalValue: ratio,
      canonicalUnit: "mg/mL",
      isCriticalContext: hasCriticalContext(text, start, end),
    });
  }

  // 2. Weight-based dosing: e.g., 10-15 mg/kg, 10 mg/kgBB/hari, 0.5 mL/kg
  for (const match of text.matchAll(WEIGHT_BASED_REGEX)) {
    const full = match[0];
    const start = match.index ?? 0;
    const end = start + full.length;
    if (overlapsAny({ start, end }, occupied)) continue;

    const rawValues = [match[1], match[2]].filter((v): v is string => Boolean(v));
    const unitRaw = match[3];
    const isCritical = hasCriticalContext(text, start, end);
    const isVolume = unitRaw.toLowerCase() === "ml";

    occupied.push({ start, end });
    for (const rawVal of rawValues) {
      const parsed = parseClinicalNumericToken(rawVal);
      if (parsed === null) continue;

      if (isVolume) {
        extracted.push({
          raw: `${rawVal} ${unitRaw}/kg`,
          value: parsed,
          unit: `${unitRaw}/kg`,
          unitFamily: "volume_per_kg",
          canonicalValue: roundCanonical(parsed),
          canonicalUnit: "mL/kg",
          isCriticalContext: isCritical,
        });
      } else {
        const normalized = normalizeMassToMg(parsed, unitRaw);
        extracted.push({
          raw: `${rawVal} ${unitRaw}/kg`,
          value: parsed,
          unit: `${unitRaw}/kg`,
          unitFamily: "mass_per_kg",
          canonicalValue: normalized.value,
          canonicalUnit: "mg/kg",
          isCriticalContext: isCritical,
        });
      }
    }
  }

  // 3. Standalone clinical numbers: mg, mcg, g, mL, L, IU, jam/hours
  for (const match of text.matchAll(STANDALONE_UNIT_REGEX)) {
    const full = match[0];
    const start = match.index ?? 0;
    const end = start + full.length;
    if (overlapsAny({ start, end }, occupied)) continue;

    const rawValues = [match[1], match[2]].filter((v): v is string => Boolean(v));
    const unitRaw = match[3];
    const uLower = unitRaw.toLowerCase();
    const isCritical = hasCriticalContext(text, start, end);

    occupied.push({ start, end });
    for (const rawVal of rawValues) {
      const parsed = parseClinicalNumericToken(rawVal);
      if (parsed === null) continue;

      if (["mg", "mcg", "µg", "ug", "g", "gram", "grams"].includes(uLower)) {
        const norm = normalizeMassToMg(parsed, unitRaw);
        extracted.push({
          raw: `${rawVal} ${unitRaw}`,
          value: parsed,
          unit: unitRaw,
          unitFamily: "mass",
          canonicalValue: norm.value,
          canonicalUnit: "mg",
          isCriticalContext: isCritical,
        });
      } else if (["ml", "l", "liter", "liters", "litre", "litres"].includes(uLower)) {
        const norm = normalizeVolumeToMl(parsed, unitRaw);
        extracted.push({
          raw: `${rawVal} ${unitRaw}`,
          value: parsed,
          unit: unitRaw,
          unitFamily: "volume",
          canonicalValue: norm.value,
          canonicalUnit: "mL",
          isCriticalContext: isCritical,
        });
      } else if (["iu", "ui", "unit", "units"].includes(uLower)) {
        extracted.push({
          raw: `${rawVal} ${unitRaw}`,
          value: parsed,
          unit: unitRaw,
          unitFamily: "iu",
          canonicalValue: roundCanonical(parsed),
          canonicalUnit: "IU",
          isCriticalContext: isCritical,
        });
      } else if (["jam", "hour", "hours", "hr", "hrs"].includes(uLower)) {
        extracted.push({
          raw: `${rawVal} ${unitRaw}`,
          value: parsed,
          unit: unitRaw,
          unitFamily: "hours",
          canonicalValue: roundCanonical(parsed),
          canonicalUnit: "hours",
          isCriticalContext: isCritical,
        });
      }
    }
  }

  return extracted;
}

function collectStrings(value: unknown, bucket: string[]): void {
  if (typeof value === "string") {
    if (value.trim()) {
      bucket.push(value);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectStrings(item, bucket);
    }
    return;
  }
  if (value && typeof value === "object") {
    for (const entry of Object.values(value as Record<string, unknown>)) {
      collectStrings(entry, bucket);
    }
  }
}

function measurementKey(item: ExtractedClinicalNumber): string {
  return `${item.unitFamily}:${item.canonicalValue}`;
}

function dedupeMeasurements(items: ExtractedClinicalNumber[]): ExtractedClinicalNumber[] {
  const byKey = new Map<string, ExtractedClinicalNumber>();
  for (const item of items) {
    const key = measurementKey(item);
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, item);
    } else if (!existing.isCriticalContext && item.isCriticalContext) {
      byKey.set(key, item);
    }
  }
  return Array.from(byKey.values());
}

function matchesAny(
  target: ExtractedClinicalNumber,
  candidates: ExtractedClinicalNumber[],
): boolean {
  return candidates.some(
    (candidate) =>
      candidate.unitFamily === target.unitFamily &&
      Math.abs(candidate.canonicalValue - target.canonicalValue) <=
        Math.max(1e-6, Math.abs(candidate.canonicalValue) * 1e-6),
  );
}

/**
 * Numeric Guardrail (AGENTS.md §4.3):
 * Extracts clinical numbers + units (mg, mcg, g, mL, IU, jam/hours, /kg) from
 * official reference text and AI-translated structured JSON, flagging `needsReview = true`
 * whenever any translated number deviates from source or any critical source number is dropped.
 */
export function validateClinicalNumbers(
  sourceText: string,
  translatedJson: unknown,
): NumericGuardrailResult {
  const sourceNumbers = dedupeMeasurements(extractClinicalNumbers(sourceText));

  const translatedStrings: string[] = [];
  collectStrings(translatedJson, translatedStrings);
  const translatedNumbers = dedupeMeasurements(
    extractClinicalNumbers(translatedStrings.join("\n")),
  );

  // 1. Any clinical number in the translation that does not exist in source is a critical error
  const unexpectedInTranslation = translatedNumbers.filter(
    (translated) => !matchesAny(translated, sourceNumbers),
  );

  // 2. Determine which source numbers are critical to retain
  const isCompactSource = sourceNumbers.length <= 6;
  const criticalSourceNumbers = sourceNumbers.filter(
    (item) => isCompactSource || item.isCriticalContext,
  );

  const missingCriticalNumbers = criticalSourceNumbers.filter(
    (critical) => !matchesAny(critical, translatedNumbers),
  );

  // If a longer source had clinical numbers (even without explicit max keywords) and translation dropped ALL of them
  if (
    sourceNumbers.length > 0 &&
    translatedNumbers.length === 0 &&
    missingCriticalNumbers.length === 0
  ) {
    missingCriticalNumbers.push(sourceNumbers[0]);
  }

  const isValid =
    unexpectedInTranslation.length === 0 && missingCriticalNumbers.length === 0;

  return {
    isValid,
    needsReview: !isValid,
    sourceNumbers,
    translatedNumbers,
    unexpectedInTranslation,
    missingCriticalNumbers,
  };
}
