import crypto from "node:crypto";

export interface SourceCitation {
  source: string;
  url?: string;
  note?: string;
}

export interface CanonicalIngredientName {
  innName: string;
  usanName: string | null;
  slug: string;
  synonyms: string[];
}

export type DrugProductSourceType =
  | "indeks_obat_2021"
  | "openfda_global"
  | "admin_verified";

export type DrugProductSourceOrigin =
  | "seed_indeks_obat"
  | "kfa_lazy_cache"
  | "bpom_fallback_cache"
  | "user_verified";

interface AliasRule {
  innName: string;
  usanName: string | null;
  synonyms: string[];
}

const CANONICAL_ALIAS_MAP: Record<string, AliasRule> = {
  paracetamol: {
    innName: "Paracetamol",
    usanName: "Acetaminophen",
    synonyms: ["Parasetamol", "Acetaminophen", "PCT"],
  },
  parasetamol: {
    innName: "Paracetamol",
    usanName: "Acetaminophen",
    synonyms: ["Parasetamol", "Acetaminophen", "PCT"],
  },
  acetaminophen: {
    innName: "Paracetamol",
    usanName: "Acetaminophen",
    synonyms: ["Parasetamol", "Acetaminophen", "PCT"],
  },
  pct: {
    innName: "Paracetamol",
    usanName: "Acetaminophen",
    synonyms: ["Parasetamol", "Acetaminophen", "PCT"],
  },
  salbutamol: {
    innName: "Salbutamol",
    usanName: "Albuterol",
    synonyms: ["Albuterol"],
  },
  albuterol: {
    innName: "Salbutamol",
    usanName: "Albuterol",
    synonyms: ["Albuterol"],
  },
  amoxicillin: {
    innName: "Amoxicillin",
    usanName: "Amoxicillin",
    synonyms: ["Amoxycillin", "Amoksisilin"],
  },
  amoksisilin: {
    innName: "Amoxicillin",
    usanName: "Amoxicillin",
    synonyms: ["Amoxycillin", "Amoksisilin"],
  },
  aciclovir: {
    innName: "Aciclovir",
    usanName: "Acyclovir",
    synonyms: ["Acyclovir", "Asiklovir"],
  },
  acyclovir: {
    innName: "Aciclovir",
    usanName: "Acyclovir",
    synonyms: ["Acyclovir", "Asiklovir"],
  },
  asiklovir: {
    innName: "Aciclovir",
    usanName: "Acyclovir",
    synonyms: ["Acyclovir", "Asiklovir"],
  },
  acetylcysteine: {
    innName: "Acetylcysteine",
    usanName: "Acetylcysteine",
    synonyms: ["Asetilsistein", "N-acetylcysteine", "NAC"],
  },
  asetilsistein: {
    innName: "Acetylcysteine",
    usanName: "Acetylcysteine",
    synonyms: ["Asetilsistein", "N-acetylcysteine", "NAC"],
  },
  adrenaline: {
    innName: "Epinephrine",
    usanName: "Epinephrine",
    synonyms: ["Adrenaline", "Adrenalin"],
  },
  epinephrine: {
    innName: "Epinephrine",
    usanName: "Epinephrine",
    synonyms: ["Adrenaline", "Adrenalin"],
  },
  frusemide: {
    innName: "Furosemide",
    usanName: "Furosemide",
    synonyms: ["Frusemide", "Furosemid"],
  },
  furosemide: {
    innName: "Furosemide",
    usanName: "Furosemide",
    synonyms: ["Frusemide", "Furosemid"],
  },
  furosemid: {
    innName: "Furosemide",
    usanName: "Furosemide",
    synonyms: ["Frusemide", "Furosemid"],
  },
  lignocaine: {
    innName: "Lidocaine",
    usanName: "Lidocaine",
    synonyms: ["Lignocaine", "Lidokain"],
  },
  lidocaine: {
    innName: "Lidocaine",
    usanName: "Lidocaine",
    synonyms: ["Lignocaine", "Lidokain"],
  },
  lidokain: {
    innName: "Lidocaine",
    usanName: "Lidocaine",
    synonyms: ["Lignocaine", "Lidokain"],
  },
  ranitidin: {
    innName: "Ranitidine",
    usanName: "Ranitidine",
    synonyms: ["Ranitidin"],
  },
  ranitidine: {
    innName: "Ranitidine",
    usanName: "Ranitidine",
    synonyms: ["Ranitidin"],
  },
  rifampicin: {
    innName: "Rifampicin",
    usanName: "Rifampin",
    synonyms: ["Rifampin", "Rifampisin"],
  },
  rifampin: {
    innName: "Rifampicin",
    usanName: "Rifampin",
    synonyms: ["Rifampin", "Rifampisin"],
  },
  rifampisin: {
    innName: "Rifampicin",
    usanName: "Rifampin",
    synonyms: ["Rifampin", "Rifampisin"],
  },
  ciclosporin: {
    innName: "Ciclosporin",
    usanName: "Cyclosporine",
    synonyms: ["Cyclosporine", "Siklosporin"],
  },
  cyclosporine: {
    innName: "Ciclosporin",
    usanName: "Cyclosporine",
    synonyms: ["Cyclosporine", "Siklosporin"],
  },
  valaciclovir: {
    innName: "Valaciclovir",
    usanName: "Valacyclovir",
    synonyms: ["Valacyclovir", "Valasiklovir"],
  },
  valacyclovir: {
    innName: "Valaciclovir",
    usanName: "Valacyclovir",
    synonyms: ["Valacyclovir", "Valasiklovir"],
  },
  levothyroxine: {
    innName: "Levothyroxine",
    usanName: "Levothyroxine",
    synonyms: ["Thyroxine", "Levotiroksin"],
  },
  levotiroksin: {
    innName: "Levothyroxine",
    usanName: "Levothyroxine",
    synonyms: ["Thyroxine", "Levotiroksin"],
  },
  phenobarbital: {
    innName: "Phenobarbital",
    usanName: "Phenobarbital",
    synonyms: ["Phenobarbitone", "Fenobarbital"],
  },
  fenobarbital: {
    innName: "Phenobarbital",
    usanName: "Phenobarbital",
    synonyms: ["Phenobarbitone", "Fenobarbital"],
  },
  cefadroxil: {
    innName: "Cefadroxil",
    usanName: "Cefadroxil",
    synonyms: ["Sefadroksil"],
  },
  sefadroksil: {
    innName: "Cefadroxil",
    usanName: "Cefadroxil",
    synonyms: ["Sefadroksil"],
  },
  cefixime: {
    innName: "Cefixime",
    usanName: "Cefixime",
    synonyms: ["Sefiksim"],
  },
  sefiksim: {
    innName: "Cefixime",
    usanName: "Cefixime",
    synonyms: ["Sefiksim"],
  },
  azithromycin: {
    innName: "Azithromycin",
    usanName: "Azithromycin",
    synonyms: ["Azitromisin"],
  },
  azitromisin: {
    innName: "Azithromycin",
    usanName: "Azithromycin",
    synonyms: ["Azitromisin"],
  },
  ciprofloxacin: {
    innName: "Ciprofloxacin",
    usanName: "Ciprofloxacin",
    synonyms: ["Siprofloksasin"],
  },
  siprofloksasin: {
    innName: "Ciprofloxacin",
    usanName: "Ciprofloxacin",
    synonyms: ["Siprofloksasin"],
  },
  metformin: {
    innName: "Metformin",
    usanName: "Metformin",
    synonyms: ["Metformin HCl"],
  },
  omeprazole: {
    innName: "Omeprazole",
    usanName: "Omeprazole",
    synonyms: ["Omeprazol"],
  },
  omeprazol: {
    innName: "Omeprazole",
    usanName: "Omeprazole",
    synonyms: ["Omeprazol"],
  },
  lansoprazole: {
    innName: "Lansoprazole",
    usanName: "Lansoprazole",
    synonyms: ["Lansoprazol"],
  },
  lansoprazol: {
    innName: "Lansoprazole",
    usanName: "Lansoprazole",
    synonyms: ["Lansoprazol"],
  },
  amlodipine: {
    innName: "Amlodipine",
    usanName: "Amlodipine",
    synonyms: ["Amlodipin"],
  },
  amlodipin: {
    innName: "Amlodipine",
    usanName: "Amlodipine",
    synonyms: ["Amlodipin"],
  },
  simvastatin: {
    innName: "Simvastatin",
    usanName: "Simvastatin",
    synonyms: ["Simvastatina"],
  },
  atorvastatin: {
    innName: "Atorvastatin",
    usanName: "Atorvastatin",
    synonyms: ["Atorvastatin Calcium"],
  },
  cetirizine: {
    innName: "Cetirizine",
    usanName: "Cetirizine",
    synonyms: ["Setirizin", "Cetirizin"],
  },
  setirizin: {
    innName: "Cetirizine",
    usanName: "Cetirizine",
    synonyms: ["Setirizin", "Cetirizin"],
  },
  dexamethasone: {
    innName: "Dexamethasone",
    usanName: "Dexamethasone",
    synonyms: ["Deksametason"],
  },
  deksametason: {
    innName: "Dexamethasone",
    usanName: "Dexamethasone",
    synonyms: ["Deksametason"],
  },
  ketoconazole: {
    innName: "Ketoconazole",
    usanName: "Ketoconazole",
    synonyms: ["Ketokonazol"],
  },
  ketokonazol: {
    innName: "Ketoconazole",
    usanName: "Ketoconazole",
    synonyms: ["Ketokonazol"],
  },
  chloramphenicol: {
    innName: "Chloramphenicol",
    usanName: "Chloramphenicol",
    synonyms: ["Kloramfenikol"],
  },
  kloramfenikol: {
    innName: "Chloramphenicol",
    usanName: "Chloramphenicol",
    synonyms: ["Kloramfenikol"],
  },
  betamethasone: {
    innName: "Betamethasone",
    usanName: "Betamethasone",
    synonyms: ["Betametason"],
  },
  betametason: {
    innName: "Betamethasone",
    usanName: "Betamethasone",
    synonyms: ["Betametason"],
  },
  hydrocortisone: {
    innName: "Hydrocortisone",
    usanName: "Hydrocortisone",
    synonyms: ["Hidrokortison"],
  },
  hidrokortison: {
    innName: "Hydrocortisone",
    usanName: "Hydrocortisone",
    synonyms: ["Hidrokortison"],
  },
  miconazole: {
    innName: "Miconazole",
    usanName: "Miconazole",
    synonyms: ["Mikonazol"],
  },
  mikonazol: {
    innName: "Miconazole",
    usanName: "Miconazole",
    synonyms: ["Mikonazol"],
  },
  clotrimazole: {
    innName: "Clotrimazole",
    usanName: "Clotrimazole",
    synonyms: ["Klotrimazol"],
  },
  klotrimazol: {
    innName: "Clotrimazole",
    usanName: "Clotrimazole",
    synonyms: ["Klotrimazol"],
  },
  gentamicin: {
    innName: "Gentamicin",
    usanName: "Gentamicin",
    synonyms: ["Gentamisin"],
  },
  gentamisin: {
    innName: "Gentamicin",
    usanName: "Gentamicin",
    synonyms: ["Gentamisin"],
  },
  clindamycin: {
    innName: "Clindamycin",
    usanName: "Clindamycin",
    synonyms: ["Klindamisin"],
  },
  klindamisin: {
    innName: "Clindamycin",
    usanName: "Clindamycin",
    synonyms: ["Klindamisin"],
  },
  erythromycin: {
    innName: "Erythromycin",
    usanName: "Erythromycin",
    synonyms: ["Eritromisin"],
  },
  eritromisin: {
    innName: "Erythromycin",
    usanName: "Erythromycin",
    synonyms: ["Eritromisin"],
  },
  diclofenac: {
    innName: "Diclofenac",
    usanName: "Diclofenac",
    synonyms: ["Diklofenak"],
  },
  diklofenak: {
    innName: "Diclofenac",
    usanName: "Diclofenac",
    synonyms: ["Diklofenak"],
  },
  metronidazole: {
    innName: "Metronidazole",
    usanName: "Metronidazole",
    synonyms: ["Metronidazol"],
  },
  metronidazol: {
    innName: "Metronidazole",
    usanName: "Metronidazole",
    synonyms: ["Metronidazol"],
  },
  nystatin: {
    innName: "Nystatin",
    usanName: "Nystatin",
    synonyms: ["Nistatin"],
  },
  nistatin: {
    innName: "Nystatin",
    usanName: "Nystatin",
    synonyms: ["Nistatin"],
  },
  triamcinolone: {
    innName: "Triamcinolone",
    usanName: "Triamcinolone",
    synonyms: ["Triamsinolon"],
  },
  triamsinolon: {
    innName: "Triamcinolone",
    usanName: "Triamcinolone",
    synonyms: ["Triamsinolon"],
  },
  fluticasone: {
    innName: "Fluticasone",
    usanName: "Fluticasone",
    synonyms: ["Flutikason"],
  },
  flutikason: {
    innName: "Fluticasone",
    usanName: "Fluticasone",
    synonyms: ["Flutikason"],
  },
  budesonide: {
    innName: "Budesonide",
    usanName: "Budesonide",
    synonyms: ["Budesonid"],
  },
  budesonid: {
    innName: "Budesonide",
    usanName: "Budesonide",
    synonyms: ["Budesonid"],
  },
  mometasone: {
    innName: "Mometasone",
    usanName: "Mometasone",
    synonyms: ["Mometason"],
  },
  mometason: {
    innName: "Mometasone",
    usanName: "Mometasone",
    synonyms: ["Mometason"],
  },
  ofloxacin: {
    innName: "Ofloxacin",
    usanName: "Ofloxacin",
    synonyms: ["Ofloksasin"],
  },
  ofloksasin: {
    innName: "Ofloxacin",
    usanName: "Ofloxacin",
    synonyms: ["Ofloksasin"],
  },
  levofloxacin: {
    innName: "Levofloxacin",
    usanName: "Levofloxacin",
    synonyms: ["Levofloksasin"],
  },
  levofloksasin: {
    innName: "Levofloxacin",
    usanName: "Levofloxacin",
    synonyms: ["Levofloksasin"],
  },
  moxifloxacin: {
    innName: "Moxifloxacin",
    usanName: "Moxifloxacin",
    synonyms: ["Moksifloksasin"],
  },
  moksifloksasin: {
    innName: "Moxifloxacin",
    usanName: "Moxifloxacin",
    synonyms: ["Moksifloksasin"],
  },
  prednisolone: {
    innName: "Prednisolone",
    usanName: "Prednisolone",
    synonyms: ["Prednisolon"],
  },
  prednisolon: {
    innName: "Prednisolone",
    usanName: "Prednisolone",
    synonyms: ["Prednisolon"],
  },
  prednisone: {
    innName: "Prednisone",
    usanName: "Prednisone",
    synonyms: ["Prednison"],
  },
  prednison: {
    innName: "Prednisone",
    usanName: "Prednisone",
    synonyms: ["Prednison"],
  },
  methylprednisolone: {
    innName: "Methylprednisolone",
    usanName: "Methylprednisolone",
    synonyms: ["Metilprednisolon"],
  },
  metilprednisolon: {
    innName: "Methylprednisolone",
    usanName: "Methylprednisolone",
    synonyms: ["Metilprednisolon"],
  },
  fluconazole: {
    innName: "Fluconazole",
    usanName: "Fluconazole",
    synonyms: ["Flukonazol"],
  },
  flukonazol: {
    innName: "Fluconazole",
    usanName: "Fluconazole",
    synonyms: ["Flukonazol"],
  },
  itraconazole: {
    innName: "Itraconazole",
    usanName: "Itraconazole",
    synonyms: ["Itrakonazol"],
  },
  itrakonazol: {
    innName: "Itraconazole",
    usanName: "Itraconazole",
    synonyms: ["Itrakonazol"],
  },
};

export function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export function slugify(value: string): string {
  return normalizeWhitespace(value)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function formatDisplayName(raw: string): string {
  const cleaned = normalizeWhitespace(raw);
  if (!cleaned) return cleaned;
  if (/^[A-Z0-9]{2,}/.test(cleaned) || /^[A-Z][a-z]/.test(cleaned)) {
    return cleaned;
  }
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1).toLowerCase();
}

export function dedupeCaseInsensitive(values: string[], exclude?: string): string[] {
  const seen = new Set<string>();
  if (exclude) {
    seen.add(normalizeWhitespace(exclude).toLowerCase());
  }
  const result: string[] = [];
  for (const raw of values) {
    const cleaned = normalizeWhitespace(raw);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      result.push(cleaned);
    }
  }
  return result;
}

export function canonicalizeIngredientName(
  rawName: string,
  extraSynonyms: string[] = [],
): CanonicalIngredientName {
  const cleaned = normalizeWhitespace(rawName);
  const alias = CANONICAL_ALIAS_MAP[cleaned.toLowerCase()];

  if (alias) {
    const collected = [...alias.synonyms, ...extraSynonyms];
    if (cleaned.toLowerCase() !== alias.innName.toLowerCase()) {
      collected.push(cleaned);
    }
    return {
      innName: alias.innName,
      usanName: alias.usanName,
      slug: slugify(alias.innName),
      synonyms: dedupeCaseInsensitive(collected, alias.innName),
    };
  }

  const innName = formatDisplayName(cleaned);
  return {
    innName,
    usanName: null,
    slug: slugify(innName),
    synonyms: dedupeCaseInsensitive(extraSynonyms, innName),
  };
}

export function generateDeterministicSourceKey(
  sourceType: DrugProductSourceType | DrugProductSourceOrigin,
  brandName: string,
  manufacturer: string | null,
  dosageForm: string | null,
): string {
  const normBrand = normalizeWhitespace(brandName).toLowerCase();
  const normManufacturer = normalizeWhitespace(manufacturer ?? "").toLowerCase();
  const normDosageForm = normalizeWhitespace(dosageForm ?? "").toLowerCase();

  const digest = crypto
    .createHash("sha256")
    .update(`${sourceType}|${normBrand}|${normManufacturer}|${normDosageForm}`)
    .digest("hex")
    .slice(0, 16);

  const brandPart = slugify(brandName).slice(0, 48) || "product";
  return `${sourceType}:${brandPart}:${digest}`;
}

export function mergeCitations(
  existing: unknown,
  incoming: SourceCitation[],
): SourceCitation[] {
  const existingList: SourceCitation[] = Array.isArray(existing)
    ? existing.filter(
        (item): item is SourceCitation =>
          typeof item === "object" &&
          item !== null &&
          typeof (item as SourceCitation).source === "string",
      )
    : [];

  const bySource = new Map<string, SourceCitation>();
  for (const citation of existingList) {
    bySource.set(citation.source.toLowerCase(), citation);
  }
  for (const citation of incoming) {
    bySource.set(citation.source.toLowerCase(), citation);
  }
  return Array.from(bySource.values());
}
