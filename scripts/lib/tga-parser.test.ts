import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseCsv, parseTgaPregnancyCsv } from "./tga-parser";

describe("tga-parser", () => {
  it("parses RFC 4180 CSV with UTF-8 BOM, quoted commas, and escaped quotes", () => {
    const csv =
      '\uFEFFName,Category,Safety statement,Classification 1,Classification 2,Classification 3\r\n' +
      'acamprosate,B2,,"Detoxifying Agents, Antidotes ",,\r\n' +
      'abemaciclib,D,"Based on ""animal"" studies, may harm foetus.",Antineoplastic Agents,,\r\n';

    const rows = parseCsv(csv);
    expect(rows).toHaveLength(3);
    expect(rows[0][0]).toBe("Name");
    expect(rows[1][3]).toBe("Detoxifying Agents, Antidotes ");
    expect(rows[2][2]).toBe('Based on "animal" studies, may harm foetus.');
  });

  it("skips slash-separated combination rows and merges duplicate entries using strictest TGA category", () => {
    const csv = [
      "Name,Category,Safety statement,Classification 1,Classification 2,Classification 3",
      "abacavir / lamivudine,B3,,Antimicrobials,Antiviral agents,",
      'clobetasol,B3,,Drugs Used in Dermatology,Topical Shampoo,',
      'clobetasol,D,"Clobetasol was shown to be teratogenic.",Drugs Used in Dermatology,Topical,',
      "isotretinoin (topical),D,Topical warning.,Drugs used in Dermatology,Topical,",
      "isotretinoin (systemic),X,Systemic teratogen.,Drugs used in Dermatology,Systemic,",
    ].join("\n");

    const parsed = parseTgaPregnancyCsv(csv);
    expect(parsed.skippedCombinationCount).toBe(1);
    expect(parsed.ingredients).toHaveLength(2);

    const clobetasol = parsed.ingredients.find((i) => i.slug === "clobetasol");
    expect(clobetasol?.pregnancyProfile.category).toBe("D");
    expect(clobetasol?.pregnancyProfile.entries).toHaveLength(2);
    expect(clobetasol?.pregnancyProfile.safety_statement).toContain("teratogenic");

    const isotretinoin = parsed.ingredients.find((i) => i.slug === "isotretinoin");
    expect(isotretinoin?.pregnancyProfile.category).toBe("X");
    expect(isotretinoin?.pregnancyProfile.entries).toHaveLength(2);
  });

  it("merges INN/USAN parenthetical aliases and records synonyms without duplicates", () => {
    const csv = [
      "Name,Category,Safety statement,Classification 1,Classification 2,Classification 3",
      "frusemide (furosemide),C,,Cardiovascular System,Diuretics,",
      "furosemide,C,,Cardiovascular System,Diuretics,",
      "adrenaline (epinephrine),A,,Cardiovascular System,Adrenergic stimulants,",
    ].join("\n");

    const parsed = parseTgaPregnancyCsv(csv);
    expect(parsed.ingredients).toHaveLength(2);

    const furosemide = parsed.ingredients.find((i) => i.slug === "furosemide");
    expect(furosemide?.innName).toBe("Furosemide");
    expect(furosemide?.synonyms).toContain("frusemide");

    const epinephrine = parsed.ingredients.find((i) => i.slug === "epinephrine");
    expect(epinephrine?.innName).toBe("Epinephrine");
    expect(epinephrine?.synonyms).toContain("adrenaline");
  });

  it("keeps distinct live vs inactivated vaccines separate", () => {
    const csv = [
      "Name,Category,Safety statement,Classification 1,Classification 2,Classification 3",
      "Japanese encephalitis vaccine (inactivated),B2,,Vaccines,Killed vaccines,",
      '"Japanese encephalitis vaccine (live, attenuated)",B2,Live vaccine warning.,Vaccines,Live vaccines,',
    ].join("\n");

    const parsed = parseTgaPregnancyCsv(csv);
    expect(parsed.ingredients).toHaveLength(2);
    expect(parsed.ingredients.map((i) => i.slug)).toEqual([
      "japanese-encephalitis-vaccine-inactivated",
      "japanese-encephalitis-vaccine-live-attenuated",
    ]);
  });

  it("parses the real data_master/tga_pregnancy.csv with unique slugs and INN names", () => {
    const filePath = path.join(process.cwd(), "data_master", "tga_pregnancy.csv");
    const content = fs.readFileSync(filePath, "utf8");
    const parsed = parseTgaPregnancyCsv(content);

    expect(parsed.totalDataRows).toBe(1778);
    expect(parsed.skippedCombinationCount).toBe(94);
    expect(parsed.ingredients.length).toBeGreaterThan(1500);

    const slugs = new Set(parsed.ingredients.map((i) => i.slug));
    const inns = new Set(parsed.ingredients.map((i) => i.innName.toLowerCase()));
    expect(slugs.size).toBe(parsed.ingredients.length);
    expect(inns.size).toBe(parsed.ingredients.length);

    // Check overlap with Indeks obat.md active ingredients
    const bySlug = new Map(parsed.ingredients.map((i) => [i.slug, i]));
    expect(bySlug.get("acetylcysteine")?.pregnancyProfile.category).toBe("B2");
    expect(bySlug.get("ranitidine")?.pregnancyProfile.category).toBe("B1");
    expect(bySlug.get("triprolidine")?.pregnancyProfile.category).toBe("A");
    expect(bySlug.get("pseudoephedrine")?.pregnancyProfile.category).toBe("B2");
    expect(bySlug.get("aciclovir")?.pregnancyProfile.category).toBe("B3");
    expect(bySlug.get("haemophilus-influenzae-type-b-conjugate-vaccine")?.pregnancyProfile.category).toBe("B2");
    expect(bySlug.get("carbazochrome-sodium-sulfonate")).toBeUndefined();
  });

  it("skips rows with blank TGA category and never defaults to B2", () => {
    const csv = [
      "Name,Category,Safety statement,Classification 1,Classification 2,Classification 3",
      "carbazochrome,,,Cardiovascular System,,",
      "paracetamol,A,,Central Nervous System,,",
    ].join("\n");

    const parsed = parseTgaPregnancyCsv(csv);
    expect(parsed.ingredients).toHaveLength(1);
    expect(parsed.ingredients[0]?.slug).toBe("paracetamol");
    expect(parsed.ingredients[0]?.pregnancyProfile.category).toBe("A");
  });
});
