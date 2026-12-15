import { describe, expect, it, vi } from "vitest";
import { AiAccessDeniedError } from "@/lib/auth/ai-access";
import {
  buildCanonicalInteractionPair,
  type CanonicalInteractionPair,
} from "@/lib/clinical/drug-name-aliases";
import {
  computeInteractionStats,
  createDefaultInteractionEngineDeps,
  INTERACTION_PROGRESSIVE_BATCH_SIZE,
  interactionCheckRequestSchema,
  MAX_INTERACTION_ITEMS_SERVER_SAFETY_CAP,
  pendingInteractionPairSchema,
  resolveManualNameViaRxNav,
  resolvePendingInteractionBatch,
  runInteractionCheck,
  sortInteractionResults,
  type InteractionEngineDeps,
  type InteractionPairOutcome,
  type ResolvedBrandProductInput,
} from "@/lib/clinical/interaction-engine";
import type {
  CachedDrugInteractionRow,
  InteractionLazyCacheDeps,
} from "@/lib/services/interaction-lazy-cache";

const PRODUCT_SANMOL_ID = "11111111-1111-4111-8111-111111111111";
const PRODUCT_PANADOL_ID = "22222222-2222-4222-8222-222222222222";
const PRODUCT_SIMARC_ID = "33333333-3333-4333-8333-333333333333";
const PRODUCT_CLANEXI_ID = "44444444-4444-4444-8444-444444444444";

function makeCachedRow(
  overrides: Partial<CachedDrugInteractionRow> & {
    drug_a_norm: string;
    drug_b_norm: string;
  },
): CachedDrugInteractionRow {
  return {
    id: 1,
    drug_a_display: overrides.drug_a_norm,
    drug_b_display: overrides.drug_b_norm,
    severity: "moderate",
    summary_id: "Ringkasan interaksi terverifikasi.",
    mechanism_id: "Mekanisme klinis terverifikasi.",
    clinical_effect_id: "Dampak klinis terverifikasi.",
    management_id: "Pantau pasien secara berkala.",
    monitoring_parameters: ["INR"],
    reference_links: [
      {
        title: "Interaction Monograph - Drugs.com",
        url: `https://www.drugs.com/drug-interactions/${overrides.drug_a_norm}-with-${overrides.drug_b_norm}.html`,
        resolvedUrl: `https://www.drugs.com/drug-interactions/${overrides.drug_a_norm}-with-${overrides.drug_b_norm}.html`,
        domain: "drugs.com",
        isSpecificInteractionPage: true,
        verifiedFromGrounding: true,
      },
    ],
    primary_source: "Drugs.com",
    source_tier: "drugs_com",
    verified_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeGroundingDeps(
  overrides: Partial<InteractionLazyCacheDeps> = {},
): InteractionLazyCacheDeps {
  return {
    searchTavilyDrugsCom: vi.fn(async (pair) => ({
      status: "ok" as const,
      results: [
        {
          title: `${pair.drugAUsan} and ${pair.drugBUsan} Interactions - Drugs.com`,
          url: `https://www.drugs.com/drug-interactions/${pair.drugANorm}-with-${pair.drugBNorm}.html`,
          content: `Major interaction between ${pair.drugAUsan} and ${pair.drugBUsan}. Avoid concomitant use or monitor closely.`,
          score: 0.96,
        },
      ],
    })),
    fetchOpenFdaEvidence: vi.fn(async () => []),
    fetchPubMedEvidence: vi.fn(async () => []),
    synthesizeInteractionJson: vi.fn(async () =>
      JSON.stringify({
        severity: "major",
        summary_id: "Interaksi mayor yang meningkatkan risiko perdarahan.",
        mechanism_id: "Penghambatan agregasi trombosit dan metabolisme CYP.",
        clinical_effect_id: "Peningkatan risiko perdarahan gastrointestinal.",
        management_id: "Hindari kombinasi atau lakukan pemantauan ketat.",
        monitoring_parameters: ["INR", "Hemoglobin"],
      }),
    ),
    upsertCachedInteraction: vi.fn(async (payload) => ({
      id: 99,
      ...payload,
      updated_at: payload.verified_at,
    })),
    now: () => Date.parse("2026-12-14T10:00:00.000Z"),
    ...overrides,
  };
}

function makeEngineDeps(
  overrides: Partial<InteractionEngineDeps> = {},
): InteractionEngineDeps {
  const brandCatalog = new Map<string, ResolvedBrandProductInput>([
    [
      PRODUCT_SANMOL_ID,
      {
        productId: PRODUCT_SANMOL_ID,
        brandName: "Sanmol 500 mg",
        ingredients: [
          {
            ingredientId: "aaaa1111-1111-4111-8111-111111111111",
            innName: "Paracetamol",
            usanName: "Acetaminophen",
          },
        ],
      },
    ],
    [
      PRODUCT_PANADOL_ID,
      {
        productId: PRODUCT_PANADOL_ID,
        brandName: "Panadol Biru",
        ingredients: [
          {
            ingredientId: "aaaa1111-1111-4111-8111-111111111111",
            innName: "Paracetamol",
            usanName: "Acetaminophen",
          },
        ],
      },
    ],
    [
      PRODUCT_SIMARC_ID,
      {
        productId: PRODUCT_SIMARC_ID,
        brandName: "Simarc-2",
        ingredients: [
          {
            ingredientId: "bbbb2222-2222-4222-8222-222222222222",
            innName: "Warfarin Sodium",
            usanName: "Warfarin",
          },
        ],
      },
    ],
    [
      PRODUCT_CLANEXI_ID,
      {
        productId: PRODUCT_CLANEXI_ID,
        brandName: "Claneksi Forte",
        ingredients: [
          {
            ingredientId: "cccc3333-3333-4333-8333-333333333333",
            innName: "Amoxicillin",
            usanName: "Amoxicillin",
          },
          {
            ingredientId: "dddd4444-4444-4444-8444-444444444444",
            innName: "Clavulanic Acid",
            usanName: "Clavulanic acid",
          },
        ],
      },
    ],
  ]);

  return {
    fetchProductsByIds: vi.fn(async (ids: string[]) =>
      ids
        .map((id: string) => brandCatalog.get(id))
        .filter((item): item is ResolvedBrandProductInput => Boolean(item)),
    ),
    fetchIngredientsByIds: vi.fn(async () => []),
    fetchCachedInteractionsBatch: vi.fn(async () => []),
    resolveAiAccess: vi.fn(async () => ({
      apiKey: "AIzaSyMockByokKey_123456",
      quota: {
        featureKey: "interaction_check" as const,
        used: 1,
        remaining: 2,
        limit: 3,
        resetAt: "00:00 WIB",
        resetDate: "2026-12-15",
      },
    })),
    groundingDeps: makeGroundingDeps(),
    now: () => Date.parse("2026-12-14T10:00:00.000Z"),
    ...overrides,
  };
}

describe("interaction-engine — Validasi Input, Duplikasi Merek, Hemat Kuota & Pengurutan", () => {
  it("memvalidasi daftar 2 sampai 30 item obat dengan Zod (tanpa batas 6 obat) dan default batchMode='full'", () => {
    expect(MAX_INTERACTION_ITEMS_SERVER_SAFETY_CAP).toBe(30);

    expect(
      interactionCheckRequestSchema.safeParse({ items: [{ name: "Warfarin" }] })
        .success,
    ).toBe(false);

    const sevenItemsParsed = interactionCheckRequestSchema.safeParse({
      items: Array.from({ length: 7 }, (_, i) => ({ name: `Obat ${i + 1}` })),
    });
    expect(sevenItemsParsed.success).toBe(true);
    if (sevenItemsParsed.success) {
      expect(sevenItemsParsed.data.batchMode).toBe("full");
    }

    const thirtyItemsParsed = interactionCheckRequestSchema.safeParse({
      items: Array.from({ length: 30 }, (_, i) => ({ name: `Obat ${i + 1}` })),
      batchMode: "progressive",
    });
    expect(thirtyItemsParsed.success).toBe(true);

    expect(
      interactionCheckRequestSchema.safeParse({
        items: Array.from({ length: 31 }, (_, i) => ({ name: `Obat ${i + 1}` })),
      }).success,
    ).toBe(false);

    expect(
      interactionCheckRequestSchema.safeParse({
        items: [{ productId: PRODUCT_SANMOL_ID }, { name: "Warfarin" }],
      }).success,
    ).toBe(true);
  });

  it("mendeteksi Duplikasi Zat Aktif secara deterministik antar dua merek berbeda (Sanmol + Panadol -> Paracetamol) sambil melacak sourceBrands", async () => {
    const cachedRow = makeCachedRow({
      drug_a_norm: "acetaminophen",
      drug_b_norm: "warfarin",
      drug_a_display: "Paracetamol",
      drug_b_display: "Warfarin",
      severity: "moderate",
    });

    const deps = makeEngineDeps({
      fetchCachedInteractionsBatch: vi.fn(async () => [cachedRow]),
    });

    const result = await runInteractionCheck(
      {
        items: [
          { productId: PRODUCT_SANMOL_ID },
          { productId: PRODUCT_PANADOL_ID },
          { productId: PRODUCT_SIMARC_ID },
        ],
      },
      deps,
    );

    expect(result.duplications).toHaveLength(1);
    expect(result.duplications[0]).toMatchObject({
      ingredientNorm: "acetaminophen",
      ingredientDisplay: "Paracetamol",
      severity: "critical",
    });
    expect(result.duplications[0].sourceBrands).toEqual([
      "Sanmol 500 mg",
      "Panadol Biru",
    ]);

    // Hanya ada 1 pasangan unik (acetaminophen::warfarin) meskipun input 3 merek
    expect(result.interactions).toHaveLength(1);
    expect(result.interactions[0].drugASourceBrands).toEqual([
      "Sanmol 500 mg",
      "Panadol Biru",
    ]);
    expect(result.interactions[0].drugBSourceBrands).toEqual(["Simarc-2"]);
    expect(result.stats.duplicationCount).toBe(1);
  });

  it("HEMAT KUOTA (0x potong kuota): jika 100% pasangan cache hit, TIDAK memanggil resolveAiAccess sama sekali", async () => {
    const cachedRow = makeCachedRow({
      drug_a_norm: "acetaminophen",
      drug_b_norm: "warfarin",
      drug_a_display: "Paracetamol",
      drug_b_display: "Warfarin",
      severity: "moderate",
    });

    const resolveAiAccess = vi.fn(async () => {
      throw new AiAccessDeniedError({
        ok: false,
        status: 403,
        code: "BYOK_REQUIRED",
        action: "OPEN_BYOK_MODAL",
        featureKey: "interaction_check",
        error: "BYOK required",
        quota: null,
      });
    });

    const deps = makeEngineDeps({
      fetchCachedInteractionsBatch: vi.fn(async () => [cachedRow]),
      resolveAiAccess,
    });

    const result = await runInteractionCheck(
      {
        items: [{ name: "Paracetamol 500 mg" }, { name: "Warfarin Sodium" }],
      },
      deps,
    );

    expect(deps.fetchCachedInteractionsBatch).toHaveBeenCalledTimes(1);
    expect(resolveAiAccess).not.toHaveBeenCalled();
    expect(deps.groundingDeps.searchTavilyDrugsCom).not.toHaveBeenCalled();
    expect(deps.groundingDeps.synthesizeInteractionJson).not.toHaveBeenCalled();
    expect(result.aiAccessUsed).toBe(false);
    expect(result.quota).toBeNull();
    expect(result.stats.cacheHits).toBe(1);
    expect(result.stats.cacheMisses).toBe(0);
    expect(result.interactions[0].fromCache).toBe(true);
    expect(result.interactions[0].referenceLinks[0].domain).toBe("drugs.com");
  });

  it("HEMAT KUOTA (1x potong kuota): jika ada beberapa pasangan cache miss dalam 1 request, panggil resolveAiAccess HANYA 1 KALI", async () => {
    // 3 obat (Warfarin, Aspirin, Omeprazole) = 3 pasangan; 1 hit, 2 miss
    const hitRow = makeCachedRow({
      drug_a_norm: "aspirin",
      drug_b_norm: "omeprazole",
      drug_a_display: "Aspirin",
      drug_b_display: "Omeprazole",
      severity: "minor",
    });

    const resolveAiAccess = vi.fn(async () => ({
      apiKey: "AIzaSyByokSingleCut_12345",
      quota: {
        featureKey: "interaction_check" as const,
        used: 1,
        remaining: 2,
        limit: 3,
        resetAt: "00:00 WIB",
        resetDate: "2026-12-15",
      },
    }));

    const deps = makeEngineDeps({
      fetchCachedInteractionsBatch: vi.fn(async () => [hitRow]),
      resolveAiAccess,
    });

    const result = await runInteractionCheck(
      {
        items: [
          { name: "Warfarin" },
          { name: "Aspirin" },
          { name: "Omeprazole" },
        ],
      },
      deps,
    );

    expect(deps.fetchCachedInteractionsBatch).toHaveBeenCalledTimes(1);
    expect(resolveAiAccess).toHaveBeenCalledTimes(1);
    expect(result.aiAccessUsed).toBe(true);
    expect(result.quota?.used).toBe(1);
    expect(result.stats.totalPairsChecked).toBe(3);
    expect(result.stats.cacheHits).toBe(1);
    expect(result.stats.cacheMisses).toBe(2);
  });

  it("mengurutkan hasil akhir secara ketat: major -> moderate -> minor -> unverified -> none", () => {
    const sample = (
      pairKey: string,
      severity: InteractionPairOutcome["severity"],
      verificationStatus: InteractionPairOutcome["verificationStatus"],
    ): InteractionPairOutcome => ({
      pairKey,
      drugANorm: "a",
      drugBNorm: "b",
      drugADisplay: "A",
      drugBDisplay: "B",
      drugASourceBrands: [],
      drugBSourceBrands: [],
      severity,
      verificationStatus,
      fromCache: true,
      summaryId: null,
      mechanismId: null,
      clinicalEffectId: null,
      managementId: null,
      monitoringParameters: [],
      referenceLinks: [],
      primarySource: "Drugs.com",
      sourceTier: "drugs_com",
      verifiedAt: null,
    });

    const unsorted: InteractionPairOutcome[] = [
      sample("p-none", "none", "verified"),
      sample("p-minor", "minor", "verified"),
      sample("p-unverified", "unknown", "unverified"),
      sample("p-major", "major", "verified"),
      sample("p-moderate", "moderate", "verified"),
    ];

    const sorted = sortInteractionResults(unsorted);
    expect(sorted.map((item) => item.pairKey)).toEqual([
      "p-major",
      "p-moderate",
      "p-minor",
      "p-unverified",
      "p-none",
    ]);
  });

  it("memecah merek kombinasi lokal (Claneksi Forte -> Amoxicillin + Clavulanic Acid) terhadap obat lain dalam 1 batch query", async () => {
    const deps = makeEngineDeps({
      fetchCachedInteractionsBatch: vi.fn(
        async (pairs: CanonicalInteractionPair[]) =>
          pairs.map((p: CanonicalInteractionPair, idx: number) =>
            makeCachedRow({
              id: idx + 1,
              drug_a_norm: p.drugANorm,
              drug_b_norm: p.drugBNorm,
              drug_a_display: p.drugADisplay,
              drug_b_display: p.drugBDisplay,
              severity:
                p.drugANorm === "amoxicillin" && p.drugBNorm === "warfarin"
                  ? "moderate"
                  : "none",
            }),
          ),
      ),
    });

    const result = await runInteractionCheck(
      {
        items: [
          { productId: PRODUCT_CLANEXI_ID },
          { productId: PRODUCT_SIMARC_ID },
        ],
      },
      deps,
    );

    // 3 zat aktif: amoxicillin, clavulanic acid (1 produk Claneksi Forte), warfarin (Simarc-2)
    // -> hanya 2 pasangan lintas-obat (amoxicillin::clavulanic acid intra-produk WAJIB dilewati)
    expect(result.stats.totalActiveIngredients).toBe(3);
    expect(result.stats.totalPairsChecked).toBe(2);
    expect(result.interactions.map((i) => i.pairKey).sort()).toEqual([
      "amoxicillin::warfarin",
      "clavulanic acid::warfarin",
    ]);
    expect(
      result.interactions.some((i) => i.pairKey === "amoxicillin::clavulanic acid"),
    ).toBe(false);
    expect(deps.fetchCachedInteractionsBatch).toHaveBeenCalledTimes(1);
    expect(deps.resolveAiAccess).not.toHaveBeenCalled();
    expect(result.interactions[0].severity).toBe("moderate");
  });

  it("TIDAK pernah memasangkan zat aktif intra-produk kombinasi (Antasida DOEN: Al(OH)3+Mg(OH)2, Cotrimoxazole: SMX+TMP) sambil tetap mendeteksi duplikasi antar produk", async () => {
    const requestedPairs: string[] = [];
    const deps = makeEngineDeps({
      fetchCachedInteractionsBatch: vi.fn(
        async (pairs: CanonicalInteractionPair[]) => {
          requestedPairs.push(...pairs.map((p) => p.pairKey));
          return pairs.map((p, idx) =>
            makeCachedRow({
              id: idx + 1,
              drug_a_norm: p.drugANorm,
              drug_b_norm: p.drugBNorm,
              drug_a_display: p.drugADisplay,
              drug_b_display: p.drugBDisplay,
              severity: "major",
            }),
          );
        },
      ),
    });

    // Skenario 1: Antasida + Ciprofloxacin -> hanya Al(OH)3+Cipro & Mg(OH)2+Cipro (bukan Al(OH)3+Mg(OH)2!)
    const antasidaRes = await runInteractionCheck(
      {
        items: [{ name: "antasida" }, { name: "Ciprofloxacin" }],
      },
      deps,
    );

    expect(antasidaRes.stats.totalActiveIngredients).toBe(3);
    expect(antasidaRes.stats.totalPairsChecked).toBe(2);
    expect(requestedPairs.sort()).toEqual([
      "aluminum hydroxide::ciprofloxacin",
      "ciprofloxacin::magnesium hydroxide",
    ]);
    expect(
      antasidaRes.interactions.some(
        (i) => i.pairKey === "aluminum hydroxide::magnesium hydroxide",
      ),
    ).toBe(false);

    // Skenario 2: Cotrimoxazole + Captopril -> hanya Captopril+SMX & Captopril+TMP (bukan SMX+TMP!)
    requestedPairs.length = 0;
    const cotriRes = await runInteractionCheck(
      {
        items: [{ name: "cotrimoksazol" }, { name: "Captopril" }],
      },
      deps,
    );

    expect(cotriRes.stats.totalActiveIngredients).toBe(3);
    expect(cotriRes.stats.totalPairsChecked).toBe(2);
    expect(requestedPairs.sort()).toEqual([
      "captopril::sulfamethoxazole",
      "captopril::trimethoprim",
    ]);
    expect(
      cotriRes.interactions.some(
        (i) => i.pairKey === "sulfamethoxazole::trimethoprim",
      ),
    ).toBe(false);

    // Skenario 3: 2 obat antasida kombinasi identik -> tetap mendeteksi Duplikasi Zat Aktif tanpa self-pair
    requestedPairs.length = 0;
    const dupRes = await runInteractionCheck(
      {
        items: [{ name: "Antasida DOEN" }, { name: "Antasida" }],
      },
      deps,
    );

    expect(dupRes.stats.totalPairsChecked).toBe(0);
    expect(dupRes.interactions).toEqual([]);
    expect(dupRes.aiAccessUsed).toBe(false);
    expect(dupRes.duplications.map((d) => d.ingredientNorm).sort()).toEqual([
      "aluminum hydroxide",
      "magnesium hydroxide",
    ]);
  });

  it("memetakan input manual merek lokal kombinasi lewat resolveManualName dan fallback RxNav", async () => {
    const resolveManualName = vi.fn(async (raw: string) => {
      if (raw.toLowerCase() === "merek kombo lokal") {
        return {
          sourceType: "brand" as const,
          label: "Merek Kombo Lokal",
          productId: PRODUCT_CLANEXI_ID,
          dbIngredients: [
            {
              ingredientId: "aaaa1111-1111-4111-8111-111111111111",
              innName: "Sulfamethoxazole",
              usanName: "Sulfamethoxazole",
            },
            {
              ingredientId: "bbbb2222-2222-4222-8222-222222222222",
              innName: "Trimethoprim",
              usanName: "Trimethoprim",
            },
          ],
        };
      }
      return null;
    });

    const deps = makeEngineDeps({
      resolveManualName,
      fetchCachedInteractionsBatch: vi.fn(
        async (pairs: CanonicalInteractionPair[]) =>
          pairs.map((p, idx) =>
            makeCachedRow({
              id: idx + 1,
              drug_a_norm: p.drugANorm,
              drug_b_norm: p.drugBNorm,
              drug_a_display: p.drugADisplay,
              drug_b_display: p.drugBDisplay,
              severity:
                p.drugANorm === "captopril" && p.drugBNorm === "trimethoprim"
                  ? "major"
                  : "none",
            }),
          ),
      ),
    });

    const result = await runInteractionCheck(
      {
        items: [{ name: "Captopril" }, { name: "Merek Kombo Lokal" }],
      },
      deps,
    );

    // Captopril sudah dikenali kamus lokal (tidak panggil resolveManualName); Merek Kombo Lokal dipetakan!
    expect(resolveManualName).toHaveBeenCalledTimes(1);
    expect(resolveManualName).toHaveBeenCalledWith("Merek Kombo Lokal");
    expect(result.resolvedIngredients.map((i) => i.norm)).toEqual([
      "captopril",
      "sulfamethoxazole",
      "trimethoprim",
    ]);
    expect(result.stats.totalPairsChecked).toBe(2);
    expect(
      result.interactions.some(
        (i) => i.pairKey === "sulfamethoxazole::trimethoprim",
      ),
    ).toBe(false);
    expect(result.interactions[0].severity).toBe("major");
    expect(result.interactions[0].drugBSourceBrands).toEqual(["Merek Kombo Lokal"]);

    // Uji helper RxNav gratis untuk memecah kombinasi internasional
    const fakeRxFetch = vi.fn(async (url: string) => {
      if (url.includes("approximateTerm.json")) {
        return new Response(
          JSON.stringify({
            approximateGroup: {
              candidate: [{ rxcui: "198335", score: "85" }],
            },
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          relatedGroup: {
            conceptGroup: [
              {
                tty: "IN",
                conceptProperties: [
                  { name: "Sulfamethoxazole" },
                  { name: "Trimethoprim" },
                ],
              },
            ],
          },
        }),
        { status: 200 },
      );
    });

    const rxParts = await resolveManualNameViaRxNav(
      "Septra DS",
      fakeRxFetch as unknown as typeof fetch,
    );
    expect(rxParts?.map((p) => p.norm)).toEqual([
      "sulfamethoxazole",
      "trimethoprim",
    ]);
  });

  it("mendukung polifarmasi 13 obat sekaligus dan batchMode='progressive' mengembalikan cache hits + duplikasi instan + pendingPairs dengan 1x resolveAiAccess", async () => {
    const thirteenDrugs = [
      { name: "Captopril" },
      { name: "Spironolactone" },
      { name: "Furosemide" },
      { name: "Amlodipine" },
      { name: "Metformin" },
      { name: "Glimepiride" },
      { name: "Simvastatin" },
      { name: "Aspirin" },
      { name: "Clopidogrel" },
      { name: "Omeprazole" },
      { name: "Paracetamol" },
      { name: "Ciprofloxacin" },
      { name: "Digoxin" },
    ];

    const parsed = interactionCheckRequestSchema.safeParse({
      items: thirteenDrugs,
      batchMode: "progressive",
    });
    expect(parsed.success).toBe(true);

    const resolveAiAccess = vi.fn(async () => ({
      apiKey: "AIzaSyProgressiveKey_123",
      quota: {
        featureKey: "interaction_check" as const,
        used: 1,
        remaining: 2,
        limit: 3,
        resetAt: "00:00 WIB",
        resetDate: "2026-12-15",
      },
    }));

    const searchTavilyDrugsCom = vi.fn(async () => ({
      status: "skipped" as const,
      results: [],
    }));

    const deps = makeEngineDeps({
      resolveAiAccess,
      fetchCachedInteractionsBatch: vi.fn(
        async (pairs: CanonicalInteractionPair[]) =>
          pairs
            .filter((p) => p.pairKey === "captopril::spironolactone")
            .map((p) =>
              makeCachedRow({
                id: 77,
                drug_a_norm: p.drugANorm,
                drug_b_norm: p.drugBNorm,
                drug_a_display: p.drugADisplay,
                drug_b_display: p.drugBDisplay,
                severity: "major",
              }),
            ),
      ),
      groundingDeps: {
        ...makeEngineDeps().groundingDeps,
        searchTavilyDrugsCom,
      },
    });

    const result = await runInteractionCheck(
      { items: thirteenDrugs, batchMode: "progressive" },
      deps,
    );

    // C(13, 2) = 78 pasangan unik: 1 cache hit, 77 pendingPairs
    expect(result.stats.totalInputItems).toBe(13);
    expect(result.stats.totalActiveIngredients).toBe(13);
    expect(result.stats.totalPairsChecked).toBe(78);
    expect(result.stats.cacheHits).toBe(1);
    expect(result.stats.cacheMisses).toBe(77);
    expect(result.interactions).toHaveLength(1);
    expect(result.interactions[0].pairKey).toBe("captopril::spironolactone");
    expect(result.pendingPairs).toHaveLength(77);
    expect(result.batchSize).toBe(INTERACTION_PROGRESSIVE_BATCH_SIZE);
    expect(result.aiAccessUsed).toBe(true);
    // Hanya 1x resolveAiAccess untuk seluruh 77 pasangan dan TIDAK mengeksekusi grounding di Fase 1
    expect(resolveAiAccess).toHaveBeenCalledTimes(1);
    expect(searchTavilyDrugsCom).not.toHaveBeenCalled();
  });

  it("batchMode='progressive' saat 100% cache hit TIDAK memanggil resolveAiAccess dan mengembalikan pendingPairs kosong", async () => {
    const cachedRow = makeCachedRow({
      drug_a_norm: "acetaminophen",
      drug_b_norm: "warfarin",
      drug_a_display: "Paracetamol",
      drug_b_display: "Warfarin",
      severity: "moderate",
    });

    const resolveAiAccess = vi.fn(async () => ({
      apiKey: "AIzaSyShouldNotBeUsed",
      quota: null,
    }));

    const deps = makeEngineDeps({
      fetchCachedInteractionsBatch: vi.fn(async () => [cachedRow]),
      resolveAiAccess,
    });

    const result = await runInteractionCheck(
      {
        items: [{ name: "Paracetamol" }, { name: "Warfarin" }],
        batchMode: "progressive",
      },
      deps,
    );

    expect(resolveAiAccess).not.toHaveBeenCalled();
    expect(result.aiAccessUsed).toBe(false);
    expect(result.pendingPairs).toEqual([]);
    expect(result.continuationToken).toBeNull();
    expect(result.batchSize).toBe(INTERACTION_PROGRESSIVE_BATCH_SIZE);
    expect(result.interactions).toHaveLength(1);
  });

  it("fetchCachedInteractionsBatch default memakai filter .in() (bukan .or() panjang) agar polifarmasi 13+ obat tidak terkena 414 URI Too Long", async () => {
    const inCalls: Array<[string, string[]]> = [];
    const orMock = vi.fn();
    const fakeSupabase = {
      from: () => ({
        select: () => ({
          in: (col: string, vals: string[]) => {
            inCalls.push([col, vals]);
            return {
              in: (col2: string, vals2: string[]) => {
                inCalls.push([col2, vals2]);
                return Promise.resolve({ data: [], error: null });
              },
            };
          },
          or: orMock,
        }),
      }),
    };

    const defaultDeps = createDefaultInteractionEngineDeps(
      fakeSupabase as unknown as Parameters<typeof createDefaultInteractionEngineDeps>[0],
      {
        resolveAiAccess: async () => ({ apiKey: "AIzaSyTest", quota: null }),
      },
    );

    const pairs = [
      buildCanonicalInteractionPair("Captopril", "Spironolactone")!,
      buildCanonicalInteractionPair("Aspirin", "Warfarin")!,
    ];
    await defaultDeps.fetchCachedInteractionsBatch(pairs);

    expect(orMock).not.toHaveBeenCalled();
    expect(inCalls[0][0]).toBe("drug_a_norm");
    expect(inCalls[1][0]).toBe("drug_b_norm");
  });

  it("resolvePendingInteractionBatch memproses batch pendingPairs, mempertahankan sourceBrands, mengurutkan hasil, dan computeInteractionStats akurat", async () => {
    const emptyOut = await resolvePendingInteractionBatch(
      [],
      "AIzaSyMock",
      makeGroundingDeps(),
    );
    expect(emptyOut).toEqual([]);

    const pair1 = buildCanonicalInteractionPair("Aspirin", "Warfarin")!;
    const pair2 = buildCanonicalInteractionPair("Captopril", "Furosemide")!;

    const parsedPair1 = pendingInteractionPairSchema.parse({
      ...pair1,
      drugASourceBrands: ["Aspilet 80 mg"],
      drugBSourceBrands: ["Simarc-2"],
    });
    const parsedPair2 = pendingInteractionPairSchema.parse({
      ...pair2,
    });

    expect(parsedPair2.drugASourceBrands).toEqual([]);
    expect(parsedPair2.drugBSourceBrands).toEqual([]);

    const groundingDeps = makeGroundingDeps({
      synthesizeInteractionJson: vi.fn(async ({ pair }) =>
        JSON.stringify({
          severity: pair.pairKey === pair1.pairKey ? "major" : "minor",
          summary_id: "Ringkasan terverifikasi.",
          mechanism_id: "Mekanisme terverifikasi.",
          clinical_effect_id: "Efek klinis terverifikasi.",
          management_id: "Pantau berkala.",
          monitoring_parameters: ["INR"],
        }),
      ),
    });

    const outcomes = await resolvePendingInteractionBatch(
      [parsedPair2, parsedPair1],
      "AIzaSyMock",
      groundingDeps,
    );

    expect(outcomes).toHaveLength(2);
    expect(outcomes[0].pairKey).toBe(pair1.pairKey);
    expect(outcomes[0].severity).toBe("major");
    expect(outcomes[0].drugASourceBrands).toEqual(["Aspilet 80 mg"]);
    expect(outcomes[0].drugBSourceBrands).toEqual(["Simarc-2"]);
    expect(outcomes[1].pairKey).toBe(pair2.pairKey);
    expect(outcomes[1].severity).toBe("minor");

    const stats = computeInteractionStats({
      totalInputItems: 4,
      totalActiveIngredients: 4,
      totalPairsChecked: 6,
      duplicationCount: 1,
      interactions: outcomes,
      cacheHits: 4,
      cacheMisses: 2,
    });

    expect(stats).toEqual({
      totalInputItems: 4,
      totalActiveIngredients: 4,
      totalPairsChecked: 6,
      duplicationCount: 1,
      majorCount: 1,
      moderateCount: 0,
      minorCount: 1,
      noneCount: 0,
      unknownCount: 0,
      unverifiedCount: 0,
      cacheHits: 4,
      cacheMisses: 2,
      drugsComGroundedCount: 2,
      secondaryGroundedCount: 0,
    });
  });

  it("pendingInteractionPairSchema mengizinkan hingga 30 sourceBrands dan fetchCachedInteractionsBatch memecah query menjadi chunk maksimal 30", async () => {
    const pair = buildCanonicalInteractionPair("Aspirin", "Warfarin")!;
    const thirtyBrands = Array.from({ length: 30 }, (_, idx) => `Merek ${idx + 1}`);
    const parsedMax30 = pendingInteractionPairSchema.parse({
      ...pair,
      drugASourceBrands: thirtyBrands,
      drugBSourceBrands: thirtyBrands,
    });
    expect(parsedMax30.drugASourceBrands).toHaveLength(30);
    expect(parsedMax30.drugBSourceBrands).toHaveLength(30);

    expect(() =>
      pendingInteractionPairSchema.parse({
        ...pair,
        drugASourceBrands: [...thirtyBrands, "Merek 31"],
      }),
    ).toThrow();

    const sliceALengths: number[] = [];
    const fakeSupabase = {
      from: () => ({
        select: () => ({
          in: (_col: string, valsA: string[]) => {
            sliceALengths.push(valsA.length);
            return {
              in: () => Promise.resolve({ data: [], error: null }),
            };
          },
        }),
      }),
    };

    const defaultDeps = createDefaultInteractionEngineDeps(
      fakeSupabase as unknown as Parameters<typeof createDefaultInteractionEngineDeps>[0],
      {
        resolveAiAccess: async () => ({ apiKey: "AIzaSyTest", quota: null }),
      },
    );

    const thirtyOnePairs = Array.from({ length: 31 }, (_, idx) =>
      buildCanonicalInteractionPair(
        `aa${String(idx).padStart(2, "0")}drug`,
        "warfarin",
      )!,
    );
    await defaultDeps.fetchCachedInteractionsBatch(thirtyOnePairs);
    expect(sliceALengths).toEqual([30, 1]);
  });
});
