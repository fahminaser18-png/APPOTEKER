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

export interface SkippedIndeksEntry {
  lineNumber: number;
  brandName: string | null;
  reason: string;
  rawSnippet: string;
}

export type IndeksObatParseFormat =
  | "iso_index_table"
  | "curated_monograph"
  | "mixed"
  | "empty";

export interface IndeksObatParseReport {
  format: IndeksObatParseFormat;
  totalRowsRead: number;
  headerRowsSkipped: number;
  mergedDuplicateRows: number;
  products: ParsedIndeksProduct[];
  skippedEntries: SkippedIndeksEntry[];
}

const DOSAGE_FORM_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\btablet\s+effervescent\b|\beffervescent\b/i, label: "Tablet Effervescent" },
  { pattern: /\bkaplet\s+salut\s+selaput\b|\bfc\s+caplet\b/i, label: "Kaplet Salut Selaput" },
  { pattern: /\btablet\s+salut\s+selaput\b|\bfc\s+tablet\b/i, label: "Tablet Salut Selaput" },
  { pattern: /\btablet\s+salut\s+enterik\b/i, label: "Tablet Salut Enterik" },
  { pattern: /\btablet\s+kunyah\b|\bchewable\b/i, label: "Tablet Kunyah" },
  { pattern: /\bsuspensi\s+injeksi\b/i, label: "Suspensi Injeksi" },
  { pattern: /\bserbuk\s+(?:liofilisat|injeksi)\b/i, label: "Serbuk Injeksi" },
  { pattern: /\binfus(?:ion)?\b/i, label: "Infus" },
  {
    pattern: /\blarutan\s+injeksi\b|\binjeksi\b|\binjection\b|\binj\b|\bampul\b|\bampoule\b|\bvial\b|\bi\.v\.\b|\bi\.m\.\b/i,
    label: "Injeksi",
  },
  { pattern: /\bsirup\s+kering\b|\bdry\s+syrup\b/i, label: "Sirup Kering" },
  { pattern: /\bsirup\b|\bsyrup\b/i, label: "Sirup" },
  { pattern: /\bsuspensi\b|\bsuspension\b/i, label: "Suspensi" },
  { pattern: /\bsalep\s+mata\b/i, label: "Salep Mata" },
  { pattern: /\btetes\s+mata\b|\beye\s+drops?\b/i, label: "Tetes Mata" },
  { pattern: /\btetes\s+telinga\b|\bear\s+drops?\b/i, label: "Tetes Telinga" },
  { pattern: /\bdrop(?:s)?\b/i, label: "Drops" },
  { pattern: /\bkapsul\b|\bcapsule\b|\bcaps?\b/i, label: "Kapsul" },
  { pattern: /\bkaplet\b|\bcaplet\b/i, label: "Kaplet" },
  { pattern: /\btablet\b|\btab\b|\(tab\)/i, label: "Tablet" },
  { pattern: /\bkrim\b|\bcream\b|\(cr\)/i, label: "Krim" },
  { pattern: /\bsalep\b|\bointment\b/i, label: "Salep" },
  { pattern: /\bemulgel\b|\bgel\b/i, label: "Gel" },
  { pattern: /\bsupositoria\b|\bsuppositoria\b/i, label: "Supositoria" },
  { pattern: /\binhaler\b|\baerosol\b|\bnebules?\b/i, label: "Inhaler" },
  { pattern: /\bemulsi\b|\bemulsion\b/i, label: "Emulsi" },
  { pattern: /\bserbuk\b|\bsachet\b/i, label: "Serbuk" },
];

/**
 * Targeted de-hyphenation fixes for PDF column-wrap artifacts where both
 * INDEX NAMA DAGANG and INDEX ZAT AKTIF happened to wrap at the identical syllable.
 * Genuine pharmaceutical/brand hyphens (e.g. ACT-HIB, ASPAR-K, BETA-ONE, 5-fluorouracil,
 * L-aspartat, di-HCl, SANSULIN Log-G) are intentionally NOT in this list.
 */
const PDF_WRAP_HYPHEN_FIXES: Array<[RegExp, string]> = [
  [/\bEXPECTO-RANT\b/gi, "EXPECTORANT"],
  [/\bEXPEC-TORANT\b/gi, "EXPECTORANT"],
  [/\bSUPPRES-SANT\b/gi, "SUPPRESSANT"],
  [/\bSUPPOS-ITORIA\b/gi, "SUPPOSITORIA"],
  [/\bEMUL-GEL\b/gi, "EMULGEL"],
  [/\bAM-POULE\b/gi, "AMPOULE"],
  [/\bANTI-MO\b/gi, "ANTIMO"],
  [/\bCAL-CIUM\b/gi, "CALCIUM"],
  [/\bPERMAN-GANAT(E?)\b/gi, "PERMANGANAT$1"],
  [/\bHYDROXYCHLORO-QUINE\b/gi, "HYDROXYCHLOROQUINE"],
  [/\bMETHYLPREDNIS-OLON(E?)\b/gi, "METHYLPREDNISOLON$1"],
  [/\bPEPPER-MINT\b/gi, "PEPPERMINT"],
  [/\bCHEW-ABLE\b/gi, "CHEWABLE"],
  [/\bTHROM-BO\b/gi, "THROMBO"],
  [/\bTRIHY-DRATE\b/gi, "TRIHYDRATE"],
  [/\bSer-buk\b/gi, "Serbuk"],
  [/\bSus-pensi\b/gi, "Suspensi"],
  [/\bTab-let\b/gi, "Tablet"],
  [/\beffer-vescent\b/gi, "effervescent"],
  [/\befferves-cent\b/gi, "effervescent"],
  [/\bmono-hydrate\b/gi, "monohydrate"],
  [/\bmonohy-drate\b/gi, "monohydrate"],
  [/\bhemi-hydrate\b/gi, "hemihydrate"],
  [/\bhemihy-drate\b/gi, "hemihydrate"],
  [/\bdihy-drate\b/gi, "dihydrate"],
  [/\bdipropi-onate\b/gi, "dipropionate"],
  [/\bdipro-pionate\b/gi, "dipropionate"],
  [/\bval-erate\b/gi, "valerate"],
  [/\blyo-philized\b/gi, "lyophilized"],
  [/\bphos-phate\b/gi, "phosphate"],
  [/\bglycerophos-phate\b/gi, "glycerophosphate"],
  [/\bnapa-disilate\b/gi, "napadisilate"],
  [/\bnapadis-ilate\b/gi, "napadisilate"],
  [/\btrometh-amine\b/gi, "tromethamine"],
  [/\btri-glycerides\b/gi, "triglycerides"],
  [/\baspar-tate\b/gi, "aspartate"],
  [/\bnutripan-zyme\b/gi, "nutripanzyme"],
  [/\bmedox-omil\b/gi, "medoxomil"],
  [/\bbutylbro-mide\b/gi, "butylbromide"],
  [/\bpoly-saccharide\b/gi, "polysaccharide"],
  [/\bmetabisul-phite\b/gi, "metabisulphite"],
  [/\biso-caproate\b/gi, "isocaproate"],
  [/\bphenyl-propionate\b/gi, "phenylpropionate"],
  [/\bim-munogen\b/gi, "immunogen"],
  [/\bambi-philic\b/gi, "ambiphilic"],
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

function unescapeMarkdownTableCell(raw: string): string {
  return normalizeWhitespace(
    raw
      .replace(/\\\*/g, "*")
      .replace(/\\_/g, "_")
      .replace(/\\([()[\]])/g, "$1"),
  );
}

function preserveCaseReplace(
  input: string,
  pattern: RegExp,
  replacement: string,
): string {
  return input.replace(pattern, (matched, ...args: unknown[]) => {
    // Expand simple $1 capture reference when present
    const cap1 = typeof args[0] === "string" ? args[0] : "";
    const expanded = replacement.replace("$1", cap1);
    if (matched === matched.toUpperCase()) {
      return expanded.toUpperCase();
    }
    if (matched === matched.toLowerCase()) {
      return expanded.toLowerCase();
    }
    if (matched[0] === matched[0].toUpperCase()) {
      return expanded.charAt(0).toUpperCase() + expanded.slice(1).toLowerCase();
    }
    return expanded;
  });
}

function applyPdfWrapHyphenFixes(text: string): string {
  let result = text;
  for (const [pattern, replacement] of PDF_WRAP_HYPHEN_FIXES) {
    result = preserveCaseReplace(result, pattern, replacement);
  }
  return result;
}

function normalizeHyphenLookupKey(raw: string): string {
  return normalizeWhitespace(raw.replace(/\\?\*+$/g, "").replace(/-/g, "")).toLowerCase();
}

function getHyphenPositions(raw: string): Set<number> {
  const clean = normalizeWhitespace(raw.replace(/\\?\*+$/g, ""));
  const positions = new Set<number>();
  let strippedIdx = 0;
  for (let i = 0; i < clean.length; i++) {
    if (clean[i] === "-") {
      positions.add(strippedIdx);
    } else {
      strippedIdx++;
    }
  }
  return positions;
}

/**
 * Intersects hyphen positions across multiple PDF-column spellings of the same string.
 * A hyphen is retained ONLY if it appears at the exact same position in every variant;
 * line-wrap hyphens from narrow columns disappear automatically while real hyphens stay intact.
 */
function intersectHyphensAcrossVariants(primaryRaw: string, variants: Iterable<string>): string {
  const primary = normalizeWhitespace(primaryRaw.replace(/\\?\*+$/g, ""));
  if (!primary.includes("-")) return primary;

  const allCandidates = [primary];
  for (const variant of variants) {
    const cleaned = normalizeWhitespace(variant.replace(/\\?\*+$/g, ""));
    if (cleaned && cleaned !== primary) {
      allCandidates.push(cleaned);
    }
  }

  if (allCandidates.length <= 1) {
    return applyPdfWrapHyphenFixes(primary);
  }

  const posSets = allCandidates.map(getHyphenPositions);
  let output = "";
  let strippedIdx = 0;
  for (let i = 0; i < primary.length; i++) {
    if (primary[i] === "-") {
      if (posSets.every((set) => set.has(strippedIdx))) {
        output += "-";
      }
    } else {
      output += primary[i];
      strippedIdx++;
    }
  }

  return applyPdfWrapHyphenFixes(output);
}

function splitMarkdownTableRow(line: string): string[] {
  const trimmed = line.trim();
  const withoutOuterPipes = trimmed.replace(/^\|/, "").replace(/\|$/, "");
  return withoutOuterPipes.split("|").map((cell) => cell.trim());
}

function isTableSeparatorRow(cols: string[]): boolean {
  return (
    cols.length > 0 &&
    cols.every((col) => /^:?-{2,}:?$/.test(col.replace(/\s+/g, "")))
  );
}

function isNamaDagangTableHeader(cols: string[]): boolean {
  if (cols.length !== 3) return false;
  return (
    /^NAMA\s+DA-?GANG$/i.test(cols[0]) &&
    /^ZAT\s+AKTIF$/i.test(cols[1]) &&
    /^HAL$/i.test(cols[2])
  );
}

function isZatAktifTableHeader(cols: string[]): boolean {
  if (cols.length !== 3) return false;
  return (
    /^ZAT\s+AKTIF$/i.test(cols[0]) &&
    /^NAMA\s+DA-?GANG/i.test(cols[1]) &&
    /^HAL/i.test(cols[2])
  );
}

function collectZatAktifCrossReferenceMaps(lines: string[]): {
  brandVariants: Map<string, Set<string>>;
  ingredientVariants: Map<string, Set<string>>;
} {
  const brandVariants = new Map<string, Set<string>>();
  const ingredientVariants = new Map<string, Set<string>>();

  let inZatAktifTable = false;
  let lastIngredient = "";

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed.startsWith("|")) {
      inZatAktifTable = false;
      continue;
    }

    const cols = splitMarkdownTableRow(trimmed);
    if (isZatAktifTableHeader(cols)) {
      inZatAktifTable = true;
      // Handle glued PDF rows like "| ZAT AKTIF | NAMA DAGANGSANMOL Sirup | HAL359 |"
      const gluedBrand = cols[1].replace(/^NAMA\s+DA-?GANG/i, "").trim();
      if (gluedBrand) {
        const cleanBrand = unescapeMarkdownTableCell(gluedBrand);
        const key = normalizeHyphenLookupKey(cleanBrand);
        const set = brandVariants.get(key) ?? new Set<string>();
        set.add(cleanBrand);
        brandVariants.set(key, set);
      }
      continue;
    }

    if (!inZatAktifTable || cols.length !== 3 || isTableSeparatorRow(cols)) {
      continue;
    }

    let [ingCell, brandCell] = cols;
    if (ingCell) {
      lastIngredient = ingCell;
    } else {
      ingCell = lastIngredient;
    }

    brandCell = brandCell.replace(/^NAMA\s+DA-?GANG/i, "").trim();

    if (brandCell) {
      const cleanBrand = unescapeMarkdownTableCell(brandCell);
      const key = normalizeHyphenLookupKey(cleanBrand);
      const set = brandVariants.get(key) ?? new Set<string>();
      set.add(cleanBrand);
      brandVariants.set(key, set);
    }

    if (ingCell) {
      const cleanIng = unescapeMarkdownTableCell(ingCell).replace(/\*+$/, "").trim();
      const key = normalizeHyphenLookupKey(cleanIng);
      const set = ingredientVariants.get(key) ?? new Set<string>();
      set.add(cleanIng);
      ingredientVariants.set(key, set);
    }
  }

  return { brandVariants, ingredientVariants };
}

function parseFieldBlocks(sectionBody: string): Map<string, string[]> {
  const fields = new Map<string, string[]>();
  const lines = sectionBody.split(/\r?\n/);
  let currentKey: string | null = null;

  for (const line of lines) {
    if (/^---\s*$/.test(line.trim())) continue;

    // Match "- **Label:** value", "- **Label**: value", "* **Label:** value", or "* **Label**: value"
    const topMatch = line.match(/^[-*]\s+\*\*([^*:]+?)(?::\*\*|\*\*:)\s*(.*)$/);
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

    if (currentKey && /^\s+[-*]\s+/.test(line)) {
      const subItem = line.replace(/^\s+[-*]\s+/, "").trim();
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
  const hasInjection = /\b(injeksi|injection|ampul|ampoule|vial|infus(?:ion)?)\b/i.test(
    combinedText,
  );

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
    /^(?:tiap|setiap|per)\s+(?:sendok\s+takar\s*\(\s*)?(\d+(?:[.,]\d+)?\s*(?:mL|ml|L|g))\b/i,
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
      .replace(
        /\s+per\s+(?:tablet(?:\s+\w+)?|kaplet(?:\s+\w+)?|kapsul|sachet|botol|ampul(?:\s+\d+(?:[.,]\d+)?\s*mL)?|vial|supositoria|dosis|5\s*mL|0[.,]5\s*mL).*$/i,
        "",
      )
      .replace(/\s*\([^)]*(?:ampul|vial|setelah\s+rekonstitusi)[^)]*\)\s*$/i, ""),
  );

  if (!cleaned) return null;

  // Pattern 1: Salt equivalence, e.g. "Ranitidine HCl setara Ranitidine 300 mg"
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

  // Pattern 3: Ingredient name without numeric strength (preserve IUPAC numeric prefixes like 5-fluorouracil)
  const nameOnly = cleaned.replace(/^[^A-Za-z0-9(]+/, "").trim();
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

function parseIsoIndexIngredientCell(cleanedIngredient: string): ParsedProductIngredient[] {
  const plain = normalizeWhitespace(cleanedIngredient.replace(/\*+$/, ""));
  if (!plain) return [];

  // Special descriptive row in ISO INDEX NAMA DAGANG (e.g. ADACEL):
  // "Tetanus toxoid dan difteri toxoid yang dikombinasikan dengan komponen pertusis."
  if (
    /tetanus\s+toxoid/i.test(plain) &&
    /(?:difteri|diphtheria)\s+toxoid/i.test(plain) &&
    /pertus(?:is|sis)/i.test(plain)
  ) {
    return [
      "Tetanus toxoid",
      "Diphtheria toxoid",
      "Pertussis vaccine (acellular)",
    ].map((name) => {
      const c = canonicalizeIngredientName(name);
      return {
        innName: c.innName,
        usanName: c.usanName,
        slug: c.slug,
        strengthValue: null,
        strengthUnit: null,
        synonyms: c.synonyms,
      };
    });
  }

  const canonical = canonicalizeIngredientName(plain, { stripTrailingSalt: true });
  if (!canonical.slug) return [];

  return [
    {
      innName: canonical.innName,
      usanName: canonical.usanName,
      slug: canonical.slug,
      strengthValue: null,
      strengthUnit: null,
      synonyms: canonical.synonyms,
    },
  ];
}

export function parseKomposisi(komposisiRaw: string): ParsedProductIngredient[] {
  const plain = normalizeWhitespace(komposisiRaw.replace(/[*_`]/g, ""));
  if (!plain) return [];

  const denominator = extractPerVolumeDenominator(plain);

  // Special case 1: Haemophilus influenzae type b conjugate vaccine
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

  // Special case 2: Combination Tdap / DTPa vaccines
  if (
    /vaksin\s+kombinasi\s+tdap/i.test(plain) ||
    (/tetanus\s+toxoid/i.test(plain) && /(?:diphtheria|difteri)\s+toxoid/i.test(plain))
  ) {
    const results: ParsedProductIngredient[] = [];
    const volDenom = denominator ?? "0.5 mL";

    const tetanusMatch = plain.match(/tetanus\s+toxoid[^0-9]*?(\d+(?:[.,]\d+)?)\s*(Lf|IU|mcg)/i);
    if (tetanusMatch || /tetanus\s+toxoid/i.test(plain)) {
      const c = canonicalizeIngredientName("Tetanus toxoid");
      results.push({
        innName: c.innName,
        usanName: c.usanName,
        slug: c.slug,
        strengthValue: tetanusMatch ? parseDecimalNumber(tetanusMatch[1]) : null,
        strengthUnit: tetanusMatch ? formatUnitWithDenominator(tetanusMatch[2], volDenom) : null,
        synonyms: c.synonyms,
      });
    }

    const diphtheriaMatch = plain.match(
      /(?:diphtheria|difteri)\s+toxoid[^0-9]*?(\d+(?:[.,]\d+)?)\s*(Lf|IU|mcg)/i,
    );
    if (diphtheriaMatch || /(?:diphtheria|difteri)\s+toxoid/i.test(plain)) {
      const c = canonicalizeIngredientName("Diphtheria toxoid");
      results.push({
        innName: c.innName,
        usanName: c.usanName,
        slug: c.slug,
        strengthValue: diphtheriaMatch ? parseDecimalNumber(diphtheriaMatch[1]) : null,
        strengthUnit: diphtheriaMatch
          ? formatUnitWithDenominator(diphtheriaMatch[2], volDenom)
          : null,
        synonyms: c.synonyms,
      });
    }

    const pertussisMatch = plain.match(/pertus(?:is|sis)[^:]*:\s*([^)]+)/i);
    if (pertussisMatch || /pertus(?:is|sis)/i.test(plain)) {
      const c = canonicalizeIngredientName("Pertussis vaccine (acellular)");
      const detail = pertussisMatch
        ? `${normalizeWhitespace(pertussisMatch[1].replace(/(\d),(\d)/g, "$1.$2"))} per ${volDenom}`
        : denominator
          ? `per ${volDenom}`
          : null;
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

  // Remove leading vehicle clauses like "Tiap 5 mL sirup mengandung ..." or "Tiap kaplet salut selaput mengandung ..."
  const body = normalizeWhitespace(
    plain
      .replace(
        /^(?:tiap|setiap|per)\s+(?:sendok\s+takar\s*\([^)]*\)|[\d.,]+\s*(?:mL|ml|L|g)(?:\s*\([^)]*\))?)(?:\s+[a-z]+){0,4}\s+mengandung\s*:?\s*/i,
        "",
      )
      .replace(
        /^(?:tiap|setiap)\s+(?:tablet|kaplet|kapsul|sachet|ampul|vial|botol|supositoria|suppositoria)(?:\s+[a-z]+){0,4}\s+mengandung\s*:?\s*/i,
        "",
      )
      .replace(/\s*\(mengandung[^)]*\)\s*$/i, ""),
  );

  // Split by ";" or " + " for combination drugs
  const rawSegments = body
    .split(/\s*;\s*|\s+\+\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  // Detect multi-strength single-ingredient format (e.g. "Carbazochrome ... 5 mg/mL; 10 mg/tablet; 30 mg/tablet")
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

function allocateUniqueSlug(
  brandName: string,
  sourceKey: string,
  usedSlugs: Set<string>,
): string {
  const baseSlug = slugify(brandName) || "produk-obat";
  if (!usedSlugs.has(baseSlug)) {
    usedSlugs.add(baseSlug);
    return baseSlug;
  }

  const hashSuffix = sourceKey.slice(-6);
  const hashedSlug = `${baseSlug}-${hashSuffix}`;
  if (!usedSlugs.has(hashedSlug)) {
    usedSlugs.add(hashedSlug);
    return hashedSlug;
  }

  let counter = 2;
  while (usedSlugs.has(`${hashedSlug}-${counter}`)) {
    counter++;
  }
  const finalSlug = `${hashedSlug}-${counter}`;
  usedSlugs.add(finalSlug);
  return finalSlug;
}

function parseIsoNamaDagangTables(
  lines: string[],
  usedSlugs: Set<string>,
  usedSourceKeys: Set<string>,
): {
  totalRowsRead: number;
  headerRowsSkipped: number;
  mergedDuplicateRows: number;
  products: ParsedIndeksProduct[];
  skippedEntries: SkippedIndeksEntry[];
} {
  const { brandVariants, ingredientVariants } = collectZatAktifCrossReferenceMaps(lines);

  let inNamaDagangTable = false;
  let totalRowsRead = 0;
  let headerRowsSkipped = 0;
  let mergedDuplicateRows = 0;
  const skippedEntries: SkippedIndeksEntry[] = [];

  interface GroupedBrand {
    brandName: string;
    rawIngredients: string[];
    ingredientBySlug: Map<string, ParsedProductIngredient>;
  }

  const groupedByBrandKey = new Map<string, GroupedBrand>();

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    const lineNumber = i + 1;

    if (!trimmed.startsWith("|")) {
      inNamaDagangTable = false;
      continue;
    }

    const cols = splitMarkdownTableRow(trimmed);

    if (isNamaDagangTableHeader(cols)) {
      inNamaDagangTable = true;
      headerRowsSkipped++;
      continue;
    }

    if (isZatAktifTableHeader(cols)) {
      inNamaDagangTable = false;
      continue;
    }

    if (!inNamaDagangTable) {
      continue;
    }

    if (isTableSeparatorRow(cols)) {
      continue;
    }

    totalRowsRead++;

    if (cols.length !== 3) {
      skippedEntries.push({
        lineNumber,
        brandName: cols[0] ? unescapeMarkdownTableCell(cols[0]) : null,
        reason: `Jumlah kolom tidak sesuai (ditemukan ${cols.length} kolom, seharusnya 3)`,
        rawSnippet: trimmed.slice(0, 140),
      });
      continue;
    }

    const rawBrandCell = unescapeMarkdownTableCell(cols[0]);
    const rawIngCell = unescapeMarkdownTableCell(cols[1]).replace(/\*+$/, "").trim();

    if (!rawBrandCell) {
      skippedEntries.push({
        lineNumber,
        brandName: null,
        reason: "Nama merek kosong pada kolom NAMA DAGANG",
        rawSnippet: trimmed.slice(0, 140),
      });
      continue;
    }

    if (!rawIngCell) {
      skippedEntries.push({
        lineNumber,
        brandName: rawBrandCell,
        reason: "Zat aktif kosong pada kolom ZAT AKTIF",
        rawSnippet: trimmed.slice(0, 140),
      });
      continue;
    }

    const brandKeyLookup = normalizeHyphenLookupKey(rawBrandCell);
    const cleanedBrandName = intersectHyphensAcrossVariants(
      rawBrandCell,
      brandVariants.get(brandKeyLookup) ?? [],
    );

    const ingKeyLookup = normalizeHyphenLookupKey(rawIngCell);
    const cleanedIngredientName = intersectHyphensAcrossVariants(
      rawIngCell,
      ingredientVariants.get(ingKeyLookup) ?? [],
    );

    const parsedIngredients = parseIsoIndexIngredientCell(cleanedIngredientName);
    if (parsedIngredients.length === 0) {
      skippedEntries.push({
        lineNumber,
        brandName: cleanedBrandName,
        reason: `Gagal menormalisasi zat aktif "${cleanedIngredientName}"`,
        rawSnippet: trimmed.slice(0, 140),
      });
      continue;
    }

    const brandGroupKey = cleanedBrandName.toLowerCase();
    let group = groupedByBrandKey.get(brandGroupKey);
    if (!group) {
      group = {
        brandName: cleanedBrandName,
        rawIngredients: [],
        ingredientBySlug: new Map(),
      };
      groupedByBrandKey.set(brandGroupKey, group);
    }

    if (
      !group.rawIngredients.some(
        (existing) => existing.toLowerCase() === cleanedIngredientName.toLowerCase(),
      )
    ) {
      group.rawIngredients.push(cleanedIngredientName);
    }

    let addedAnyNewIngredient = false;
    for (const ing of parsedIngredients) {
      const existing = group.ingredientBySlug.get(ing.slug);
      if (!existing) {
        group.ingredientBySlug.set(ing.slug, ing);
        addedAnyNewIngredient = true;
      } else {
        existing.synonyms = dedupeCaseInsensitive(
          [...existing.synonyms, ...ing.synonyms],
          existing.innName,
        );
      }
    }

    if (!addedAnyNewIngredient) {
      mergedDuplicateRows++;
    }
  }

  const products: ParsedIndeksProduct[] = [];
  for (const group of groupedByBrandKey.values()) {
    const ingredients = Array.from(group.ingredientBySlug.values());
    if (ingredients.length === 0) continue;

    const komposisiRaw = group.rawIngredients.join("; ");
    const dosageForm = extractDosageForm(group.brandName, "", null);
    let sourceKey = generateDeterministicSourceKey(group.brandName, null, dosageForm);
    if (usedSourceKeys.has(sourceKey)) {
      let suffix = 2;
      while (usedSourceKeys.has(`${sourceKey}:${suffix}`)) {
        suffix++;
      }
      sourceKey = `${sourceKey}:${suffix}`;
    }
    usedSourceKeys.add(sourceKey);

    const productSlug = allocateUniqueSlug(group.brandName, sourceKey, usedSlugs);
    const isGenericBranded = detectIsGenericBranded(group.brandName, ingredients);

    products.push({
      brandName: group.brandName,
      productSlug,
      sourceKey,
      sourceType: "indeks_obat_2021",
      manufacturer: null,
      drugClassLabel: null,
      dosageForm,
      packaging: null,
      nieBpom: null,
      isGenericBranded,
      komposisiRaw,
      ingredients,
      monograph: null,
    });
  }

  return {
    totalRowsRead,
    headerRowsSkipped,
    mergedDuplicateRows,
    products,
    skippedEntries,
  };
}

function getLineNumberAtIndex(content: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < content.length; i++) {
    if (content[i] === "\n") line++;
  }
  return line;
}

function parseCuratedMonographSections(
  cleanMd: string,
  usedSlugs: Set<string>,
  usedSourceKeys: Set<string>,
): {
  totalSectionsRead: number;
  products: ParsedIndeksProduct[];
  skippedEntries: SkippedIndeksEntry[];
} {
  const monografiStart = cleanMd.search(/^##\s+Monografi\s+Obat\b/im);
  const content = monografiStart >= 0 ? cleanMd.slice(monografiStart) : cleanMd;
  const lineOffset = monografiStart >= 0 ? getLineNumberAtIndex(cleanMd, monografiStart) - 1 : 0;

  const headingRegex = /^####\s+(.+)$/gm;
  const matches: Array<{
    brandName: string;
    startIndex: number;
    bodyStart: number;
    lineNumber: number;
  }> = [];

  let match: RegExpExecArray | null;
  while ((match = headingRegex.exec(content)) !== null) {
    matches.push({
      brandName: normalizeWhitespace(match[1]),
      startIndex: match.index,
      bodyStart: match.index + match[0].length,
      lineNumber: lineOffset + getLineNumberAtIndex(content, match.index),
    });
  }

  const products: ParsedIndeksProduct[] = [];
  const skippedEntries: SkippedIndeksEntry[] = [];

  for (let i = 0; i < matches.length; i++) {
    const current = matches[i];
    const nextStart = i + 1 < matches.length ? matches[i + 1].startIndex : content.length;
    const sectionBody = content.slice(current.bodyStart, nextStart);
    const fields = parseFieldBlocks(sectionBody);

    const komposisiRaw = (fields.get("komposisi") ?? []).join(" ").trim();
    if (!komposisiRaw) {
      skippedEntries.push({
        lineNumber: current.lineNumber,
        brandName: current.brandName,
        reason: "Field **Komposisi** tidak ditemukan atau kosong pada monografi ####",
        rawSnippet: `#### ${current.brandName}`,
      });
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
      skippedEntries.push({
        lineNumber: current.lineNumber,
        brandName: current.brandName,
        reason: `Tidak ada zat aktif valid yang dapat diekstrak dari Komposisi "${stripMarkdownFormatting(komposisiRaw).slice(0, 80)}"`,
        rawSnippet: `#### ${current.brandName}`,
      });
      continue;
    }

    let sourceKey = generateDeterministicSourceKey(
      current.brandName,
      manufacturer,
      dosageForm,
    );
    if (usedSourceKeys.has(sourceKey)) {
      let suffix = 2;
      while (usedSourceKeys.has(`${sourceKey}:${suffix}`)) {
        suffix++;
      }
      sourceKey = `${sourceKey}:${suffix}`;
    }
    usedSourceKeys.add(sourceKey);

    const productSlug = allocateUniqueSlug(current.brandName, sourceKey, usedSlugs);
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

  return {
    totalSectionsRead: matches.length,
    products,
    skippedEntries,
  };
}

export function parseIndeksObatMarkdownWithReport(markdown: string): IndeksObatParseReport {
  const cleanMd = markdown.replace(/^\uFEFF/, "");
  const lines = cleanMd.split(/\r?\n/);

  const usedSlugs = new Set<string>();
  const usedSourceKeys = new Set<string>();

  const tableResult = parseIsoNamaDagangTables(lines, usedSlugs, usedSourceKeys);
  const monographResult = parseCuratedMonographSections(cleanMd, usedSlugs, usedSourceKeys);

  const hasTable = tableResult.totalRowsRead > 0 || tableResult.headerRowsSkipped > 0;
  const hasMonograph = monographResult.totalSectionsRead > 0;

  let format: IndeksObatParseFormat = "empty";
  if (hasTable && hasMonograph) {
    format = "mixed";
  } else if (hasTable) {
    format = "iso_index_table";
  } else if (hasMonograph) {
    format = "curated_monograph";
  }

  return {
    format,
    totalRowsRead: tableResult.totalRowsRead + monographResult.totalSectionsRead,
    headerRowsSkipped: tableResult.headerRowsSkipped,
    mergedDuplicateRows: tableResult.mergedDuplicateRows,
    products: [...tableResult.products, ...monographResult.products],
    skippedEntries: [...tableResult.skippedEntries, ...monographResult.skippedEntries],
  };
}

export function parseIndeksObatMarkdown(markdown: string): ParsedIndeksProduct[] {
  return parseIndeksObatMarkdownWithReport(markdown).products;
}
