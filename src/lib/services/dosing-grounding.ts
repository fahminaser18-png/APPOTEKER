import { normalizeWhitespace } from "@/lib/drugs/normalize";
import type { OpenFdaLabelData } from "@/lib/services/drug-lazy-cache";

const OTC_COMBO_TEXT_PATTERN =
  /\b(?:night\s+severe\s+cold|day\s+cold\s*&?\s*flu|cold\s*&?\s*flu|multi[-\s]?symptom|sinus\s*&?\s*allergy\s+caplets?|do\s+not\s+take\s+more\s+than\s+\d+\s+(?:caplets?|liquicaps?|gelcaps?)\s+in\s+24\s+hours\s+for\s+(?:day|night))\b/i;

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#8805;|&ge;/gi, ">=")
    .replace(/&#8804;|&le;/gi, "<=")
    .replace(/&#8211;|&ndash;/gi, "-")
    .replace(/&#8212;|&mdash;/gi, "-");
}

/**
 * Converts openFDA HTML dosage_and_administration_table fragments into
 * pipe-delimited clinical text lines while preserving inequalities and numbers.
 */
export function extractHtmlTableToClinicalText(
  htmlTables: string[] | undefined,
  maxChars = 4000,
): string {
  if (!Array.isArray(htmlTables) || htmlTables.length === 0) return "";

  const lines: string[] = [];
  for (const rawTable of htmlTables) {
    if (typeof rawTable !== "string" || !rawTable.trim()) continue;
    const rowMatches = rawTable.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi) ?? [];
    for (const rowHtml of rowMatches) {
      const cellMatches = rowHtml.match(/<(?:th|td)\b[^>]*>[\s\S]*?<\/(?:th|td)>/gi) ?? [];
      const cells = cellMatches
        .map((cell) =>
          normalizeWhitespace(
            decodeHtmlEntities(cell.replace(/<[^>]+>/g, " ")),
          ),
        )
        .filter((cell) => cell.length > 0);
      if (cells.length > 0) {
        lines.push(cells.join(" | "));
      }
    }
  }

  const joined = lines.join("\n").trim();
  if (!joined) return "";
  if (maxChars <= 3) return joined.slice(0, Math.max(0, maxChars));
  return joined.length <= maxChars ? joined : `${joined.slice(0, maxChars - 3).trim()}...`;
}

/**
 * Rejects multi-ingredient labels, OTC Cold & Flu caplet boilerplate, and
 * strengthless OTC unit dosing when synthesizing single-ingredient monographs.
 */
export function isUsableSingleIngredientDosingLabel(
  label: OpenFdaLabelData,
  isSingleIngredientQuery: boolean,
  targetDrugName?: string,
): { usable: boolean; reason: string | null } {
  if (!isSingleIngredientQuery) {
    return { usable: true, reason: null };
  }

  const isOtc = (label.productType ?? "").toUpperCase().includes("OTC");
  if (label.substanceNames.length > 1) {
    return {
      usable: false,
      reason: isOtc ? "multi_ingredient_otc_combination" : "multi_ingredient_label",
    };
  }

  const hasMultiGeneric = label.genericNames.some((g) => /\band\b|\/|\+|;|,/i.test(g));
  if (hasMultiGeneric) {
    return {
      usable: false,
      reason: isOtc ? "multi_ingredient_otc_combination" : "multi_ingredient_label",
    };
  }

  const combinedDosage = `${label.brandNames.join(" ")} ${label.dosageAndAdministration}`;
  if (OTC_COMBO_TEXT_PATTERN.test(combinedDosage)) {
    return { usable: false, reason: "multi_ingredient_otc_combination" };
  }

  // If OTC caplet/tablet unit-only dosing lacks mg/mcg/mL concentration for the single ingredient
  if (
    isOtc &&
    /\b\d+\s+(?:caplets?|liquicaps?|gelcaps?)\b/i.test(label.dosageAndAdministration) &&
    !/\b\d+(?:\.\d+)?\s*(?:mg|mcg|g|mL|IU)\b/i.test(label.dosageAndAdministration)
  ) {
    return { usable: false, reason: "otc_unit_only_without_strength" };
  }

  void targetDrugName;
  return { usable: true, reason: null };
}

/**
 * Builds a canonical DailyMed drugInfo URL from setId, falling back when absent.
 */
export function buildDailyMedSectionUrl(
  setId: string | null,
  fallbackUrl: string,
): string {
  if (setId && setId.trim()) {
    return `https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=${encodeURIComponent(setId.trim())}`;
  }
  return fallbackUrl;
}
