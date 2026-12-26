import { describe, expect, it, vi } from "vitest";
import type { PendingContextualDrug } from "@/lib/clinical/contextual-interactions";
import {
  extractOpenFdaContextualEvidence,
  isContextualCacheStale,
  isSpecificDrugsComContextualUrl,
  mapCachedContextualRowToOutcome,
  resolveContextualDrugsWithConcurrency,
  resolveContextualDrugWithLazyCache,
  type CachedContextualInteractionRow,
  type ContextualLazyCacheDeps,
} from "@/lib/services/contextual-interaction-lazy-cache";

const warfarinDrug: PendingContextualDrug = {
  drugNorm: "warfarin",
  displayName: "Warfarin",
  usanName: "Warfarin",
  searchTerms: ["warfarin"],
  sourceBrands: ["Simarc-2"],
};

const ibuprofenDrug: PendingContextualDrug = {
  drugNorm: "ibuprofen",
  displayName: "Ibuprofen",
  usanName: "Ibuprofen",
  searchTerms: ["ibuprofen"],
  sourceBrands: [],
};

describe("contextual-interaction-lazy-cache", () => {
  it("enforces strict Drugs.com /food-interactions/ and /disease-interactions/ URL gates", () => {
    expect(
      isSpecificDrugsComContextualUrl(
        "https://www.drugs.com/food-interactions/warfarin.html",
        "food",
        ["warfarin"],
      ),
    ).toBe(true);
    expect(
      isSpecificDrugsComContextualUrl(
        "https://www.drugs.com/disease-interactions/warfarin.html",
        "food",
        ["warfarin"],
      ),
    ).toBe(false);
    expect(
      isSpecificDrugsComContextualUrl(
        "https://www.drugs.com/food-interactions/amlodipine.html",
        "food",
        ["warfarin"],
      ),
    ).toBe(false);
    expect(
      isSpecificDrugsComContextualUrl(
        "https://www.drugs.com/disease-interactions/ibuprofen.html",
        "disease",
        ["ibuprofen"],
      ),
    ).toBe(true);
    expect(
      isSpecificDrugsComContextualUrl(
        "https://www.drugs.com/drug-interactions/ibuprofen-with-warfarin.html",
        "disease",
        ["ibuprofen"],
      ),
    ).toBe(false);
  });

  it("extracts food-focused excerpts and disease contraindications from openFDA Drug Label API", async () => {
    const mockFetch = vi.fn().mockImplementation(async () =>
      new Response(
        JSON.stringify({
          results: [
            {
              set_id: "fda-warfarin-set",
              openfda: {
                product_type: ["HUMAN PRESCRIPTION DRUG"],
                generic_name: ["WARFARIN SODIUM"],
                substance_name: ["WARFARIN SODIUM"],
              },
              dosage_and_administration: [
                "Take consistently with or without food. Maintain consistent dietary vitamin K intake and avoid cranberry juice or heavy alcohol.",
              ],
              contraindications: [
                "Contraindicated in hemorrhagic tendencies, active gastrointestinal ulceration, and malignant hypertension.",
              ],
              warnings_and_precautions: [
                "Use with caution in severe hepatic impairment and renal impairment.",
              ],
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    ) as unknown as typeof fetch;

    const foodItems = await extractOpenFdaContextualEvidence("Warfarin", "food", {
      fetchImpl: mockFetch,
    });
    expect(foodItems).toHaveLength(1);
    expect(foodItems[0].url).toContain("setid=fda-warfarin-set");
    expect(foodItems[0].excerpt).toMatch(/vitamin K|alcohol/i);

    const diseaseItems = await extractOpenFdaContextualEvidence("Warfarin", "disease", {
      fetchImpl: mockFetch,
    });
    expect(diseaseItems).toHaveLength(1);
    expect(diseaseItems[0].excerpt).toMatch(/gastrointestinal ulceration|hepatic impairment/i);
  });

  it("runs Pass 1 Drugs.com -> Gemini synthesis -> deterministic reference_links -> Supabase upsert", async () => {
    const upsertSpy = vi.fn().mockResolvedValue(undefined);
    const deps: ContextualLazyCacheDeps = {
      searchDrugsCom: vi.fn().mockResolvedValue([
        {
          sourceKind: "drugs_com",
          title: "Warfarin Food Interactions — Drugs.com",
          url: "https://www.drugs.com/food-interactions/warfarin.html",
          domain: "drugs.com",
          isSpecificInteractionPage: true,
          excerpt:
            "Warfarin + Vitamin K (Moderate): Large amounts of green leafy vegetables may decrease anticoagulant effect. Alcohol (Major): Increases bleeding risk.",
        },
      ]),
      fetchOpenFda: vi.fn().mockResolvedValue([]),
      searchSmpc: vi.fn().mockResolvedValue([]),
      synthesize: vi.fn().mockResolvedValue(
        JSON.stringify({
          overall_status: "has_interactions",
          entries: [
            {
              target_label_id: "Makanan Tinggi Vitamin K (Sayuran Hijau)",
              category: "food",
              severity: "moderate",
              summary_id: "Asupan vitamin K berlebih dapat menurunkan efek antikoagulan warfarin.",
              mechanism_id: "Antagonisme langsung terhadap inhibisi sintesis faktor pembekuan.",
              clinical_effect_id: "Penurunan nilai INR dan risiko trombosis.",
              management_id: "Pertahankan asupan sayuran hijau yang konsisten setiap minggu dan pantau INR.",
              monitoring_parameters: ["INR"],
            },
          ],
        }),
      ),
      upsertCacheRow: upsertSpy,
      now: () => Date.parse("2026-12-26T00:00:00.000Z"),
    };

    const outcome = await resolveContextualDrugWithLazyCache({
      drug: warfarinDrug,
      type: "food",
      apiKey: "test-key",
      deps,
    });

    expect(outcome.verificationStatus).toBe("verified");
    expect(outcome.overallStatus).toBe("has_interactions");
    expect(outcome.primarySource).toBe("Drugs.com");
    expect(outcome.sourceTier).toBe("drugs_com");
    expect(outcome.sourceBrands).toEqual(["Simarc-2"]);
    expect(outcome.entries).toHaveLength(1);
    expect(outcome.entries[0].entryKey).toBe(
      "warfarin::food::makanan-tinggi-vitamin-k-sayuran-hijau",
    );
    expect(outcome.referenceLinks[0].url).toBe(
      "https://www.drugs.com/food-interactions/warfarin.html",
    );
    expect(upsertSpy).toHaveBeenCalledTimes(1);
  });

  it("falls back to Pass 2 openFDA when Pass 1 Drugs.com returns empty and returns unverified without caching when all sources fail", async () => {
    const upsertSpy = vi.fn().mockResolvedValue(undefined);
    const depsPass2: ContextualLazyCacheDeps = {
      searchDrugsCom: vi.fn().mockResolvedValue([]),
      fetchOpenFda: vi.fn().mockResolvedValue([
        {
          sourceKind: "openfda",
          title: "Ibuprofen — US FDA / DailyMed",
          url: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=ibu-1",
          domain: "dailymed.nlm.nih.gov",
          isSpecificInteractionPage: false,
          excerpt: "Contraindicated in active gastrointestinal bleeding and severe renal impairment.",
        },
      ]),
      searchSmpc: vi.fn().mockResolvedValue([]),
      synthesize: vi.fn().mockResolvedValue(
        JSON.stringify({
          overall_status: "has_interactions",
          entries: [
            {
              target_label_id: "Perdarahan Saluran Cerna Aktif",
              category: "disease",
              severity: "major",
              summary_id: "Ibuprofen dikontraindikasikan pada perdarahan saluran cerna aktif.",
              mechanism_id: "Inhibisi COX-1 merusak perlindungan mukosa lambung.",
              clinical_effect_id: "Eksaserbasi perdarahan saluran cerna berat.",
              management_id: "Hindari penggunaan NSAID dan pertimbangkan analgesik alternatif.",
              monitoring_parameters: ["Hemoglobin", "Tanda perdarahan GI"],
            },
          ],
        }),
      ),
      upsertCacheRow: upsertSpy,
      now: () => Date.parse("2026-12-26T00:00:00.000Z"),
    };

    const res2 = await resolveContextualDrugWithLazyCache({
      drug: ibuprofenDrug,
      type: "disease",
      apiKey: "test-key",
      deps: depsPass2,
    });
    expect(res2.sourceTier).toBe("secondary_clinical");
    expect(res2.primarySource).toBe("US FDA / DailyMed");
    expect(res2.entries).toHaveLength(1);
    expect(upsertSpy).toHaveBeenCalledTimes(1);

    // Total failure -> unverified, NEVER cached
    const failUpsert = vi.fn();
    const failDeps: ContextualLazyCacheDeps = {
      searchDrugsCom: vi.fn().mockResolvedValue([]),
      fetchOpenFda: vi.fn().mockResolvedValue([]),
      searchSmpc: vi.fn().mockResolvedValue([]),
      synthesize: vi.fn(),
      upsertCacheRow: failUpsert,
      now: () => Date.parse("2026-12-26T00:00:00.000Z"),
    };
    const resFail = await resolveContextualDrugWithLazyCache({
      drug: ibuprofenDrug,
      type: "disease",
      apiKey: "test-key",
      deps: failDeps,
    });
    expect(resFail.verificationStatus).toBe("unverified");
    expect(failUpsert).not.toHaveBeenCalled();

    // Staleness helper checks 180-day TTL
    expect(isContextualCacheStale(null)).toBe(true);
    expect(
      isContextualCacheStale("2026-12-20T00:00:00.000Z", Date.parse("2026-12-26T00:00:00.000Z")),
    ).toBe(false);
    expect(
      isContextualCacheStale("2026-01-01T00:00:00.000Z", Date.parse("2026-12-26T00:00:00.000Z")),
    ).toBe(true);
  });

  it("coerces empty or whitespace mechanism_id and clinical_effect_id to null without dropping valid entries", async () => {
    const upsertSpy = vi.fn().mockResolvedValue(undefined);
    const deps: ContextualLazyCacheDeps = {
      searchDrugsCom: vi.fn().mockResolvedValue([
        {
          sourceKind: "drugs_com",
          title: "Warfarin Food Interactions — Drugs.com",
          url: "https://www.drugs.com/food-interactions/warfarin.html",
          domain: "drugs.com",
          isSpecificInteractionPage: true,
          excerpt: "Warfarin + Cranberry juice (Moderate): May increase bleeding risk.",
        },
      ]),
      fetchOpenFda: vi.fn().mockResolvedValue([]),
      searchSmpc: vi.fn().mockResolvedValue([]),
      synthesize: vi.fn().mockResolvedValue(
        JSON.stringify({
          overall_status: "has_interactions",
          entries: [
            {
              target_label_id: "Jus Cranberry",
              category: "beverage",
              severity: "moderate",
              summary_id: "Jus cranberry berpotensi meningkatkan efek antikoagulan warfarin.",
              mechanism_id: "",
              clinical_effect_id: "   ",
              management_id: "Hindari konsumsi jus cranberry berlebih dan pantau INR.",
              monitoring_parameters: ["INR"],
            },
          ],
        }),
      ),
      upsertCacheRow: upsertSpy,
      now: () => Date.parse("2026-12-26T00:00:00.000Z"),
    };

    const outcome = await resolveContextualDrugWithLazyCache({
      drug: warfarinDrug,
      type: "food",
      apiKey: "test-key",
      deps,
    });

    expect(outcome.verificationStatus).toBe("verified");
    expect(outcome.overallStatus).toBe("has_interactions");
    expect(outcome.entries).toHaveLength(1);
    expect(outcome.entries[0].mechanismId).toBeNull();
    expect(outcome.entries[0].clinicalEffectId).toBeNull();
  });

  it("maps cached rows and resolves concurrent drugs while propagating Gemini auth errors", async () => {
    const cachedRow: CachedContextualInteractionRow = {
      id: 10,
      drug_norm: "warfarin",
      drug_display: "Warfarin",
      interaction_type: "food",
      overall_status: "none",
      entries: [],
      reference_links: [
        {
          title: "Warfarin Food Interactions — Drugs.com",
          url: "https://www.drugs.com/food-interactions/warfarin.html",
          domain: "drugs.com",
          isSpecificInteractionPage: true,
          verifiedFromGrounding: true,
        },
      ],
      primary_source: "Drugs.com",
      source_tier: "drugs_com",
      verified_at: "2026-12-25T00:00:00.000Z",
      updated_at: "2026-12-25T00:00:00.000Z",
    };

    const mapped = mapCachedContextualRowToOutcome(cachedRow, warfarinDrug);
    expect(mapped.fromCache).toBe(true);
    expect(mapped.sourceBrands).toEqual(["Simarc-2"]);
    expect(mapped.overallStatus).toBe("none");

    const authDeps: ContextualLazyCacheDeps = {
      searchDrugsCom: vi.fn().mockResolvedValue([
        {
          sourceKind: "drugs_com",
          title: "Warfarin Food Interactions — Drugs.com",
          url: "https://www.drugs.com/food-interactions/warfarin.html",
          domain: "drugs.com",
          isSpecificInteractionPage: true,
          excerpt: "Warfarin + Vitamin K: Maintain consistent intake.",
        },
      ]),
      fetchOpenFda: vi.fn().mockResolvedValue([]),
      searchSmpc: vi.fn().mockResolvedValue([]),
      synthesize: vi.fn().mockRejectedValue({ statusCode: 401, message: "Invalid API key" }),
      upsertCacheRow: vi.fn(),
      now: () => Date.parse("2026-12-26T00:00:00.000Z"),
    };

    await expect(
      resolveContextualDrugsWithConcurrency({
        drugs: [warfarinDrug],
        type: "food",
        apiKey: "bad-key",
        deps: authDeps,
      }),
    ).rejects.toMatchObject({ statusCode: 401 });
  });
});
