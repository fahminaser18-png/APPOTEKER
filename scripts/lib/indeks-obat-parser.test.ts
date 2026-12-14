import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  parseIndeksObatMarkdown,
  parseIndeksObatMarkdownWithReport,
} from "./indeks-obat-parser";
import {
  reconcileActiveIngredients,
  reconcileDrugProducts,
} from "./indeks-obat-reconcile";
import {
  generateDeterministicSourceKey,
  stripPharmaceuticalSaltCounterIon,
} from "./seed-utils";

describe("indeks-obat-parser", () => {
  it("parses single-ingredient monographs with salt equivalence and decimal normalization", () => {
    const sample = `
## Monografi Obat

### A

#### ACRAN 300 Caplet
- **Produsen:** PT Sanbe Farma
- **Golongan:** Obat Keras (K)
- **Komposisi:** Ranitidine HCl setara Ranitidine 300 mg
- **Indikasi:** Tukak duodenum aktif.
- **Efek Samping:** Sakit kepala.
- **Dosis:**
  - **Tukak duodenum:** 300 mg 1 kali sehari.
  - **Gangguan ginjal (CrCl < 50 mL/menit):** 150 mg tiap 24 jam.
- **Kemasan / Sediaan:** Dus, 3 strip @ 10 kaplet salut selaput.
`;

    const products = parseIndeksObatMarkdown(sample);
    expect(products).toHaveLength(1);

    const acran = products[0];
    expect(acran.brandName).toBe("ACRAN 300 Caplet");
    expect(acran.manufacturer).toBe("PT Sanbe Farma");
    expect(acran.sourceType).toBe("indeks_obat_2021");
    expect(acran.dosageForm).toBe("Kaplet Salut Selaput");
    expect(acran.isGenericBranded).toBe(false);
    expect(acran.ingredients).toHaveLength(1);
    expect(acran.ingredients[0]).toMatchObject({
      innName: "Ranitidine",
      slug: "ranitidine",
      strengthValue: 300,
      strengthUnit: "mg",
    });
    expect(acran.ingredients[0].synonyms).toContain("Ranitidine HCl");
    expect(acran.monograph?.indications).toContain("Tukak duodenum aktif");
    expect(acran.monograph?.renalHepaticAdjustment).toContain("150 mg tiap 24 jam");
  });

  it("splits semicolon-separated combination drugs into separate product_ingredients entries", () => {
    const sample = `
## Monografi Obat

### A

#### ACTIFED (Sirup Kuning / Reguler)
- **Produsen:** PT Sterling Products Indonesia
- **Golongan:** Obat Bebas Terbatas (T)
- **Komposisi:** Tiap 5 mL sirup mengandung Triprolidine HCl 1,25 mg; Pseudoephedrine HCl 30 mg (mengandung sukrosa)
- **Indikasi:** Rinitis alergi dan selesma.
- **Kemasan / Sediaan:** Dus, 1 botol sirup 60 mL.
`;

    const products = parseIndeksObatMarkdown(sample);
    expect(products).toHaveLength(1);
    const actifed = products[0];
    expect(actifed.dosageForm).toBe("Sirup");
    expect(actifed.ingredients).toHaveLength(2);
    expect(actifed.ingredients[0]).toMatchObject({
      innName: "Triprolidine",
      slug: "triprolidine",
      strengthValue: 1.25,
      strengthUnit: "mg/5 mL",
    });
    expect(actifed.ingredients[1]).toMatchObject({
      innName: "Pseudoephedrine",
      slug: "pseudoephedrine",
      strengthValue: 30,
      strengthUnit: "mg/5 mL",
    });
    // Combination monographs must not overwrite individual ingredient clinical text
    expect(actifed.monograph).toBeNull();
  });

  it("splits Tdap combination vaccine into separate antigen ingredients", () => {
    const sample = `
## Monografi Obat

#### ADACEL
- **Produsen:** Sanofi Pasteur / Sanofi Aventis
- **Golongan:** Obat Keras (K)
- **Komposisi:** Vaksin kombinasi Tdap (*Tetanus toxoid* 5 Lf, *Diphtheria toxoid* dosis rendah 2 Lf, dan 5 komponen pertusis aselular: PT 2,5 mcg, FHA 5 mcg, PRN 3 mcg, FIM tipe 2 & 3 sebanyak 5 mcg) per 0,5 mL suspensi injeksi
- **Kemasan / Sediaan:** Dus, 1 vial @ 0,5 mL.
`;

    const products = parseIndeksObatMarkdown(sample);
    expect(products).toHaveLength(1);
    const adacel = products[0];
    expect(adacel.dosageForm).toBe("Suspensi Injeksi");
    expect(adacel.ingredients.map((i) => i.slug)).toEqual([
      "tetanus-toxoid",
      "diphtheria-toxoid",
      "pertussis-vaccine-acellular",
    ]);
    expect(adacel.ingredients[0]).toMatchObject({
      strengthValue: 5,
      strengthUnit: "Lf/0.5 mL",
    });
    expect(adacel.ingredients[1]).toMatchObject({
      strengthValue: 2,
      strengthUnit: "Lf/0.5 mL",
    });
    expect(adacel.ingredients[2].strengthValue).toBeNull();
    expect(adacel.ingredients[2].strengthUnit).toContain("PT 2.5 mcg, FHA 5 mcg");
  });

  it("keeps multi-strength single-ingredient entries as one ingredient without duplicating", () => {
    const sample = `
## Monografi Obat

#### ADONA (AC-17) & ADONA FORTE
- **Produsen:** PT Tanabe Indonesia
- **Golongan:** Obat Keras (K)
- **Komposisi:** Carbazochrome sodium sulfonate (hydrate) 5 mg/mL (injeksi); 10 mg/tablet (Adona AC-17); 30 mg/tablet (Adona Forte)
- **Kemasan / Sediaan:** Dus, 100 tablet (10 mg); dus, 100 tablet forte (30 mg); dus, 10 ampul @ 10 mg/2 mL.
`;

    const products = parseIndeksObatMarkdown(sample);
    expect(products).toHaveLength(1);
    const adona = products[0];
    expect(adona.ingredients).toHaveLength(1);
    expect(adona.ingredients[0].slug).toBe("carbazochrome-sodium-sulfonate");
    expect(adona.ingredients[0].strengthValue).toBeNull();
    expect(adona.ingredients[0].strengthUnit).toContain("5 mg/mL");
    expect(adona.ingredients[0].strengthUnit).toContain("30 mg/tablet");
  });

  it("canonicalizes INN/USAN spelling for Acyclovir -> Aciclovir and flags generic branded drugs", () => {
    const sample = `
## Monografi Obat

#### ACYCLOVIR 400 mg (Hexpharm Jaya)
- **Produsen:** PT Hexpharm Jaya Laboratories
- **Golongan:** Obat Keras (K)
- **Komposisi:** Acyclovir 400 mg per tablet
- **Kemasan / Sediaan:** Dus, 10 strip @ 10 tablet.
`;

    const products = parseIndeksObatMarkdown(sample);
    expect(products).toHaveLength(1);
    const acyclovir = products[0];
    expect(acyclovir.isGenericBranded).toBe(true);
    expect(acyclovir.ingredients[0]).toMatchObject({
      innName: "Aciclovir",
      usanName: "Acyclovir",
      slug: "aciclovir",
      strengthValue: 400,
      strengthUnit: "mg",
    });
    expect(acyclovir.ingredients[0].synonyms).toContain("Acyclovir");
  });

  it("generates deterministic source_key from brand_name + manufacturer + dosage_form", () => {
    const key1 = generateDeterministicSourceKey(
      "ACRAN 300 Caplet",
      "PT Sanbe Farma",
      "Kaplet Salut Selaput",
    );
    const key2 = generateDeterministicSourceKey(
      "  acran   300 caplet ",
      "pt sanbe farma",
      "kaplet salut selaput",
    );
    const key3 = generateDeterministicSourceKey(
      "ACRAN Injeksi",
      "PT Sanbe Farma",
      "Injeksi",
    );

    expect(key1).toBe(key2);
    expect(key1).not.toBe(key3);
    expect(key1.startsWith("indeks_obat_2021:")).toBe(true);
  });

  it("parses ISO INDEX NAMA DAGANG table rows including real Sanmol variants and combination drugs", () => {
    const sample = `
| NAMA DAGANG | ZAT AKTIF | HAL |
| --- | --- | ---: |
| AFIDRYL EXPECTO-RANT | Ammonium chloride\\* | 18 |
| AFIDRYL EXPECTO-RANT | Diphenhydramine HCl\\* | 18 |
| AFIDRYL EXPECTO-RANT | Menthol\\* | 18 |
| AFIDRYL EXPECTO-RANT | Sodium citrate\\* | 18 |

# INDEX NAMA DAGANG

| NAMA DAGANG | ZAT AKTIF | HAL |
| --- | --- | ---: |
| ACETIN 600 effer-vescent | Acetylcysteine | 15 |
| ACT-HIB | Haemophilus type B conjugate vaccine | 16 |
| ADACEL | Tetanus toxoid dan difteri toxoid yang dikombinasikan dengan komponen pertusis. | 17 |
| ALPARA | Chlorpheniramine maleate\\* | 23 |
| ALPARA | Dextromethorphan HBr\\* | 23 |
| ALPARA | Paracetamol\\* | 23 |
| ALPARA | Phenylpropanolamine HCl\\* | 23 |
| SANMOL Drops | Paracetamol | 358 |
| SANMOL Forte | Paracetamol | 358 |
| SANMOL Infusion i.v. | Paracetamol | 358 |
| SANMOL Sirup | Paracetamol | 359 |
| SANMOL Tablet | Paracetamol | 359 |
| SANPRIMA Forte dan Tablet | Sulfamethoxazole\\* | 363 |
| SANPRIMA Forte dan Tablet | Trimethoprim\\* | 363 |
| SERLOF | Sertraline HCI | 382 |
| TRIPACEL | Tetanus\\* |  |
| TRIPACEL | Diphteria Toxoid\\* |  |
| TRIPACEL | Pertussis vaccine\\* |  |
| CURACIL | 5-fluorouracil | 105 |

# INDEX ZAT AKTIF

| ZAT AKTIF | NAMA DA-GANG | HAL |
| --- | --- | ---: |
| Acetylcysteine | ACETIN 600 effervescent | 15 |
| Ammonium chloride | AFIDRYL EX-PECTORANT | 18 |
`;

    const report = parseIndeksObatMarkdownWithReport(sample);
    expect(report.format).toBe("iso_index_table");
    expect(report.totalRowsRead).toBe(23);
    expect(report.skippedEntries).toHaveLength(0);
    expect(report.products).toHaveLength(14);

    // Real Sanmol variants
    const sanmolVariants = report.products.filter((p) =>
      p.brandName.toUpperCase().startsWith("SANMOL"),
    );
    expect(sanmolVariants).toHaveLength(5);
    expect(sanmolVariants.map((p) => p.brandName)).toEqual([
      "SANMOL Drops",
      "SANMOL Forte",
      "SANMOL Infusion i.v.",
      "SANMOL Sirup",
      "SANMOL Tablet",
    ]);
    for (const variant of sanmolVariants) {
      expect(variant.ingredients).toHaveLength(1);
      expect(variant.ingredients[0]).toMatchObject({
        innName: "Paracetamol",
        usanName: "Acetaminophen",
        slug: "paracetamol",
      });
    }
    expect(sanmolVariants.find((p) => p.brandName === "SANMOL Drops")?.dosageForm).toBe("Drops");
    expect(sanmolVariants.find((p) => p.brandName === "SANMOL Infusion i.v.")?.dosageForm).toBe(
      "Infus",
    );
    expect(sanmolVariants.find((p) => p.brandName === "SANMOL Sirup")?.dosageForm).toBe("Sirup");
    expect(sanmolVariants.find((p) => p.brandName === "SANMOL Tablet")?.dosageForm).toBe("Tablet");

    // Two-table de-hyphenation fixes PDF line breaks while preserving genuine hyphens
    const afidryl = report.products.find((p) => p.brandName === "AFIDRYL EXPECTORANT");
    expect(afidryl).toBeDefined();
    expect(afidryl?.ingredients).toHaveLength(4);

    const acetin = report.products.find((p) => p.brandName === "ACETIN 600 effervescent");
    expect(acetin).toBeDefined();
    expect(acetin?.dosageForm).toBe("Tablet Effervescent");

    const actHib = report.products.find((p) => p.brandName === "ACT-HIB");
    expect(actHib?.ingredients[0].slug).toBe("haemophilus-influenzae-type-b-conjugate-vaccine");

    // Combination drugs split cleanly
    const alpara = report.products.find((p) => p.brandName === "ALPARA");
    expect(alpara?.ingredients.map((i) => i.slug)).toEqual([
      "chlorphenamine",
      "dextromethorphan",
      "paracetamol",
      "phenylpropanolamine",
    ]);

    const sanprima = report.products.find((p) => p.brandName === "SANPRIMA Forte dan Tablet");
    expect(sanprima?.ingredients.map((i) => i.slug)).toEqual([
      "sulfamethoxazole",
      "trimethoprim",
    ]);

    // ADACEL descriptive vaccine row splits into 3 antigens
    const adacel = report.products.find((p) => p.brandName === "ADACEL");
    expect(adacel?.ingredients.map((i) => i.slug)).toEqual([
      "tetanus-toxoid",
      "diphtheria-toxoid",
      "pertussis-vaccine-acellular",
    ]);

    // Empty HAL rows (TRIPACEL) are NOT skipped
    const tripacel = report.products.find((p) => p.brandName === "TRIPACEL");
    expect(tripacel?.ingredients).toHaveLength(3);
    expect(tripacel?.ingredients.map((i) => i.slug)).toContain("diphtheria-toxoid");

    // OCR "HCI" typo fixed to HCl -> stripped to canonical Sertraline
    const serlof = report.products.find((p) => p.brandName === "SERLOF");
    expect(serlof?.ingredients[0]).toMatchObject({
      innName: "Sertraline",
      slug: "sertraline",
    });

    // Leading numeric IUPAC locant preserved (5-fluorouracil)
    const curacil = report.products.find((p) => p.brandName === "CURACIL");
    expect(curacil?.ingredients[0].slug).toBe("5-fluorouracil");
  });

  it("reports malformed or empty table rows instead of silently skipping them", () => {
    const sample = `
| NAMA DAGANG | ZAT AKTIF | HAL |
| --- | --- | ---: |
| SANMOL Tablet | Paracetamol | 359 |
|  | Paracetamol | 359 |
| PRODUK TANPA ZAT |  | 100 |
| BARIS RUSAK | Paracetamol |
`;

    const report = parseIndeksObatMarkdownWithReport(sample);
    expect(report.totalRowsRead).toBe(4);
    expect(report.products).toHaveLength(1);
    expect(report.skippedEntries).toHaveLength(3);
    expect(report.skippedEntries.map((e) => e.reason)).toEqual([
      expect.stringMatching(/nama merek kosong/i),
      expect.stringMatching(/zat aktif kosong/i),
      expect.stringMatching(/kolom/i),
    ]);
  });

  it("safely strips organic pharmaceutical salt counter-ions without corrupting inorganic salts", () => {
    expect(stripPharmaceuticalSaltCounterIon("Amlodipine besilate")).toBe("Amlodipine");
    expect(stripPharmaceuticalSaltCounterIon("Chlorphenamine maleate")).toBe("Chlorphenamine");
    expect(stripPharmaceuticalSaltCounterIon("Diclofenac sodium")).toBe("Diclofenac");
    expect(stripPharmaceuticalSaltCounterIon("Losartan potassium")).toBe("Losartan");
    expect(stripPharmaceuticalSaltCounterIon("Sodium chloride")).toBeNull();
    expect(stripPharmaceuticalSaltCounterIon("Aluminium hydroxide")).toBeNull();
    expect(stripPharmaceuticalSaltCounterIon("Zinc sulfate")).toBeNull();
    expect(stripPharmaceuticalSaltCounterIon("Ferrous fumarate")).toBeNull();
  });

  it("parses 100% of the real data_master/Indeks obat.md file with zero silent skips and unique slugs", () => {
    const filePath = path.join(process.cwd(), "data_master", "Indeks obat.md");
    const markdown = fs.readFileSync(filePath, "utf8");
    const report = parseIndeksObatMarkdownWithReport(markdown);

    expect(report.format).toBe("iso_index_table");
    expect(report.totalRowsRead).toBe(2400);
    expect(report.skippedEntries).toHaveLength(0);
    expect(report.products).toHaveLength(1529);

    const uniqueSourceKeys = new Set(report.products.map((p) => p.sourceKey));
    const uniqueSlugs = new Set(report.products.map((p) => p.productSlug));
    expect(uniqueSourceKeys.size).toBe(report.products.length);
    expect(uniqueSlugs.size).toBe(report.products.length);

    for (const product of report.products) {
      expect(product.sourceType).toBe("indeks_obat_2021");
      expect(product.sourceKey).toBeTruthy();
      expect(product.productSlug).toBeTruthy();
      expect(product.ingredients.length).toBeGreaterThanOrEqual(1);
    }

    // Verify Sanmol variants are present and linked to paracetamol
    const sanmolVariants = report.products.filter((p) =>
      p.brandName.toUpperCase().startsWith("SANMOL"),
    );
    expect(sanmolVariants).toHaveLength(5);
    for (const variant of sanmolVariants) {
      expect(variant.ingredients.some((i) => i.slug === "paracetamol")).toBe(true);
    }

    // Verify combination drugs are split cleanly
    const alpara = report.products.find((p) => p.brandName === "ALPARA");
    expect(alpara?.ingredients).toHaveLength(4);

    const actifed = report.products.find((p) => p.brandName === "ACTIFED");
    expect(actifed?.ingredients).toHaveLength(2);

    const adacel = report.products.find((p) => p.brandName === "ADACEL");
    expect(adacel?.ingredients).toHaveLength(3);

    const actHib = report.products.find((p) => p.brandName === "ACT-HIB");
    expect(actHib?.ingredients).toHaveLength(1);
    expect(actHib?.ingredients[0].slug).toBe(
      "haemophilus-influenzae-type-b-conjugate-vaccine",
    );

    const tripacel = report.products.find((p) => p.brandName === "TRIPACEL");
    expect(tripacel?.ingredients).toHaveLength(3);

    // Clinical safety regression: OTILON vs OTOLIN must stay strictly separated
    const otilon = report.products.find((p) => p.brandName === "OTILON");
    expect(otilon?.ingredients.map((i) => i.slug).sort()).toEqual([
      "fludrocortisone-acetate",
      "lidocaine",
      "neomycin-sulfate",
      "polymyxin-b-sulfate",
    ]);
    const otolin = report.products.find((p) => p.brandName === "OTOLIN");
    expect(otolin?.ingredients.map((i) => i.slug).sort()).toEqual([
      "benzocaine",
      "chloramphenicol",
      "nipagin",
      "polymyxin",
    ]);

    // Clinical safety regression: HUSTAB vs HUSTAB P & METANEURON (no Chlordiazepoxide/Caffeine/Vit B)
    const hustab = report.products.find((p) => p.brandName === "HUSTAB");
    expect(hustab?.ingredients.map((i) => i.slug).sort()).toEqual([
      "bromhexine",
      "diphenhydramine",
      "paracetamol",
    ]);
    const hustabP = report.products.find((p) => p.brandName === "HUSTAB P");
    expect(hustabP?.ingredients.map((i) => i.slug)).toEqual(["bromhexine"]);

    const metaneuron = report.products.find((p) => p.brandName === "METANEURON");
    expect(metaneuron?.ingredients.map((i) => i.slug).sort()).toEqual([
      "diazepam",
      "metamizole-sodium",
    ]);

    // Typo regressions: Phenylpromanolamine -> Phenylpropanolamine, Thiamine HCll -> Thiamine, Trimetilxantine -> Caffeine
    for (const brand of ["FLUCADEX", "FLUNAX", "PARAFLU"]) {
      const prod = report.products.find((p) => p.brandName === brand);
      expect(prod?.ingredients.some((i) => i.slug === "phenylpropanolamine")).toBe(true);
      expect(prod?.ingredients.some((i) => i.slug.includes("promanol"))).toBe(false);
    }

    const hufralgin = report.products.find((p) => p.brandName === "HUFRALGIN");
    expect(hufralgin?.ingredients.some((i) => i.slug === "thiamine")).toBe(true);

    const neuralgin = report.products.find((p) => p.brandName === "NEURALGIN RX");
    expect(neuralgin?.ingredients.some((i) => i.slug === "caffeine")).toBe(true);
  });

  it("reports skipped curated #### monographs and supports colon-outside-bold labels", () => {
    const sample = `
## Monografi Obat

#### SANMOL Kaplet
- **Produsen**: PT Sanbe Farma
- **Komposisi**: Tiap kaplet salut selaput mengandung Paracetamol 500 mg

#### MONOGRAFI TANPA KOMPOSISI
- **Produsen:** PT Contoh
`;

    const report = parseIndeksObatMarkdownWithReport(sample);
    expect(report.format).toBe("curated_monograph");
    expect(report.totalRowsRead).toBe(2);
    expect(report.products).toHaveLength(1);
    expect(report.products[0].ingredients[0]).toMatchObject({
      innName: "Paracetamol",
      slug: "paracetamol",
      strengthValue: 500,
      strengthUnit: "mg",
    });
    expect(report.skippedEntries).toHaveLength(1);
    expect(report.skippedEntries[0].brandName).toBe("MONOGRAFI TANPA KOMPOSISI");
    expect(report.skippedEntries[0].reason).toMatch(/komposisi/i);
  });

  it("reconciles existing indeks_obat_2021 slugs without clobbering openfda_global or admin_verified rows", () => {
    const sample = `
| NAMA DAGANG | ZAT AKTIF | HAL |
| --- | --- | ---: |
| ACETIN 600 effervescent | Acetylcysteine | 15 |
| MOUNJARO | Tirzepatide | 250 |
| SANMOL Tablet | Paracetamol | 359 |
`;
    const products = parseIndeksObatMarkdown(sample);

    const reconciled = reconcileDrugProducts(products, [
      {
        id: "existing-acetin-id",
        slug: "acetin-600-effervescent",
        source_key: "indeks_obat_2021:acetin-600-effervescent:cad2a05fe15f0b43",
        source_type: "indeks_obat_2021",
        brand_name: "ACETIN 600 Effervescent",
        manufacturer: "PT Caprifarmindo Labs untuk PT Sanbe Farma",
        dosage_form: "Tablet Effervescent",
        packaging: "Dus, 1 tube @ 10 tablet effervescent.",
        nie_bpom: null,
      },
      {
        id: "existing-mounjaro-id",
        slug: "mounjaro",
        source_key: "openfda_global:mounjaro:ff61f15253ac39f8",
        source_type: "openfda_global",
        brand_name: "MOUNJARO",
        manufacturer: "A-S Medication Solutions",
        dosage_form: "SUBCUTANEOUS",
        packaging: null,
        nie_bpom: null,
      },
    ]);

    expect(reconciled.reconciledExistingCount).toBe(1);
    expect(reconciled.disambiguatedSlugCount).toBe(1);
    expect(reconciled.rows).toHaveLength(3);

    // ACETIN reuses existing indeks_obat_2021 source_key and preserves richer manufacturer/packaging
    const acetin = reconciled.rows.find((r) => r.slug === "acetin-600-effervescent");
    expect(acetin?.source_key).toBe("indeks_obat_2021:acetin-600-effervescent:cad2a05fe15f0b43");
    expect(acetin?.manufacturer).toBe("PT Caprifarmindo Labs untuk PT Sanbe Farma");
    expect(acetin?.packaging).toBe("Dus, 1 tube @ 10 tablet effervescent.");

    // MOUNJARO (openfda_global) is NOT overwritten; incoming indeks_obat_2021 gets disambiguated slug
    const mounjaroIndeks = reconciled.rows.find((r) => r.brand_name === "MOUNJARO");
    expect(mounjaroIndeks?.slug).not.toBe("mounjaro");
    expect(mounjaroIndeks?.slug.startsWith("mounjaro-")).toBe(true);

    // SANMOL Tablet gets clean primary slug
    const sanmol = reconciled.rows.find((r) => r.brand_name === "SANMOL Tablet");
    expect(sanmol?.slug).toBe("sanmol-tablet");
  });

  it("reconciles active_ingredients against existing TGA/synced rows via salt fallback without clobbering synced clinical data", () => {
    const sample = `
| NAMA DAGANG | ZAT AKTIF | HAL |
| --- | --- | ---: |
| AMCOR | Amlodipine besilate | 24 |
| SANMOL Tablet | Paracetamol | 359 |
`;
    const products = parseIndeksObatMarkdown(sample);

    const reconciled = reconcileActiveIngredients(
      products,
      [
        {
          id: "tga-amlodipine-id",
          slug: "amlodipine",
          inn_name: "Amlodipine",
          usan_name: "Amlodipine",
          indications: "Hipertensi (openFDA synced)",
          adult_dosing: "5 mg 1x sehari",
          pediatric_dosing: null,
          renal_hepatic_adjustment: null,
          adverse_effects: null,
          source_citations: [{ source: "TGA Australia" }],
          clinical_synced_at: "2026-11-29T00:00:00.000Z",
        },
        {
          id: "tga-paracetamol-id",
          slug: "paracetamol",
          inn_name: "Paracetamol",
          usan_name: "Acetaminophen",
          indications: "Analgesik dan antipiretik (openFDA synced)",
          adult_dosing: "500-1000 mg tiap 4-6 jam",
          pediatric_dosing: "10-15 mg/kgBB",
          renal_hepatic_adjustment: null,
          adverse_effects: null,
          source_citations: [{ source: "TGA Australia" }],
          clinical_synced_at: "2026-11-29T00:00:00.000Z",
        },
      ],
      [],
      { source: "Indeks Obat Indonesia (2021)" },
    );

    expect(reconciled.matchedExistingCount).toBe(2);
    expect(reconciled.insertedNewCount).toBe(0);
    expect(reconciled.finalSlugByParsedSlug.get("amlodipine-besilate")).toBe("amlodipine");
    expect(reconciled.finalSlugByParsedSlug.get("paracetamol")).toBe("paracetamol");

    const amlodipineRow = reconciled.upsertRows.find((r) => r.slug === "amlodipine");
    expect(amlodipineRow?.indications).toBe("Hipertensi (openFDA synced)");
    expect(reconciled.synonymsByFinalSlug.get("amlodipine")).toContain("Amlodipine besilate");
  });
});
