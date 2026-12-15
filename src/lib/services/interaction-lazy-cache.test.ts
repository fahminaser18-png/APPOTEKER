import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildCanonicalInteractionPair } from "@/lib/clinical/drug-name-aliases";

const mockGenerateText = vi.fn();

vi.mock("ai", async () => {
  const actual = await vi.importActual<typeof import("ai")>("ai");
  return {
    ...actual,
    generateText: (...args: unknown[]) => mockGenerateText(...args),
  };
});

import {
  INTERACTION_CACHE_TTL_DAYS,
  TAVILY_SEARCH_ENDPOINT,
  buildDailyMedUrl,
  buildPubMedUrl,
  buildTavilyDrugsComQuery,
  fetchOpenFdaInteractionEvidence,
  fetchPubMedInteractionEvidence,
  filterAndRankTavilyDrugsComEvidence,
  isInteractionCacheStale,
  parseInteractionGroundingJson,
  resolveInteractionPairWithGrounding,
  resolveMissingPairsWithConcurrency,
  searchTavilyDrugsCom,
  synthesizeInteractionWithGemini,
  type ClinicalEvidenceItem,
  type InteractionLazyCacheDeps,
  type TavilySearchResultItem,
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
    searchTavilyDrugsCom: vi.fn(async () => ({
      status: "skipped" as const,
      results: [],
    })),
    fetchOpenFdaEvidence: vi.fn(async () => []),
    fetchPubMedEvidence: vi.fn(async () => []),
    synthesizeInteractionJson: vi.fn(async () => makeValidJsonText()),
    upsertCachedInteraction: vi.fn(async (payload) => ({
      id: 101,
      ...payload,
      verified_at: "2026-12-15T10:00:00.000Z",
      updated_at: "2026-12-15T10:00:00.000Z",
    })),
    now: () => Date.parse("2026-12-15T10:00:00.000Z"),
    ...overrides,
  };
}

describe("interaction-lazy-cache — Pass 1 Tavily (Drugs.com-First) -> Pass 2 openFDA/PubMed -> Gemini Text Synthesis", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("1. Sintesis Gemini Teks Biasa (Tanpa Tool googleSearch — Kompatibel Free Tier BYOK)", () => {
    it("memanggil generateText tanpa property tools/googleSearch dengan temperature 0", async () => {
      mockGenerateText.mockResolvedValueOnce({ text: makeValidJsonText() });

      const pair = buildCanonicalInteractionPair("Paracetamol", "Warfarin")!;
      const text = await synthesizeInteractionWithGemini({
        pass: 1,
        pair,
        apiKey: "AIzaSyFreeTierByokKey_12345",
        system: "System prompt klinis",
        prompt: "Prompt sintesis bukti",
      });

      expect(text).toContain('"severity":"moderate"');
      expect(mockGenerateText).toHaveBeenCalledTimes(1);

      const callArg = mockGenerateText.mock.calls[0][0] as Record<
        string,
        unknown
      >;
      expect(callArg.temperature).toBe(0);
      expect(callArg.maxRetries).toBe(0);
      expect(callArg.tools).toBeUndefined();
      expect("tools" in callArg).toBe(false);
    });

    it("parseInteractionGroundingJson() membersihkan pagar markdown dan membuang URL karangan LLM (.strip())", () => {
      const fenced =
        "```json\n" + makeValidJsonText({ severity: "MAJOR" }) + "\n```";
      const parsed = parseInteractionGroundingJson(fenced);
      expect(parsed).not.toBeNull();
      expect(parsed?.severity).toBe("major");
      expect(parsed?.monitoring_parameters).toEqual([
        "INR / PT",
        "Tanda perdarahan klinis",
      ]);
      expect(
        (parsed as Record<string, unknown> | null)?.urls,
      ).toBeUndefined();
      expect(
        (parsed as Record<string, unknown> | null)?.reference_links,
      ).toBeUndefined();

      expect(parseInteractionGroundingJson("Bukan JSON")).toBeNull();
      expect(
        parseInteractionGroundingJson(
          JSON.stringify({ severity: "extreme", summary_id: "x" }),
        ),
      ).toBeNull();
    });
  });

  describe("2. Pass 1 Tavily Search (Drugs.com-First, Jaminan Ketat <= 1 Kredit per Pasangan)", () => {
    it("mengirim search_depth='basic', include_domains=['drugs.com'], include_answer=false, max_results=5, dan kueri USAN tepat 1 kali", async () => {
      const pair = buildCanonicalInteractionPair("Paracetamol", "Warfarin")!;
      const fetchSpy = vi.fn(async () =>
        new Response(
          JSON.stringify({
            results: [
              {
                title: "Acetaminophen and Warfarin Interactions - Drugs.com",
                url: "https://www.drugs.com/drug-interactions/acetaminophen-with-warfarin-11-0-2311-0.html",
                content:
                  "Moderate interaction: Acetaminophen may increase the hypoprothrombinemic effect of warfarin.",
                score: 0.98,
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );

      const outcome = await searchTavilyDrugsCom(pair, {
        env: { TAVILY_API_KEY: "tvly-test-key-123" },
        fetchImpl: fetchSpy as unknown as typeof fetch,
      });

      expect(outcome.status).toBe("ok");
      expect(outcome.results).toHaveLength(1);
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      const [calledUrl, calledInit] = fetchSpy.mock.calls[0] as unknown as [
        string,
        RequestInit,
      ];
      expect(calledUrl).toBe(TAVILY_SEARCH_ENDPOINT);
      expect(calledInit.method).toBe("POST");
      expect(
        (calledInit.headers as Record<string, string>).Authorization,
      ).toBe("Bearer tvly-test-key-123");

      const parsedBody = JSON.parse(String(calledInit.body)) as Record<
        string,
        unknown
      >;
      expect(parsedBody).toEqual({
        query: buildTavilyDrugsComQuery(pair),
        search_depth: "basic",
        include_domains: ["drugs.com"],
        include_answer: false,
        max_results: 5,
      });
      expect(parsedBody.query).toBe('"Acetaminophen" "Warfarin" drug interactions');
    });

    it("tidak memanggil Tavily sama sekali bila TAVILY_API_KEY kosong", async () => {
      const pair = buildCanonicalInteractionPair("Captopril", "Trimethoprim")!;
      const fetchSpy = vi.fn();

      const outcome = await searchTavilyDrugsCom(pair, {
        env: {},
        fetchImpl: fetchSpy as unknown as typeof fetch,
      });

      expect(outcome).toEqual({ status: "skipped", results: [] });
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("tidak pernah retry Tavily saat error kuota 429/432/402/500 (jaminan <= 1 kredit per pasangan)", async () => {
      const pair = buildCanonicalInteractionPair("Simvastatin", "Clarithromycin")!;

      for (const status of [401, 402, 429, 432, 503]) {
        const fetchSpy = vi.fn(
          async () => new Response("limit reached", { status }),
        );
        const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

        try {
          const outcome = await searchTavilyDrugsCom(pair, {
            env: { TAVILY_API_KEY: "tvly-test-key" },
            fetchImpl: fetchSpy as unknown as typeof fetch,
          });
          expect(outcome).toEqual({ status: "failed", results: [] });
          expect(fetchSpy).toHaveBeenCalledTimes(1);
        } finally {
          warnSpy.mockRestore();
        }
      }
    });

    it("menempatkan drugs.com/drug-interactions/... (isSpecificInteractionPage: true) di indeks 0 dan membuang monografi umum/package insert, indeks generik, serta domain non-drugs.com", () => {
      const pair = buildCanonicalInteractionPair("Paracetamol", "Warfarin")!;
      const rawResults: TavilySearchResultItem[] = [
        {
          title: "Random Blog About Warfarin",
          url: "https://random-blog.example/warfarin-acetaminophen",
          content: "Acetaminophen and warfarin interaction discussion.",
          score: 0.99,
        },
        {
          title: "Warfarin Drug Interactions Index - Drugs.com",
          url: "https://www.drugs.com/drug-interactions/warfarin-index.html",
          content: "Index of drugs interacting with warfarin and acetaminophen.",
          score: 0.97,
        },
        {
          title: "Warfarin Monograph - Drugs.com",
          url: "https://www.drugs.com/monograph/warfarin.html",
          content:
            "Concomitant use of warfarin with high-dose acetaminophen may increase INR and bleeding interaction risk.",
          score: 0.91,
        },
        {
          title: "Acetaminophen and Warfarin Interactions - Drugs.com",
          url: "https://www.drugs.com/drug-interactions/acetaminophen-with-warfarin-11-0-2311-0.html",
          content:
            "Moderate interaction: Acetaminophen may increase the anticoagulant effect of warfarin.",
          score: 0.85,
        },
      ];

      const ranked = filterAndRankTavilyDrugsComEvidence(rawResults, pair);
      expect(ranked).toHaveLength(1);
      expect(ranked[0]).toMatchObject({
        sourceKind: "drugs_com",
        domain: "drugs.com",
        isSpecificInteractionPage: true,
        url: "https://www.drugs.com/drug-interactions/acetaminophen-with-warfarin-11-0-2311-0.html",
      });
    });

    it("menolak halaman ringkasan 1 produk (tanpa -with- / drug-disease), halaman /disease-interactions/, dan halaman pasangan obat lain (-with-<obat-ketiga>), tetapi menerima URL pasangan valid", () => {
      // Kasus 1: pasangan yang hanya dikembalikan halaman single-product & wrong-partner -> WAJIB 0 hasil
      const comboSelfPair = buildCanonicalInteractionPair(
        "Aluminum Hydroxide",
        "Magnesium Hydroxide",
      )!;
      const pollutedResults: TavilySearchResultItem[] = [
        {
          title: "Aluminum hydroxide/magnesium hydroxide Interactions - Drugs.com",
          url: "https://www.drugs.com/drug-interactions/aluminum-hydroxide-magnesium-hydroxide.html",
          content:
            "Major disease interaction: renal dysfunction and bowel obstruction with aluminum hydroxide/magnesium hydroxide.",
          score: 0.99,
        },
        {
          title:
            "Aluminum hydroxide / magnesium hydroxide and Magnesium citrate Interactions",
          url: "https://www.drugs.com/drug-interactions/aluminum-hydroxide-magnesium-hydroxide-with-magnesium-citrate-140-0-1513-0.html",
          content:
            "Moderate interaction between aluminum hydroxide/magnesium hydroxide and magnesium citrate.",
          score: 0.96,
        },
        {
          title: "Renal Dysfunction Disease Interaction - Drugs.com",
          url: "https://www.drugs.com/disease-interactions/aluminum-hydroxide-magnesium-hydroxide.html",
          content: "Major disease interaction in kidney disease.",
          score: 0.95,
        },
      ];

      expect(
        filterAndRankTavilyDrugsComEvidence(pollutedResults, comboSelfPair),
      ).toEqual([]);

      // Kasus 2: pasangan valid Aluminum Hydroxide + Ciprofloxacin menerima URL pasangan 2 obat (termasuk URL kombo-dengan-ciprofloxacin) dan membuang pasangan obat lain
      const validPair = buildCanonicalInteractionPair(
        "Aluminum Hydroxide",
        "Ciprofloxacin",
      )!;
      const mixedValidResults: TavilySearchResultItem[] = [
        {
          title: "Ciprofloxacin Interactions Overview - Drugs.com",
          url: "https://www.drugs.com/drug-interactions/ciprofloxacin.html",
          content: "There are 350 drugs known to interact with ciprofloxacin.",
          score: 0.99,
        },
        {
          title: "Ciprofloxacin and Calcium carbonate Interactions - Drugs.com",
          url: "https://www.drugs.com/drug-interactions/ciprofloxacin-with-calcium-carbonate-672-0-464-0.html",
          content:
            "Major interaction between ciprofloxacin and calcium carbonate.",
          score: 0.98,
        },
        {
          title:
            "Aluminum hydroxide / magnesium hydroxide and Ciprofloxacin Interactions - Drugs.com",
          url: "https://www.drugs.com/drug-interactions/aluminum-hydroxide-magnesium-hydroxide-with-ciprofloxacin-140-0-672-0.html",
          content:
            "Major interaction: aluminum hydroxide and magnesium hydroxide markedly decrease ciprofloxacin absorption by chelation.",
          score: 0.94,
        },
        {
          title: "Ciprofloxacin and Aluminum hydroxide Interactions - Drugs.com",
          url: "https://www.drugs.com/drug-interactions/ciprofloxacin-with-aluminum-hydroxide-672-0-137-0.html",
          content:
            "Major interaction: aluminum hydroxide chelates ciprofloxacin in the GI tract.",
          score: 0.95,
        },
      ];

      const validRanked = filterAndRankTavilyDrugsComEvidence(
        mixedValidResults,
        validPair,
      );
      expect(validRanked).toHaveLength(2);
      expect(validRanked.map((item) => item.url)).toEqual([
        "https://www.drugs.com/drug-interactions/ciprofloxacin-with-aluminum-hydroxide-672-0-137-0.html",
        "https://www.drugs.com/drug-interactions/aluminum-hydroxide-magnesium-hydroxide-with-ciprofloxacin-140-0-672-0.html",
      ]);
      expect(validRanked.every((item) => item.isSpecificInteractionPage)).toBe(
        true,
      );
    });
  });

  describe("3. Pass 2 Parsers — URL Kanonik Resmi DailyMed (setid) & PubMed (PMID)", () => {
    it("fetchOpenFdaInteractionEvidence() mengekstrak drug_interactions dan membentuk URL kanonik DailyMed", async () => {
      const pair = buildCanonicalInteractionPair("Simvastatin", "Clarithromycin")!;

      const fetchSpy = vi.fn(async (url: string) => {
        if (url.includes("Simvastatin")) {
          return new Response(
            JSON.stringify({
              results: [
                {
                  set_id: "00896fff-081d-4553-be8c-1999a8a73dda",
                  openfda: {
                    generic_name: ["SIMVASTATIN"],
                    product_type: ["HUMAN PRESCRIPTION DRUG"],
                  },
                  drug_interactions: [
                    "Concomitant use of simvastatin with strong CYP3A4 inhibitors such as clarithromycin is contraindicated due to increased risk of myopathy and rhabdomyolysis.",
                  ],
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response("Not found", { status: 404 });
      });

      const evidence = await fetchOpenFdaInteractionEvidence(pair, {
        env: { OPENFDA_API_KEY: "fda-test" },
        fetchImpl: fetchSpy as unknown as typeof fetch,
      });

      expect(evidence).toHaveLength(1);
      expect(evidence[0]).toMatchObject({
        sourceKind: "openfda",
        domain: "dailymed.nlm.nih.gov",
        url: buildDailyMedUrl("00896fff-081d-4553-be8c-1999a8a73dda"),
        isSpecificInteractionPage: false,
      });
      expect(evidence[0].excerpt).toContain("clarithromycin");
    });

    it("fetchPubMedInteractionEvidence() mengambil PMID + abstrak XML dan membentuk URL kanonik PubMed", async () => {
      const pair = buildCanonicalInteractionPair("Paracetamol", "Warfarin")!;

      const fetchSpy = vi.fn(async (url: string) => {
        if (url.includes("esearch.fcgi")) {
          return new Response(
            JSON.stringify({
              esearchresult: { idlist: ["38273155"] },
            }),
            { status: 200 },
          );
        }
        if (url.includes("efetch.fcgi")) {
          return new Response(
            `<?xml version="1.0" encoding="UTF-8"?>
            <PubmedArticleSet>
              <PubmedArticle>
                <MedlineCitation>
                  <PMID>38273155</PMID>
                  <Article>
                    <Journal>
                      <Title>British Journal of Clinical Pharmacology</Title>
                      <JournalIssue><PubDate><Year>2024</Year></PubDate></JournalIssue>
                    </Journal>
                    <ArticleTitle>Acetaminophen and warfarin interaction on INR elevation</ArticleTitle>
                    <Abstract>
                      <AbstractText Label="RESULTS">Regular acetaminophen use significantly increased INR in patients taking warfarin.</AbstractText>
                    </Abstract>
                  </Article>
                </MedlineCitation>
              </PubmedArticle>
            </PubmedArticleSet>`,
            { status: 200 },
          );
        }
        return new Response("unexpected", { status: 404 });
      });

      const evidence = await fetchPubMedInteractionEvidence(pair, {
        env: { NCBI_API_KEY: "ncbi-test" },
        fetchImpl: fetchSpy as unknown as typeof fetch,
      });

      expect(evidence).toHaveLength(1);
      expect(evidence[0]).toMatchObject({
        sourceKind: "pubmed",
        domain: "ncbi.nlm.nih.gov",
        url: buildPubMedUrl("38273155"),
        isSpecificInteractionPage: false,
      });
      expect(evidence[0].url).toBe("https://pubmed.ncbi.nlm.nih.gov/38273155/");
      expect(evidence[0].excerpt).toContain("significantly increased INR");
    });
  });

  describe("4. Orkestrasi Pass 1 -> Pass 2 Fallback, Anti-Halusinasi URL & Anti-Cache", () => {
    it("berhenti di Pass 1 bila drugs.com ditemukan (0 panggilan ke openFDA/PubMed) dan menolak URL karangan LLM", async () => {
      const pair = buildCanonicalInteractionPair("Paracetamol", "Warfarin")!;

      const deps = makeBaseDeps({
        searchTavilyDrugsCom: vi.fn(async () => ({
          status: "ok" as const,
          results: [
            {
              title: "Warfarin Monograph - Drugs.com",
              url: "https://www.drugs.com/monograph/warfarin.html",
              content:
                "Warfarin interaction with acetaminophen may increase INR.",
              score: 0.9,
            },
            {
              title: "Acetaminophen and Warfarin Interactions - Drugs.com",
              url: "https://www.drugs.com/drug-interactions/acetaminophen-with-warfarin-11-0-2311-0.html",
              content:
                "Moderate interaction between acetaminophen and warfarin.",
              score: 0.95,
            },
          ],
        })),
        synthesizeInteractionJson: vi.fn(async () => makeValidJsonText()),
      });

      const result = await resolveInteractionPairWithGrounding(
        pair,
        "AIzaSyValidByokKey_123",
        deps,
      );

      expect(deps.searchTavilyDrugsCom).toHaveBeenCalledTimes(1);
      expect(deps.fetchOpenFdaEvidence).not.toHaveBeenCalled();
      expect(deps.fetchPubMedEvidence).not.toHaveBeenCalled();
      expect(deps.synthesizeInteractionJson).toHaveBeenCalledTimes(1);
      expect(deps.synthesizeInteractionJson).toHaveBeenCalledWith(
        expect.objectContaining({ pass: 1 }),
      );

      expect(result.verificationStatus).toBe("verified");
      expect(result.sourceTier).toBe("drugs_com");
      expect(result.primarySource).toBe("Drugs.com");
      // Hanya halaman interaksi spesifik Drugs.com yang disimpan (monografi umum dibuang)
      expect(result.referenceLinks).toHaveLength(1);
      expect(result.referenceLinks[0]).toMatchObject({
        domain: "drugs.com",
        isSpecificInteractionPage: true,
        verifiedFromGrounding: true,
        url: "https://www.drugs.com/drug-interactions/acetaminophen-with-warfarin-11-0-2311-0.html",
      });
      // URL karangan dari body JSON LLM ditolak total
      expect(
        result.referenceLinks.some((l) =>
          l.url.includes("hallucinated-fake-link"),
        ),
      ).toBe(false);
      expect(deps.upsertCachedInteraction).toHaveBeenCalledTimes(1);
    });

    it("otomatis fallback ke Pass 2 (openFDA + PubMed) saat Tavily gagal/kuota habis (429/432/402), TAVILY_API_KEY kosong, atau obat non-AS menghasilkan 0 hasil drugs.com", async () => {
      const pair = buildCanonicalInteractionPair("Metamizole", "Warfarin")!;
      const openFdaItem: ClinicalEvidenceItem = {
        sourceKind: "openfda",
        title: "US FDA / DailyMed — WARFARIN SODIUM (Drug Interactions)",
        url: buildDailyMedUrl("0cbce382-9c88-4f58-ae0f-532a841e8f95"),
        domain: "dailymed.nlm.nih.gov",
        isSpecificInteractionPage: false,
        excerpt:
          "NSAIDs and pyrazolone derivatives may potentiate anticoagulant bleeding risk with warfarin.",
      };
      const pubMedItem: ClinicalEvidenceItem = {
        sourceKind: "pubmed",
        title: "Metamizole and oral anticoagulants interaction (2023)",
        url: buildPubMedUrl("31234567"),
        domain: "ncbi.nlm.nih.gov",
        isSpecificInteractionPage: false,
        excerpt:
          "Concomitant metamizole with warfarin increases bleeding risk.",
      };

      const scenarios: Array<{
        label: string;
        tavilyOutcome: Awaited<
          ReturnType<InteractionLazyCacheDeps["searchTavilyDrugsCom"]>
        >;
      }> = [
        {
          label: "Tavily quota/error (429/432/402)",
          tavilyOutcome: { status: "failed", results: [] },
        },
        {
          label: "TAVILY_API_KEY kosong",
          tavilyOutcome: { status: "skipped", results: [] },
        },
        {
          label: "Obat non-AS dengan 0 hasil drugs.com relevan",
          tavilyOutcome: { status: "empty", results: [] },
        },
      ];

      for (const scenario of scenarios) {
        const deps = makeBaseDeps({
          searchTavilyDrugsCom: vi.fn(async () => scenario.tavilyOutcome),
          fetchOpenFdaEvidence: vi.fn(async () => [openFdaItem]),
          fetchPubMedEvidence: vi.fn(async () => [pubMedItem]),
          synthesizeInteractionJson: vi.fn(async () =>
            makeValidJsonText({ severity: "moderate" }),
          ),
        });

        const result = await resolveInteractionPairWithGrounding(
          pair,
          "AIzaSyValidByokKey_123",
          deps,
        );

        expect(result.verificationStatus, scenario.label).toBe("verified");
        expect(result.sourceTier, scenario.label).toBe("secondary_clinical");
        expect(result.primarySource, scenario.label).toBe("US FDA & PubMed");
        expect(
          result.referenceLinks.map((l) => l.url),
          scenario.label,
        ).toEqual([
          "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=0cbce382-9c88-4f58-ae0f-532a841e8f95",
          "https://pubmed.ncbi.nlm.nih.gov/31234567/",
        ]);
        expect(deps.synthesizeInteractionJson).toHaveBeenCalledWith(
          expect.objectContaining({ pass: 2 }),
        );
        expect(deps.upsertCachedInteraction).toHaveBeenCalledTimes(1);
      }
    });

    it("tetap berhasil di Pass 2 bila salah satu sumber (openFDA) gagal tetapi PubMed berhasil, dengan primarySource jujur 'NCBI PubMed'", async () => {
      const pair = buildCanonicalInteractionPair("Metamizole", "Aspirin")!;
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

      try {
        const deps = makeBaseDeps({
          searchTavilyDrugsCom: vi.fn(async () => ({
            status: "skipped" as const,
            results: [],
          })),
          fetchOpenFdaEvidence: vi.fn(async () => {
            throw new Error("openFDA timeout");
          }),
          fetchPubMedEvidence: vi.fn(async () => [
            {
              sourceKind: "pubmed" as const,
              title: "Metamizole impairs antiplatelet effect of aspirin",
              url: buildPubMedUrl("29012345"),
              domain: "ncbi.nlm.nih.gov",
              isSpecificInteractionPage: false,
              excerpt:
                "Metamizole interferes with aspirin inhibition of platelet aggregation.",
            },
          ]),
          synthesizeInteractionJson: vi.fn(async () =>
            makeValidJsonText({ severity: "major" }),
          ),
        });

        const result = await resolveInteractionPairWithGrounding(
          pair,
          "AIzaSyValidByokKey_123",
          deps,
        );

        expect(result.verificationStatus).toBe("verified");
        expect(result.sourceTier).toBe("secondary_clinical");
        expect(result.primarySource).toBe("NCBI PubMed");
        expect(result.referenceLinks).toEqual([
          expect.objectContaining({
            url: "https://pubmed.ncbi.nlm.nih.gov/29012345/",
            domain: "ncbi.nlm.nih.gov",
            verifiedFromGrounding: true,
          }),
        ]);
      } finally {
        warnSpy.mockRestore();
      }
    });

    it("Anti-Cache: bila Pass 1 dan Pass 2 sama-sama 0 bukti (atau sintesis Gemini gagal), kembalikan unverified dan DILARANG menyimpan ke cache", async () => {
      const pair = buildCanonicalInteractionPair("Domperidone", "Ketoconazole")!;
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

      try {
        // Skenario A: Pass 1 & Pass 2 kosong 0 bukti
        const depsEmpty = makeBaseDeps({
          searchTavilyDrugsCom: vi.fn(async () => ({
            status: "empty" as const,
            results: [],
          })),
          fetchOpenFdaEvidence: vi.fn(async () => []),
          fetchPubMedEvidence: vi.fn(async () => []),
        });

        const resEmpty = await resolveInteractionPairWithGrounding(
          pair,
          "AIzaSyValidByokKey_123",
          depsEmpty,
        );

        expect(resEmpty.verificationStatus).toBe("unverified");
        expect(resEmpty.severity).toBe("unknown");
        expect(resEmpty.referenceLinks).toEqual([]);
        expect(depsEmpty.synthesizeInteractionJson).not.toHaveBeenCalled();
        expect(depsEmpty.upsertCachedInteraction).not.toHaveBeenCalled();

        // Skenario B: Bukti ada di Pass 1 tetapi sintesis Gemini Pass 1 & Pass 2 gagal -> tidak di-cache
        const depsGeminiFail = makeBaseDeps({
          searchTavilyDrugsCom: vi.fn(async () => ({
            status: "ok" as const,
            results: [
              {
                title: "Domperidone and Ketoconazole Interactions - Drugs.com",
                url: "https://www.drugs.com/drug-interactions/domperidone-with-ketoconazole.html",
                content:
                  "Major interaction: ketoconazole increases domperidone QT prolongation risk.",
              },
            ],
          })),
          fetchOpenFdaEvidence: vi.fn(async () => []),
          fetchPubMedEvidence: vi.fn(async () => []),
          synthesizeInteractionJson: vi.fn(async () => {
            const err = new Error("Service Unavailable");
            (err as Error & { statusCode?: number }).statusCode = 503;
            throw err;
          }),
        });

        const resGeminiFail = await resolveInteractionPairWithGrounding(
          pair,
          "AIzaSyValidByokKey_123",
          depsGeminiFail,
        );

        expect(resGeminiFail.verificationStatus).toBe("unverified");
        expect(resGeminiFail.referenceLinks).toEqual([]);
        expect(depsGeminiFail.upsertCachedInteraction).not.toHaveBeenCalled();
        // Otomatis mencoba Pass 2 saat Pass 1 gagal sintesis tanpa perlu klik verifikasi ulang
        expect(depsGeminiFail.fetchOpenFdaEvidence).toHaveBeenCalledTimes(1);
        expect(depsGeminiFail.fetchPubMedEvidence).toHaveBeenCalledTimes(1);
      } finally {
        warnSpy.mockRestore();
      }
    });

    it("otomatis lanjut ke Pass 2 dalam 1 request yang sama (tanpa klik verifikasi ulang) bila Pass 1 menghasilkan severity 'unknown' atau gagal sintesis", async () => {
      const pair = buildCanonicalInteractionPair("Captopril", "Trimethoprim")!;

      const deps = makeBaseDeps({
        searchTavilyDrugsCom: vi.fn(async () => ({
          status: "ok" as const,
          results: [
            {
              title: "Captopril Monograph - Drugs.com",
              url: "https://www.drugs.com/monograph/captopril.html",
              content:
                "Captopril general monograph mentioning trimethoprim interaction briefly.",
            },
          ],
        })),
        fetchOpenFdaEvidence: vi.fn(async () => [
          {
            sourceKind: "openfda" as const,
            title: "US FDA / DailyMed — SULFAMETHOXAZOLE AND TRIMETHOPRIM",
            url: buildDailyMedUrl("079c828c-148f-45b9-966e-d8906043b2a2"),
            domain: "dailymed.nlm.nih.gov",
            isSpecificInteractionPage: false,
            excerpt:
              "Hyperkalemia reported with concomitant ACE inhibitors such as captopril.",
            mentionsPartnerDirectly: true,
          },
        ]),
        fetchPubMedEvidence: vi.fn(async () => [
          {
            sourceKind: "pubmed" as const,
            title: "Trimethoprim and ACE inhibitor hyperkalemia study (2024)",
            url: buildPubMedUrl("1981707"),
            domain: "ncbi.nlm.nih.gov",
            isSpecificInteractionPage: false,
            excerpt: "Severe hyperkalemia with captopril and trimethoprim.",
          },
          {
            sourceKind: "pubmed" as const,
            title: "Second study (2023)",
            url: buildPubMedUrl("1981708"),
            domain: "ncbi.nlm.nih.gov",
            isSpecificInteractionPage: false,
            excerpt: "Second abstract.",
          },
          {
            sourceKind: "pubmed" as const,
            title: "Third study (2022)",
            url: buildPubMedUrl("1981709"),
            domain: "ncbi.nlm.nih.gov",
            isSpecificInteractionPage: false,
            excerpt: "Third abstract.",
          },
          {
            sourceKind: "pubmed" as const,
            title: "Fourth study (2021)",
            url: buildPubMedUrl("1981710"),
            domain: "ncbi.nlm.nih.gov",
            isSpecificInteractionPage: false,
            excerpt: "Fourth abstract.",
          },
        ]),
        synthesizeInteractionJson: vi.fn(async ({ pass }) => {
          if (pass === 1) {
            return makeValidJsonText({ severity: "unknown" });
          }
          return makeValidJsonText({ severity: "major" });
        }),
      });

      const result = await resolveInteractionPairWithGrounding(
        pair,
        "AIzaSyValidByokKey_123",
        deps,
      );

      expect(deps.fetchOpenFdaEvidence).toHaveBeenCalledTimes(1);
      expect(deps.fetchPubMedEvidence).toHaveBeenCalledTimes(1);
      expect(result.verificationStatus).toBe("verified");
      expect(result.severity).toBe("major");
      expect(result.sourceTier).toBe("secondary_clinical");
      expect(result.primarySource).toBe("US FDA & PubMed");
      // Referensi Pass 2 tetap ringkas (maks. 3 tautan, bukan 5+)
      expect(result.referenceLinks.length).toBeLessThanOrEqual(3);
    });
  });

  describe("5. Konkurensi Maksimal 2 Paralel & TTL Cache 180 Hari", () => {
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
        searchTavilyDrugsCom: vi.fn(async (pair) => {
          active += 1;
          peakActive = Math.max(peakActive, active);
          await new Promise((resolve) => setTimeout(resolve, 25));
          active -= 1;
          return {
            status: "ok" as const,
            results: [
              {
                title: `${pair.drugAUsan} and ${pair.drugBUsan} Interactions - Drugs.com`,
                url: `https://www.drugs.com/drug-interactions/${pair.drugANorm}-with-${pair.drugBNorm}.html`,
                content: `Moderate interaction between ${pair.drugAUsan} and ${pair.drugBUsan}.`,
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
      const nowMs = Date.parse("2026-12-15T00:00:00.000Z");
      expect(INTERACTION_CACHE_TTL_DAYS).toBe(180);
      expect(isInteractionCacheStale("2026-11-15T00:00:00.000Z", nowMs)).toBe(false);
      expect(isInteractionCacheStale("2026-06-15T00:00:00.000Z", nowMs)).toBe(true);
      expect(isInteractionCacheStale(null, nowMs)).toBe(true);
    });
  });
});
