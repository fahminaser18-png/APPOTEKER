import { normalizeWhitespace } from "@/lib/drugs/normalize";

export interface NormalizedDrugIngredient {
  /** Kunci kanonik lowercase berbasis USAN (untuk kolom `drug_a_norm`/`drug_b_norm` di Supabase). */
  norm: string;
  /** Nama tampilan klinis standar Indonesia (INN). */
  displayName: string;
  /** Nama USAN baku untuk kueri referensi Drugs.com / openFDA. */
  usanName: string;
  /** Variasi kata kunci pencarian (dimulai dari USAN). */
  searchTerms: string[];
}

export interface CanonicalInteractionPair {
  drugANorm: string;
  drugBNorm: string;
  drugADisplay: string;
  drugBDisplay: string;
  drugAUsan: string;
  drugBUsan: string;
  drugASearchTerms: string[];
  drugBSearchTerms: string[];
  pairKey: string;
}

interface AliasEntry {
  norm: string;
  displayName: string;
  usanName: string;
  aliases: readonly string[];
  extraSearchTerms?: readonly string[];
}

/**
 * Daftar senyawa garam anorganik / elektrolit yang kation & anionnya
 * merupakan zat aktif inti sehingga DILARANG dipotong oleh salt-stripper.
 */
const PROTECTED_INORGANIC_MAP: Readonly<Record<string, string>> = {
  "sodium chloride": "sodium chloride",
  "natrium klorida": "sodium chloride",
  "nacl": "sodium chloride",
  "potassium chloride": "potassium chloride",
  "kalium klorida": "potassium chloride",
  "kcl": "potassium chloride",
  "calcium carbonate": "calcium carbonate",
  "kalsium karbonat": "calcium carbonate",
  "calcium gluconate": "calcium gluconate",
  "kalsium glukonat": "calcium gluconate",
  "calcium lactate": "calcium lactate",
  "kalsium laktat": "calcium lactate",
  "calcium chloride": "calcium chloride",
  "kalsium klorida": "calcium chloride",
  "calcium citrate": "calcium citrate",
  "magnesium sulfate": "magnesium sulfate",
  "magnesium sulphate": "magnesium sulfate",
  "magnesium sulfat": "magnesium sulfate",
  "magnesium hydroxide": "magnesium hydroxide",
  "magnesium hidroksida": "magnesium hydroxide",
  "magnesium oxide": "magnesium oxide",
  "aluminum hydroxide": "aluminum hydroxide",
  "aluminium hydroxide": "aluminum hydroxide",
  "aluminium hidroksida": "aluminum hydroxide",
  "sodium bicarbonate": "sodium bicarbonate",
  "natrium bikarbonat": "sodium bicarbonate",
  "ferrous sulfate": "ferrous sulfate",
  "ferrous sulphate": "ferrous sulfate",
  "fero sulfat": "ferrous sulfate",
  "ferrous fumarate": "ferrous fumarate",
  "ferrous gluconate": "ferrous gluconate",
  "zinc sulfate": "zinc sulfate",
  "zinc sulphate": "zinc sulfate",
  "zinc sulfat": "zinc sulfate",
  "zink sulfat": "zinc sulfate",
  "zinc oxide": "zinc oxide",
  "lithium carbonate": "lithium carbonate",
  "litium karbonat": "lithium carbonate",
  "lithium citrate": "lithium citrate",
  "barium sulfate": "barium sulfate",
  "potassium iodide": "potassium iodide",
  "potassium citrate": "potassium citrate",
  "sodium citrate": "sodium citrate",
  "sodium fluoride": "sodium fluoride",
  "sodium phosphate": "sodium phosphate",
  "ammonium chloride": "ammonium chloride",
  "silver sulfadiazine": "silver sulfadiazine",
  "bismuth subsalicylate": "bismuth subsalicylate",
  "bismuth subcitrate": "bismuth subcitrate",
  "iron sucrose": "iron sucrose",
  "ferric carboxymaltose": "ferric carboxymaltose",
};

/**
 * Kamus pemetaan INN Indonesia / ejaan lokal / BAN <-> USAN (Drugs.com).
 * Kunci `norm` selalu lowercase USAN agar pasangan lintas ejaan identik.
 */
const DRUG_ALIAS_CATALOG: readonly AliasEntry[] = [
  // --- Wajib (INN <-> USAN utama) ---
  {
    norm: "acetaminophen",
    displayName: "Paracetamol",
    usanName: "Acetaminophen",
    aliases: ["paracetamol", "parasetamol", "acetaminophen", "pct", "apap"],
    extraSearchTerms: ["Paracetamol"],
  },
  {
    norm: "albuterol",
    displayName: "Salbutamol",
    usanName: "Albuterol",
    aliases: ["salbutamol", "albuterol"],
    extraSearchTerms: ["Salbutamol"],
  },
  {
    norm: "epinephrine",
    displayName: "Adrenaline",
    usanName: "Epinephrine",
    aliases: ["adrenaline", "adrenalin", "epinephrine", "epinefrin"],
    extraSearchTerms: ["Adrenaline"],
  },
  {
    norm: "norepinephrine",
    displayName: "Noradrenaline",
    usanName: "Norepinephrine",
    aliases: ["noradrenaline", "noradrenalin", "norepinephrine", "norepinefrin"],
    extraSearchTerms: ["Noradrenaline"],
  },
  {
    norm: "rifampin",
    displayName: "Rifampicin",
    usanName: "Rifampin",
    aliases: ["rifampicin", "rifampisin", "rifampin"],
    extraSearchTerms: ["Rifampicin"],
  },
  {
    norm: "meperidine",
    displayName: "Pethidine",
    usanName: "Meperidine",
    aliases: ["pethidine", "petidin", "meperidine", "meperidin"],
    extraSearchTerms: ["Pethidine"],
  },
  {
    norm: "glyburide",
    displayName: "Glibenclamide",
    usanName: "Glyburide",
    aliases: ["glibenclamide", "glibenklamid", "glibenklamida", "glyburide", "gliburid"],
    extraSearchTerms: ["Glibenclamide"],
  },
  {
    norm: "furosemide",
    displayName: "Furosemide",
    usanName: "Furosemide",
    aliases: ["frusemide", "furosemide", "furosemid"],
  },
  {
    norm: "lidocaine",
    displayName: "Lidocaine",
    usanName: "Lidocaine",
    aliases: ["lignocaine", "lignokain", "lidocaine", "lidokain"],
  },
  {
    norm: "cyclosporine",
    displayName: "Ciclosporin",
    usanName: "Cyclosporine",
    aliases: ["ciclosporin", "siklosporin", "cyclosporine", "cyclosporin"],
    extraSearchTerms: ["Ciclosporin"],
  },
  {
    norm: "amoxicillin",
    displayName: "Amoxicillin",
    usanName: "Amoxicillin",
    aliases: ["amoxycillin", "amoxicillin", "amoksisilin", "amoksisilina"],
  },
  {
    norm: "metamizole",
    displayName: "Metamizole",
    usanName: "Metamizole",
    aliases: [
      "metamizole",
      "metamizol",
      "dipyrone",
      "dipiron",
      "antalgin",
      "methampyrone",
      "metampiron",
    ],
    extraSearchTerms: ["Dipyrone"],
  },
  {
    norm: "chlorpheniramine",
    displayName: "Chlorpheniramine",
    usanName: "Chlorpheniramine",
    aliases: [
      "chlorpheniramine",
      "chlorphenamine",
      "klorfeniramin",
      "klorfenamin",
      "ctm",
    ],
  },

  // --- Obat klinis populer Indonesia <-> USAN ---
  {
    norm: "clavulanic acid",
    displayName: "Clavulanic Acid",
    usanName: "Clavulanic acid",
    aliases: [
      "clavulanic acid",
      "clavulanate",
      "asam klavulanat",
      "klavulanat",
    ],
    extraSearchTerms: ["Clavulanate"],
  },
  {
    norm: "sulfamethoxazole",
    displayName: "Sulfamethoxazole",
    usanName: "Sulfamethoxazole",
    aliases: ["sulfamethoxazole", "sulphamethoxazole", "sulfametoksazol"],
  },
  {
    norm: "trimethoprim",
    displayName: "Trimethoprim",
    usanName: "Trimethoprim",
    aliases: ["trimethoprim", "trimetoprim"],
  },
  {
    norm: "acyclovir",
    displayName: "Aciclovir",
    usanName: "Acyclovir",
    aliases: ["aciclovir", "acyclovir", "asiklovir"],
    extraSearchTerms: ["Aciclovir"],
  },
  {
    norm: "valacyclovir",
    displayName: "Valaciclovir",
    usanName: "Valacyclovir",
    aliases: ["valaciclovir", "valacyclovir", "valasiklovir"],
  },
  {
    norm: "aspirin",
    displayName: "Aspirin",
    usanName: "Aspirin",
    aliases: [
      "aspirin",
      "asetosal",
      "acetylsalicylic acid",
      "asam asetilsalisilat",
      "asa",
    ],
  },
  {
    norm: "diclofenac",
    displayName: "Diclofenac",
    usanName: "Diclofenac",
    aliases: ["diclofenac", "diklofenak"],
  },
  {
    norm: "mefenamic acid",
    displayName: "Mefenamic Acid",
    usanName: "Mefenamic acid",
    aliases: ["mefenamic acid", "asam mefenamat", "mefenamat"],
  },
  {
    norm: "valproic acid",
    displayName: "Valproic Acid",
    usanName: "Valproic acid",
    aliases: ["valproic acid", "asam valproat", "valproate", "valproat", "divalproex"],
  },
  {
    norm: "tranexamic acid",
    displayName: "Tranexamic Acid",
    usanName: "Tranexamic acid",
    aliases: ["tranexamic acid", "asam traneksamat"],
  },
  {
    norm: "folic acid",
    displayName: "Folic Acid",
    usanName: "Folic acid",
    aliases: ["folic acid", "asam folat"],
  },
  {
    norm: "warfarin",
    displayName: "Warfarin",
    usanName: "Warfarin",
    aliases: ["warfarin", "varfarin"],
  },
  {
    norm: "clopidogrel",
    displayName: "Clopidogrel",
    usanName: "Clopidogrel",
    aliases: ["clopidogrel", "klopidogrel"],
  },
  {
    norm: "digoxin",
    displayName: "Digoxin",
    usanName: "Digoxin",
    aliases: ["digoxin", "digoksin"],
  },
  {
    norm: "amiodarone",
    displayName: "Amiodarone",
    usanName: "Amiodarone",
    aliases: ["amiodarone", "amiodaron"],
  },
  {
    norm: "amlodipine",
    displayName: "Amlodipine",
    usanName: "Amlodipine",
    aliases: ["amlodipine", "amlodipin"],
  },
  {
    norm: "nifedipine",
    displayName: "Nifedipine",
    usanName: "Nifedipine",
    aliases: ["nifedipine", "nifedipin"],
  },
  {
    norm: "captopril",
    displayName: "Captopril",
    usanName: "Captopril",
    aliases: ["captopril", "kaptopril"],
  },
  {
    norm: "candesartan",
    displayName: "Candesartan",
    usanName: "Candesartan",
    aliases: ["candesartan", "kandesartan"],
  },
  {
    norm: "hydrochlorothiazide",
    displayName: "Hydrochlorothiazide",
    usanName: "Hydrochlorothiazide",
    aliases: ["hydrochlorothiazide", "hidroklorotiazid", "hct", "hctz"],
  },
  {
    norm: "spironolactone",
    displayName: "Spironolactone",
    usanName: "Spironolactone",
    aliases: ["spironolactone", "spironolakton"],
  },
  {
    norm: "simvastatin",
    displayName: "Simvastatin",
    usanName: "Simvastatin",
    aliases: ["simvastatin", "simvastatina"],
  },
  {
    norm: "atorvastatin",
    displayName: "Atorvastatin",
    usanName: "Atorvastatin",
    aliases: ["atorvastatin"],
  },
  {
    norm: "metformin",
    displayName: "Metformin",
    usanName: "Metformin",
    aliases: ["metformin"],
  },
  {
    norm: "glimepiride",
    displayName: "Glimepiride",
    usanName: "Glimepiride",
    aliases: ["glimepiride", "glimepirid"],
  },
  {
    norm: "gliclazide",
    displayName: "Gliclazide",
    usanName: "Gliclazide",
    aliases: ["gliclazide", "gliklazid"],
  },
  {
    norm: "omeprazole",
    displayName: "Omeprazole",
    usanName: "Omeprazole",
    aliases: ["omeprazole", "omeprazol"],
  },
  {
    norm: "lansoprazole",
    displayName: "Lansoprazole",
    usanName: "Lansoprazole",
    aliases: ["lansoprazole", "lansoprazol"],
  },
  {
    norm: "pantoprazole",
    displayName: "Pantoprazole",
    usanName: "Pantoprazole",
    aliases: ["pantoprazole", "pantoprazol"],
  },
  {
    norm: "esomeprazole",
    displayName: "Esomeprazole",
    usanName: "Esomeprazole",
    aliases: ["esomeprazole", "esomeprazol"],
  },
  {
    norm: "ranitidine",
    displayName: "Ranitidine",
    usanName: "Ranitidine",
    aliases: ["ranitidine", "ranitidin"],
  },
  {
    norm: "famotidine",
    displayName: "Famotidine",
    usanName: "Famotidine",
    aliases: ["famotidine", "famotidin"],
  },
  {
    norm: "sucralfate",
    displayName: "Sucralfate",
    usanName: "Sucralfate",
    aliases: ["sucralfate", "sukralfat"],
  },
  {
    norm: "domperidone",
    displayName: "Domperidone",
    usanName: "Domperidone",
    aliases: ["domperidone", "domperidon"],
  },
  {
    norm: "metoclopramide",
    displayName: "Metoclopramide",
    usanName: "Metoclopramide",
    aliases: ["metoclopramide", "metoklopramid"],
  },
  {
    norm: "ciprofloxacin",
    displayName: "Ciprofloxacin",
    usanName: "Ciprofloxacin",
    aliases: ["ciprofloxacin", "siprofloksasin"],
  },
  {
    norm: "levofloxacin",
    displayName: "Levofloxacin",
    usanName: "Levofloxacin",
    aliases: ["levofloxacin", "levofloksasin"],
  },
  {
    norm: "azithromycin",
    displayName: "Azithromycin",
    usanName: "Azithromycin",
    aliases: ["azithromycin", "azitromisin"],
  },
  {
    norm: "clarithromycin",
    displayName: "Clarithromycin",
    usanName: "Clarithromycin",
    aliases: ["clarithromycin", "klaritromisin"],
  },
  {
    norm: "erythromycin",
    displayName: "Erythromycin",
    usanName: "Erythromycin",
    aliases: ["erythromycin", "eritromisin"],
  },
  {
    norm: "cefadroxil",
    displayName: "Cefadroxil",
    usanName: "Cefadroxil",
    aliases: ["cefadroxil", "sefadroksil"],
  },
  {
    norm: "cefixime",
    displayName: "Cefixime",
    usanName: "Cefixime",
    aliases: ["cefixime", "sefiksim"],
  },
  {
    norm: "ceftriaxone",
    displayName: "Ceftriaxone",
    usanName: "Ceftriaxone",
    aliases: ["ceftriaxone", "seftriakson"],
  },
  {
    norm: "cephalexin",
    displayName: "Cefalexin",
    usanName: "Cephalexin",
    aliases: ["cephalexin", "cefalexin", "sefaleksin"],
    extraSearchTerms: ["Cefalexin"],
  },
  {
    norm: "doxycycline",
    displayName: "Doxycycline",
    usanName: "Doxycycline",
    aliases: ["doxycycline", "doksisiklin"],
  },
  {
    norm: "clindamycin",
    displayName: "Clindamycin",
    usanName: "Clindamycin",
    aliases: ["clindamycin", "klindamisin"],
  },
  {
    norm: "chloramphenicol",
    displayName: "Chloramphenicol",
    usanName: "Chloramphenicol",
    aliases: ["chloramphenicol", "kloramfenikol"],
  },
  {
    norm: "metronidazole",
    displayName: "Metronidazole",
    usanName: "Metronidazole",
    aliases: ["metronidazole", "metronidazol"],
  },
  {
    norm: "fluconazole",
    displayName: "Fluconazole",
    usanName: "Fluconazole",
    aliases: ["fluconazole", "flukonazol"],
  },
  {
    norm: "ketoconazole",
    displayName: "Ketoconazole",
    usanName: "Ketoconazole",
    aliases: ["ketoconazole", "ketokonazol"],
  },
  {
    norm: "itraconazole",
    displayName: "Itraconazole",
    usanName: "Itraconazole",
    aliases: ["itraconazole", "itrakonazol"],
  },
  {
    norm: "isoniazid",
    displayName: "Isoniazid",
    usanName: "Isoniazid",
    aliases: ["isoniazid", "inh"],
  },
  {
    norm: "pyrazinamide",
    displayName: "Pyrazinamide",
    usanName: "Pyrazinamide",
    aliases: ["pyrazinamide", "pirazinamid"],
  },
  {
    norm: "ethambutol",
    displayName: "Ethambutol",
    usanName: "Ethambutol",
    aliases: ["ethambutol", "etambutol"],
  },
  {
    norm: "dexamethasone",
    displayName: "Dexamethasone",
    usanName: "Dexamethasone",
    aliases: ["dexamethasone", "deksametason"],
  },
  {
    norm: "methylprednisolone",
    displayName: "Methylprednisolone",
    usanName: "Methylprednisolone",
    aliases: ["methylprednisolone", "metilprednisolon"],
  },
  {
    norm: "prednisone",
    displayName: "Prednisone",
    usanName: "Prednisone",
    aliases: ["prednisone", "prednison"],
  },
  {
    norm: "prednisolone",
    displayName: "Prednisolone",
    usanName: "Prednisolone",
    aliases: ["prednisolone", "prednisolon"],
  },
  {
    norm: "hydrocortisone",
    displayName: "Hydrocortisone",
    usanName: "Hydrocortisone",
    aliases: ["hydrocortisone", "hidrokortison"],
  },
  {
    norm: "cetirizine",
    displayName: "Cetirizine",
    usanName: "Cetirizine",
    aliases: ["cetirizine", "cetirizin", "setirizin"],
  },
  {
    norm: "loratadine",
    displayName: "Loratadine",
    usanName: "Loratadine",
    aliases: ["loratadine", "loratadin"],
  },
  {
    norm: "diphenhydramine",
    displayName: "Diphenhydramine",
    usanName: "Diphenhydramine",
    aliases: ["diphenhydramine", "difenhidramin"],
  },
  {
    norm: "allopurinol",
    displayName: "Allopurinol",
    usanName: "Allopurinol",
    aliases: ["allopurinol", "alopurinol"],
  },
  {
    norm: "colchicine",
    displayName: "Colchicine",
    usanName: "Colchicine",
    aliases: ["colchicine", "kolkisin"],
  },
  {
    norm: "phenytoin",
    displayName: "Phenytoin",
    usanName: "Phenytoin",
    aliases: ["phenytoin", "fenitoin"],
  },
  {
    norm: "carbamazepine",
    displayName: "Carbamazepine",
    usanName: "Carbamazepine",
    aliases: ["carbamazepine", "karbamazepin"],
  },
  {
    norm: "phenobarbital",
    displayName: "Phenobarbital",
    usanName: "Phenobarbital",
    aliases: ["phenobarbital", "phenobarbitone", "fenobarbital"],
  },
  {
    norm: "amitriptyline",
    displayName: "Amitriptyline",
    usanName: "Amitriptyline",
    aliases: ["amitriptyline", "amitriptilin"],
  },
  {
    norm: "fluoxetine",
    displayName: "Fluoxetine",
    usanName: "Fluoxetine",
    aliases: ["fluoxetine", "fluoksetin"],
  },
  {
    norm: "sertraline",
    displayName: "Sertraline",
    usanName: "Sertraline",
    aliases: ["sertraline", "sertralin"],
  },
  {
    norm: "theophylline",
    displayName: "Theophylline",
    usanName: "Theophylline",
    aliases: ["theophylline", "teofilin"],
  },
  {
    norm: "acetylcysteine",
    displayName: "Acetylcysteine",
    usanName: "Acetylcysteine",
    aliases: ["acetylcysteine", "asetilsistein", "n-acetylcysteine", "nac"],
  },
  {
    norm: "ambroxol",
    displayName: "Ambroxol",
    usanName: "Ambroxol",
    aliases: ["ambroxol", "ambroksol"],
  },
  {
    norm: "dextromethorphan",
    displayName: "Dextromethorphan",
    usanName: "Dextromethorphan",
    aliases: ["dextromethorphan", "dekstrometorfan", "dmp"],
  },
  {
    norm: "guaifenesin",
    displayName: "Guaifenesin",
    usanName: "Guaifenesin",
    aliases: ["guaifenesin", "glyceryl guaiacolate", "gliseril guaiakolat", "gg"],
  },
  {
    norm: "pseudoephedrine",
    displayName: "Pseudoephedrine",
    usanName: "Pseudoephedrine",
    aliases: ["pseudoephedrine", "pseudoefedrin"],
  },
  {
    norm: "phenylephrine",
    displayName: "Phenylephrine",
    usanName: "Phenylephrine",
    aliases: ["phenylephrine", "fenilefrin"],
  },
  {
    norm: "caffeine",
    displayName: "Caffeine",
    usanName: "Caffeine",
    aliases: ["caffeine", "kafein", "kofein"],
  },
  {
    norm: "codeine",
    displayName: "Codeine",
    usanName: "Codeine",
    aliases: ["codeine", "kodein"],
  },
  {
    norm: "morphine",
    displayName: "Morphine",
    usanName: "Morphine",
    aliases: ["morphine", "morfin"],
  },
  {
    norm: "levothyroxine",
    displayName: "Levothyroxine",
    usanName: "Levothyroxine",
    aliases: ["levothyroxine", "levotiroksin", "thyroxine"],
  },
  {
    norm: "methotrexate",
    displayName: "Methotrexate",
    usanName: "Methotrexate",
    aliases: ["methotrexate", "metotreksat", "mtx"],
  },
  {
    norm: "azathioprine",
    displayName: "Azathioprine",
    usanName: "Azathioprine",
    aliases: ["azathioprine", "azatioprin"],
  },
  {
    norm: "tacrolimus",
    displayName: "Tacrolimus",
    usanName: "Tacrolimus",
    aliases: ["tacrolimus", "takrolimus"],
  },
  {
    norm: "isosorbide dinitrate",
    displayName: "Isosorbide Dinitrate",
    usanName: "Isosorbide dinitrate",
    aliases: ["isosorbide dinitrate", "isosorbid dinitrat", "isdn"],
  },
  {
    norm: "isosorbide mononitrate",
    displayName: "Isosorbide Mononitrate",
    usanName: "Isosorbide mononitrate",
    aliases: ["isosorbide mononitrate", "isosorbid mononitrat", "ismn"],
  },
  {
    norm: "nitroglycerin",
    displayName: "Nitroglycerin",
    usanName: "Nitroglycerin",
    aliases: ["nitroglycerin", "nitrogliserin", "glyceryl trinitrate", "gtn"],
  },
  {
    norm: "trihexyphenidyl",
    displayName: "Trihexyphenidyl",
    usanName: "Trihexyphenidyl",
    aliases: ["trihexyphenidyl", "triheksifenidil", "benzhexol", "thp"],
  },
  {
    norm: "scopolamine",
    displayName: "Hyoscine",
    usanName: "Scopolamine",
    aliases: ["hyoscine", "hiosin", "scopolamine"],
    extraSearchTerms: ["Hyoscine"],
  },
];

const ALIAS_LOOKUP = new Map<string, AliasEntry>();
for (const entry of DRUG_ALIAS_CATALOG) {
  ALIAS_LOOKUP.set(entry.norm, entry);
  for (const alias of entry.aliases) {
    ALIAS_LOOKUP.set(alias.toLowerCase(), entry);
  }
}

/**
 * Daftar kombinasi obat teks populer yang dipecah otomatis menjadi zat aktif tunggal.
 */
const NAMED_COMBINATION_MAP: Readonly<Record<string, readonly string[]>> = {
  // Cotrimoxazole
  cotrimoxazole: ["sulfamethoxazole", "trimethoprim"],
  cotrimoxazol: ["sulfamethoxazole", "trimethoprim"],
  cotrimoksazol: ["sulfamethoxazole", "trimethoprim"],
  "co-trimoxazole": ["sulfamethoxazole", "trimethoprim"],
  "co trimoxazole": ["sulfamethoxazole", "trimethoprim"],
  "co-trimoksazol": ["sulfamethoxazole", "trimethoprim"],
  "co trimoksazol": ["sulfamethoxazole", "trimethoprim"],
  "co-trimoxazol": ["sulfamethoxazole", "trimethoprim"],
  kotrimoksazol: ["sulfamethoxazole", "trimethoprim"],
  kotrimoksazole: ["sulfamethoxazole", "trimethoprim"],
  kotrimoxazol: ["sulfamethoxazole", "trimethoprim"],
  kotrimoxazole: ["sulfamethoxazole", "trimethoprim"],
  "sulfamethoxazole trimethoprim": ["sulfamethoxazole", "trimethoprim"],
  "trimethoprim sulfamethoxazole": ["sulfamethoxazole", "trimethoprim"],
  "sulfametoksazol trimetoprim": ["sulfamethoxazole", "trimethoprim"],
  "trimetoprim sulfametoksazol": ["sulfamethoxazole", "trimethoprim"],
  "tmp-smx": ["sulfamethoxazole", "trimethoprim"],
  "tmp smx": ["sulfamethoxazole", "trimethoprim"],
  "smx-tmp": ["sulfamethoxazole", "trimethoprim"],
  bactrim: ["sulfamethoxazole", "trimethoprim"],
  sanprima: ["sulfamethoxazole", "trimethoprim"],
  primadex: ["sulfamethoxazole", "trimethoprim"],
  // Amoxicillin + Clavulanic Acid
  "amoxicillin clavulanate": ["amoxicillin", "clavulanic acid"],
  "amoxicillin-clavulanate": ["amoxicillin", "clavulanic acid"],
  "amoxicillin clavulanic acid": ["amoxicillin", "clavulanic acid"],
  "amoxycillin clavulanate": ["amoxicillin", "clavulanic acid"],
  "amoxycillin clavulanic acid": ["amoxicillin", "clavulanic acid"],
  "amoksisilin klavulanat": ["amoxicillin", "clavulanic acid"],
  "amoksisilin asam klavulanat": ["amoxicillin", "clavulanic acid"],
  "co-amoxiclav": ["amoxicillin", "clavulanic acid"],
  "co amoxiclav": ["amoxicillin", "clavulanic acid"],
  coamoxiclav: ["amoxicillin", "clavulanic acid"],
  "ko-amoksiklav": ["amoxicillin", "clavulanic acid"],
  koamoksiklav: ["amoxicillin", "clavulanic acid"],
  amoxiclav: ["amoxicillin", "clavulanic acid"],
  amoxyclav: ["amoxicillin", "clavulanic acid"],
  amoksiklav: ["amoxicillin", "clavulanic acid"],
  augmentin: ["amoxicillin", "clavulanic acid"],
  claneksi: ["amoxicillin", "clavulanic acid"],
  // Beta-lactam + inhibitor lain
  "ampicillin sulbactam": ["ampicillin", "sulbactam"],
  "ampicillin-sulbactam": ["ampicillin", "sulbactam"],
  sultamicillin: ["ampicillin", "sulbactam"],
  "piperacillin tazobactam": ["piperacillin", "tazobactam"],
  "piperacillin-tazobactam": ["piperacillin", "tazobactam"],
  "pip-tazo": ["piperacillin", "tazobactam"],
  "cefoperazone sulbactam": ["cefoperazone", "sulbactam"],
  "cefoperazone-sulbactam": ["cefoperazone", "sulbactam"],
  "imipenem cilastatin": ["imipenem", "cilastatin"],
  "imipenem-cilastatin": ["imipenem", "cilastatin"],
  // Kardiovaskular / Metabolik / Pernapasan populer
  "sacubitril valsartan": ["sacubitril", "valsartan"],
  "sacubitril-valsartan": ["sacubitril", "valsartan"],
  "amlodipine valsartan": ["amlodipine", "valsartan"],
  "losartan hct": ["losartan", "hydrochlorothiazide"],
  "losartan hydrochlorothiazide": ["losartan", "hydrochlorothiazide"],
  "valsartan hct": ["valsartan", "hydrochlorothiazide"],
  "valsartan hydrochlorothiazide": ["valsartan", "hydrochlorothiazide"],
  "irbesartan hct": ["irbesartan", "hydrochlorothiazide"],
  "irbesartan hydrochlorothiazide": ["irbesartan", "hydrochlorothiazide"],
  "candesartan hct": ["candesartan", "hydrochlorothiazide"],
  "candesartan hydrochlorothiazide": ["candesartan", "hydrochlorothiazide"],
  "telmisartan hct": ["telmisartan", "hydrochlorothiazide"],
  "telmisartan hydrochlorothiazide": ["telmisartan", "hydrochlorothiazide"],
  "metformin glibenclamide": ["glyburide", "metformin"],
  "glibenclamide metformin": ["glyburide", "metformin"],
  "glyburide metformin": ["glyburide", "metformin"],
  "metformin glimepiride": ["glimepiride", "metformin"],
  "metformin sitagliptin": ["metformin", "sitagliptin"],
  "metformin vildagliptin": ["metformin", "vildagliptin"],
  "budesonide formoterol": ["budesonide", "formoterol"],
  "fluticasone salmeterol": ["fluticasone", "salmeterol"],
  "ipratropium salbutamol": ["albuterol", "ipratropium"],
  "ipratropium albuterol": ["albuterol", "ipratropium"],
  combivent: ["albuterol", "ipratropium"],
  "carbidopa levodopa": ["carbidopa", "levodopa"],
  "levodopa carbidopa": ["carbidopa", "levodopa"],
  "co-careldopa": ["carbidopa", "levodopa"],
  "levodopa benserazide": ["benserazide", "levodopa"],
  "co-beneldopa": ["benserazide", "levodopa"],
  // Analgesik & OAT kombinasi
  "paracetamol caffeine": ["acetaminophen", "caffeine"],
  "parasetamol kafein": ["acetaminophen", "caffeine"],
  "paracetamol tramadol": ["acetaminophen", "tramadol"],
  "tramadol paracetamol": ["acetaminophen", "tramadol"],
  "tramadol acetaminophen": ["acetaminophen", "tramadol"],
  "paracetamol codeine": ["acetaminophen", "codeine"],
  "co-codamol": ["acetaminophen", "codeine"],
  "paracetamol ibuprofen": ["acetaminophen", "ibuprofen"],
  "4fdc": ["ethambutol", "isoniazid", "pyrazinamide", "rifampin"],
  "oat 4fdc": ["ethambutol", "isoniazid", "pyrazinamide", "rifampin"],
  rhze: ["ethambutol", "isoniazid", "pyrazinamide", "rifampin"],
  hrze: ["ethambutol", "isoniazid", "pyrazinamide", "rifampin"],
  "2fdc": ["isoniazid", "rifampin"],
  "oat 2fdc": ["isoniazid", "rifampin"],
  // Antasida standar Formularium Nasional / DOEN Indonesia
  antasida: ["aluminum hydroxide", "magnesium hydroxide"],
  "antasida doen": ["aluminum hydroxide", "magnesium hydroxide"],
};

// ============================================================================
// Pencocokan Fonetik Indonesia <-> Inggris & Fuzzy Aman (Tanpa False Positive)
// ============================================================================

export function toPhoneticDrugKey(raw: string): string {
  const cleaned = normalizeWhitespace(
    raw
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[-_]+/g, " "),
  );
  if (!cleaned) return "";

  return cleaned
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => {
      let w = word
        .replace(/ks/g, "x")
        .replace(/ph/g, "f")
        .replace(/th/g, "t")
        .replace(/ch/g, "k")
        .replace(/c(?=[eiy])/g, "s")
        .replace(/c/g, "k")
        .replace(/z/g, "s")
        .replace(/y/g, "i")
        .replace(/([a-z])\1+/g, "$1");
      if (w.length >= 5 && (w.endsWith("e") || w.endsWith("a"))) {
        w = w.slice(0, -1);
      }
      return w;
    })
    .join(" ");
}

function toCompactPhoneticKey(raw: string): string {
  return toPhoneticDrugKey(raw).replace(/\s+/g, "");
}

function levenshteinBounded(a: string, b: string, maxDist: number): number {
  const lenA = a.length;
  const lenB = b.length;
  if (a === b) return 0;
  if (Math.abs(lenA - lenB) > maxDist) return maxDist + 1;

  let prev = Array.from({ length: lenB + 1 }, (_, j) => j);
  let curr = new Array<number>(lenB + 1);

  for (let i = 1; i <= lenA; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    const chA = a.charCodeAt(i - 1);
    for (let j = 1; j <= lenB; j++) {
      const cost = chA === b.charCodeAt(j - 1) ? 0 : 1;
      const val = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
    const swap = prev;
    prev = curr;
    curr = swap;
  }

  return prev[lenB];
}

// Indeks fonetik unik (otomatis menolak kunci yang ambigu lintas 2 zat aktif berbeda)
const PHONETIC_ALIAS_LOOKUP = new Map<string, AliasEntry | null>();
const PHONETIC_ALIAS_CANDIDATES: Array<{
  compactKey: string;
  entry: AliasEntry;
}> = [];

for (const entry of DRUG_ALIAS_CATALOG) {
  const terms = new Set([entry.norm, entry.displayName, entry.usanName, ...entry.aliases]);
  const seenForEntry = new Set<string>();
  for (const term of terms) {
    for (const key of [toPhoneticDrugKey(term), toCompactPhoneticKey(term)]) {
      if (key.length < 4) continue;
      if (!seenForEntry.has(key)) {
        seenForEntry.add(key);
        const existing = PHONETIC_ALIAS_LOOKUP.get(key);
        if (existing === undefined) {
          PHONETIC_ALIAS_LOOKUP.set(key, entry);
        } else if (existing !== null && existing.norm !== entry.norm) {
          PHONETIC_ALIAS_LOOKUP.set(key, null);
        }
      }
    }
    const compact = toCompactPhoneticKey(term);
    if (compact.length >= 6) {
      PHONETIC_ALIAS_CANDIDATES.push({ compactKey: compact, entry });
    }
  }
}

const PHONETIC_COMBO_LOOKUP = new Map<string, readonly string[] | null>();
const PHONETIC_COMBO_CANDIDATES: Array<{
  compactKey: string;
  parts: readonly string[];
  canonicalSig: string;
}> = [];

for (const [rawKey, parts] of Object.entries(NAMED_COMBINATION_MAP)) {
  const sig = [...parts].sort().join("::");
  for (const key of [toPhoneticDrugKey(rawKey), toCompactPhoneticKey(rawKey)]) {
    if (key.length < 4) continue;
    const existing = PHONETIC_COMBO_LOOKUP.get(key);
    if (existing === undefined) {
      PHONETIC_COMBO_LOOKUP.set(key, parts);
    } else if (
      existing !== null &&
      [...existing].sort().join("::") !== sig
    ) {
      PHONETIC_COMBO_LOOKUP.set(key, null);
    }
  }
  const compact = toCompactPhoneticKey(rawKey);
  if (compact.length >= 6) {
    PHONETIC_COMBO_CANDIDATES.push({ compactKey: compact, parts, canonicalSig: sig });
  }
}

function findFuzzyAliasEntry(cleanedLower: string): AliasEntry | null {
  const compact = toCompactPhoneticKey(cleanedLower);
  if (compact.length < 6) return null;

  const maxDist = compact.length >= 9 ? 2 : 1;
  let bestDist = maxDist + 1;
  let bestEntry: AliasEntry | null = null;
  let tied = false;

  for (const candidate of PHONETIC_ALIAS_CANDIDATES) {
    if (candidate.compactKey[0] !== compact[0]) continue;
    const maxLen = Math.max(compact.length, candidate.compactKey.length);
    const dist = levenshteinBounded(compact, candidate.compactKey, maxDist);
    if (dist > maxDist || dist / maxLen > 0.2) continue;

    if (dist < bestDist) {
      bestDist = dist;
      bestEntry = candidate.entry;
      tied = false;
    } else if (dist === bestDist && bestEntry && bestEntry.norm !== candidate.entry.norm) {
      tied = true;
    }
  }

  return tied ? null : bestEntry;
}

function findFuzzyCombination(cleanedLower: string): readonly string[] | null {
  const compact = toCompactPhoneticKey(cleanedLower);
  if (compact.length < 6) return null;

  const maxDist = compact.length >= 9 ? 2 : 1;
  let bestDist = maxDist + 1;
  let bestParts: readonly string[] | null = null;
  let bestSig: string | null = null;
  let tied = false;

  for (const candidate of PHONETIC_COMBO_CANDIDATES) {
    if (candidate.compactKey[0] !== compact[0]) continue;
    const maxLen = Math.max(compact.length, candidate.compactKey.length);
    const dist = levenshteinBounded(compact, candidate.compactKey, maxDist);
    if (dist > maxDist || dist / maxLen > 0.2) continue;

    if (dist < bestDist) {
      bestDist = dist;
      bestParts = candidate.parts;
      bestSig = candidate.canonicalSig;
      tied = false;
    } else if (dist === bestDist && bestSig && bestSig !== candidate.canonicalSig) {
      tied = true;
    }
  }

  return tied ? null : bestParts;
}

const MULTI_WORD_SALT_SUFFIXES: readonly string[] = [
  "disodium phosphate",
  "sodium phosphate",
  "sodium succinate",
  "sodium carbonate",
  "sodium citrate",
  "sodium benzoate",
  "potassium clavulanate",
  "calcium dihydrate",
  "calcium trihydrate",
  "hydrochloride monohydrate",
  "hydrochloride dihydrate",
  "sodium monohydrate",
  "sodium dihydrate",
  "sodium trihydrate",
  "maleate monohydrate",
];

const SINGLE_WORD_SALT_SUFFIXES = new Set<string>([
  "dihydrochloride",
  "hydrochloride",
  "hidroklorida",
  "di-hcl",
  "hcl",
  "hydrobromide",
  "hidrobromida",
  "hbr",
  "sodium",
  "natrium",
  "disodium",
  "trisodium",
  "monosodium",
  "potassium",
  "kalium",
  "dipotassium",
  "calcium",
  "kalsium",
  "maleate",
  "maleat",
  "besylate",
  "besilate",
  "besilat",
  "tartrate",
  "bitartrate",
  "tartrat",
  "fumarate",
  "hemifumarate",
  "fumarat",
  "mesylate",
  "mesilate",
  "mesilat",
  "tosylate",
  "tosilate",
  "tosilat",
  "citrate",
  "sitrat",
  "succinate",
  "suksinat",
  "sulfate",
  "sulphate",
  "sulfat",
  "phosphate",
  "fosfat",
  "acetate",
  "asetat",
  "propionate",
  "dipropionate",
  "furoate",
  "valerate",
  "butyrate",
  "acetonide",
  "benzoate",
  "benzoat",
  "gluconate",
  "glukonat",
  "lactate",
  "laktat",
  "nitrate",
  "nitrat",
  "bromide",
  "bromida",
  "chloride",
  "klorida",
  "iodide",
  "iodida",
  "oxalate",
  "pamoate",
  "embonate",
  "stearate",
  "estolate",
  "ethylsuccinate",
  "lactobionate",
  "axetil",
  "proxetil",
  "medoxomil",
  "cilexetil",
  "pivoxil",
  "olamine",
  "tromethamine",
  "trometamol",
  "meglumine",
  "diethylamine",
  "erbumine",
  "arginine",
  "lysine",
  "monohydrate",
  "monohidrat",
  "dihydrate",
  "dihidrat",
  "trihydrate",
  "trihidrat",
  "hemihydrate",
  "sesquihydrate",
  "anhydrous",
  "anhidrat",
  "hydrate",
  "hidrat",
]);

const SALT_PREFIXES = new Set<string>([
  "natrium",
  "kalium",
  "kalsium",
  "sodium",
  "potassium",
  "calcium",
]);

const DOSAGE_FORM_TOKENS = new Set<string>([
  "tablet",
  "tablets",
  "tab",
  "kaplet",
  "caplet",
  "kapsul",
  "capsule",
  "caps",
  "sirup",
  "syrup",
  "suspensi",
  "suspension",
  "injeksi",
  "injection",
  "inj",
  "infus",
  "infusion",
  "tetes",
  "drops",
  "drop",
  "krim",
  "cream",
  "salep",
  "ointment",
  "gel",
  "emulgel",
  "supositoria",
  "suppository",
  "inhaler",
  "aerosol",
  "nebule",
  "nebules",
  "serbuk",
  "powder",
  "sachet",
  "oral",
  "topikal",
  "topical",
  "iv",
  "im",
  "sc",
  "forte",
  "sr",
  "xr",
  "er",
  "cr",
  "dr",
  "odt",
  "mr",
  "retard",
  "depot",
  "salut",
  "selaput",
  "enterik",
  "kunyah",
  "chewable",
  "effervescent",
  "kering",
  "dry",
]);

const STRENGTH_UNIT_REGEX =
  /\b\d+(?:[.,]\d+)?(?:\s*\/\s*\d+(?:[.,]\d+)?)*\s*(?:mg|mcg|ug|µg|g|gr|gram|grams|iu|ui|ml|l|meq|mmol|%)(?:\s*\/\s*\d*(?:[.,]\d+)?\s*(?:ml|g|l|jam|hr|h))?(?=\s|$|[),;+])/gi;

function toTitleCasePhrase(text: string): string {
  return text
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(" ");
}

/**
 * Membersihkan kekuatan sediaan (mis. "500 mg", "0.9%"), kurung metadata dosis,
 * dan bentuk sediaan (tablet, kapsul, forte, dll.) tanpa merusak nama zat aktif inti.
 */
function cleanDosageAndForm(raw: string): string {
  let cleaned = normalizeWhitespace(
    raw
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase(),
  );

  // Hapus kurung yang hanya berisi angka/kekuatan/garam/sediaan, mis. "(500 mg)" atau "(HCl)"
  cleaned = cleaned.replace(/\(([^)]*)\)/g, (full, inner: string) => {
    const t = inner.trim();
    if (!t) return " ";
    if (
      /^\d/.test(t) ||
      STRENGTH_UNIT_REGEX.test(t) ||
      SINGLE_WORD_SALT_SUFFIXES.has(t) ||
      DOSAGE_FORM_TOKENS.has(t)
    ) {
      STRENGTH_UNIT_REGEX.lastIndex = 0;
      return " ";
    }
    STRENGTH_UNIT_REGEX.lastIndex = 0;
    return ` ${t} `;
  });

  // Hapus kekuatan sediaan beserta satuannya (mis. "500 mg", "125 mg/5 mL", "0.9%")
  cleaned = cleaned.replace(STRENGTH_UNIT_REGEX, " ");

  // Bersihkan tanda baca ujung
  cleaned = normalizeWhitespace(
    cleaned.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, ""),
  );

  // Buang token bentuk sediaan dari ekor jika masih tersisa minimal 1 token
  const tokens = cleaned.split(/\s+/).filter(Boolean);
  while (tokens.length > 1 && DOSAGE_FORM_TOKENS.has(tokens[tokens.length - 1])) {
    tokens.pop();
  }

  return tokens.join(" ").trim();
}

const MAX_SALT_NORMALIZATION_ITERATIONS = 5;

/**
 * Membersihkan bentuk garam farmasi organik (hydrochloride, sodium, maleate,
 * besylate, tartrate, fumarate, potassium, calcium, mesylate, hidrat, dll.)
 * sambil menjaga keutuhan garam anorganik (Sodium Chloride, Calcium Carbonate, dll.).
 */
export function stripPharmaceuticalSalts(raw: string): string {
  let current = raw;

  // Iterasi hingga titik tetap agar pola seperti "<drug> <form/release> <salt>"
  // bersifat idempoten pada pemanggilan ulang (mis. "Metformin ER HCl" -> "metformin").
  for (let i = 0; i < MAX_SALT_NORMALIZATION_ITERATIONS; i++) {
    const prev = current;
    const base = cleanDosageAndForm(current);
    if (!base) return "";

    const protectedBase = PROTECTED_INORGANIC_MAP[base];
    if (protectedBase) {
      return protectedBase;
    }

    current = base;

    // 1. Bersihkan sufiks garam multi-kata
    let changed = true;
    while (changed) {
      changed = false;
      for (const suffix of MULTI_WORD_SALT_SUFFIXES) {
        if (current.endsWith(` ${suffix}`)) {
          const candidate = current.slice(0, -(suffix.length + 1)).trim();
          if (candidate.length >= 2) {
            current = candidate;
            changed = true;
            break;
          }
        }
      }
    }

    // 2. Bersihkan sufiks garam tunggal dari belakang
    const tokens = current.split(/\s+/).filter(Boolean);
    while (tokens.length > 1) {
      const last = tokens[tokens.length - 1];
      if (SINGLE_WORD_SALT_SUFFIXES.has(last)) {
        const candidate = tokens.slice(0, -1).join(" ");
        if (PROTECTED_INORGANIC_MAP[current]) {
          return PROTECTED_INORGANIC_MAP[current];
        }
        if (candidate.length >= 2) {
          tokens.pop();
          current = candidate;
          continue;
        }
      }
      break;
    }

    // 3. Bersihkan prefiks kation gaya Indonesia/Inggris (mis. "Natrium Diklofenak", "Kalium Diklofenak")
    // HANYA bila bukan garam anorganik terlindungi dan masih tersisa zat aktif valid.
    if (tokens.length > 1 && SALT_PREFIXES.has(tokens[0])) {
      const fullNow = tokens.join(" ");
      if (!PROTECTED_INORGANIC_MAP[fullNow]) {
        const rest = tokens.slice(1).join(" ");
        if (rest.length >= 3 && !SINGLE_WORD_SALT_SUFFIXES.has(rest)) {
          tokens.shift();
          current = rest;
        }
      }
    }

    current = normalizeWhitespace(current);
    const protectedCurrent = PROTECTED_INORGANIC_MAP[current];
    if (protectedCurrent) {
      return protectedCurrent;
    }

    if (current === prev) {
      break;
    }
  }

  return PROTECTED_INORGANIC_MAP[current] ?? current;
}

function toNormalizedFromEntry(entry: AliasEntry): NormalizedDrugIngredient {
  const terms = Array.from(
    new Set([entry.usanName, ...(entry.extraSearchTerms ?? [])]),
  );
  return {
    norm: entry.norm,
    displayName: entry.displayName,
    usanName: entry.usanName,
    searchTerms: terms,
  };
}

function lookupAliasEntry(cleanedLower: string): AliasEntry | null {
  const direct = ALIAS_LOOKUP.get(cleanedLower);
  if (direct) return direct;

  const spaceVariant = cleanedLower.replace(/-/g, " ");
  const bySpace = ALIAS_LOOKUP.get(spaceVariant);
  if (bySpace) return bySpace;

  const phonetic = PHONETIC_ALIAS_LOOKUP.get(toPhoneticDrugKey(cleanedLower));
  if (phonetic) return phonetic;

  const compactPhonetic = PHONETIC_ALIAS_LOOKUP.get(
    toCompactPhoneticKey(cleanedLower),
  );
  if (compactPhonetic) return compactPhonetic;

  return findFuzzyAliasEntry(cleanedLower);
}

/**
 * Menormalisasi satu nama zat aktif tunggal menjadi bentuk kanonik USAN (untuk
 * kunci tabel `drug_interactions` & pencarian Drugs.com) serta nama tampilan INN.
 * Mendukung ejaan Indonesia/Inggris (fonetik) dan typo ringan aman.
 */
export function normalizeDrugIngredient(
  raw: string,
): NormalizedDrugIngredient | null {
  const cleaned = stripPharmaceuticalSalts(raw);
  if (!cleaned || cleaned.length < 2 || !/[a-z]{2}/i.test(cleaned)) {
    return null;
  }

  const matched = lookupAliasEntry(cleaned);
  if (matched) {
    return toNormalizedFromEntry(matched);
  }

  const norm = cleaned.toLowerCase();
  const titled = toTitleCasePhrase(norm);
  return {
    norm,
    displayName: titled,
    usanName: titled,
    searchTerms: [titled],
  };
}

function lookupNamedCombination(cleanedLower: string): readonly string[] | null {
  const exact = NAMED_COMBINATION_MAP[cleanedLower];
  if (exact) return exact;

  const hyphenToSpace = normalizeWhitespace(cleanedLower.replace(/-/g, " "));
  const bySpace = NAMED_COMBINATION_MAP[hyphenToSpace];
  if (bySpace) return bySpace;

  const phonetic = PHONETIC_COMBO_LOOKUP.get(toPhoneticDrugKey(cleanedLower));
  if (phonetic) return phonetic;

  const compactPhonetic = PHONETIC_COMBO_LOOKUP.get(
    toCompactPhoneticKey(cleanedLower),
  );
  if (compactPhonetic) return compactPhonetic;

  return findFuzzyCombination(cleanedLower);
}

/**
 * Mengembalikan `true` bila nama teks manual sudah dikenali secara deterministik
 * oleh kamus alias INN/USAN atau peta kombinasi populer (sehingga tidak perlu
 * pencarian ulang ke katalog/RxNav).
 */
export function isRecognizedLocalDrugName(raw: string): boolean {
  const trimmed = normalizeWhitespace(raw);
  if (!trimmed) return false;

  const baseCleaned = cleanDosageAndForm(trimmed);
  if (lookupNamedCombination(baseCleaned)) return true;

  const saltStripped = stripPharmaceuticalSalts(trimmed);
  if (lookupNamedCombination(saltStripped)) return true;
  if (PROTECTED_INORGANIC_MAP[saltStripped]) return true;
  if (lookupAliasEntry(saltStripped)) return true;

  return false;
}

/**
 * Memecah nama obat kombinasi (baik nama kombinasi populer seperti Cotrimoxazole /
 * Co-amoxiclav maupun string berpemisah `+`, `/`, `;`, `&`, `,`, `dan`, `with`)
 * menjadi daftar zat aktif tunggal ternormalisasi tanpa duplikat internal.
 */
export function splitAndNormalizeDrugName(
  raw: string,
): NormalizedDrugIngredient[] {
  const trimmed = normalizeWhitespace(raw);
  if (!trimmed) return [];

  // 1. Cek kombinasi bernama populer sebelum memecah delimiter
  const baseCleaned = cleanDosageAndForm(trimmed);
  const namedFromBase = lookupNamedCombination(baseCleaned);
  if (namedFromBase) {
    return dedupeNormalizedIngredients(
      namedFromBase
        .map((part) => normalizeDrugIngredient(part))
        .filter((item): item is NormalizedDrugIngredient => item !== null),
    );
  }

  // Cek juga bentuk tanpa garam bila nama kombinasi disertai garam (mis. "Amoxicillin Clavulanate Potassium")
  const saltStripped = stripPharmaceuticalSalts(trimmed);
  const namedFromStripped = lookupNamedCombination(saltStripped);
  if (namedFromStripped) {
    return dedupeNormalizedIngredients(
      namedFromStripped
        .map((part) => normalizeDrugIngredient(part))
        .filter((item): item is NormalizedDrugIngredient => item !== null),
    );
  }

  // 2. Hapus rasio kekuatan seperti "125 mg/5 mL" agar tanda "/" pada satuan tidak memecah nama obat
  const withoutStrengths = normalizeWhitespace(
    trimmed.replace(STRENGTH_UNIT_REGEX, " "),
  );

  const hasCombinationDelimiter =
    /[+/;&,]|\b(?:with|and|dan)\b/i.test(withoutStrengths);

  if (hasCombinationDelimiter) {
    const rawParts = withoutStrengths
      .split(/\s*(?:[+/;&,]|\b(?:with|and|dan)\b)\s*/i)
      .map((part) => normalizeWhitespace(part))
      .filter((part) => part.length >= 2);

    if (rawParts.length > 1) {
      const collected: NormalizedDrugIngredient[] = [];
      for (const part of rawParts) {
        const subCombo = lookupNamedCombination(cleanDosageAndForm(part));
        if (subCombo) {
          for (const sub of subCombo) {
            const norm = normalizeDrugIngredient(sub);
            if (norm) collected.push(norm);
          }
          continue;
        }
        const norm = normalizeDrugIngredient(part);
        if (norm) collected.push(norm);
      }
      return dedupeNormalizedIngredients(collected);
    }
  }

  const single = normalizeDrugIngredient(trimmed);
  return single ? [single] : [];
}

function dedupeNormalizedIngredients(
  items: NormalizedDrugIngredient[],
): NormalizedDrugIngredient[] {
  const seen = new Set<string>();
  const result: NormalizedDrugIngredient[] = [];
  for (const item of items) {
    if (seen.has(item.norm)) continue;
    seen.add(item.norm);
    result.push(item);
  }
  return result;
}

/**
 * Membangun kunci pasangan kanonik terurut alfabetis ketat (`drugANorm < drugBNorm`).
 * Mengembalikan `null` bila salah satu nama kosong atau keduanya adalah zat aktif yang sama.
 */
export function buildCanonicalInteractionPair(
  drugA: string | NormalizedDrugIngredient,
  drugB: string | NormalizedDrugIngredient,
): CanonicalInteractionPair | null {
  const normA =
    typeof drugA === "string" ? normalizeDrugIngredient(drugA) : drugA;
  const normB =
    typeof drugB === "string" ? normalizeDrugIngredient(drugB) : drugB;

  if (!normA || !normB) return null;
  if (normA.norm === normB.norm) return null;

  const [first, second] = normA.norm < normB.norm ? [normA, normB] : [normB, normA];

  return {
    drugANorm: first.norm,
    drugBNorm: second.norm,
    drugADisplay: first.displayName,
    drugBDisplay: second.displayName,
    drugAUsan: first.usanName,
    drugBUsan: second.usanName,
    drugASearchTerms: first.searchTerms,
    drugBSearchTerms: second.searchTerms,
    pairKey: `${first.norm}::${second.norm}`,
  };
}
