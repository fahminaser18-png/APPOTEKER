import { describe, expect, it } from "vitest";
import {
  buildCanonicalInteractionPair,
  normalizeDrugIngredient,
  splitAndNormalizeDrugName,
  stripPharmaceuticalSalts,
} from "@/lib/clinical/drug-name-aliases";

describe("drug-name-aliases — Normalizer INN <-> USAN, Salt Stripping & Pemecah Kombinasi", () => {
  describe("stripPharmaceuticalSalts()", () => {
    it("membersihkan bentuk garam organik, hidrat, kekuatan sediaan, dan bentuk sediaan tanpa merusak nama zat aktif", () => {
      expect(stripPharmaceuticalSalts("Metformin Hydrochloride")).toBe("metformin");
      expect(stripPharmaceuticalSalts("Warfarin Sodium 2 mg")).toBe("warfarin");
      expect(stripPharmaceuticalSalts("Chlorpheniramine Maleate 4 mg tablet")).toBe(
        "chlorpheniramine",
      );
      expect(stripPharmaceuticalSalts("Amlodipine Besylate 5 mg")).toBe("amlodipine");
      expect(stripPharmaceuticalSalts("Metoprolol Tartrate")).toBe("metoprolol");
      expect(stripPharmaceuticalSalts("Bisoprolol Fumarate")).toBe("bisoprolol");
      expect(stripPharmaceuticalSalts("Losartan Potassium")).toBe("losartan");
      expect(stripPharmaceuticalSalts("Atorvastatin Calcium")).toBe("atorvastatin");
      expect(stripPharmaceuticalSalts("Imatinib Mesylate")).toBe("imatinib");
      expect(stripPharmaceuticalSalts("Amoxicillin Trihydrate 500 mg kapsul")).toBe(
        "amoxicillin",
      );
      expect(stripPharmaceuticalSalts("Natrium Diklofenak 50 mg")).toBe("diklofenak");
      expect(stripPharmaceuticalSalts("Kalium Diklofenak")).toBe("diklofenak");
    });

    it("TIDAK merusak garam anorganik yang kation/anionnya adalah zat aktif inti", () => {
      expect(stripPharmaceuticalSalts("Sodium Chloride 0.9%")).toBe("sodium chloride");
      expect(stripPharmaceuticalSalts("Potassium Chloride")).toBe("potassium chloride");
      expect(stripPharmaceuticalSalts("Calcium Carbonate 500 mg")).toBe("calcium carbonate");
      expect(stripPharmaceuticalSalts("Magnesium Sulfate")).toBe("magnesium sulfate");
      expect(stripPharmaceuticalSalts("Ferrous Sulfate")).toBe("ferrous sulfate");
      expect(stripPharmaceuticalSalts("Lithium Carbonate")).toBe("lithium carbonate");
    });

    it("idempoten untuk pola <drug> <form/release> <salt> agar normalisasi ulang menghasilkan norm yang identik", () => {
      const cases = [
        "Metformin ER HCl",
        "Diclofenac SR Sodium",
        "Lidocaine Gel HCl",
        "Ciprofloxacin IV Lactate",
      ];

      for (const raw of cases) {
        const first = normalizeDrugIngredient(raw);
        expect(first, raw).not.toBeNull();
        const second = normalizeDrugIngredient(first!.norm);
        expect(second, raw).not.toBeNull();
        expect(second!.norm, raw).toBe(first!.norm);
        expect(stripPharmaceuticalSalts(stripPharmaceuticalSalts(raw)), raw).toBe(
          stripPharmaceuticalSalts(raw),
        );
      }
    });
  });

  describe("normalizeDrugIngredient() — pemetaan INN Indonesia <-> USAN Drugs.com", () => {
    it.each([
      ["Paracetamol", "acetaminophen", "Acetaminophen"],
      ["Parasetamol 500 mg", "acetaminophen", "Acetaminophen"],
      ["PCT", "acetaminophen", "Acetaminophen"],
      ["Acetaminophen", "acetaminophen", "Acetaminophen"],
      ["Salbutamol Sulfate", "albuterol", "Albuterol"],
      ["Albuterol", "albuterol", "Albuterol"],
      ["Adrenaline", "epinephrine", "Epinephrine"],
      ["Epinephrine", "epinephrine", "Epinephrine"],
      ["Noradrenaline Bitartrate", "norepinephrine", "Norepinephrine"],
      ["Norepinephrine", "norepinephrine", "Norepinephrine"],
      ["Rifampicin", "rifampin", "Rifampin"],
      ["Rifampisin", "rifampin", "Rifampin"],
      ["Rifampin", "rifampin", "Rifampin"],
      ["Pethidine HCl", "meperidine", "Meperidine"],
      ["Meperidine", "meperidine", "Meperidine"],
      ["Glibenclamide", "glyburide", "Glyburide"],
      ["Glibenklamid", "glyburide", "Glyburide"],
      ["Glyburide", "glyburide", "Glyburide"],
      ["Frusemide", "furosemide", "Furosemide"],
      ["Furosemid", "furosemide", "Furosemide"],
      ["Lignocaine HCl", "lidocaine", "Lidocaine"],
      ["Lidocaine", "lidocaine", "Lidocaine"],
      ["Ciclosporin", "cyclosporine", "Cyclosporine"],
      ["Cyclosporine", "cyclosporine", "Cyclosporine"],
      ["Amoxycillin Trihydrate", "amoxicillin", "Amoxicillin"],
      ["Amoksisilin", "amoxicillin", "Amoxicillin"],
      ["Metamizole Sodium", "metamizole", "Metamizole"],
      ["Dipyrone", "metamizole", "Metamizole"],
      ["Antalgin", "metamizole", "Metamizole"],
      ["CTM", "chlorpheniramine", "Chlorpheniramine"],
      ["Chlorpheniramine Maleate", "chlorpheniramine", "Chlorpheniramine"],
      ["Klorfeniramin Maleat", "chlorpheniramine", "Chlorpheniramine"],
    ])("memetakan %s -> norm=%s, usan=%s", (input, expectedNorm, expectedUsan) => {
      const result = normalizeDrugIngredient(input);
      expect(result).not.toBeNull();
      expect(result?.norm).toBe(expectedNorm);
      expect(result?.usanName).toBe(expectedUsan);
    });
  });

  describe("splitAndNormalizeDrugName() — pemecah kombinasi populer & delimiter", () => {
    it("memecah Cotrimoxazole / Co-trimoxazole / Kotrimoksazol / Cotrimoksazol / Cotrimoxazol menjadi sulfamethoxazole + trimethoprim", () => {
      for (const variant of [
        "Cotrimoxazole",
        "Co-trimoxazole 480 mg",
        "Kotrimoksazol Forte",
        "cotrimoksazol",
        "cotrimoxazol",
        "co-trimoksazol",
        "cotrimoxasol",
        "Sanprima",
        "TMP-SMX",
      ]) {
        const parts = splitAndNormalizeDrugName(variant);
        expect(parts.map((p) => p.norm), variant).toEqual([
          "sulfamethoxazole",
          "trimethoprim",
        ]);
      }
    });

    it("mengenali variasi fonetik Indonesia <-> Inggris dan typo ringan aman tanpa salah cocok lintas obat", () => {
      expect(normalizeDrugIngredient("spironolakton")?.norm).toBe("spironolactone");
      expect(normalizeDrugIngredient("kaptopril")?.norm).toBe("captopril");
      expect(normalizeDrugIngredient("deksametazon")?.norm).toBe("dexamethasone");
      expect(normalizeDrugIngredient("siprofloksasin")?.norm).toBe("ciprofloxacin");
      expect(normalizeDrugIngredient("parasetmol")?.norm).toBe("acetaminophen");
      expect(normalizeDrugIngredient("amlodiphine")?.norm).toBe("amlodipine");
      expect(
        splitAndNormalizeDrugName("amoksisilin klavulanat").map((p) => p.norm),
      ).toEqual(["amoxicillin", "clavulanic acid"]);

      // Pastikan tidak salah cocok pada obat berbeda
      expect(normalizeDrugIngredient("metoprolol")?.norm).toBe("metoprolol");
      expect(normalizeDrugIngredient("propranolol")?.norm).toBe("propranolol");
    });

    it("memecah Amoxicillin Clavulanate / Co-amoxiclav menjadi amoxicillin + clavulanic acid", () => {
      for (const variant of [
        "Amoxicillin Clavulanate",
        "Co-amoxiclav 625 mg",
        "Amoxicillin / Clavulanic Acid",
        "Amoxicillin 500 mg + Asam Klavulanat 125 mg",
      ]) {
        const parts = splitAndNormalizeDrugName(variant);
        expect(parts.map((p) => p.norm)).toEqual(["amoxicillin", "clavulanic acid"]);
      }
    });

    it("memecah kombinasi teks bebas berbasis delimiter (+, /, dan) secara bersih", () => {
      const parts = splitAndNormalizeDrugName(
        "Paracetamol 500 mg + Caffeine 65 mg",
      );
      expect(parts.map((p) => p.norm)).toEqual(["acetaminophen", "caffeine"]);

      const comboAntihipertensi = splitAndNormalizeDrugName(
        "Amlodipine Besylate 5 mg / Valsartan 160 mg",
      );
      expect(comboAntihipertensi.map((p) => p.norm)).toEqual([
        "amlodipine",
        "valsartan",
      ]);

      for (const antasidaVariant of ["Antasida", "Antasida DOEN", "antasida"]) {
        const antasidaParts = splitAndNormalizeDrugName(antasidaVariant);
        expect(antasidaParts.map((p) => p.norm)).toEqual([
          "aluminum hydroxide",
          "magnesium hydroxide",
        ]);
      }
    });
  });

  describe("buildCanonicalInteractionPair() — kunci pasangan alfabetis identik lintas alias", () => {
    it("menghasilkan drug_a_norm & drug_b_norm yang identik untuk Paracetamol + Warfarin dan Acetaminophen + Warfarin", () => {
      const pairFromInn = buildCanonicalInteractionPair("Paracetamol", "Warfarin");
      const pairFromUsan = buildCanonicalInteractionPair("Acetaminophen", "Warfarin");
      const pairReversedWithSalt = buildCanonicalInteractionPair(
        "Warfarin Sodium 2 mg",
        "Parasetamol 500 mg",
      );

      expect(pairFromInn).not.toBeNull();
      expect(pairFromUsan).not.toBeNull();
      expect(pairReversedWithSalt).not.toBeNull();

      expect(pairFromInn?.drugANorm).toBe("acetaminophen");
      expect(pairFromInn?.drugBNorm).toBe("warfarin");
      expect(pairFromInn!.drugANorm < pairFromInn!.drugBNorm).toBe(true);

      expect(pairFromUsan?.drugANorm).toBe(pairFromInn?.drugANorm);
      expect(pairFromUsan?.drugBNorm).toBe(pairFromInn?.drugBNorm);
      expect(pairFromUsan?.pairKey).toBe(pairFromInn?.pairKey);

      expect(pairReversedWithSalt?.drugANorm).toBe(pairFromInn?.drugANorm);
      expect(pairReversedWithSalt?.drugBNorm).toBe(pairFromInn?.drugBNorm);
      expect(pairReversedWithSalt?.pairKey).toBe("acetaminophen::warfarin");
    });

    it("mengembalikan null jika kedua obat merujuk ke zat aktif kanonik yang sama", () => {
      expect(buildCanonicalInteractionPair("Paracetamol", "Acetaminophen")).toBeNull();
      expect(buildCanonicalInteractionPair("Salbutamol", "Albuterol")).toBeNull();
    });
  });
});
