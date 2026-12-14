import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import dotenv from "dotenv";
import { z } from "zod";

export interface CanonicalIngredient {
  innName: string;
  usanName: string | null;
  slug: string;
  synonyms: string[];
}

export interface SourceCitation {
  source: string;
  url?: string;
  note?: string;
}

const seedEnvSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z
    .string()
    .url("NEXT_PUBLIC_SUPABASE_URL harus berupa URL valid (mis. https://<ref>.supabase.co)."),
  SUPABASE_SERVICE_ROLE_KEY: z
    .string()
    .min(1, "SUPABASE_SERVICE_ROLE_KEY wajib diisi di .env.local untuk seeding server-side."),
});

interface AliasRule {
  innName: string;
  usanName: string | null;
  synonyms: string[];
}

const CANONICAL_ALIAS_MAP: Record<string, AliasRule> = {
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
  "n-acetylcysteine": {
    innName: "Acetylcysteine",
    usanName: "Acetylcysteine",
    synonyms: ["Asetilsistein", "N-acetylcysteine", "NAC"],
  },
  "n-asetyl-l-cysteine": {
    innName: "Acetylcysteine",
    usanName: "Acetylcysteine",
    synonyms: ["Asetilsistein", "N-acetylcysteine", "N-Asetyl-L-Cysteine", "NAC"],
  },
  "acetylsalicylic acid": {
    innName: "Aspirin",
    usanName: "Aspirin",
    synonyms: ["Acetylsalicylic acid", "Asam asetilsalisilat", "ASA"],
  },
  aspirin: {
    innName: "Aspirin",
    usanName: "Aspirin",
    synonyms: ["Acetylsalicylic acid", "Asam asetilsalisilat", "ASA"],
  },
  chlorphenamine: {
    innName: "Chlorphenamine",
    usanName: "Chlorpheniramine",
    synonyms: ["Chlorpheniramine", "Klorfeniramin", "CTM"],
  },
  chlorpheniramine: {
    innName: "Chlorphenamine",
    usanName: "Chlorpheniramine",
    synonyms: ["Chlorpheniramine", "Klorfeniramin", "CTM"],
  },
  "chlorphenamine maleate": {
    innName: "Chlorphenamine",
    usanName: "Chlorpheniramine",
    synonyms: [
      "Chlorpheniramine",
      "Chlorphenamine maleate",
      "Chlorpheniramine maleate",
      "Klorfeniramin",
      "CTM",
    ],
  },
  "chlorpheniramine maleate": {
    innName: "Chlorphenamine",
    usanName: "Chlorpheniramine",
    synonyms: [
      "Chlorpheniramine",
      "Chlorphenamine maleate",
      "Chlorpheniramine maleate",
      "Klorfeniramin",
      "CTM",
    ],
  },
  "glyceryl guaiacolate": {
    innName: "Guaifenesin",
    usanName: "Guaifenesin",
    synonyms: ["Glyceryl guaiacolate", "GG", "Guaiafenesin"],
  },
  guaifenesin: {
    innName: "Guaifenesin",
    usanName: "Guaifenesin",
    synonyms: ["Glyceryl guaiacolate", "GG", "Guaiafenesin"],
  },
  amoxicilin: {
    innName: "Amoxicillin",
    usanName: "Amoxicillin",
    synonyms: ["Amoxycillin", "Amoksisilin", "Amoxicilin"],
  },
  risperidon: {
    innName: "Risperidone",
    usanName: "Risperidone",
    synonyms: ["Risperidon"],
  },
  risperidone: {
    innName: "Risperidone",
    usanName: "Risperidone",
    synonyms: ["Risperidon"],
  },
  "diphteria toxoid": {
    innName: "Diphtheria toxoid",
    usanName: null,
    synonyms: ["Toksoid difteri", "Diphteria Toxoid"],
  },
  "haemophilus type b conjugate vaccine": {
    innName: "Haemophilus influenzae type b conjugate vaccine",
    usanName: null,
    synonyms: [
      "Hib vaccine",
      "Haemophilus influenzae tipe b",
      "Haemophilus type B conjugate vaccine",
      "Vaksin Hib",
    ],
  },
  "pottasium l-aspartate": {
    innName: "Potassium L-aspartate",
    usanName: null,
    synonyms: ["Pottasium L-Aspartate"],
  },
  polymixin: {
    innName: "Polymyxin",
    usanName: "Polymyxin",
    synonyms: ["Polymixin"],
  },
  "soya oil": {
    innName: "Soybean oil",
    usanName: "Soybean oil",
    synonyms: ["Soya Oil"],
  },
  "na-sitrat": {
    innName: "Sodium citrate",
    usanName: "Sodium citrate",
    synonyms: ["Na-Sitrat", "Natrium sitrat"],
  },
  "metamizole": {
    innName: "Metamizole",
    usanName: "Dipyrone",
    synonyms: ["Metamizol", "Dipyrone", "Antalgin"],
  },
  phenylpromanolamine: {
    innName: "Phenylpropanolamine",
    usanName: "Phenylpropanolamine",
    synonyms: ["Phenylpromanolamine", "Fenilpropanolamin", "PPA"],
  },
  phenylpropanolamine: {
    innName: "Phenylpropanolamine",
    usanName: "Phenylpropanolamine",
    synonyms: ["Fenilpropanolamin", "PPA"],
  },
  niaciamide: {
    innName: "Nicotinamide",
    usanName: "Niacinamide",
    synonyms: ["Niacinamide", "niaciamide", "Vitamin B3"],
  },
  nicotinamide: {
    innName: "Nicotinamide",
    usanName: "Niacinamide",
    synonyms: ["Niacinamide", "Vitamin B3"],
  },
  "l-triptophan": {
    innName: "L-Tryptophan",
    usanName: "Tryptophan",
    synonyms: ["L-Triptophan", "Tryptophan"],
  },
  sulbuthiamine: {
    innName: "Sulbutiamine",
    usanName: "Sulbutiamine",
    synonyms: ["Sulbuthiamine"],
  },
  trimetilxantine: {
    innName: "Caffeine",
    usanName: "Caffeine",
    synonyms: ["Trimetilxantine", "Trimethylxanthine", "Kafein"],
  },
  ranitidine: {
    innName: "Ranitidine",
    usanName: "Ranitidine",
    synonyms: ["Ranitidin"],
  },
  ranitidin: {
    innName: "Ranitidine",
    usanName: "Ranitidine",
    synonyms: ["Ranitidin"],
  },
  triprolidine: {
    innName: "Triprolidine",
    usanName: "Triprolidine",
    synonyms: ["Triprolidin"],
  },
  triprolidin: {
    innName: "Triprolidine",
    usanName: "Triprolidine",
    synonyms: ["Triprolidin"],
  },
  pseudoephedrine: {
    innName: "Pseudoephedrine",
    usanName: "Pseudoephedrine",
    synonyms: ["Pseudoefedrin"],
  },
  pseudoefedrin: {
    innName: "Pseudoephedrine",
    usanName: "Pseudoephedrine",
    synonyms: ["Pseudoefedrin"],
  },
  "carbazochrome sodium sulfonate": {
    innName: "Carbazochrome sodium sulfonate",
    usanName: null,
    synonyms: ["Carbazochrome", "Karbazokrom"],
  },
  "haemophilus influenzae type b conjugate vaccine": {
    innName: "Haemophilus influenzae type b conjugate vaccine",
    usanName: null,
    synonyms: ["Hib vaccine", "Haemophilus influenzae tipe b", "Vaksin Hib"],
  },
  "haemophilus influenzae tipe b": {
    innName: "Haemophilus influenzae type b conjugate vaccine",
    usanName: null,
    synonyms: ["Hib vaccine", "Haemophilus influenzae tipe b", "Vaksin Hib"],
  },
  "tetanus toxoid": {
    innName: "Tetanus toxoid",
    usanName: null,
    synonyms: ["Toksoid tetanus"],
  },
  "diphtheria toxoid": {
    innName: "Diphtheria toxoid",
    usanName: null,
    synonyms: ["Toksoid difteri"],
  },
  "pertussis vaccine (acellular)": {
    innName: "Pertussis vaccine (acellular)",
    usanName: null,
    synonyms: ["Acellular pertussis", "Pertusis aselular"],
  },
  adrenaline: {
    innName: "Epinephrine",
    usanName: "Epinephrine",
    synonyms: ["adrenaline", "Adrenalin"],
  },
  epinephrine: {
    innName: "Epinephrine",
    usanName: "Epinephrine",
    synonyms: ["adrenaline", "Adrenalin"],
  },
  frusemide: {
    innName: "Furosemide",
    usanName: "Furosemide",
    synonyms: ["frusemide", "Furosemid"],
  },
  furosemide: {
    innName: "Furosemide",
    usanName: "Furosemide",
    synonyms: ["frusemide", "Furosemid"],
  },
  lignocaine: {
    innName: "Lidocaine",
    usanName: "Lidocaine",
    synonyms: ["lignocaine", "Lidokain"],
  },
  lidocaine: {
    innName: "Lidocaine",
    usanName: "Lidocaine",
    synonyms: ["lignocaine", "Lidokain"],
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
  amoxycillin: {
    innName: "Amoxicillin",
    usanName: "Amoxicillin",
    synonyms: ["Amoxycillin", "Amoksisilin"],
  },
  amoksisilin: {
    innName: "Amoxicillin",
    usanName: "Amoxicillin",
    synonyms: ["Amoxycillin", "Amoksisilin"],
  },
  phenobarbitone: {
    innName: "Phenobarbital",
    usanName: "Phenobarbital",
    synonyms: ["phenobarbitone", "Fenobarbital"],
  },
  phenobarbital: {
    innName: "Phenobarbital",
    usanName: "Phenobarbital",
    synonyms: ["phenobarbitone", "Fenobarbital"],
  },
  thyroxine: {
    innName: "Levothyroxine",
    usanName: "Levothyroxine",
    synonyms: ["thyroxine", "Levotiroksin"],
  },
  levothyroxine: {
    innName: "Levothyroxine",
    usanName: "Levothyroxine",
    synonyms: ["thyroxine", "Levotiroksin"],
  },
  eformoterol: {
    innName: "Formoterol",
    usanName: "Formoterol",
    synonyms: ["eformoterol"],
  },
  formoterol: {
    innName: "Formoterol",
    usanName: "Formoterol",
    synonyms: ["eformoterol"],
  },
  valaciclovir: {
    innName: "Valaciclovir",
    usanName: "Valacyclovir",
    synonyms: ["Valacyclovir"],
  },
  valacyclovir: {
    innName: "Valaciclovir",
    usanName: "Valacyclovir",
    synonyms: ["Valacyclovir"],
  },
  dothiepin: {
    innName: "Dosulepin",
    usanName: null,
    synonyms: ["dothiepin"],
  },
  dosulepin: {
    innName: "Dosulepin",
    usanName: null,
    synonyms: ["dothiepin"],
  },
  benzhexol: {
    innName: "Trihexyphenidyl",
    usanName: "Trihexyphenidyl",
    synonyms: ["benzhexol", "Triheksifenidil"],
  },
  trihexyphenidyl: {
    innName: "Trihexyphenidyl",
    usanName: "Trihexyphenidyl",
    synonyms: ["benzhexol", "Triheksifenidil"],
  },
  amethocaine: {
    innName: "Tetracaine",
    usanName: "Tetracaine",
    synonyms: ["amethocaine"],
  },
  tetracaine: {
    innName: "Tetracaine",
    usanName: "Tetracaine",
    synonyms: ["amethocaine"],
  },
  amylobarbitone: {
    innName: "Amobarbital",
    usanName: "Amobarbital",
    synonyms: ["amylobarbitone"],
  },
  amobarbital: {
    innName: "Amobarbital",
    usanName: "Amobarbital",
    synonyms: ["amylobarbitone"],
  },
  "actinomycin d": {
    innName: "Dactinomycin",
    usanName: "Dactinomycin",
    synonyms: ["actinomycin D"],
  },
  dactinomycin: {
    innName: "Dactinomycin",
    usanName: "Dactinomycin",
    synonyms: ["actinomycin D"],
  },
  oxpentifylline: {
    innName: "Pentoxifylline",
    usanName: "Pentoxifylline",
    synonyms: ["oxpentifylline"],
  },
  pentoxifylline: {
    innName: "Pentoxifylline",
    usanName: "Pentoxifylline",
    synonyms: ["oxpentifylline"],
  },
  trimeprazine: {
    innName: "Alimemazine",
    usanName: null,
    synonyms: ["trimeprazine"],
  },
  alimemazine: {
    innName: "Alimemazine",
    usanName: null,
    synonyms: ["trimeprazine"],
  },
  methylphenobarbitone: {
    innName: "Methylphenobarbital",
    usanName: "Methylphenobarbital",
    synonyms: ["methylphenobarbitone"],
  },
  methylphenobarbital: {
    innName: "Methylphenobarbital",
    usanName: "Methylphenobarbital",
    synonyms: ["methylphenobarbitone"],
  },
  "folinic acid": {
    innName: "Folinic acid",
    usanName: "Leucovorin",
    synonyms: ["leucovorin"],
  },
  leucovorin: {
    innName: "Folinic acid",
    usanName: "Leucovorin",
    synonyms: ["leucovorin"],
  },
  hydroxyurea: {
    innName: "Hydroxycarbamide",
    usanName: "Hydroxyurea",
    synonyms: ["hydroxyurea"],
  },
  hydroxycarbamide: {
    innName: "Hydroxycarbamide",
    usanName: "Hydroxyurea",
    synonyms: ["hydroxyurea"],
  },
  colaspase: {
    innName: "Asparaginase",
    usanName: "Asparaginase",
    synonyms: ["colaspase"],
  },
  asparaginase: {
    innName: "Asparaginase",
    usanName: "Asparaginase",
    synonyms: ["colaspase"],
  },
  dexchlorphenamine: {
    innName: "Dexchlorpheniramine",
    usanName: "Dexchlorpheniramine",
    synonyms: ["dexchlorphenamine"],
  },
  dexchlorpheniramine: {
    innName: "Dexchlorpheniramine",
    usanName: "Dexchlorpheniramine",
    synonyms: ["dexchlorphenamine"],
  },
};

const TRAILING_SIMPLE_SALT_REGEX =
  /\s+(?:di-?hcl|dihcl|hcl|hydrochloride|dihydrochloride|hbr|hydrobromide|monohydrate|dihydrate|trihydrate|hydrate|hemihydrate|hemipentahydrate|sesquihydrate|heptahydrate|anhydrous|anhydrate)$/i;

const INORGANIC_CATION_PREFIX_REGEX =
  /^(?:sodium|potassium|pottasium|calcium|magnesium|alumini?um|ammonium|zinc|iron|ferrous|ferric|lithium|barium|bismuth|silver|copper|hydrogen|benzalkonium|cetylpyridinium|dibasic|monobasic|dried\s+alumini?um|na-)/i;

const TRAILING_ORGANIC_SALT_REGEX =
  /\s+(?:besilate|besylate|maleate|dimaleate|fumarate|tartrate|bitartrate|mesilate|mesylate|dimesylate|hyclate|axetil|tromethamine|trometamol|medoxomil|sodium\s+succinate|sodium\s+phosphate|sodium\s+citrate|sodium|potassium|calcium|sulfate|sulphate|citrate|succinate|lactate|nitrate|phosphate|acetate|propionate|bromide|butylbromide|tosylate|esylate|oxalate|pamoate|malate|gluconate|stearate|palmitate|ethylsuccinate|benzoate|salicylate|fosamil|olamine|disodium|dipotassium|di-?hcl|hcl|hbr|monohydrate|dihydrate|trihydrate|hydrate|hemihydrate|hemipentahydrate|sesquihydrate|anhydrous|anhydrate)$/i;

/**
 * Strips common pharmaceutical organic salt counter-ions (e.g. "Amlodipine besilate" -> "Amlodipine")
 * for secondary matching against canonical active_ingredients rows (such as TGA entries),
 * while strictly preserving inorganic salts/electrolytes (e.g. "Sodium chloride", "Zinc sulfate").
 */
export function stripPharmaceuticalSaltCounterIon(rawName: string): string | null {
  const cleaned = normalizeWhitespace(rawName.replace(/\bHC(?:I|ll)\b/g, "HCl"));
  if (!cleaned || INORGANIC_CATION_PREFIX_REGEX.test(cleaned)) {
    return null;
  }

  let current = cleaned;
  for (let i = 0; i < 3; i++) {
    const stripped = normalizeWhitespace(current.replace(TRAILING_ORGANIC_SALT_REGEX, ""));
    if (!stripped || stripped.toLowerCase() === current.toLowerCase()) {
      break;
    }
    current = stripped;
  }

  if (current.toLowerCase() === cleaned.toLowerCase() || current.length < 3) {
    return null;
  }

  return formatDisplayName(current);
}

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
  // Preserve uppercase acronyms/prefixes like BCG, COVID-19, 5-FU, N-acetyl...
  if (/^[A-Z0-9]{2,}/.test(cleaned) || /^[A-Z][a-z]/.test(cleaned)) {
    return cleaned;
  }
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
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
  options?: { stripTrailingSalt?: boolean; extraSynonyms?: string[] },
): CanonicalIngredient {
  const cleanedRaw = normalizeWhitespace(
    rawName
      .replace(/[*_`]/g, "")
      .replace(/\bHC(?:I|ll)\b/g, "HCl")
      .replace(/\s*\(\s*hydrate\s*\)/gi, ""),
  );

  const collectedSynonyms: string[] = [...(options?.extraSynonyms ?? [])];
  let baseName = cleanedRaw;

  if (options?.stripTrailingSalt) {
    for (let pass = 0; pass < 3; pass++) {
      const stripped = normalizeWhitespace(baseName.replace(TRAILING_SIMPLE_SALT_REGEX, ""));
      if (!stripped || stripped.toLowerCase() === baseName.toLowerCase()) {
        break;
      }
      collectedSynonyms.push(baseName);
      baseName = stripped;
    }
  }

  const lookupKey = baseName.toLowerCase();
  const alias = CANONICAL_ALIAS_MAP[lookupKey];

  if (alias) {
    if (cleanedRaw.toLowerCase() !== alias.innName.toLowerCase()) {
      collectedSynonyms.push(cleanedRaw);
    }
    return {
      innName: alias.innName,
      usanName: alias.usanName,
      slug: slugify(alias.innName),
      synonyms: dedupeCaseInsensitive([...alias.synonyms, ...collectedSynonyms], alias.innName),
    };
  }

  const innName = formatDisplayName(baseName);
  return {
    innName,
    usanName: null,
    slug: slugify(innName),
    synonyms: dedupeCaseInsensitive(collectedSynonyms, innName),
  };
}

export function generateDeterministicSourceKey(
  brandName: string,
  manufacturer: string | null,
  dosageForm: string | null,
): string {
  const normBrand = normalizeWhitespace(brandName).toLowerCase();
  const normManufacturer = normalizeWhitespace(manufacturer ?? "").toLowerCase();
  const normDosageForm = normalizeWhitespace(dosageForm ?? "").toLowerCase();

  const digest = crypto
    .createHash("sha256")
    .update(`${normBrand}|${normManufacturer}|${normDosageForm}`)
    .digest("hex")
    .slice(0, 16);

  const brandPart = slugify(brandName).slice(0, 48) || "product";
  return `indeks_obat_2021:${brandPart}:${digest}`;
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

export function assertDataFileExists(filePath: string): void {
  if (!fs.existsSync(filePath)) {
    throw new Error(
      `File data master tidak ditemukan pada path: ${filePath}. Pastikan file sudah tersedia di direktori data_master/ sebelum menjalankan seeding.`,
    );
  }
}

export function loadSeedEnv(): z.infer<typeof seedEnvSchema> {
  const rootDir = process.cwd();
  const envLocalPath = path.join(rootDir, ".env.local");
  const envPath = path.join(rootDir, ".env");

  if (fs.existsSync(envLocalPath)) {
    dotenv.config({ path: envLocalPath, override: false, quiet: true });
  }
  if (fs.existsSync(envPath)) {
    dotenv.config({ path: envPath, override: false, quiet: true });
  }

  const parsed = seedEnvSchema.safeParse({
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL?.trim(),
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY?.trim(),
  });

  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `- ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Konfigurasi environment Supabase belum valid:\n${issues}`);
  }

  if (parsed.data.SUPABASE_SERVICE_ROLE_KEY.startsWith("sbp_")) {
    throw new Error(
      'SUPABASE_SERVICE_ROLE_KEY terdeteksi berawalan "sbp_" (Supabase Personal Access Token / Management API token), bukan Project Secret / service_role API key ("sb_secret_..." atau JWT "eyJ..."). Ambil Secret Key dari Supabase Dashboard -> Project Settings -> API Keys lalu perbarui .env.local.',
    );
  }

  return parsed.data;
}

export function createSeedSupabaseAdminClient(): SupabaseClient {
  const env = loadSeedEnv();
  return createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}

export function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}
