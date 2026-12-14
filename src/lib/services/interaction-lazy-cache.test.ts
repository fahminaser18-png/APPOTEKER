import { describe, expect, it, vi } from "vitest";
import { buildCanonicalInteractionPair } from "@/lib/clinical/drug-name-aliases";
import {
  INTERACTION_CACHE_TTL_DAYS,
  isInteractionCacheStale,
  parseInteractionGroundingJson,
  rankAndFilterReferenceLinks,
  resolveGroundingRedirectUrl,
  resolveInteractionPairWithGrounding,
  resolveMissingPairsWithConcurrency,
  type GroundingExecutionOutput,
  type InteractionLazyCacheDeps,
  type RawGroundingChunk,
} from "@/lib/services/interaction-lazy-cache";

function makeValidJsonText(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    severity: "moderate",
    summary_id:
      "Penggunaan parasetamol dosis tinggi rutin bersama warfarin dapat meningkatkan efek antikoagulan dan risiko perdarahan.",
    mechanism_id:
      "Metabolit NAPQI menghambat enzim siklus vitamin K sehingga menurunkan sintesis faktor pembekuan.",
    clinical_effect_id:
      "Peningkatan nilai INR dan potensi memar atau perdarahan klinis terutama pada dosis >2 g/hari selama beberapa hari.",
    management_id:
      "Pantau INR lebih ketat saat memulai atau menghentikan parasetamol dosis rutin; batasi dosis serendah mungkin yang efektif.",
    monitoring_parameters: ["INR / PT", "Tanda perdarahan klinis"],
    // Simulasi LLM mencoba menyelipkan URL karangan ke dalam JSON — HARUS diabaikan 100%!
    urls: ["https://www.drugs.com/drug-interactions/hallucinated-fake-link.html"],
    reference_links: ["https://fake-journal.example/made-up"],
    ...overrides,
  });
}

function makeBaseDeps(
  overrides: Partial<InteractionLazyCacheDeps> = {},
): InteractionLazyCacheDeps {
  return {
    executeGroundedSearch: vi.fn(),
    resolveRedirectUrl: vi.fn(async (uri: string) => uri),
    upsertCachedInteraction: vi.fn(async (payload) => ({
      id: 101,
      ...payload,
      verified_at: "2026-12-14T10:00:00.000Z",
      updated_at: "2026-12-14T10:00:00.000Z",
    })),
    now: () => Date.parse("2026-12-14T10:00:00.000Z"),
    ...overrides,
  };
}

describe("interaction-lazy-cache — Search Grounding Drugs.com-First, Anti-Halusinasi URL & Lazy Cache", () => {
  describe("parseInteractionGroundingJson()", () => {
    it("membersihkan pagar markdown ```json dan memvalidasi skema Zod ketat", () => {
      const fenced = "```json\n" + makeValidJsonText({ severity: "MAJOR" }) + "\n```";
      const parsed = parseInteractionGroundingJson(fenced);
      expect(parsed).not.toBeNull();
      expect(parsed?.severity).toBe("major");
      expect(parsed?.monitoring_parameters).toEqual([
        "INR / PT",
        "Tanda perdarahan klinis",
      ]);
    });

    it("mengembalikan null untuk teks non-JSON atau severity tidak valid", () => {
      expect(parseInteractionGroundingJson("Bukan JSON sama sekali")).toBeNull();
      expect(
        parseInteractionGroundingJson(
          JSON.stringify({ severity: "catastrophic", summary_id: "x" }),
        ),
      ).toBeNull();
    });
  });

  describe("resolveGroundingRedirectUrl()", () => {
    it("me-resolve redirect vertexaisearch.cloud.google.com melalui header Location secara aman", async () => {
      const fakeFetch = vi.fn(async () =>
        new Response(null, {
          status: 302,
          headers: {
            Location:
              "https://www.drugs.com/drug-interactions/acetaminophen-with-warfarin-11-0-2311-0.html",
          },
        }),
      ) as unknown as typeof fetch;

      const resolved = await resolveGroundingRedirectUrl(
        "https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc123",
        { fetchImpl: fakeFetch, timeoutMs: 2500 },
      );

      expect(resolved).toBe(
        "https://www.drugs.com/drug-interactions/acetaminophen-with-warfarin-11-0-2311-0.html",
      );
    });

    it("mengembalikan undefined tanpa melempar error saat resolve timeout atau diblokir", async () => {
      const failingFetch = vi.fn(async () => {
        throw new Error("AbortError: timeout");
      }) as unknown as typeof fetch;

      const resolved = await resolveGroundingRedirectUrl(
        "https://vertexaisearch.cloud.google.com/grounding-api-redirect/blocked",
        { fetchImpl: failingFetch, timeoutMs: 50 },
      );

      expect(resolved).toBeUndefined();
    });
  });

  describe("rankAndFilterReferenceLinks() — prioritas mutlak Drugs.com & buang situs non-medis", () => {
    it("menempatkan drugs.com/drug-interactions/... selalu di indeks 0 di atas drugs.com umum & situs klinis lain, serta membuang blog/forum acak", async () => {
      const chunks: RawGroundingChunk[] = [
        {
          uri: "https://random-health-blog.example/warfarin-tips",
          title: "Random Health Blog",
        },
        {
          uri: "https://www.reddit.com/r/pharmacy/comments/123",
          title: "Reddit Pharmacy Forum",
        },
        {
          uri: "https://www.ncbi.nlm.nih.gov/pmc/articles/PMC123456/",
          title: "Acetaminophen-Warfarin Interaction Study - PMC",
        },
        {
          uri: "https://www.drugs.com/warfarin.html",
          title: "Warfarin Monograph - Drugs.com",
        },
        {
          uri: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/drugs-specific",
          title: "Acetaminophen and Warfarin Interactions - Drugs.com",
        },
        {
          uri: "https://www.fda.gov/drugs/drug-safety-and-availability/warfarin",
          title: "US FDA Warfarin Label",
        },
      ];

      const resolved = await rankAndFilterReferenceLinks(chunks, async (uri) => {
        if (uri.includes("drugs-specific")) {
          return "https://www.drugs.com/drug-interactions/acetaminophen-with-warfarin-11-0-2311-0.html";
        }
        return uri;
      });

      expect(resolved.length).toBe(4);
      // Indeks 0 WAJIB halaman spesifik drugs.com/drug-interactions/...
      expect(resolved[0]).toMatchObject({
        domain: "drugs.com",
        isSpecificInteractionPage: true,
        verifiedFromGrounding: true,
        resolvedUrl:
          "https://www.drugs.com/drug-interactions/acetaminophen-with-warfarin-11-0-2311-0.html",
      });
      // Indeks 1 halaman drugs.com umum
      expect(resolved[1]).toMatchObject({
        domain: "drugs.com",
        isSpecificInteractionPage: false,
        verifiedFromGrounding: true,
      });
      // Situs klinis sekunder setelah drugs.com
      expect(resolved.map((l) => l.domain)).toEqual([
        "drugs.com",
        "drugs.com",
        "fda.gov",
        "ncbi.nlm.nih.gov",
      ]);
      // Blog & forum acak harus dibuang total
      expect(
        resolved.some(
          (l) => l.domain.includes("reddit") || l.domain.includes("blog"),
        ),
      ).toBe(false);
    });

    it("mempertahankan web.uri sebagai fallback url aman bila resolve vertexaisearch gagal/timeout", async () => {
      const vertexUri =
        "https://vertexaisearch.cloud.google.com/grounding-api-redirect/timeout-link";
      const links = await rankAndFilterReferenceLinks(
        [{ uri: vertexUri, title: "drugs.com" }],
        async () => undefined,
      );

      expect(links).toHaveLength(1);
      expect(links[0]).toEqual({
        title: "drugs.com",
        url: vertexUri,
        domain: "drugs.com",
        isSpecificInteractionPage: false,
        verifiedFromGrounding: true,
      });
      expect(links[0].resolvedUrl).toBeUndefined();
    });

    it("mengembalikan array kosong jika seluruh groundingChunks hanyalah forum/blog non-medis", async () => {
      const links = await rankAndFilterReferenceLinks(
        [
          { uri: "https://my-random-blog.example/post", title: "My Blog" },
          { uri: "https://www.reddit.com/r/askdocs/1", title: "Reddit" },
        ],
        async (uri) => uri,
      );

      expect(links).toEqual([]);
    });
  });

  describe("resolveInteractionPairWithGrounding() — Strategi 2-Tahap Drugs.com-First & Anti-Cache saat Gagal", () => {
    it("Pass 1 sukses dengan drugs.com: BERHENTI di Pass 1 (TIDAK memanggil Pass 2), mengabaikan URL karangan teks LLM, dan menyimpan ke cache", async () => {
      const pair = buildCanonicalInteractionPair("Paracetamol", "Warfarin")!;
      const passCalls: Array<{ pass: 1 | 2; prompt: string }> = [];

      const deps = makeBaseDeps({
        executeGroundedSearch: vi.fn(
          async ({ pass, prompt }): Promise<GroundingExecutionOutput> => {
            passCalls.push({ pass, prompt });
            return {
              text: makeValidJsonText(),
              groundingChunks: [
                {
                  uri: "https://www.drugs.com/drug-interactions/acetaminophen-with-warfarin-11-0-2311-0.html",
                  title: "Acetaminophen and Warfarin Interactions - Drugs.com",
                },
              ],
            };
          },
        ),
      });

      const result = await resolveInteractionPairWithGrounding(
        pair,
        "AIzaSyValidTestKey_123",
        deps,
      );

      expect(passCalls).toHaveLength(1);
      expect(passCalls[0].pass).toBe(1);
      expect(passCalls[0].prompt).toContain("site:drugs.com/drug-interactions");
      expect(passCalls[0].prompt).toContain("Acetaminophen");
      expect(passCalls[0].prompt).toContain("Warfarin");

      expect(result.verificationStatus).toBe("verified");
      expect(result.severity).toBe("moderate");
      expect(result.sourceTier).toBe("drugs_com");
      expect(result.primarySource).toBe("Drugs.com");
      expect(result.referenceLinks).toHaveLength(1);
      expect(result.referenceLinks[0].isSpecificInteractionPage).toBe(true);
      expect(result.referenceLinks[0].verifiedFromGrounding).toBe(true);
      // Pastikan URL karangan dari body JSON LLM TIDAK masuk ke referenceLinks
      expect(
        result.referenceLinks.some((link) =>
          link.url.includes("hallucinated-fake-link"),
        ),
      ).toBe(false);

      expect(deps.upsertCachedInteraction).toHaveBeenCalledTimes(1);
      expect(deps.upsertCachedInteraction).toHaveBeenCalledWith(
        expect.objectContaining({
          drug_a_norm: "acetaminophen",
          drug_b_norm: "warfarin",
          severity: "moderate",
          primary_source: "Drugs.com",
          source_tier: "drugs_com",
        }),
      );
    });

    it("Pass 1 tanpa groundingChunk drugs.com -> memicu Pass 2 sekunder (BNF/NHS/FDA/PubMed) dan menyimpan dengan source_tier = 'secondary_clinical'", async () => {
      const pair = buildCanonicalInteractionPair("Metamizole", "Warfarin")!;
      const passCalls: Array<1 | 2> = [];

      const deps = makeBaseDeps({
        executeGroundedSearch: vi.fn(
          async ({ pass }): Promise<GroundingExecutionOutput> => {
            passCalls.push(pass);
            if (pass === 1) {
              // Tidak ada satupun chunk dari drugs.com pada Pass 1
              return {
                text: makeValidJsonText({ severity: "unknown" }),
                groundingChunks: [],
              };
            }
            return {
              text: makeValidJsonText({
                severity: "moderate",
                summary_id:
                  "Metamizole dapat meningkatkan risiko perdarahan bila dikombinasikan dengan warfarin melalui penghambatan agregasi trombosit dan perpindahan ikatan protein.",
              }),
              groundingChunks: [
                {
                  uri: "https://bnf.nice.org.uk/interactions/warfarin/",
                  title: "Warfarin Interactions - BNF NICE",
                },
                {
                  uri: "https://pubmed.ncbi.nlm.nih.gov/31234567/",
                  title: "Metamizole and oral anticoagulants - PubMed",
                },
              ],
            };
          },
        ),
      });

      const result = await resolveInteractionPairWithGrounding(
        pair,
        "AIzaSyValidTestKey_123",
        deps,
      );

      expect(passCalls).toEqual([1, 2]);
      expect(result.verificationStatus).toBe("verified");
      expect(result.sourceTier).toBe("secondary_clinical");
      expect(result.primarySource).toBe("BNF/NHS");
      expect(result.referenceLinks.map((l) => l.domain)).toEqual([
        "bnf.nice.org.uk",
        "ncbi.nlm.nih.gov",
      ]);
      expect(deps.upsertCachedInteraction).toHaveBeenCalledTimes(1);
      expect(deps.upsertCachedInteraction).toHaveBeenCalledWith(
        expect.objectContaining({
          drug_a_norm: "metamizole",
          drug_b_norm: "warfarin",
          source_tier: "secondary_clinical",
          primary_source: "BNF/NHS",
        }),
      );
    });

    it("Anti-cache saat grounding gagal (503/429/timeout) atau tanpa bukti sumber klinis -> kembalikan unverified dan DILARANG menyimpan ke cache", async () => {
      const pair = buildCanonicalInteractionPair("Domperidone", "Ketoconazole")!;

      // Skenario A: Grounding error (503 / timeout)
      const depsError = makeBaseDeps({
        executeGroundedSearch: vi.fn(async () => {
          const err = new Error("Service Unavailable");
          (err as Error & { statusCode?: number }).statusCode = 503;
          throw err;
        }),
      });

      const errorResult = await resolveInteractionPairWithGrounding(
        pair,
        "AIzaSyValidTestKey_123",
        depsError,
      );

      expect(errorResult.verificationStatus).toBe("unverified");
      expect(errorResult.severity).toBe("unknown");
      expect(errorResult.referenceLinks).toEqual([]);
      expect(depsError.upsertCachedInteraction).not.toHaveBeenCalled();

      // Skenario B: LLM menjawab JSON tetapi 0 groundingChunks klinis terverifikasi
      const depsNoEvidence = makeBaseDeps({
        executeGroundedSearch: vi.fn(async () => ({
          text: makeValidJsonText({ severity: "major" }),
          groundingChunks: [],
        })),
      });

      const unverifiedResult = await resolveInteractionPairWithGrounding(
        pair,
        "AIzaSyValidTestKey_123",
        depsNoEvidence,
      );

      expect(unverifiedResult.verificationStatus).toBe("unverified");
      expect(unverifiedResult.severity).toBe("unknown");
      expect(unverifiedResult.referenceLinks).toEqual([]);
      expect(depsNoEvidence.upsertCachedInteraction).not.toHaveBeenCalled();
    });
  });

  describe("resolveMissingPairsWithConcurrency() & TTL 180 hari", () => {
    it("membatasi konkurensi maksimal 2 pasangan paralel untuk melindungi RPM akun BYOK", async () => {
      const pairs = [
        buildCanonicalInteractionPair("Aspirin", "Warfarin")!,
        buildCanonicalInteractionPair("Clopidogrel", "Omeprazole")!,
        buildCanonicalInteractionPair("Amlodipine", "Simvastatin")!,
        buildCanonicalInteractionPair("Ciprofloxacin", "Theophylline")!,
        buildCanonicalInteractionPair("Digoxin", "Furosemide")!,
      ];

      let active = 0;
      let peakActive = 0;

      const deps = makeBaseDeps({
        executeGroundedSearch: vi.fn(async () => {
          active += 1;
          peakActive = Math.max(peakActive, active);
          await new Promise((resolve) => setTimeout(resolve, 25));
          active -= 1;
          return {
            text: makeValidJsonText({ severity: "moderate" }),
            groundingChunks: [
              {
                uri: "https://www.drugs.com/drug-interactions/test-interaction.html",
                title: "Test Interaction - Drugs.com",
              },
            ],
          };
        }),
      });

      const results = await resolveMissingPairsWithConcurrency(
        pairs,
        "AIzaSyValidTestKey_123",
        deps,
        2,
      );

      expect(results).toHaveLength(5);
      expect(peakActive).toBeLessThanOrEqual(2);
      expect(peakActive).toBeGreaterThanOrEqual(1);
    });

    it("mendeteksi kesegaran cache berdasarkan TTL 180 hari", () => {
      const nowMs = Date.parse("2026-12-14T00:00:00.000Z");
      expect(INTERACTION_CACHE_TTL_DAYS).toBe(180);
      // 30 hari lalu -> masih segar
      expect(isInteractionCacheStale("2026-11-14T00:00:00.000Z", nowMs)).toBe(false);
      // 181 hari lalu -> kedaluwarsa (stale)
      expect(isInteractionCacheStale("2026-06-15T00:00:00.000Z", nowMs)).toBe(true);
      expect(isInteractionCacheStale(null, nowMs)).toBe(true);
    });
  });
});
