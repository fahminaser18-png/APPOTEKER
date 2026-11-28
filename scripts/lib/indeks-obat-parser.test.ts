import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseIndeksObatMarkdown } from "./indeks-obat-parser";
import { generateDeterministicSourceKey } from "./seed-utils";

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

  it("parses the real data_master/Indeks obat.md file cleanly with zero missing ingredients", () => {
    const filePath = path.join(process.cwd(), "data_master", "Indeks obat.md");
    const markdown = fs.readFileSync(filePath, "utf8");
    const products = parseIndeksObatMarkdown(markdown);

    expect(products).toHaveLength(8);
    for (const product of products) {
      expect(product.sourceType).toBe("indeks_obat_2021");
      expect(product.sourceKey).toBeTruthy();
      expect(product.ingredients.length).toBeGreaterThanOrEqual(1);
    }

    const actifed = products.find((p) => p.brandName.startsWith("ACTIFED"));
    expect(actifed?.ingredients).toHaveLength(2);

    const adacel = products.find((p) => p.brandName === "ADACEL");
    expect(adacel?.ingredients).toHaveLength(3);

    const actHib = products.find((p) => p.brandName === "ACT-HIB");
    expect(actHib?.ingredients).toHaveLength(1);
    expect(actHib?.ingredients[0].slug).toBe("haemophilus-influenzae-type-b-conjugate-vaccine");
  });
});
