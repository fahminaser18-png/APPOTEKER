import {
  canonicalizeIngredientName,
  dedupeCaseInsensitive,
  generateDeterministicSourceKey,
  normalizeWhitespace,
  slugify,
} from "./seed-utils";

export interface ParsedProductIngredient {
  innName: string;
  usanName: string | null;
  slug: string;
  strengthValue: number | null;
  strengthUnit: string | null;
  synonyms: string[];
}

export interface ParsedSingleIngredientMonograph {
  indications: string | null;
  adultDosing: string | null;
  pediatricDosing: string | null;
  renalHepaticAdjustment: string | null;
  adverseEffects: { summary: string } | null;
}

export interface ParsedIndeksProduct {
  brandName: string;
  productSlug: string;
  sourceKey: string;
  sourceType: "indeks_obat_2021";
  manufacturer: string | null;
  drugClassLabel: string | null;
  dosageForm: string | null;
  packaging: string | null;
  nieBpom: string | null;
  isGenericBranded: boolean;
  komposisiRaw: string;
  ingredients: ParsedProductIngredient[];
  /** Only populated for single-ingredient monographs to avoid copying combination dosing onto a single active ingredient. */
  monograph: ParsedSingleIngredientMonograph | null;
}

const DOSAGE_FORM_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\btablet\s+effervescent\b|\beffervescent\b/i, label: "Tablet Effervescent" },
  { pattern: /\bkaplet\s+salut\s+selaput\b/i, label: "Kaplet Salut Selaput" },
  { pattern: /\btablet\s+salut\s+selaput\b/i, label: "Tablet Salut Selaput" },
  { pattern: /\btablet\s+salut\s+enterik\b/i, label: "Tablet Salut Enterik" },
  { pattern: /\btablet\s+kunyah\b/i, label: "Tablet Kunyah" },
  { pattern: /\bsuspensi\s+injeksi\b/i, label: "Suspensi Injeksi" },
  { pattern: /\bserbuk\s+(?:liofilisat|injeksi)\b/i, label: "Serbuk Injeksi" },
  { pattern: /\blarutan\s+injeksi\b|\binjeksi\b|\bampul\b|\bvial\b/i, label: "Injeksi" },
  { pattern: /\bsirup\s+kering\b/i, label: "Sirup Kering" },
  { pattern: /\bsirup\b/i, label: "Sirup" },
  { pattern: /\bsuspensi\b/i, label: "Suspensi" },
  { pattern: /\btetes\s+mata\b/i, label: "Tetes Mata" },
  { pattern: /\btetes\s+telinga\b/i, label: "Tetes Telinga" },
  { pattern: /\bdrop(?:s)?\b/i, label: "Drops" },
  { pattern: /\bkapsul\b|\bcapsule\b/i, label: "Kapsul" },
  { pattern: /\bkaplet\b|\bcaplet\b/i, label: "Kaplet" },
  { pattern: /\btablet\b/i, label: "Tablet" },
  { pattern: /\bkrim\b|\bcream\b/i, label: "Krim" },
  { pattern: /\bsalep\b|\bointment\b/i, label: "Salep" },
  { pattern: /\bgel\b/i, label: "Gel" },
  { pattern: /\bsupositoria\b|\bsuppositoria\b/i, label: "Supositoria" },
  { pattern: /\binhaler\b|\baerosol\b/i, label: "Inhaler" },
  { pattern: /\bserbuk\b|\bsachet\b/i, label: "Serbuk" },
];

function parseDecimalNumber(raw: string): number | null {
  const normalized = raw.trim().replace(",", ".");
  const value = Number(normalized);
  return Number.isFinite(value) ? value : null;
}

function stripMarkdownFormatting(text: string): string {
  return normalizeWhitespace(
    text
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/\*([^*]+)\*/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/\\text\{([^}]+)\}/g, "$1")
      .replace(/\$([^$]+)\$/g, "$1")
      .replace(/\\le\b/g, "<=")
      .replace(/\\ge\b/g, ">=")
      .replace(/\^\{\\circ\}/g, "°")
      .replace(/--/g, "–")
      .replace(/\\/g, ""),
  );
}

function parseFieldBlocks(sectionBody: string): Map<string, string[]> {
  const fields = new Map<string, string[]>();
  const lines = sectionBody.split(/\r?\n/);
  let currentKey: string | null = null;

  for (const line of lines) {
    if (/^---\s*$/.test(line.trim())) continue;

    const topMatch = line.match(/^-\s+\*\*([^*:]+?):\*\*\s*(.*)$/);
    if (topMatch) {
      const rawLabel = normalizeWhitespace(topMatch[1]).toLowerCase();
      currentKey = normalizeFieldKey(rawLabel);
      const initialVal = topMatch[2].trim();
      const bucket = fields.get(currentKey) ?? [];
      if (initialVal) {
        bucket.push(initialVal);
      }
      fields.set(currentKey, bucket);
      continue;
    }

    if (currentKey && /^\s+-\s+/.test(line)) {
      const subItem = line.replace(/^\s+-\s+/, "").trim();
      if (subItem) {
        const bucket = fields.get(currentKey) ?? [];
        bucket.push(subItem);
        fields.set(currentKey, bucket);
      }
    }
  }

  return fields;
}

function normalizeFieldKey(label: string): string {
  if (label.startsWith("produsen")) return "produsen";
  if (label.startsWith("golongan")) return "golongan";
  if (label.startsWith("komposisi")) return "komposisi";
  if (label.startsWith("indikasi")) return "indikasi";
  if (label.startsWith("kontraindikasi")) return "kontraindikasi";
  if (label.startsWith("perhatian") || label.startsWith("peringatan")) return "peringatan";
  if (label.startsWith("efek samping")) return "efek_samping";
  if (label.startsWith("interaksi")) return "interaksi";
  if (label.startsWith("dosis")) return "dosis";
  if (label.startsWith("kemasan") || label.startsWith("sediaan")) return "kemasan";
  if (label.startsWith("penyimpanan")) return "penyimpanan";
  if (label.startsWith("nie") || label.startsWith("nomor izin edar")) return "nie";
  return label;
}

export function extractDosageForm(
  brandName: string,
  komposisiRaw: string,
  packagingRaw: string | null,
): string | null {
  const combinedText = [packagingRaw ?? "", komposisiRaw, brandName].join(" ");
  const hasOralSolid = /\b(tablet|kaplet|caplet|kapsul)\b/i.test(combinedText);
  const hasInjection = /\b(injeksi|ampul|vial|infus)\b/i.test(combinedText);

  if (hasOralSolid && hasInjection) {
    return "Tablet / Injeksi";
  }

  // Check most specific dosage form patterns across all sources first, before generic fallbacks.
  const sources = [packagingRaw ?? "", komposisiRaw, brandName];
  for (const { pattern, label } of DOSAGE_FORM_PATTERNS) {
    if (sources.some((source) => pattern.test(source))) {
      return label;
    }
  }

  return null;
}

function extractPerVolumeDenominator(komposisi: string): string | null {
  const leading = komposisi.match(
    /^(?:tiap|setiap|per)\s+(\d+(?:[.,]\d+)?\s*(?:mL|ml|L|g))\b/i,
  );
  if (leading) {
    return normalizeWhitespace(leading[1].replace(",", ".").replace(/ml/i, "mL"));
  }
  const trailing = komposisi.match(/\bper\s+(\d+(?:[.,]\d+)?\s*(?:mL|ml|L|g))\b/i);
  if (trailing) {
    return normalizeWhitespace(trailing[1].replace(",", ".").replace(/ml/i, "mL"));
  }
  return null;
}

function formatUnitWithDenominator(unit: string, denominator: string | null): string {
  const cleanUnit = normalizeWhitespace(unit.replace(/ml/i, "mL"));
  if (!denominator || cleanUnit.includes("/")) {
    return cleanUnit;
  }
  return `${cleanUnit}/${denominator}`;
}

function parseSingleIngredientSegment(
  segment: string,
  denominator: string | null,
): ParsedProductIngredient | null {
  const cleaned = normalizeWhitespace(
    segment
      .replace(/[*_`]/g, "")
      .replace(/\s*\(mengandung[^)]*\)/gi, "")
      .replace(/\s+per\s+(?:tablet(?:\s+\w+)?|kaplet(?:\s+\w+)?|kapsul|sachet|botol|ampul(?:\s+\d+(?:[.,]\d+)?\s*mL)?|vial|supositoria|dosis|5\s*mL|0[.,]5\s*mL).*$/i, "")
      .replace(/\s*\([^)]*(?:ampul|vial|setelah\s+rekonstitusi)[^)]*\)\s*$/i, ""),
  );

  if (!cleaned) return null;

  // Pattern 1: Salt equivalence, e.g. "Ranitidine HCl setara Ranitidine 300 mg" or "Ranitidine HCl setara dengan Ranitidine 25 mg/mL"
  const eqMatch = cleaned.match(
    /^(.+?)\s+setara(?:\s+dengan)?\s+(.+?)\s+(\d+(?:[.,]\d+)?)\s*(mg\/mL|mcg\/mL|g\/mL|IU\/mL|mg|mcg|g|IU|mL|Lf|%)(?:\b|$)/i,
  );
  if (eqMatch) {
    const saltName = normalizeWhitespace(eqMatch[1]);
    const baseRaw = normalizeWhitespace(eqMatch[2]);
    const strengthValue = parseDecimalNumber(eqMatch[3]);
    const strengthUnit = formatUnitWithDenominator(eqMatch[4], denominator);
    const canonical = canonicalizeIngredientName(baseRaw, {
      stripTrailingSalt: true,
      extraSynonyms: [saltName],
    });
    return {
      innName: canonical.innName,
      usanName: canonical.usanName,
      slug: canonical.slug,
      strengthValue,
      strengthUnit,
      synonyms: canonical.synonyms,
    };
  }

  // Pattern 2: Standard "<Ingredient Name> <number> <unit>"
  const stdMatch = cleaned.match(
    /^([A-Za-z][A-Za-z0-9\s\-(),'.]+?)\s+(\d+(?:[.,]\d+)?)\s*(mg\/(?:5\s*)?mL|mcg\/(?:0[.,]5\s*)?mL|g\/mL|IU\/mL|mg\/tablet|mg\/kaplet|mg\/kapsul|mg|mcg|ug|g|IU|mL|Lf|%)(?:\b|$)/i,
  );
  if (stdMatch) {
    const rawName = normalizeWhitespace(stdMatch[1]);
    const strengthValue = parseDecimalNumber(stdMatch[2]);
    const strengthUnit = formatUnitWithDenominator(stdMatch[3], denominator);
    const canonical = canonicalizeIngredientName(rawName, { stripTrailingSalt: true });
    return {
      innName: canonical.innName,
      usanName: canonical.usanName,
      slug: canonical.slug,
      strengthValue,
      strengthUnit,
      synonyms: canonical.synonyms,
    };
  }

  // Pattern 3: Ingredient name without numeric strength
  const nameOnly = cleaned.replace(/^[^A-Za-z]+/, "").trim();
  if (!nameOnly) return null;
  const canonical = canonicalizeIngredientName(nameOnly, { stripTrailingSalt: true });
  return {
    innName: canonical.innName,
    usanName: canonical.usanName,
    slug: canonical.slug,
    strengthValue: null,
    strengthUnit: null,
    synonyms: canonical.synonyms,
  };
}

export function parseKomposisi(komposisiRaw: string): ParsedProductIngredient[] {
  const plain = normalizeWhitespace(komposisiRaw.replace(/[*_`]/g, ""));
  if (!plain) return [];

  const denominator = extractPerVolumeDenominator(plain);

  // Special case 1: Haemophilus influenzae type b conjugate vaccine (carrier protein tetanus toxoid is NOT an active tetanus vaccine)
  if (/haemophilus\s+influenzae\s+tip[ee]\s*b/i.test(plain) && /konjugasi|conjugate/i.test(plain)) {
    const strengthMatch = plain.match(/(\d+(?:[.,]\d+)?)\s*(mcg|mg)\b/i);
    const canonical = canonicalizeIngredientName(
      "Haemophilus influenzae type b conjugate vaccine",
    );
    return [
      {
        innName: canonical.innName,
        usanName: canonical.usanName,
        slug: canonical.slug,
        strengthValue: strengthMatch ? parseDecimalNumber(strengthMatch[1]) : null,
        strengthUnit: strengthMatch
          ? formatUnitWithDenominator(strengthMatch[2], denominator ?? "0.5 mL")
          : null,
        synonyms: canonical.synonyms,
      },
    ];
  }

  // Special case 2: Combination Tdap / DTPa vaccines listing Tetanus toxoid, Diphtheria toxoid, and Pertussis components
  if (/vaksin\s+kombinasi\s+tdap/i.test(plain) || (/tetanus\s+toxoid/i.test(plain) && /diphtheria\s+toxoid/i.test(plain))) {
    const results: ParsedProductIngredient[] = [];
    const volDenom = denominator ?? "0.5 mL";

    const tetanusMatch = plain.match(/tetanus\s+toxoid[^0-9]*?(\d+(?:[.,]\d+)?)\s*(Lf|IU|mcg)/i);
    if (tetanusMatch) {
      const c = canonicalizeIngredientName("Tetanus toxoid");
      results.push({
        innName: c.innName,
        usanName: c.usanName,
        slug: c.slug,
        strengthValue: parseDecimalNumber(tetanusMatch[1]),
        strengthUnit: formatUnitWithDenominator(tetanusMatch[2], volDenom),
        synonyms: c.synonyms,
      });
    }

    const diphtheriaMatch = plain.match(/diphtheria\s+toxoid[^0-9]*?(\d+(?:[.,]\d+)?)\s*(Lf|IU|mcg)/i);
    if (diphtheriaMatch) {
      const c = canonicalizeIngredientName("Diphtheria toxoid");
      results.push({
        innName: c.innName,
        usanName: c.usanName,
        slug: c.slug,
        strengthValue: parseDecimalNumber(diphtheriaMatch[1]),
        strengthUnit: formatUnitWithDenominator(diphtheriaMatch[2], volDenom),
        synonyms: c.synonyms,
      });
    }

    const pertussisMatch = plain.match(/pertus(?:is|sis)[^:]*:\s*([^)]+)/i);
    if (pertussisMatch || /pertus(?:is|sis)/i.test(plain)) {
      const c = canonicalizeIngredientName("Pertussis vaccine (acellular)");
      const detail = pertussisMatch
        ? `${normalizeWhitespace(pertussisMatch[1].replace(/(\d),(\d)/g, "$1.$2"))} per ${volDenom}`
        : `per ${volDenom}`;
      results.push({
        innName: c.innName,
        usanName: c.usanName,
        slug: c.slug,
        strengthValue: null,
        strengthUnit: detail,
        synonyms: c.synonyms,
      });
    }

    if (results.length > 0) {
      return results;
    }
  }

  // Remove leading vehicle clauses like "Tiap 5 mL sirup mengandung ..."
  const body = normalizeWhitespace(
    plain
      .replace(/^(?:tiap|setiap|per)\s+\d+(?:[.,]\d+)?\s*(?:mL|ml|L|g)?(?:\s+[a-z]+)?\s+mengandung\s*:?\s*/i, "")
      .replace(/^(?:tiap|setiap)\s+(?:tablet|kaplet|kapsul|sachet|ampul|vial)(?:\s+[a-z]+)?\s+mengandung\s*:?\s*/i, "")
      .replace(/\s*\(mengandung[^)]*\)\s*$/i, ""),
  );

  // Split by ";" or " + " for combination drugs
  const rawSegments = body
    .split(/\s*;\s*|\s+\+\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  // Detect multi-strength single-ingredient format (e.g. "Carbazochrome sodium sulfonate (hydrate) 5 mg/mL (injeksi); 10 mg/tablet (Adona AC-17); 30 mg/tablet (Adona Forte)")
  if (
    rawSegments.length > 1 &&
    rawSegments.slice(1).every((seg) => /^\d+(?:[.,]\d+)?\s*(?:mg|mcg|g|IU|mL|%)/i.test(seg))
  ) {
    const firstParsed = parseSingleIngredientSegment(rawSegments[0], null);
    if (firstParsed) {
      const firstStrengthMatch = rawSegments[0].match(
        /(\d+(?:[.,]\d+)?\s*(?:mg|mcg|g|IU|mL|%)(?:\/[A-Za-z0-9.\s]+)?(?:\s*\([^)]*\))?)$/i,
      );
      const strengthSummaries = [
        firstStrengthMatch ? normalizeWhitespace(firstStrengthMatch[1]) : "",
        ...rawSegments.slice(1).map((seg) => normalizeWhitespace(seg)),
      ].filter(Boolean);

      return [
        {
          ...firstParsed,
          strengthValue: null,
          strengthUnit: strengthSummaries.join("; "),
        },
      ];
    }
  }

  const dedupedBySlug = new Map<string, ParsedProductIngredient>();
  for (const segment of rawSegments) {
    const parsed = parseSingleIngredientSegment(segment, denominator);
    if (!parsed || !parsed.slug) continue;

    const existing = dedupedBySlug.get(parsed.slug);
    if (!existing) {
      dedupedBySlug.set(parsed.slug, parsed);
    } else {
      existing.synonyms = dedupeCaseInsensitive(
        [...existing.synonyms, ...parsed.synonyms],
        existing.innName,
      );
    }
  }

  return Array.from(dedupedBySlug.values());
}

export function detectIsGenericBranded(
  brandName: string,
  ingredients: ParsedProductIngredient[],
): boolean {
  const normBrand = normalizeWhitespace(brandName).toLowerCase();
  for (const ingredient of ingredients) {
    const candidates = [
      ingredient.innName,
      ingredient.usanName ?? "",
      ...ingredient.synonyms,
    ]
      .map((c) => normalizeWhitespace(c).toLowerCase())
      .filter((c) => c.length >= 4);

    for (const candidate of candidates) {
      if (normBrand === candidate || normBrand.startsWith(`${candidate} `)) {
        return true;
      }
    }
  }
  return false;
}

function buildSingleIngredientMonograph(
  fields: Map<string, string[]>,
): ParsedSingleIngredientMonograph {
  const indicationsLines = fields.get("indikasi") ?? [];
  const indications =
    indicationsLines.length > 0
      ? stripMarkdownFormatting(indicationsLines.join(" "))
      : null;

  const adverseLines = fields.get("efek_samping") ?? [];
  const adverseSummary =
    adverseLines.length > 0 ? stripMarkdownFormatting(adverseLines.join(" ")) : null;

  const doseLines = fields.get("dosis") ?? [];
  const adultParts: string[] = [];
  const pediatricParts: string[] = [];
  const renalHepaticParts: string[] = [];

  for (const rawLine of doseLines) {
    const cleanLine = stripMarkdownFormatting(rawLine);
    if (!cleanLine) continue;
    if (/gangguan\s+ginjal|gangguan\s+hati|crcl|egfr|renal|hepatik/i.test(cleanLine)) {
      renalHepaticParts.push(cleanLine);
    } else if (/^anak\b|^bayi\b|usia\s+di\s+bawah\s+\d+|pediatrik/i.test(cleanLine)) {
      pediatricParts.push(cleanLine);
    } else {
      adultParts.push(cleanLine);
    }
  }

  // Also check warnings for renal/hepatic notes if dosing did not specify one
  if (renalHepaticParts.length === 0) {
    const warningLines = fields.get("peringatan") ?? [];
    for (const rawWarn of warningLines) {
      const cleanWarn = stripMarkdownFormatting(rawWarn);
      if (/gangguan\s+fungsi\s+ginjal|penyesuaian\s+dosis.*ginjal|crcl/i.test(cleanWarn)) {
        renalHepaticParts.push(cleanWarn);
      }
    }
  }

  return {
    indications,
    adultDosing: adultParts.length > 0 ? adultParts.join("\n") : null,
    pediatricDosing: pediatricParts.length > 0 ? pediatricParts.join("\n") : null,
    renalHepaticAdjustment:
      renalHepaticParts.length > 0 ? renalHepaticParts.join("\n") : null,
    adverseEffects: adverseSummary ? { summary: adverseSummary } : null,
  };
}

export function parseIndeksObatMarkdown(markdown: string): ParsedIndeksProduct[] {
  const cleanMd = markdown.replace(/^\uFEFF/, "");

  // Limit parsing to the "## Monografi Obat" section if present
  const monografiStart = cleanMd.search(/^##\s+Monografi\s+Obat\b/im);
  const content = monografiStart >= 0 ? cleanMd.slice(monografiStart) : cleanMd;

  const headingRegex = /^####\s+(.+)$/gm;
  const matches: Array<{ brandName: string; startIndex: number; bodyStart: number }> = [];

  let match: RegExpExecArray | null;
  while ((match = headingRegex.exec(content)) !== null) {
    matches.push({
      brandName: normalizeWhitespace(match[1]),
      startIndex: match.index,
      bodyStart: match.index + match[0].length,
    });
  }

  const products: ParsedIndeksProduct[] = [];
  const usedSlugs = new Map<string, number>();

  for (let i = 0; i < matches.length; i++) {
    const current = matches[i];
    const nextStart = i + 1 < matches.length ? matches[i + 1].startIndex : content.length;
    const sectionBody = content.slice(current.bodyStart, nextStart);
    const fields = parseFieldBlocks(sectionBody);

    const komposisiRaw = (fields.get("komposisi") ?? []).join(" ").trim();
    if (!komposisiRaw) {
      continue;
    }

    const manufacturerRaw = (fields.get("produsen") ?? []).join(" ").trim();
    const manufacturer = manufacturerRaw ? stripMarkdownFormatting(manufacturerRaw) : null;

    const golonganRaw = (fields.get("golongan") ?? []).join(" ").trim();
    const drugClassLabel = golonganRaw ? stripMarkdownFormatting(golonganRaw) : null;

    const packagingRaw = (fields.get("kemasan") ?? []).join(" ").trim();
    const packaging = packagingRaw ? stripMarkdownFormatting(packagingRaw) : null;

    const nieRaw = (fields.get("nie") ?? []).join(" ").trim();
    const nieBpom = nieRaw ? stripMarkdownFormatting(nieRaw) : null;

    const dosageForm = extractDosageForm(current.brandName, komposisiRaw, packaging);
    const ingredients = parseKomposisi(komposisiRaw);
    if (ingredients.length === 0) {
      continue;
    }

    const sourceKey = generateDeterministicSourceKey(
      current.brandName,
      manufacturer,
      dosageForm,
    );

    const baseSlug = slugify(current.brandName) || "produk-obat";
    const slugCount = usedSlugs.get(baseSlug) ?? 0;
    usedSlugs.set(baseSlug, slugCount + 1);
    const productSlug =
      slugCount === 0 ? baseSlug : `${baseSlug}-${sourceKey.slice(-6)}`;

    const isGenericBranded = detectIsGenericBranded(current.brandName, ingredients);
    const monograph =
      ingredients.length === 1 ? buildSingleIngredientMonograph(fields) : null;

    products.push({
      brandName: current.brandName,
      productSlug,
      sourceKey,
      sourceType: "indeks_obat_2021",
      manufacturer,
      drugClassLabel,
      dosageForm,
      packaging,
      nieBpom,
      isGenericBranded,
      komposisiRaw: stripMarkdownFormatting(komposisiRaw),
      ingredients,
      monograph,
    });
  }

  return products;
}
