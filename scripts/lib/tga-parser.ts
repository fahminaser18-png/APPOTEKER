import {
  canonicalizeIngredientName,
  dedupeCaseInsensitive,
  normalizeWhitespace,
} from "./seed-utils";

export interface TgaProfileEntry {
  tga_name: string;
  category: string;
  safety_statement: string | null;
  classification_1: string | null;
  classification_2: string | null;
  classification_3: string | null;
}

export interface TgaPregnancyProfile {
  source: "TGA Australia";
  category: string;
  safety_statement: string | null;
  classifications: string[];
  entries: TgaProfileEntry[];
}

export interface ParsedTgaIngredient {
  innName: string;
  usanName: string | null;
  slug: string;
  drugClass: string | null;
  synonyms: string[];
  pregnancyProfile: TgaPregnancyProfile;
}

export interface ParsedTgaResult {
  totalDataRows: number;
  skippedCombinationCount: number;
  ingredients: ParsedTgaIngredient[];
}

const TGA_CATEGORY_RANK: Record<string, number> = {
  A: 1,
  B1: 2,
  B2: 3,
  B3: 4,
  C: 5,
  D: 6,
  X: 7,
};

const ROUTE_OR_FORM_QUALIFIER_REGEX =
  /^(?:topical|ophthalmic|inhaled|intravenous|oral|nasal|otic|vaginal|rectal|parenteral|systemic|intranasal|intraocular|ocular|subcutaneous|intramuscular|dermal|cutaneous|injection|liposomal|topical oropharyngeal|prophylaxis|treatment|antimalarial|short term therapy|rch|rhu|rmc|rys|rmv|r cho|human|ovine|as\s+.+|with or without\s+.+|nanoliposomal.*|\d+\s*mg.*|excluding\s+.*|im contraceptive.*|oral\s*&.*|oral and.*|ecp\s+.*|recombinant human|activated factor.*|factor\s+viii.*|olodaterol hydrochloride)$/i;

const KNOWN_SYNONYM_PARENS_REGEX =
  /^(?:dactinomycin|epinephrine|hexamethylmelamine|tetracaine|amobarbital|trihexyphenidyl|asparaginase|mercaptamine bitartrate|dexchlorpheniramine|prostaglandin e2|dosulepin|formoterol|leucovorin|furosemide|hydroxycarbamide|lidocaine|methylphenobarbital|pentoxifylline|phenobarbital|estropipate|procaine benzylpenicillin|calcitonin salmon|fusidic acid|valproic acid|tetracosactide|levothyroxine|alimemazine|retinol)$/i;

export function parseCsv(content: string): string[][] {
  const clean = content.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r" && clean[i + 1] === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      i++;
    } else if (ch === "\n" || ch === "\r") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows.filter((r) => r.some((cell) => cell.trim() !== ""));
}

function getCategorySeverityRank(category: string): number {
  const trimmed = normalizeWhitespace(category).toUpperCase();
  if (trimmed in TGA_CATEGORY_RANK) {
    return TGA_CATEGORY_RANK[trimmed];
  }

  // Compound vaccine strings like "B1 or B2 (depending on brand of vaccine)" -> rank by strictest contained code
  let maxRank = 0;
  const matches = trimmed.match(/\b(X|D|C|B3|B2|B1|A)\b/g) ?? [];
  for (const token of matches) {
    maxRank = Math.max(maxRank, TGA_CATEGORY_RANK[token] ?? 0);
  }
  return maxRank;
}

function pickStrictestCategory(catA: string, catB: string): string {
  const rankA = getCategorySeverityRank(catA);
  const rankB = getCategorySeverityRank(catB);
  if (rankB > rankA) return catB;
  if (rankA > rankB) return catA;
  // Deterministic tie-breaker: prefer shorter canonical single-code string
  return catB.length < catA.length ? catB : catA;
}

function resolveTgaCanonicalName(rawName: string): {
  baseForCanonical: string;
  extraSynonyms: string[];
} {
  const cleaned = normalizeWhitespace(rawName);
  const extraSynonyms: string[] = [];

  // Keep vaccines/toxoids/BCG intact so inactivated vs live attenuated vaccines stay distinct
  if (/\b(?:vaccine|toxoid|bcg)\b/i.test(cleaned)) {
    return { baseForCanonical: cleaned, extraSynonyms };
  }

  // Check trailing parenthetical: "outer (inner)"
  const parenMatch = cleaned.match(/^(.+?)\s*\(([^()]+)\)$/);
  if (!parenMatch) {
    return { baseForCanonical: cleaned, extraSynonyms };
  }

  const outer = normalizeWhitespace(parenMatch[1]);
  const inner = normalizeWhitespace(parenMatch[2]);

  // Case A: Known synonym parenthetical (e.g. "frusemide (furosemide)", "adrenaline (epinephrine)")
  if (KNOWN_SYNONYM_PARENS_REGEX.test(inner)) {
    // Prefer modern INN (inner for British/Australian -> WHO INN pairs) while keeping outer as synonym
    extraSynonyms.push(outer, inner, cleaned);
    return { baseForCanonical: inner, extraSynonyms };
  }

  // Case B: Route, formulation, dosage, recombinant, or salt qualifier -> group under outer base name
  if (ROUTE_OR_FORM_QUALIFIER_REGEX.test(inner)) {
    // Handle square-bracket salt form like "iron [as ferric derisomaltose]"
    const baseWithoutBracket = normalizeWhitespace(outer.replace(/\s*\[as\s+[^\]]+\]/i, ""));
    if (baseWithoutBracket.toLowerCase() !== outer.toLowerCase()) {
      extraSynonyms.push(outer);
    }
    return { baseForCanonical: baseWithoutBracket, extraSynonyms };
  }

  // Default: preserve full name (e.g. "lutetium (177Lu)", "radium (223Ra) dichloride")
  return { baseForCanonical: cleaned, extraSynonyms };
}

function buildDrugClass(c1: string | null, c2: string | null): string | null {
  const parts = [c1, c2].filter((p): p is string => Boolean(p));
  return parts.length > 0 ? parts.join(" — ") : null;
}

export function parseTgaPregnancyCsv(csvContent: string): ParsedTgaResult {
  const rows = parseCsv(csvContent);
  if (rows.length < 2) {
    throw new Error("File tga_pregnancy.csv kosong atau tidak memiliki baris data.");
  }

  const header = rows[0].map((h) => normalizeWhitespace(h).toLowerCase());
  const nameIdx = header.indexOf("name");
  const categoryIdx = header.indexOf("category");
  const safetyIdx = header.indexOf("safety statement");
  const c1Idx = header.indexOf("classification 1");
  const c2Idx = header.indexOf("classification 2");
  const c3Idx = header.indexOf("classification 3");

  if (nameIdx === -1 || categoryIdx === -1) {
    throw new Error(
      `Header tga_pregnancy.csv tidak sesuai format yang diharapkan (wajib memiliki kolom Name dan Category). Ditemukan: ${rows[0].join(", ")}`,
    );
  }

  const dataRows = rows.slice(1);
  let skippedCombinationCount = 0;

  const grouped = new Map<
    string,
    {
      innName: string;
      usanName: string | null;
      slug: string;
      drugClass: string | null;
      synonyms: string[];
      category: string;
      safetyStatements: string[];
      classifications: string[];
      entries: TgaProfileEntry[];
      entryKeys: Set<string>;
    }
  >();

  for (const row of dataRows) {
    const rawName = normalizeWhitespace(row[nameIdx] ?? "");
    const rawCategory = normalizeWhitespace(row[categoryIdx] ?? "");
    if (!rawName || !rawCategory) continue;

    // Multi-ingredient fixed-dose combinations ("abacavir / lamivudine") do not belong as single rows in active_ingredients
    if (rawName.includes("/")) {
      skippedCombinationCount++;
      continue;
    }

    const safetyStatement = normalizeWhitespace(row[safetyIdx] ?? "") || null;
    const c1 = c1Idx >= 0 ? normalizeWhitespace(row[c1Idx] ?? "") || null : null;
    const c2 = c2Idx >= 0 ? normalizeWhitespace(row[c2Idx] ?? "") || null : null;
    const c3 = c3Idx >= 0 ? normalizeWhitespace(row[c3Idx] ?? "") || null : null;

    const { baseForCanonical, extraSynonyms } = resolveTgaCanonicalName(rawName);
    const canonical = canonicalizeIngredientName(baseForCanonical, {
      stripTrailingSalt: false,
      extraSynonyms,
    });

    if (!canonical.slug) continue;

    const entry: TgaProfileEntry = {
      tga_name: rawName,
      category: rawCategory,
      safety_statement: safetyStatement,
      classification_1: c1,
      classification_2: c2,
      classification_3: c3,
    };

    const entryKey = [
      entry.tga_name.toLowerCase(),
      entry.category.toLowerCase(),
      (entry.classification_1 ?? "").toLowerCase(),
      (entry.classification_2 ?? "").toLowerCase(),
      (entry.classification_3 ?? "").toLowerCase(),
      (entry.safety_statement ?? "").toLowerCase(),
    ].join("|");

    const rowClassifications = [c1, c2, c3].filter((v): v is string => Boolean(v));
    const rowDrugClass = buildDrugClass(c1, c2);

    const existing = grouped.get(canonical.slug);
    if (!existing) {
      grouped.set(canonical.slug, {
        innName: canonical.innName,
        usanName: canonical.usanName,
        slug: canonical.slug,
        drugClass: rowDrugClass,
        synonyms: canonical.synonyms,
        category: rawCategory,
        safetyStatements: safetyStatement ? [safetyStatement] : [],
        classifications: dedupeCaseInsensitive(rowClassifications),
        entries: [entry],
        entryKeys: new Set([entryKey]),
      });
    } else {
      existing.category = pickStrictestCategory(existing.category, rawCategory);
      if (!existing.usanName && canonical.usanName) {
        existing.usanName = canonical.usanName;
      }
      if (!existing.drugClass && rowDrugClass) {
        existing.drugClass = rowDrugClass;
      }
      existing.synonyms = dedupeCaseInsensitive(
        [...existing.synonyms, ...canonical.synonyms],
        existing.innName,
      );
      if (safetyStatement) {
        existing.safetyStatements = dedupeCaseInsensitive([
          ...existing.safetyStatements,
          safetyStatement,
        ]);
      }
      existing.classifications = dedupeCaseInsensitive([
        ...existing.classifications,
        ...rowClassifications,
      ]);
      if (!existing.entryKeys.has(entryKey)) {
        existing.entryKeys.add(entryKey);
        existing.entries.push(entry);
      }
    }
  }

  const ingredients: ParsedTgaIngredient[] = Array.from(grouped.values())
    .sort((a, b) => a.slug.localeCompare(b.slug))
    .map((item) => ({
      innName: item.innName,
      usanName: item.usanName,
      slug: item.slug,
      drugClass: item.drugClass,
      synonyms: item.synonyms,
      pregnancyProfile: {
        source: "TGA Australia",
        category: item.category,
        safety_statement:
          item.safetyStatements.length > 0 ? item.safetyStatements.join("\n\n") : null,
        classifications: item.classifications,
        entries: item.entries,
      },
    }));

  return {
    totalDataRows: dataRows.length,
    skippedCombinationCount,
    ingredients,
  };
}
