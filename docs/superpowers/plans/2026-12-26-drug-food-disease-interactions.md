# Drug–Food & Drug–Disease Interactions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add two clinical sub-features — **Interaksi Obat–Makanan** (`food`) and **Interaksi Obat–Penyakit** (`disease`) — as lazy-loaded tabs on `/interaksi/hasil`, backed by a dedicated per-ingredient Supabase cache table, 2-pass Drugs.com-First + openFDA/SmPC grounding, and HMAC session-scoped quota protection.

**Architecture:** `POST /api/interactions/check` continues screening Drug–Drug interactions for ≥2 drugs and also returns an HMAC-SHA256 `contextualSessionToken` bound to `userId`, resolved canonical `drugNorms`, and `quotaConsumed`. Clicking the **Obat–Makanan** or **Obat–Penyakit** tab triggers `POST /api/interactions/contextual`, which reads `public.drug_contextual_interactions` (180-day TTL), runs 2-pass Drugs.com-First + openFDA/SmPC grounding with Gemini (`temperature: 0`, strict Zod) for cache misses (progressive 3-drug batches for polypharmacy), and renders collapsed-by-default severity-sorted dropdown cards consistent with Tab 1.

**Tech Stack:** Next.js 16 (App Router, TypeScript `strict: true`), Supabase PostgreSQL + RLS, Vercel AI SDK (`ai`, `@ai-sdk/google`), Tavily Search API, openFDA Drug Label API, Zod, Tailwind CSS + `shadcn/ui` (`Tabs`), `lucide-react`, Vitest.

## Global Constraints

- **Input Floor Unchanged:** `/interaksi` remains minimum `2` drugs, maximum `30` drugs (`MIN_INTERACTION_DRUGS = 2`, `MAX_INTERACTION_DRUGS = 30`).
- **Strict Grounding & Temperature 0:** All Gemini synthesis calls MUST use `temperature: 0` via `runGeminiProfileWithFallback("interaction")` and strict Zod validation; when evidence lacks direct drug–food or drug–disease interaction data, return `overall_status: "unknown"` (`Bukti Terbatas`), never fabricate.
- **Zero URL Hallucination:** `reference_links` are injected deterministically on the server from verified evidence URLs (`http`/`https`); LLM JSON output must never emit URLs.
- **Strict Drugs.com URL Gates:** `food` accepts ONLY `drugs.com/food-interactions/<slug>.html` matching the target drug; `disease` accepts ONLY `drugs.com/disease-interactions/<slug>.html` matching the target drug.
- **Zero Server Storage for BYOK:** `x-gemini-api-key` is forwarded per HTTPS request and never stored in Supabase or printed to logs.
- **1 Session = Max 1 Daily Quota:** Contextual tabs reuse the screening session quota via HMAC-SHA256 `contextualSessionToken` (TTL 15 minutes); cache hits consume 0 quota and 0 AI calls.
- **Anti-Timeout Vercel Hobby (`maxDuration = 60`):** Grounding concurrency capped at `2`; cache misses `> 3` drugs trigger progressive 3-drug client batching with `Hentikan` abort control.
- **Anti-AI Slop & Clinical Numeric Safety (`DESIGN.md`):** No neon/purple gradients, no emojis in UI labels, no `animate-pulse`/`animate-bounce`, all cards collapsed by default (`defaultExpanded={false}`), all clinical numbers rendered with `ClinicalNumericText` / `font-mono tabular-nums`, shared `ClinicalLoadingCard` + `ClinicalCardSkeleton` during loading, and `<DisclaimerBanner />` preserved in `/interaksi/layout.tsx`.

---

## File Structure

| File | Responsibility |
| :--- | :--- |
| `supabase/migrations/012_drug_contextual_interactions.sql` | Creates `public.drug_contextual_interactions` table, unique `(drug_norm, interaction_type)` constraint, indexes, `updated_at` trigger, and RLS policies. |
| `src/lib/clinical/contextual-interactions.ts` | Shared types, Zod schemas, deterministic severity sorting, flattening of per-drug outcomes into severity-sorted UI items (`ContextualFlattenedItem`), and `entryKey` builder. |
| `src/lib/clinical/contextual-interactions.test.ts` | Unit tests for contextual Zod validation, entry normalization, and deterministic sorting (`major -> moderate -> minor -> unverified -> unknown -> none`). |
| `src/lib/clinical/interaction-batch-token.ts` | Adds `createContextualSessionToken` and `verifyContextualSessionToken` (HMAC-SHA256, 15-min TTL, domain-separated prefix, `quotaConsumed` flag). |
| `src/lib/clinical/interaction-batch-token.test.ts` | Unit tests for contextual session token issuance, verification, expiry, user mismatch, and unauthorized `drugNorm` rejection. |
| `src/lib/clinical/interaction-engine.ts` | Adds optional `contextualSessionToken?: string \| null` to `InteractionCheckResponse`. |
| `src/app/api/interactions/check/route.ts` | Issues `contextualSessionToken` whenever `result.resolvedIngredients.length > 0`. |
| `src/app/api/interactions/check/route.test.ts` | Verifies `contextualSessionToken` issuance and `quotaConsumed` propagation on cache hit vs cache miss. |
| `src/lib/services/contextual-interaction-lazy-cache.ts` | 2-Pass grounding (Pass 1 Drugs.com `/food-interactions/` & `/disease-interactions/` strict gate; Pass 2 openFDA + SmPC UK/EMA fallback), Gemini synthesis, Supabase 180-day lazy cache read/upsert, and concurrency-2 resolver. |
| `src/lib/services/contextual-interaction-lazy-cache.test.ts` | Unit tests for strict Drugs.com URL gates, openFDA food/disease extraction, SmPC fallback, Gemini JSON parsing, citation injection, 180-day staleness, and safe `unverified` degradation. |
| `src/app/api/interactions/contextual/route.ts` | Authenticated `POST /api/interactions/contextual` Route Handler: Zod validation, server-side drug canonicalization, HMAC token check, cache-first read, 1x quota consumption + token refresh, BYOK header pass-through, and 3-drug progressive batching. |
| `src/app/api/interactions/contextual/route.test.ts` | Unit tests for 401 auth, 403 invalid token, cache hit 0 quota, cache miss 1x quota + `refreshedSessionToken`, `quotaConsumed: true` skip, progressive `pendingDrugs`, and BYOK 403 error mapping. |
| `src/components/clinical/ContextualInteractionCard.tsx` | Collapsible-by-default dropdown card for Food & Disease findings (`drugDisplay × targetLabelId`), 4px severity left border, `ClinicalNumericText`, retry CTA for `unverified`, and verified external links. |
| `src/components/clinical/interaction-helpers.ts` | Adds `mergeContextualDrugOutcomes` and extends `formatInteractionSummaryForClipboard` to append loaded Food & Disease sections to SOAP text. |
| `src/components/clinical/InteractionSharedCards.tsx` | Adds `runProgressiveContextualBatchLoop` (3 drugs per chunk with clean `AbortSignal` handling). |
| `src/components/clinical/interaction-session-context.tsx` | Adds `activeResultTab`, `contextualSessionToken`, `foodState`, `diseaseState`, lazy `handleSelectResultTab`, `handleStopContextualBatch`, `handleRetryUnverifiedContextualDrug`, and automatic reset on new check. |
| `src/components/clinical/InteractionResultsView.tsx` | Adds 3-tab `shadcn/ui` `Tabs` (`Obat–Obat`, `Obat–Makanan`, `Obat–Penyakit`), uniform `ClinicalLoadingCard` loading view, `ContextualInteractionCard` list, collapsible `"Tidak Ditemukan Interaksi Makanan / Penyakit"`, and unified SOAP copy. |
| `src/components/clinical/index.ts` | Exports `ContextualInteractionCard` and contextual helper functions/types. |
| `src/components/clinical/interaction-ui.test.tsx` | Adds rendering & helper tests for `ContextualInteractionCard`, 3-tab `InteractionResultsView`, lazy states, progressive loop, and SOAP clipboard integration. |

---

### Task 1: Supabase Migration `012` & Shared Contextual Interaction Domain Model

**Files:**
- Create: `supabase/migrations/012_drug_contextual_interactions.sql`
- Create: `src/lib/clinical/contextual-interactions.ts`
- Test: `src/lib/clinical/contextual-interactions.test.ts`

**Interfaces:**
- Consumes: `InteractionSeverity`, `InteractionSourceTier`, `InteractionReferenceLink` from `@/lib/services/interaction-lazy-cache`; `normalizeWhitespace` from `@/lib/drugs/normalize`
- Produces:
  - `CONTEXTUAL_INTERACTION_TYPES = ["food", "disease"] as const`
  - `CONTEXTUAL_OVERALL_STATUSES = ["has_interactions", "none", "unknown"] as const`
  - `CONTEXTUAL_BATCH_SIZE = 3`
  - `type ContextualInteractionType = "food" | "disease"`
  - `type ContextualInteractionCategory = "food" | "beverage" | "alcohol" | "supplement" | "disease"`
  - `type ContextualOverallStatus = "has_interactions" | "none" | "unknown"`
  - `interface ContextualInteractionEntry`
  - `interface ContextualDrugOutcome`
  - `interface PendingContextualDrug`
  - `interface ContextualInteractionResponse`
  - `interface ContextualFlattenedItem`
  - `contextualInteractionEntrySchema`, `pendingContextualDrugSchema`
  - `buildContextualEntryKey(drugNorm: string, type: ContextualInteractionType, targetLabel: string): string`
  - `normalizeContextualEntries(drugNorm: string, type: ContextualInteractionType, raw: unknown): ContextualInteractionEntry[]`
  - `flattenAndSortContextualOutcomes(outcomes: readonly ContextualDrugOutcome[]): { notableItems: ContextualFlattenedItem[]; noneDrugs: ContextualDrugOutcome[] }`

- [ ] **Step 1: Write the failing test**

Create `src/lib/clinical/contextual-interactions.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import {
  buildContextualEntryKey,
  flattenAndSortContextualOutcomes,
  normalizeContextualEntries,
  type ContextualDrugOutcome,
} from "@/lib/clinical/contextual-interactions";

describe("contextual-interactions domain model & deterministic sorting", () => {
  it("builds stable canonical entryKey slugs and deduplicates normalized entries", () => {
    expect(
      buildContextualEntryKey("warfarin", "food", "Makanan Tinggi Vitamin K (Sayuran Hijau)"),
    ).toBe("warfarin::food::makanan-tinggi-vitamin-k-sayuran-hijau");

    const normalized = normalizeContextualEntries("warfarin", "food", [
      {
        targetLabelId: "  Alkohol  ",
        category: "alcohol",
        severity: "major",
        summaryId: "Konsumsi alkohol dapat mengubah metabolisme warfarin.",
        mechanismId: "Induksi atau inhibisi CYP2C9.",
        clinicalEffectId: "Peningkatan risiko perdarahan atau fluktuasi INR.",
        managementId: "Hindari konsumsi alkohol berlebihan dan pantau INR.",
        monitoringParameters: ["INR", "inr", "Tanda perdarahan"],
      },
      {
        // Duplicate target should be deduplicated by entryKey
        targetLabelId: "Alkohol",
        category: "alcohol",
        severity: "moderate",
        summaryId: "Duplikat.",
        mechanismId: null,
        clinicalEffectId: null,
        managementId: "Duplikat.",
        monitoringParameters: [],
      },
      {
        // Invalid entry missing managementId should be ignored cleanly
        targetLabelId: "",
        category: "food",
        severity: "minor",
      },
    ]);

    expect(normalized).toHaveLength(1);
    expect(normalized[0]).toMatchObject({
      entryKey: "warfarin::food::alkohol",
      targetLabelId: "Alkohol",
      category: "alcohol",
      severity: "major",
      monitoringParameters: ["INR", "Tanda perdarahan"],
    });
  });

  it("flattens multi-drug outcomes and sorts strictly Major -> Moderate -> Minor -> Unverified -> Unknown while separating None drugs", () => {
    const outcomes: ContextualDrugOutcome[] = [
      {
        drugNorm: "paracetamol",
        drugDisplay: "Paracetamol",
        drugUsan: "Acetaminophen",
        interactionType: "disease",
        overallStatus: "none",
        verificationStatus: "verified",
        entries: [],
        sourceBrands: ["Sanmol"],
        referenceLinks: [],
        primarySource: "Drugs.com",
        sourceTier: "drugs_com",
        fromCache: true,
        verifiedAt: "2026-12-26T00:00:00.000Z",
      },
      {
        drugNorm: "cinnarizine",
        drugDisplay: "Cinnarizine",
        drugUsan: "Cinnarizine",
        interactionType: "disease",
        overallStatus: "unknown",
        verificationStatus: "verified",
        entries: [],
        sourceBrands: [],
        referenceLinks: [],
        primarySource: "US FDA / DailyMed",
        sourceTier: "secondary_clinical",
        fromCache: false,
        verifiedAt: "2026-12-26T00:00:00.000Z",
      },
      {
        drugNorm: "captopril",
        drugDisplay: "Captopril",
        drugUsan: "Captopril",
        interactionType: "disease",
        overallStatus: "unknown",
        verificationStatus: "unverified",
        entries: [],
        sourceBrands: [],
        referenceLinks: [],
        primarySource: "Belum Terverifikasi",
        sourceTier: null,
        fromCache: false,
        verifiedAt: null,
      },
      {
        drugNorm: "ibuprofen",
        drugDisplay: "Ibuprofen",
        drugUsan: "Ibuprofen",
        interactionType: "disease",
        overallStatus: "has_interactions",
        verificationStatus: "verified",
        entries: [
          {
            entryKey: "ibuprofen::disease::hipertensi",
            targetLabelId: "Hipertensi",
            category: "disease",
            severity: "moderate",
            summaryId: "NSAID dapat menaikkan tekanan darah.",
            mechanismId: "Retensi natrium dan inhibisi prostaglandin ginjal.",
            clinicalEffectId: "Penurunan efektivitas antihipertensi.",
            managementId: "Pantau tekanan darah secara berkala.",
            monitoringParameters: ["Tekanan darah"],
          },
          {
            entryKey: "ibuprofen::disease::tukak-lambung",
            targetLabelId: "Tukak Lambung & Perdarahan GI",
            category: "disease",
            severity: "major",
            summaryId: "Risiko tinggi perdarahan saluran cerna.",
            mechanismId: "Inhibisi COX-1 mukosa lambung.",
            clinicalEffectId: "Perdarahan atau perforasi lambung.",
            managementId: "Hindari penggunaan pada tukak lambung aktif.",
            monitoringParameters: ["Hb", "Tanda melena"],
          },
        ],
        sourceBrands: ["Proris"],
        referenceLinks: [
          {
            title: "Ibuprofen Disease Interactions — Drugs.com",
            url: "https://www.drugs.com/disease-interactions/ibuprofen.html",
            domain: "drugs.com",
            isSpecificInteractionPage: true,
            verifiedFromGrounding: true,
          },
        ],
        primarySource: "Drugs.com",
        sourceTier: "drugs_com",
        fromCache: true,
        verifiedAt: "2026-12-26T00:00:00.000Z",
      },
    ];

    const { notableItems, noneDrugs } = flattenAndSortContextualOutcomes(outcomes);

    expect(noneDrugs.map((d) => d.drugNorm)).toEqual(["paracetamol"]);
    expect(notableItems.map((i) => i.itemKey)).toEqual([
      "ibuprofen::disease::tukak-lambung",
      "ibuprofen::disease::hipertensi",
      "captopril::disease::unverified",
      "cinnarizine::disease::unknown",
    ]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `.\node_modules\.bin\vitest.cmd run src/lib/clinical/contextual-interactions.test.ts`
Expected: FAIL — cannot resolve `@/lib/clinical/contextual-interactions`.

- [ ] **Step 3: Create migration `012_drug_contextual_interactions.sql` and `src/lib/clinical/contextual-interactions.ts`**

Create `supabase/migrations/012_drug_contextual_interactions.sql`:

```sql
-- ============================================================================
-- Appoteker — 012_drug_contextual_interactions.sql
-- Tabel lazy cache per zat aktif untuk Interaksi Obat–Makanan ('food')
-- dan Interaksi Obat–Penyakit ('disease').
--
-- Kebijakan Utama:
-- 1. Kunci unik per zat aktif kanonik (lowercase) & tipe:
--    UNIQUE (drug_norm, interaction_type)
-- 2. TTL 180 hari (verified_at) dengan grounding Drugs.com-First + fallback openFDA/SmPC.
-- 3. RLS ketat: authenticated hanya boleh SELECT; tulis cache hanya lewat service_role.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.drug_contextual_interactions (
  id bigserial PRIMARY KEY,
  drug_norm text NOT NULL
    CHECK (drug_norm = lower(trim(drug_norm)) AND char_length(drug_norm) > 0),
  drug_display text NOT NULL CHECK (char_length(trim(drug_display)) > 0),
  interaction_type text NOT NULL
    CHECK (interaction_type IN ('food', 'disease')),
  overall_status text NOT NULL
    CHECK (overall_status IN ('has_interactions', 'none', 'unknown')),
  entries jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(entries) = 'array'),
  reference_links jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(reference_links) = 'array'),
  primary_source text NOT NULL CHECK (char_length(trim(primary_source)) > 0),
  source_tier text NOT NULL
    CHECK (source_tier IN ('drugs_com', 'secondary_clinical')),
  verified_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_drug_contextual_interactions_norm_type UNIQUE (drug_norm, interaction_type)
);

CREATE INDEX IF NOT EXISTS idx_drug_contextual_interactions_type_norm
  ON public.drug_contextual_interactions (interaction_type, drug_norm);

CREATE INDEX IF NOT EXISTS idx_drug_contextual_interactions_verified_at
  ON public.drug_contextual_interactions (verified_at);

DROP TRIGGER IF EXISTS trg_drug_contextual_interactions_updated_at
  ON public.drug_contextual_interactions;

CREATE TRIGGER trg_drug_contextual_interactions_updated_at
  BEFORE UPDATE ON public.drug_contextual_interactions
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.drug_contextual_interactions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "drug_contextual_interactions_authenticated_select"
  ON public.drug_contextual_interactions;

CREATE POLICY "drug_contextual_interactions_authenticated_select"
  ON public.drug_contextual_interactions
  FOR SELECT
  TO authenticated
  USING (true);

REVOKE ALL ON TABLE public.drug_contextual_interactions FROM PUBLIC;
REVOKE ALL ON TABLE public.drug_contextual_interactions FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.drug_contextual_interactions FROM authenticated;
GRANT SELECT ON TABLE public.drug_contextual_interactions TO authenticated;
GRANT ALL ON TABLE public.drug_contextual_interactions TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.drug_contextual_interactions_id_seq TO service_role;
```

Create `src/lib/clinical/contextual-interactions.ts`:

```ts
import { z } from "zod";
import type { DailyFeatureQuotaSnapshot } from "@/lib/auth/features";
import { normalizeWhitespace } from "@/lib/drugs/normalize";
import {
  INTERACTION_SEVERITIES,
  type InteractionReferenceLink,
  type InteractionSeverity,
  type InteractionSourceTier,
} from "@/lib/services/interaction-lazy-cache";

export const CONTEXTUAL_INTERACTION_TYPES = ["food", "disease"] as const;
export type ContextualInteractionType = (typeof CONTEXTUAL_INTERACTION_TYPES)[number];

export const CONTEXTUAL_INTERACTION_CATEGORIES = [
  "food",
  "beverage",
  "alcohol",
  "supplement",
  "disease",
] as const;
export type ContextualInteractionCategory =
  (typeof CONTEXTUAL_INTERACTION_CATEGORIES)[number];

export const CONTEXTUAL_OVERALL_STATUSES = [
  "has_interactions",
  "none",
  "unknown",
] as const;
export type ContextualOverallStatus = (typeof CONTEXTUAL_OVERALL_STATUSES)[number];

export const CONTEXTUAL_BATCH_SIZE = 3;

export const contextualInteractionEntrySchema = z.object({
  entryKey: z.string().min(3).max(240).optional(),
  targetLabelId: z
    .string()
    .transform((v) => normalizeWhitespace(v))
    .pipe(z.string().min(2).max(160)),
  category: z.enum(CONTEXTUAL_INTERACTION_CATEGORIES),
  severity: z.enum(INTERACTION_SEVERITIES),
  summaryId: z
    .string()
    .transform((v) => normalizeWhitespace(v))
    .pipe(z.string().min(4).max(1200)),
  mechanismId: z
    .string()
    .transform((v) => normalizeWhitespace(v))
    .pipe(z.string().min(1).max(1000))
    .nullable()
    .optional()
    .transform((v) => v ?? null),
  clinicalEffectId: z
    .string()
    .transform((v) => normalizeWhitespace(v))
    .pipe(z.string().min(1).max(1000))
    .nullable()
    .optional()
    .transform((v) => v ?? null),
  managementId: z
    .string()
    .transform((v) => normalizeWhitespace(v))
    .pipe(z.string().min(4).max(1200)),
  monitoringParameters: z
    .array(
      z
        .string()
        .transform((v) => normalizeWhitespace(v))
        .pipe(z.string().min(1).max(120)),
    )
    .max(8)
    .default([]),
});

export interface ContextualInteractionEntry {
  entryKey: string;
  targetLabelId: string;
  category: ContextualInteractionCategory;
  severity: InteractionSeverity;
  summaryId: string;
  mechanismId: string | null;
  clinicalEffectId: string | null;
  managementId: string;
  monitoringParameters: string[];
}

export const pendingContextualDrugSchema = z.object({
  drugNorm: z
    .string()
    .transform((v) => normalizeWhitespace(v).toLowerCase())
    .pipe(z.string().min(2).max(160)),
  displayName: z
    .string()
    .transform((v) => normalizeWhitespace(v))
    .pipe(z.string().min(2).max(160)),
  usanName: z
    .string()
    .transform((v) => normalizeWhitespace(v))
    .pipe(z.string().min(2).max(160)),
  searchTerms: z.array(z.string().min(1).max(160)).min(1).max(12),
  sourceBrands: z.array(z.string().max(160)).max(30).default([]),
});

export type PendingContextualDrug = z.infer<typeof pendingContextualDrugSchema>;

export interface ContextualDrugOutcome {
  drugNorm: string;
  drugDisplay: string;
  drugUsan: string;
  interactionType: ContextualInteractionType;
  overallStatus: ContextualOverallStatus;
  verificationStatus: "verified" | "unverified";
  entries: ContextualInteractionEntry[];
  sourceBrands: string[];
  referenceLinks: InteractionReferenceLink[];
  primarySource: string;
  sourceTier: InteractionSourceTier | null;
  fromCache: boolean;
  verifiedAt: string | null;
}

export interface ContextualInteractionResponse {
  type: ContextualInteractionType;
  drugResults: ContextualDrugOutcome[];
  pendingDrugs: PendingContextualDrug[];
  batchSize: number;
  aiAccessUsed: boolean;
  quota: DailyFeatureQuotaSnapshot | null;
  refreshedSessionToken?: string | null;
  disclaimer: string;
}

export interface ContextualFlattenedItem {
  itemKey: string;
  kind: "entry" | "drug_status";
  interactionType: ContextualInteractionType;
  drugNorm: string;
  drugDisplay: string;
  sourceBrands: string[];
  targetLabelId: string | null;
  category: ContextualInteractionCategory | null;
  severity: InteractionSeverity;
  verificationStatus: "verified" | "unverified";
  summaryId: string | null;
  mechanismId: string | null;
  clinicalEffectId: string | null;
  managementId: string | null;
  monitoringParameters: string[];
  referenceLinks: InteractionReferenceLink[];
  primarySource: string;
  sourceTier: InteractionSourceTier | null;
  fromCache: boolean;
  verifiedAt: string | null;
}

function toTargetSlug(raw: string): string {
  return raw
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

export function buildContextualEntryKey(
  drugNorm: string,
  type: ContextualInteractionType,
  targetLabel: string,
): string {
  const slug = toTargetSlug(targetLabel) || "item";
  return `${drugNorm.trim().toLowerCase()}::${type}::${slug}`;
}

export function normalizeContextualEntries(
  drugNorm: string,
  type: ContextualInteractionType,
  raw: unknown,
): ContextualInteractionEntry[] {
  if (!Array.isArray(raw)) return [];
  const normKey = drugNorm.trim().toLowerCase();
  const seenKeys = new Set<string>();
  const out: ContextualInteractionEntry[] = [];

  for (const item of raw) {
    const parsed = contextualInteractionEntrySchema.safeParse(item);
    if (!parsed.success) continue;

    const data = parsed.data;
    const category: ContextualInteractionCategory =
      type === "disease"
        ? "disease"
        : data.category === "disease"
          ? "food"
          : data.category;
    const entryKey = buildContextualEntryKey(normKey, type, data.targetLabelId);
    if (seenKeys.has(entryKey)) continue;
    seenKeys.add(entryKey);

    const seenParams = new Set<string>();
    const monitoringParameters: string[] = [];
    for (const param of data.monitoringParameters) {
      const pKey = param.toLowerCase();
      if (seenParams.has(pKey)) continue;
      seenParams.add(pKey);
      monitoringParameters.push(param);
    }

    out.push({
      entryKey,
      targetLabelId: data.targetLabelId,
      category,
      severity: data.severity,
      summaryId: data.summaryId,
      mechanismId: data.mechanismId,
      clinicalEffectId: data.clinicalEffectId,
      managementId: data.managementId,
      monitoringParameters,
    });
  }

  return out;
}

function getFlattenedRank(item: ContextualFlattenedItem): number {
  if (item.verificationStatus === "unverified") {
    return 3;
  }
  const rankMap: Record<InteractionSeverity, number> = {
    major: 0,
    moderate: 1,
    minor: 2,
    unknown: 4,
    none: 5,
  };
  return rankMap[item.severity];
}

/**
 * Mengubah daftar hasil per obat menjadi daftar kartu pipih terurut ketat:
 * Major -> Moderate -> Minor -> Unverified -> Unknown, serta memisahkan obat berstatus `none`.
 */
export function flattenAndSortContextualOutcomes(
  outcomes: readonly ContextualDrugOutcome[],
): {
  notableItems: ContextualFlattenedItem[];
  noneDrugs: ContextualDrugOutcome[];
} {
  const notableItems: ContextualFlattenedItem[] = [];
  const noneDrugs: ContextualDrugOutcome[] = [];

  for (const outcome of outcomes) {
    if (outcome.verificationStatus === "unverified") {
      notableItems.push({
        itemKey: `${outcome.drugNorm}::${outcome.interactionType}::unverified`,
        kind: "drug_status",
        interactionType: outcome.interactionType,
        drugNorm: outcome.drugNorm,
        drugDisplay: outcome.drugDisplay,
        sourceBrands: outcome.sourceBrands,
        targetLabelId: null,
        category: outcome.interactionType === "disease" ? "disease" : "food",
        severity: "unknown",
        verificationStatus: "unverified",
        summaryId: null,
        mechanismId: null,
        clinicalEffectId: null,
        managementId: null,
        monitoringParameters: [],
        referenceLinks: [],
        primarySource: outcome.primarySource,
        sourceTier: null,
        fromCache: false,
        verifiedAt: null,
      });
      continue;
    }

    const activeEntries = outcome.entries.filter((entry) => entry.severity !== "none");
    if (outcome.overallStatus === "has_interactions" && activeEntries.length > 0) {
      for (const entry of activeEntries) {
        notableItems.push({
          itemKey: entry.entryKey,
          kind: "entry",
          interactionType: outcome.interactionType,
          drugNorm: outcome.drugNorm,
          drugDisplay: outcome.drugDisplay,
          sourceBrands: outcome.sourceBrands,
          targetLabelId: entry.targetLabelId,
          category: entry.category,
          severity: entry.severity,
          verificationStatus: "verified",
          summaryId: entry.summaryId,
          mechanismId: entry.mechanismId,
          clinicalEffectId: entry.clinicalEffectId,
          managementId: entry.managementId,
          monitoringParameters: entry.monitoringParameters,
          referenceLinks: outcome.referenceLinks,
          primarySource: outcome.primarySource,
          sourceTier: outcome.sourceTier,
          fromCache: outcome.fromCache,
          verifiedAt: outcome.verifiedAt,
        });
      }
      continue;
    }

    if (outcome.overallStatus === "none") {
      noneDrugs.push(outcome);
      continue;
    }

    notableItems.push({
      itemKey: `${outcome.drugNorm}::${outcome.interactionType}::unknown`,
      kind: "drug_status",
      interactionType: outcome.interactionType,
      drugNorm: outcome.drugNorm,
      drugDisplay: outcome.drugDisplay,
      sourceBrands: outcome.sourceBrands,
      targetLabelId: null,
      category: outcome.interactionType === "disease" ? "disease" : "food",
      severity: "unknown",
      verificationStatus: "verified",
      summaryId:
        outcome.interactionType === "food"
          ? `Referensi klinis yang tersedia tidak menyediakan data interaksi obat–makanan langsung untuk ${outcome.drugDisplay}.`
          : `Referensi klinis yang tersedia tidak menyediakan data interaksi obat–penyakit terstruktur untuk ${outcome.drugDisplay}.`,
      mechanismId: null,
      clinicalEffectId: null,
      managementId:
        "Tetap tinjau kondisi klinis pasien, fungsi organ, serta aturan minum pada monografi resmi obat.",
      monitoringParameters: [],
      referenceLinks: outcome.referenceLinks,
      primarySource: outcome.primarySource,
      sourceTier: outcome.sourceTier,
      fromCache: outcome.fromCache,
      verifiedAt: outcome.verifiedAt,
    });
  }

  notableItems.sort((a, b) => {
    const rankDiff = getFlattenedRank(a) - getFlattenedRank(b);
    if (rankDiff !== 0) return rankDiff;
    return a.itemKey.localeCompare(b.itemKey);
  });

  noneDrugs.sort((a, b) => a.drugDisplay.localeCompare(b.drugDisplay));

  return { notableItems, noneDrugs };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `.\node_modules\.bin\vitest.cmd run src/lib/clinical/contextual-interactions.test.ts`
Expected: PASS (2 tests passed).

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/012_drug_contextual_interactions.sql src/lib/clinical/contextual-interactions.ts src/lib/clinical/contextual-interactions.test.ts
git commit -m "feat(interactions): add migration 012 and contextual interaction domain model"
```

---

### Task 2: HMAC Contextual Session Token & `/api/interactions/check` Token Issuance

**Files:**
- Modify: `src/lib/clinical/interaction-batch-token.ts`
- Modify: `src/lib/clinical/interaction-engine.ts:165-181`
- Modify: `src/app/api/interactions/check/route.ts:103-116`
- Test: `src/lib/clinical/interaction-batch-token.test.ts`
- Test: `src/app/api/interactions/check/route.test.ts`

**Interfaces:**
- Consumes: `resolveInteractionBatchSecret` in `src/lib/clinical/interaction-batch-token.ts`
- Produces:
  - `CONTEXTUAL_SESSION_TOKEN_TTL_MS = 15 * 60 * 1000`
  - `createContextualSessionToken(input: { userId: string; drugNorms: readonly string[]; quotaConsumed: boolean; nowMs?: number; secret?: string }): string`
  - `verifyContextualSessionToken(params: { token: string; expectedUserId: string; requestedDrugNorms: readonly string[]; nowMs?: number; secret?: string }): ContextualSessionTokenVerifyResult`
  - `InteractionCheckResponse.contextualSessionToken?: string | null`

- [ ] **Step 1: Write the failing tests**

Append to `src/lib/clinical/interaction-batch-token.test.ts`:

```ts
import {
  CONTEXTUAL_SESSION_TOKEN_TTL_MS,
  createContextualSessionToken,
  verifyContextualSessionToken,
} from "@/lib/clinical/interaction-batch-token";

describe("contextualSessionToken (HMAC-SHA256 for Food & Disease tabs)", () => {
  const secret = "test-secret-contextual-32-chars!!";

  it("verifies valid contextual session token and preserves quotaConsumed flag", () => {
    const nowMs = 1_700_000_000_000;
    const token = createContextualSessionToken({
      userId: "user-1",
      drugNorms: ["Warfarin", "Ibuprofen"],
      quotaConsumed: true,
      nowMs,
      secret,
    });

    const verified = verifyContextualSessionToken({
      token,
      expectedUserId: "user-1",
      requestedDrugNorms: ["warfarin", "ibuprofen"],
      nowMs: nowMs + 60_000,
      secret,
    });

    expect(verified).toEqual({
      ok: true,
      userId: "user-1",
      expiresAt: nowMs + CONTEXTUAL_SESSION_TOKEN_TTL_MS,
      allowedDrugNorms: new Set(["warfarin", "ibuprofen"]),
      quotaConsumed: true,
    });
  });

  it("rejects expired, user-mismatched, tampered, and out-of-scope drugNorm requests", () => {
    const nowMs = 1_700_000_000_000;
    const token = createContextualSessionToken({
      userId: "user-1",
      drugNorms: ["warfarin", "ibuprofen"],
      quotaConsumed: false,
      nowMs,
      secret,
    });

    expect(
      verifyContextualSessionToken({
        token,
        expectedUserId: "user-1",
        requestedDrugNorms: ["warfarin"],
        nowMs: nowMs + CONTEXTUAL_SESSION_TOKEN_TTL_MS + 1,
        secret,
      }),
    ).toEqual({ ok: false, reason: "expired" });

    expect(
      verifyContextualSessionToken({
        token,
        expectedUserId: "user-2",
        requestedDrugNorms: ["warfarin"],
        nowMs,
        secret,
      }),
    ).toEqual({ ok: false, reason: "user_mismatch" });

    expect(
      verifyContextualSessionToken({
        token,
        expectedUserId: "user-1",
        requestedDrugNorms: ["warfarin", "simvastatin"],
        nowMs,
        secret,
      }),
    ).toEqual({ ok: false, reason: "drug_not_allowed" });

    expect(
      verifyContextualSessionToken({
        token: `${token}tampered`,
        expectedUserId: "user-1",
        requestedDrugNorms: ["warfarin"],
        nowMs,
        secret,
      }),
    ).toEqual({ ok: false, reason: "invalid_signature" });
  });
});
```

Also add an assertion to `src/app/api/interactions/check/route.test.ts` verifying that `POST /api/interactions/check` returns a non-empty `contextualSessionToken` when `resolvedIngredients.length > 0`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `.\node_modules\.bin\vitest.cmd run src/lib/clinical/interaction-batch-token.test.ts src/app/api/interactions/check/route.test.ts`
Expected: FAIL — `createContextualSessionToken` is not exported.

- [ ] **Step 3: Implement `createContextualSessionToken` / `verifyContextualSessionToken` and issue it in `/api/interactions/check`**

Append to `src/lib/clinical/interaction-batch-token.ts`:

```ts
export const CONTEXTUAL_SESSION_TOKEN_TTL_MS = 15 * 60 * 1000;

interface ContextualSessionTokenPayload {
  v: 1;
  uid: string;
  exp: number;
  drugNorms: string[];
  quotaConsumed: boolean;
}

export interface CreateContextualSessionTokenInput {
  userId: string;
  drugNorms: readonly string[];
  quotaConsumed: boolean;
  nowMs?: number;
  secret?: string;
}

export type ContextualSessionTokenVerifyResult =
  | {
      ok: true;
      userId: string;
      expiresAt: number;
      allowedDrugNorms: ReadonlySet<string>;
      quotaConsumed: boolean;
    }
  | {
      ok: false;
      reason:
        | "malformed"
        | "invalid_signature"
        | "expired"
        | "user_mismatch"
        | "drug_not_allowed";
    };

function signContextualPayloadEncoded(payloadEncoded: string, secret: string): Buffer {
  return createHmac("sha256", secret)
    .update(`appoteker-contextual-session-v1:${payloadEncoded}`)
    .digest();
}

export function createContextualSessionToken(
  input: CreateContextualSessionTokenInput,
): string {
  const secret = input.secret ?? resolveInteractionBatchSecret();
  const nowMs = input.nowMs ?? Date.now();
  const uniqueDrugNorms = Array.from(
    new Set(
      input.drugNorms
        .map((norm) => norm.trim().toLowerCase())
        .filter((norm) => norm.length > 0),
    ),
  );

  const payload: ContextualSessionTokenPayload = {
    v: 1,
    uid: input.userId,
    exp: nowMs + CONTEXTUAL_SESSION_TOKEN_TTL_MS,
    drugNorms: uniqueDrugNorms,
    quotaConsumed: Boolean(input.quotaConsumed),
  };

  const payloadEncoded = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  const sigEncoded = signContextualPayloadEncoded(payloadEncoded, secret).toString(
    "base64url",
  );

  return `${payloadEncoded}.${sigEncoded}`;
}

export function verifyContextualSessionToken(params: {
  token: string;
  expectedUserId: string;
  requestedDrugNorms: readonly string[];
  nowMs?: number;
  secret?: string;
}): ContextualSessionTokenVerifyResult {
  const rawToken = params.token.trim();
  const dotIndex = rawToken.indexOf(".");
  if (
    dotIndex <= 0 ||
    dotIndex !== rawToken.lastIndexOf(".") ||
    dotIndex >= rawToken.length - 1
  ) {
    return { ok: false, reason: "malformed" };
  }

  const payloadEncoded = rawToken.slice(0, dotIndex);
  const sigEncoded = rawToken.slice(dotIndex + 1);

  const secret = params.secret ?? resolveInteractionBatchSecret();
  const expectedSig = signContextualPayloadEncoded(payloadEncoded, secret);
  let actualSig: Buffer;
  try {
    actualSig = Buffer.from(sigEncoded, "base64url");
  } catch {
    return { ok: false, reason: "malformed" };
  }

  if (
    actualSig.length !== expectedSig.length ||
    !timingSafeEqual(actualSig, expectedSig)
  ) {
    return { ok: false, reason: "invalid_signature" };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(
      Buffer.from(payloadEncoded, "base64url").toString("utf8"),
    );
  } catch {
    return { ok: false, reason: "malformed" };
  }

  if (!parsed || typeof parsed !== "object") {
    return { ok: false, reason: "malformed" };
  }

  const record = parsed as Record<string, unknown>;
  if (
    record.v !== 1 ||
    typeof record.uid !== "string" ||
    typeof record.exp !== "number" ||
    !Number.isFinite(record.exp) ||
    typeof record.quotaConsumed !== "boolean" ||
    !Array.isArray(record.drugNorms) ||
    !record.drugNorms.every((entry) => typeof entry === "string")
  ) {
    return { ok: false, reason: "malformed" };
  }

  const nowMs = params.nowMs ?? Date.now();
  if (nowMs > record.exp) {
    return { ok: false, reason: "expired" };
  }

  if (record.uid !== params.expectedUserId) {
    return { ok: false, reason: "user_mismatch" };
  }

  const allowedDrugNorms = new Set(
    (record.drugNorms as string[]).map((norm) => norm.trim().toLowerCase()),
  );

  if (params.requestedDrugNorms.length === 0) {
    return { ok: false, reason: "drug_not_allowed" };
  }

  for (const requested of params.requestedDrugNorms) {
    if (!allowedDrugNorms.has(requested.trim().toLowerCase())) {
      return { ok: false, reason: "drug_not_allowed" };
    }
  }

  return {
    ok: true,
    userId: record.uid,
    expiresAt: record.exp,
    allowedDrugNorms,
    quotaConsumed: record.quotaConsumed,
  };
}
```

In `src/lib/clinical/interaction-engine.ts`, add to `InteractionCheckResponse`:

```ts
  /** Token sesi HMAC-SHA256 (TTL 15 menit) untuk Tab Obat–Makanan dan Obat–Penyakit. */
  contextualSessionToken?: string | null;
```

In `src/app/api/interactions/check/route.ts`, import `createContextualSessionToken` and add after `runInteractionCheck`:

```ts
    if (result.resolvedIngredients.length > 0) {
      result.contextualSessionToken = createContextualSessionToken({
        userId: authUser.id,
        drugNorms: result.resolvedIngredients.map((entry) => entry.norm),
        quotaConsumed: result.aiAccessUsed,
      });
    }
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `.\node_modules\.bin\vitest.cmd run src/lib/clinical/interaction-batch-token.test.ts src/app/api/interactions/check/route.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/clinical/interaction-batch-token.ts src/lib/clinical/interaction-batch-token.test.ts src/lib/clinical/interaction-engine.ts src/app/api/interactions/check/route.ts src/app/api/interactions/check/route.test.ts
git commit -m "feat(interactions): add HMAC contextualSessionToken and issue it from /api/interactions/check"
```

---

### Task 3: 2-Pass Grounding & Lazy Cache Service (`contextual-interaction-lazy-cache.ts`)

**Files:**
- Create: `src/lib/services/contextual-interaction-lazy-cache.ts`
- Test: `src/lib/services/contextual-interaction-lazy-cache.test.ts`

**Interfaces:**
- Consumes:
  - `ContextualInteractionType`, `ContextualDrugOutcome`, `ContextualInteractionEntry`, `ContextualOverallStatus`, `PendingContextualDrug`, `normalizeContextualEntries` from `@/lib/clinical/contextual-interactions`
  - `INTERACTION_CACHE_TTL_DAYS`, `MAX_GROUNDING_CONCURRENCY`, `TAVILY_SEARCH_ENDPOINT`, `resolveTavilyApiKey`, `isGeminiProviderAuthError`, `type InteractionReferenceLink`, `type InteractionSourceTier` from `@/lib/services/interaction-lazy-cache`
  - `createGeminiGoogleProvider`, `runGeminiProfileWithFallback` from `@/lib/ai/gemini-models`
  - `normalizeWhitespace` from `@/lib/drugs/normalize`
- Produces:
  - `interface CachedContextualInteractionRow`
  - `interface ContextualLazyCacheDeps`
  - `isSpecificDrugsComContextualUrl(url: string, type: ContextualInteractionType, drugTerms: readonly string[]): boolean`
  - `extractOpenFdaContextualEvidence(drugUsan: string, type: ContextualInteractionType, options?: { fetchImpl?: typeof fetch; timeoutMs?: number }): Promise<ContextualEvidenceItem[]>`
  - `searchTavilyDrugsComContextual(drug: PendingContextualDrug, type: ContextualInteractionType, options?: { env?: Record<string, string | undefined>; fetchImpl?: typeof fetch; timeoutMs?: number }): Promise<ContextualEvidenceItem[]>`
  - `isContextualCacheStale(verifiedAt: string | null | undefined, nowMs?: number): boolean`
  - `mapCachedContextualRowToOutcome(row: CachedContextualInteractionRow, drug: PendingContextualDrug): ContextualDrugOutcome`
  - `resolveContextualDrugWithLazyCache(params: { drug: PendingContextualDrug; type: ContextualInteractionType; apiKey: string; deps: ContextualLazyCacheDeps }): Promise<ContextualDrugOutcome>`
  - `resolveContextualDrugsWithConcurrency(params: { drugs: readonly PendingContextualDrug[]; type: ContextualInteractionType; apiKey: string; deps: ContextualLazyCacheDeps; concurrency?: number }): Promise<ContextualDrugOutcome[]>`
  - `fetchCachedContextualBatch(supabaseAdmin: SupabaseClient, type: ContextualInteractionType, drugNorms: readonly string[]): Promise<CachedContextualInteractionRow[]>`
  - `createDefaultContextualLazyCacheDeps(supabaseAdmin: SupabaseClient): ContextualLazyCacheDeps`

- [ ] **Step 1: Write the failing test**

Create `src/lib/services/contextual-interaction-lazy-cache.test.ts`:

```ts
import { describe, expect, it, vi } from "vitest";
import type { PendingContextualDrug } from "@/lib/clinical/contextual-interactions";
import {
  extractOpenFdaContextualEvidence,
  isContextualCacheStale,
  isSpecificDrugsComContextualUrl,
  resolveContextualDrugWithLazyCache,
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
    const mockFetch = vi.fn().mockResolvedValue(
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
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `.\node_modules\.bin\vitest.cmd run src/lib/services/contextual-interaction-lazy-cache.test.ts`
Expected: FAIL — module `@/lib/services/contextual-interaction-lazy-cache` does not exist.

- [ ] **Step 3: Implement `src/lib/services/contextual-interaction-lazy-cache.ts`**

Create `src/lib/services/contextual-interaction-lazy-cache.ts`:

```ts
import { generateText } from "ai";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import {
  createGeminiGoogleProvider,
  runGeminiProfileWithFallback,
} from "@/lib/ai/gemini-models";
import {
  CONTEXTUAL_INTERACTION_CATEGORIES,
  CONTEXTUAL_OVERALL_STATUSES,
  normalizeContextualEntries,
  type ContextualDrugOutcome,
  type ContextualInteractionEntry,
  type ContextualInteractionType,
  type ContextualOverallStatus,
  type PendingContextualDrug,
} from "@/lib/clinical/contextual-interactions";
import { normalizeWhitespace } from "@/lib/drugs/normalize";
import {
  INTERACTION_CACHE_TTL_DAYS,
  INTERACTION_SEVERITIES,
  isGeminiProviderAuthError,
  MAX_GROUNDING_CONCURRENCY,
  resolveTavilyApiKey,
  TAVILY_SEARCH_ENDPOINT,
  type InteractionReferenceLink,
  type InteractionSourceTier,
} from "@/lib/services/interaction-lazy-cache";

const DAY_MS = 24 * 60 * 60 * 1000;
const TAVILY_TIMEOUT_MS = 9_000;
const OPENFDA_TIMEOUT_MS = 8_000;
const SYNTHESIS_TIMEOUT_MS = 22_000;
const MAX_DRUGS_COM_CHARS = 14_000;
const MAX_OPENFDA_CHARS = 7_000;
const MAX_SMPC_CHARS = 8_000;

export interface ContextualEvidenceItem {
  sourceKind: "drugs_com" | "openfda" | "smpc";
  title: string;
  url: string;
  domain: string;
  isSpecificInteractionPage: boolean;
  excerpt: string;
}

export interface CachedContextualInteractionRow {
  id: number;
  drug_norm: string;
  drug_display: string;
  interaction_type: ContextualInteractionType;
  overall_status: ContextualOverallStatus;
  entries: ContextualInteractionEntry[];
  reference_links: InteractionReferenceLink[];
  primary_source: string;
  source_tier: InteractionSourceTier;
  verified_at: string;
  updated_at: string;
}

export interface UpsertContextualInteractionPayload {
  drug_norm: string;
  drug_display: string;
  interaction_type: ContextualInteractionType;
  overall_status: ContextualOverallStatus;
  entries: ContextualInteractionEntry[];
  reference_links: InteractionReferenceLink[];
  primary_source: string;
  source_tier: InteractionSourceTier;
  verified_at: string;
}

export interface ContextualLazyCacheDeps {
  searchDrugsCom: (
    drug: PendingContextualDrug,
    type: ContextualInteractionType,
  ) => Promise<ContextualEvidenceItem[]>;
  fetchOpenFda: (
    drugUsan: string,
    type: ContextualInteractionType,
  ) => Promise<ContextualEvidenceItem[]>;
  searchSmpc: (
    drug: PendingContextualDrug,
    type: ContextualInteractionType,
  ) => Promise<ContextualEvidenceItem[]>;
  synthesize: (input: {
    apiKey: string;
    system: string;
    prompt: string;
  }) => Promise<string>;
  upsertCacheRow: (payload: UpsertContextualInteractionPayload) => Promise<void>;
  now: () => number;
}

const llmContextualEntrySchema = z.object({
  target_label_id: z.string().min(2).max(160),
  category: z.enum(CONTEXTUAL_INTERACTION_CATEGORIES),
  severity: z.enum(INTERACTION_SEVERITIES),
  summary_id: z.string().min(4).max(1200),
  mechanism_id: z.string().max(1000).nullable().optional(),
  clinical_effect_id: z.string().max(1000).nullable().optional(),
  management_id: z.string().min(4).max(1200),
  monitoring_parameters: z.array(z.string().min(1).max(120)).max(8).default([]),
});

const llmContextualOutputSchema = z.object({
  overall_status: z.enum(CONTEXTUAL_OVERALL_STATUSES),
  entries: z.array(llmContextualEntrySchema).max(20).default([]),
});

function parseSafeHttpUrl(raw: string): URL | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed;
  } catch {
    return null;
  }
}

function toSlugToken(input: string): string {
  return input
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function truncateCleanly(text: string, maxChars: number): string {
  const cleaned = normalizeWhitespace(text);
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

/**
 * Strict Drugs.com URL gate:
 * - `food`: ONLY `/food-interactions/<slug>.html` matching the target drug
 * - `disease`: ONLY `/disease-interactions/<slug>.html` matching the target drug
 */
export function isSpecificDrugsComContextualUrl(
  rawUrl: string,
  type: ContextualInteractionType,
  drugTerms: readonly string[],
): boolean {
  const parsed = parseSafeHttpUrl(rawUrl);
  if (!parsed) return false;
  const host = parsed.hostname.toLowerCase().replace(/^(?:www|m|mobile)\./, "");
  if (host !== "drugs.com" && !host.endsWith(".drugs.com")) return false;

  const expectedPrefix =
    type === "food" ? "/food-interactions/" : "/disease-interactions/";
  const pathLower = parsed.pathname.toLowerCase();
  if (!pathLower.startsWith(expectedPrefix)) return false;

  const slugMatch = /^\/(?:food|disease)-interactions\/([^/]+?)(?:\.html?)?$/i.exec(
    pathLower,
  );
  if (!slugMatch?.[1]) return false;

  const slug = slugMatch[1].replace(/-index$/i, "");
  if (!slug || slug.includes("-and-") || slug.includes("-with-")) {
    return false;
  }

  const candidateSlugs = new Set(
    drugTerms.map(toSlugToken).filter((token) => token.length >= 3),
  );
  if (candidateSlugs.has(slug)) return true;

  const slugTokens = slug.split("-").filter(Boolean);
  for (const cand of candidateSlugs) {
    if (slugTokens[0] === cand || slug.startsWith(`${cand}-`)) {
      return true;
    }
  }
  return false;
}

export function isContextualCacheStale(
  verifiedAt: string | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (!verifiedAt) return true;
  const parsed = Date.parse(verifiedAt);
  if (Number.isNaN(parsed)) return true;
  return nowMs - parsed > INTERACTION_CACHE_TTL_DAYS * DAY_MS;
}

export async function searchTavilyDrugsComContextual(
  drug: PendingContextualDrug,
  type: ContextualInteractionType,
  options?: {
    env?: Record<string, string | undefined>;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  },
): Promise<ContextualEvidenceItem[]> {
  const apiKey = resolveTavilyApiKey(options?.env);
  if (!apiKey) return [];

  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? TAVILY_TIMEOUT_MS;
  const query =
    type === "food"
      ? `"${drug.usanName}" food alcohol interactions`
      : `"${drug.usanName}" disease interactions`;

  try {
    const response = await fetchImpl(TAVILY_SEARCH_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        query,
        search_depth: "advanced",
        include_domains: ["drugs.com"],
        include_raw_content: "markdown",
        include_answer: false,
        max_results: 4,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!response.ok) return [];
    const payload = (await response.json()) as {
      results?: Array<{
        title?: unknown;
        url?: unknown;
        content?: unknown;
        raw_content?: unknown;
      }>;
    };

    const matchTerms = [drug.usanName, drug.displayName, drug.drugNorm, ...drug.searchTerms];
    const items: ContextualEvidenceItem[] = [];

    for (const raw of payload.results ?? []) {
      const url = typeof raw.url === "string" ? raw.url.trim() : "";
      if (!url || !isSpecificDrugsComContextualUrl(url, type, matchTerms)) continue;

      const bodyText =
        typeof raw.raw_content === "string" && raw.raw_content.trim().length > 120
          ? raw.raw_content
          : typeof raw.content === "string"
            ? raw.content
            : "";
      if (bodyText.trim().length < 40) continue;

      items.push({
        sourceKind: "drugs_com",
        title:
          typeof raw.title === "string" && raw.title.trim()
            ? normalizeWhitespace(raw.title)
            : `${drug.displayName} — Drugs.com`,
        url,
        domain: "drugs.com",
        isSpecificInteractionPage: true,
        excerpt: truncateCleanly(bodyText, MAX_DRUGS_COM_CHARS),
      });
      break;
    }

    return items;
  } catch {
    return [];
  }
}

const FOOD_SENTENCE_REGEX =
  /\b(?:food|meal|meals|empty\s+stomach|alcohol|ethanol|grapefruit|citrus|milk|dairy|calcium|iron|caffeine|coffee|tea|vitamin\s*k|cranberry|tyramine|potassium|salt\s+substitute|high[- ]fat|juice|beverage|dietary|supplement)\b/i;

function filterFoodRelevantParagraphs(rawBlocks: string[]): string {
  const sentences: string[] = [];
  for (const block of rawBlocks) {
    const parts = block
      .split(/(?<=[.!?])\s+|\n+/)
      .map((s) => normalizeWhitespace(s))
      .filter((s) => s.length >= 20 && FOOD_SENTENCE_REGEX.test(s));
    sentences.push(...parts);
  }
  return truncateCleanly(sentences.join(" "), MAX_OPENFDA_CHARS);
}

export async function extractOpenFdaContextualEvidence(
  drugUsan: string,
  type: ContextualInteractionType,
  options?: {
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  },
): Promise<ContextualEvidenceItem[]> {
  const safe = normalizeWhitespace(drugUsan).replace(/["\\]/g, "");
  if (safe.length < 2) return [];

  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? OPENFDA_TIMEOUT_MS;
  const apiKey = process.env.OPENFDA_API_KEY?.trim();
  const keyParam = apiKey ? `&api_key=${encodeURIComponent(apiKey)}` : "";

  const searchClause = `openfda.generic_name:"${safe}" AND openfda.product_type:"HUMAN PRESCRIPTION DRUG"`;
  const url = `https://api.fda.gov/drug/label.json?search=${encodeURIComponent(searchClause)}&limit=3${keyParam}`;

  try {
    let response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) {
      const broadClause = `openfda.generic_name:"${safe}"`;
      response = await fetchImpl(
        `https://api.fda.gov/drug/label.json?search=${encodeURIComponent(broadClause)}&limit=3${keyParam}`,
        { signal: AbortSignal.timeout(timeoutMs) },
      );
      if (!response.ok) return [];
    }

    const json = (await response.json()) as {
      results?: Array<{
        set_id?: string;
        openfda?: { generic_name?: string[]; substance_name?: string[] };
        dosage_and_administration?: string[];
        drug_interactions?: string[];
        information_for_patients?: string[];
        contraindications?: string[];
        warnings_and_precautions?: string[];
        warnings?: string[];
        use_in_specific_populations?: string[];
      }>;
    };

    const best =
      (json.results ?? []).find(
        (r) => (r.openfda?.substance_name?.length ?? 1) === 1,
      ) ?? json.results?.[0];
    if (!best) return [];

    const setId = best.set_id?.trim();
    const citationUrl = setId
      ? `https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=${encodeURIComponent(setId)}`
      : `https://api.fda.gov/drug/label.json?search=${encodeURIComponent(`openfda.generic_name:"${safe}"`)}&limit=1`;

    let excerpt = "";
    if (type === "food") {
      const rawBlocks = [
        ...(best.drug_interactions ?? []),
        ...(best.dosage_and_administration ?? []),
        ...(best.information_for_patients ?? []),
      ];
      excerpt = filterFoodRelevantParagraphs(rawBlocks);
    } else {
      const sections = [
        best.contraindications?.length
          ? `CONTRAINDICATIONS: ${best.contraindications.join(" ")}`
          : "",
        best.warnings_and_precautions?.length
          ? `WARNINGS AND PRECAUTIONS: ${best.warnings_and_precautions.join(" ")}`
          : best.warnings?.length
            ? `WARNINGS: ${best.warnings.join(" ")}`
            : "",
        best.use_in_specific_populations?.length
          ? `USE IN SPECIFIC POPULATIONS: ${best.use_in_specific_populations.join(" ")}`
          : "",
      ].filter(Boolean);
      excerpt = truncateCleanly(sections.join("\n\n"), MAX_OPENFDA_CHARS);
    }

    if (excerpt.length < 30) return [];

    return [
      {
        sourceKind: "openfda",
        title: `${safe} — US FDA / DailyMed`,
        url: citationUrl,
        domain: setId ? "dailymed.nlm.nih.gov" : "api.fda.gov",
        isSpecificInteractionPage: false,
        excerpt,
      },
    ];
  } catch {
    return [];
  }
}

export async function searchTavilySmpcContextual(
  drug: PendingContextualDrug,
  type: ContextualInteractionType,
  options?: {
    env?: Record<string, string | undefined>;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  },
): Promise<ContextualEvidenceItem[]> {
  const apiKey = resolveTavilyApiKey(options?.env);
  if (!apiKey) return [];

  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? TAVILY_TIMEOUT_MS;
  const query =
    type === "food"
      ? `"${drug.displayName}" SmPC "4.5" food alcohol interaction`
      : `"${drug.displayName}" SmPC "4.3" contraindications "4.4" warnings`;

  try {
    const response = await fetchImpl(TAVILY_SEARCH_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        query,
        search_depth: "basic",
        include_domains: ["medicines.org.uk", "ema.europa.eu"],
        include_raw_content: "markdown",
        include_answer: false,
        max_results: 3,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!response.ok) return [];
    const payload = (await response.json()) as {
      results?: Array<{
        title?: unknown;
        url?: unknown;
        content?: unknown;
        raw_content?: unknown;
      }>;
    };

    const lowerTerms = [drug.displayName, drug.usanName, drug.drugNorm].map((t) =>
      t.toLowerCase(),
    );
    for (const raw of payload.results ?? []) {
      const url = typeof raw.url === "string" ? raw.url.trim() : "";
      const parsed = parseSafeHttpUrl(url);
      if (!parsed) continue;
      const title = typeof raw.title === "string" ? normalizeWhitespace(raw.title) : "";
      const text =
        typeof raw.raw_content === "string" && raw.raw_content.trim().length > 100
          ? raw.raw_content
          : typeof raw.content === "string"
            ? raw.content
            : "";
      if (text.trim().length < 40) continue;
      const headerLower = `${title} ${text.slice(0, 300)}`.toLowerCase();
      if (!lowerTerms.some((term) => term.length >= 3 && headerLower.includes(term))) {
        continue;
      }
      return [
        {
          sourceKind: "smpc",
          title: title || `${drug.displayName} — SmPC UK/EMA`,
          url,
          domain: parsed.hostname.toLowerCase().replace(/^www\./, ""),
          isSpecificInteractionPage: false,
          excerpt: truncateCleanly(text, MAX_SMPC_CHARS),
        },
      ];
    }

    return [];
  } catch {
    return [];
  }
}

function buildContextualSystemPrompt(type: ContextualInteractionType): string {
  const focusLabel =
    type === "food"
      ? "interaksi OBAT–MAKANAN, minuman, alkohol, kafein, dan suplemen nutrisi"
      : "interaksi OBAT–PENYAKIT (kontraindikasi dan perhatian klinis pada kondisi/penyakit pasien)";

  return [
    "Anda adalah apoteker klinis senior yang menyusun analisis interaksi obat untuk sistem pendukung keputusan klinis (CDSS) dalam Bahasa Indonesia baku kefarmasian.",
    "ATURAN KESELAMATAN MUTLAK:",
    `1. Evaluasi HANYA ${focusLabel} berdasarkan bukti resmi yang disertakan pada prompt. ABAIKAN interaksi antar-obat (drug-drug) karena sudah ditangani pada tab terpisah.`,
    "2. Ekstrak SEMUA item interaksi yang tertulis secara eksplisit pada bukti (tanpa mengarang di luar sumber). Pertahankan SEMUA angka klinis (jeda jam, ambang CrCl/eGFR, dosis, kadar lab) secara persis.",
    "3. Gunakan skala keparahan standar: 'major' (kontraindikasi / hindari kombinasi / risiko tinggi), 'moderate' (perlu penyesuaian/pemantauan ketat), 'minor' (risiko ringan), 'none', atau 'unknown'.",
    "4. Bila bukti secara eksplisit menyatakan tidak ada interaksi makanan/penyakit bermakna (mis. 'No food interactions were found'), kembalikan `overall_status: 'none'` dan `entries: []`.",
    "5. Bila bukti tidak memuat data interaksi langsung yang memadai, kembalikan `overall_status: 'unknown'` dan `entries: []`.",
    "6. Tulis seluruh teks dalam Bahasa Indonesia profesional untuk apoteker (bukan imbauan awam seperti 'konsultasikan dengan dokter').",
    "7. DILARANG menyertakan URL apa pun di dalam output JSON. Kembalikan HANYA objek JSON murni yang valid.",
  ].join("\n");
}

function buildContextualUserPrompt(
  drug: PendingContextualDrug,
  type: ContextualInteractionType,
  evidence: readonly ContextualEvidenceItem[],
): string {
  const contextText = evidence
    .map((item, idx) => `[BUKTI ${idx + 1} — ${item.title}]\n${item.excerpt}`)
    .join("\n\n");

  const allowedCategory =
    type === "food"
      ? '"food" | "beverage" | "alcohol" | "supplement"'
      : '"disease"';

  return [
    `Susun daftar interaksi ${type === "food" ? "OBAT–MAKANAN / MINUMAN / ALKOHOL" : "OBAT–PENYAKIT / KONDISI KLINIS"} untuk zat aktif "${drug.displayName}" (USAN: "${drug.usanName}") dari bukti resmi berikut:`,
    "",
    contextText,
    "",
    "Kembalikan HANYA JSON valid dengan struktur persis berikut:",
    "{",
    '  "overall_status": "has_interactions" | "none" | "unknown",',
    '  "entries": [',
    "    {",
    `      "target_label_id": "${type === "food" ? "Nama makanan/minuman/alkohol dalam Bahasa Indonesia" : "Nama penyakit/kondisi klinis dalam Bahasa Indonesia"}",`,
    `      "category": ${allowedCategory},`,
    '      "severity": "major" | "moderate" | "minor" | "none" | "unknown",',
    '      "summary_id": "Ringkasan klinis 1-2 kalimat Bahasa Indonesia.",',
    '      "mechanism_id": "Mekanisme singkat (atau null).",',
    '      "clinical_effect_id": "Dampak klinis (atau null).",',
    '      "management_id": "Rekomendasi praktis apoteker (jeda minum, pantau parameter, atau hindari).",',
    '      "monitoring_parameters": ["Parameter lab atau gejala yang dipantau"]',
    "    }",
    "  ]",
    "}",
  ].join("\n");
}

function parseLlmContextualJson(
  rawText: string,
  drugNorm: string,
  type: ContextualInteractionType,
): {
  overallStatus: ContextualOverallStatus;
  entries: ContextualInteractionEntry[];
} | null {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    try {
      parsed = JSON.parse(cleaned.slice(start, end + 1));
    } catch {
      return null;
    }
  }

  const validated = llmContextualOutputSchema.safeParse(parsed);
  if (!validated.success) return null;

  const mappedEntries = validated.data.entries.map((item) => ({
    targetLabelId: item.target_label_id,
    category: item.category,
    severity: item.severity,
    summaryId: item.summary_id,
    mechanismId: item.mechanism_id ?? null,
    clinicalEffectId: item.clinical_effect_id ?? null,
    managementId: item.management_id,
    monitoringParameters: item.monitoring_parameters,
  }));

  const normalizedEntries = normalizeContextualEntries(drugNorm, type, mappedEntries);
  const overallStatus: ContextualOverallStatus =
    normalizedEntries.length > 0
      ? "has_interactions"
      : validated.data.overall_status === "has_interactions"
        ? "unknown"
        : validated.data.overall_status;

  return { overallStatus, entries: normalizedEntries };
}

function buildReferenceLinksFromEvidence(
  evidence: readonly ContextualEvidenceItem[],
): InteractionReferenceLink[] {
  const seen = new Set<string>();
  const links: InteractionReferenceLink[] = [];
  for (const item of evidence) {
    const parsed = parseSafeHttpUrl(item.url);
    if (!parsed) continue;
    const href = parsed.toString();
    const key = href.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    links.push({
      title: item.title,
      url: href,
      resolvedUrl: href,
      domain: item.domain,
      isSpecificInteractionPage: item.isSpecificInteractionPage,
      verifiedFromGrounding: true,
    });
  }
  return links;
}

export function mapCachedContextualRowToOutcome(
  row: CachedContextualInteractionRow,
  drug: PendingContextualDrug,
): ContextualDrugOutcome {
  return {
    drugNorm: row.drug_norm,
    drugDisplay: drug.displayName || row.drug_display,
    drugUsan: drug.usanName,
    interactionType: row.interaction_type,
    overallStatus: row.overall_status,
    verificationStatus: "verified",
    entries: normalizeContextualEntries(row.drug_norm, row.interaction_type, row.entries),
    sourceBrands: drug.sourceBrands,
    referenceLinks: Array.isArray(row.reference_links) ? row.reference_links : [],
    primarySource: row.primary_source,
    sourceTier: row.source_tier,
    fromCache: true,
    verifiedAt: row.verified_at,
  };
}

function buildUnverifiedContextualOutcome(
  drug: PendingContextualDrug,
  type: ContextualInteractionType,
): ContextualDrugOutcome {
  return {
    drugNorm: drug.drugNorm,
    drugDisplay: drug.displayName,
    drugUsan: drug.usanName,
    interactionType: type,
    overallStatus: "unknown",
    verificationStatus: "unverified",
    entries: [],
    sourceBrands: drug.sourceBrands,
    referenceLinks: [],
    primarySource: "Belum Terverifikasi",
    sourceTier: null,
    fromCache: false,
    verifiedAt: null,
  };
}

export async function resolveContextualDrugWithLazyCache(params: {
  drug: PendingContextualDrug;
  type: ContextualInteractionType;
  apiKey: string;
  deps: ContextualLazyCacheDeps;
}): Promise<ContextualDrugOutcome> {
  const { drug, type, apiKey, deps } = params;

  let evidence = await deps.searchDrugsCom(drug, type);
  let sourceTier: InteractionSourceTier = "drugs_com";
  let primarySource = "Drugs.com";

  if (evidence.length === 0) {
    sourceTier = "secondary_clinical";
    const openFdaEvidence = await deps.fetchOpenFda(drug.usanName, type);
    if (openFdaEvidence.length > 0) {
      evidence = openFdaEvidence;
      primarySource = "US FDA / DailyMed";
    } else {
      const smpcEvidence = await deps.searchSmpc(drug, type);
      if (smpcEvidence.length > 0) {
        evidence = smpcEvidence;
        primarySource = "SmPC UK/EMA";
      }
    }
  }

  if (evidence.length === 0) {
    return buildUnverifiedContextualOutcome(drug, type);
  }

  let rawJson: string;
  try {
    rawJson = await deps.synthesize({
      apiKey,
      system: buildContextualSystemPrompt(type),
      prompt: buildContextualUserPrompt(drug, type, evidence),
    });
  } catch (error) {
    if (isGeminiProviderAuthError(error)) {
      throw error;
    }
    return buildUnverifiedContextualOutcome(drug, type);
  }

  const parsed = parseLlmContextualJson(rawJson, drug.drugNorm, type);
  if (!parsed) {
    return buildUnverifiedContextualOutcome(drug, type);
  }

  const referenceLinks = buildReferenceLinksFromEvidence(evidence);
  const verifiedAt = new Date(deps.now()).toISOString();

  await deps.upsertCacheRow({
    drug_norm: drug.drugNorm,
    drug_display: drug.displayName,
    interaction_type: type,
    overall_status: parsed.overallStatus,
    entries: parsed.entries,
    reference_links: referenceLinks,
    primary_source: primarySource,
    source_tier: sourceTier,
    verified_at: verifiedAt,
  });

  return {
    drugNorm: drug.drugNorm,
    drugDisplay: drug.displayName,
    drugUsan: drug.usanName,
    interactionType: type,
    overallStatus: parsed.overallStatus,
    verificationStatus: "verified",
    entries: parsed.entries,
    sourceBrands: drug.sourceBrands,
    referenceLinks,
    primarySource,
    sourceTier,
    fromCache: false,
    verifiedAt,
  };
}

export async function resolveContextualDrugsWithConcurrency(params: {
  drugs: readonly PendingContextualDrug[];
  type: ContextualInteractionType;
  apiKey: string;
  deps: ContextualLazyCacheDeps;
  concurrency?: number;
}): Promise<ContextualDrugOutcome[]> {
  const { drugs, type, apiKey, deps } = params;
  const limit = Math.max(1, params.concurrency ?? MAX_GROUNDING_CONCURRENCY);
  const results = new Array<ContextualDrugOutcome>(drugs.length);
  let cursor = 0;

  const worker = async () => {
    while (cursor < drugs.length) {
      const idx = cursor;
      cursor += 1;
      results[idx] = await resolveContextualDrugWithLazyCache({
        drug: drugs[idx]!,
        type,
        apiKey,
        deps,
      });
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(limit, drugs.length) }, () => worker()),
  );
  return results;
}

export async function fetchCachedContextualBatch(
  supabaseAdmin: SupabaseClient,
  type: ContextualInteractionType,
  drugNorms: readonly string[],
): Promise<CachedContextualInteractionRow[]> {
  if (drugNorms.length === 0) return [];
  const { data, error } = await supabaseAdmin
    .from("drug_contextual_interactions")
    .select(
      "id, drug_norm, drug_display, interaction_type, overall_status, entries, reference_links, primary_source, source_tier, verified_at, updated_at",
    )
    .eq("interaction_type", type)
    .in("drug_norm", [...drugNorms]);

  if (error || !Array.isArray(data)) return [];
  return data as CachedContextualInteractionRow[];
}

export function createDefaultContextualLazyCacheDeps(
  supabaseAdmin: SupabaseClient,
): ContextualLazyCacheDeps {
  return {
    searchDrugsCom: (drug, type) => searchTavilyDrugsComContextual(drug, type),
    fetchOpenFda: (drugUsan, type) => extractOpenFdaContextualEvidence(drugUsan, type),
    searchSmpc: (drug, type) => searchTavilySmpcContextual(drug, type),
    synthesize: async ({ apiKey, system, prompt }) => {
      const googleProvider = createGeminiGoogleProvider(apiKey);
      return runGeminiProfileWithFallback(
        "interaction",
        async ({ modelId, thinkingConfig }) => {
          const response = await generateText({
            model: googleProvider(modelId),
            temperature: 0,
            maxRetries: 0,
            abortSignal: AbortSignal.timeout(SYNTHESIS_TIMEOUT_MS),
            providerOptions: thinkingConfig
              ? { google: { thinkingConfig } }
              : undefined,
            system,
            prompt,
          });
          return response.text;
        },
        { logTag: "contextual-interaction-lazy-cache" },
      );
    },
    upsertCacheRow: async (payload) => {
      const { error } = await supabaseAdmin
        .from("drug_contextual_interactions")
        .upsert(payload, { onConflict: "drug_norm,interaction_type" });
      if (error) {
        console.warn(
          `[contextual-interaction-lazy-cache] Gagal simpan cache ${payload.drug_norm} (${payload.interaction_type}):`,
          error.message,
        );
      }
    },
    now: () => Date.now(),
  };
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `.\node_modules\.bin\vitest.cmd run src/lib/services/contextual-interaction-lazy-cache.test.ts`
Expected: PASS (4 tests passed).

- [ ] **Step 5: Commit**

```bash
git add src/lib/services/contextual-interaction-lazy-cache.ts src/lib/services/contextual-interaction-lazy-cache.test.ts
git commit -m "feat(interactions): add 2-pass drug-food and drug-disease grounding lazy cache service"
```

---

### Task 4: Route Handler `POST /api/interactions/contextual`

**Files:**
- Create: `src/app/api/interactions/contextual/route.ts`
- Test: `src/app/api/interactions/contextual/route.test.ts`

**Interfaces:**
- Consumes:
  - `CONTEXTUAL_BATCH_SIZE`, `CONTEXTUAL_INTERACTION_TYPES`, `pendingContextualDrugSchema`, `type ContextualInteractionResponse`, `type PendingContextualDrug` from `@/lib/clinical/contextual-interactions`
  - `createContextualSessionToken`, `verifyContextualSessionToken` from `@/lib/clinical/interaction-batch-token`
  - `normalizeDrugIngredient` from `@/lib/clinical/drug-name-aliases`
  - `INTERACTION_CLINICAL_DISCLAIMER` from `@/lib/clinical/interaction-engine`
  - `fetchCachedContextualBatch`, `isContextualCacheStale`, `mapCachedContextualRowToOutcome`, `resolveContextualDrugsWithConcurrency`, `createDefaultContextualLazyCacheDeps` from `@/lib/services/contextual-interaction-lazy-cache`
  - `resolveAiAccess`, `createAiAccessErrorResponse` from `@/lib/auth/ai-access`
- Produces: `POST /api/interactions/contextual` returning `ContextualInteractionResponse` with `Cache-Control: no-store`.

- [ ] **Step 1: Write the failing test**

Create `src/app/api/interactions/contextual/route.test.ts`:

```ts
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createContextualSessionToken } from "@/lib/clinical/interaction-batch-token";

const mockGetAuthenticatedUser = vi.fn();
const mockResolveAiAccess = vi.fn();
const mockFetchCachedContextualBatch = vi.fn();
const mockResolveContextualDrugsWithConcurrency = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  getAuthenticatedUser: (...args: unknown[]) => mockGetAuthenticatedUser(...args),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: () => ({}),
}));

vi.mock("@/lib/auth/ai-access", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth/ai-access")>(
    "@/lib/auth/ai-access",
  );
  return {
    ...actual,
    resolveAiAccess: (...args: unknown[]) => mockResolveAiAccess(...args),
  };
});

vi.mock("@/lib/services/contextual-interaction-lazy-cache", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/services/contextual-interaction-lazy-cache")
  >("@/lib/services/contextual-interaction-lazy-cache");
  return {
    ...actual,
    fetchCachedContextualBatch: (...args: unknown[]) =>
      mockFetchCachedContextualBatch(...args),
    resolveContextualDrugsWithConcurrency: (...args: unknown[]) =>
      mockResolveContextualDrugsWithConcurrency(...args),
    createDefaultContextualLazyCacheDeps: () => ({}),
  };
});

import { POST } from "@/app/api/interactions/contextual/route";

const TEST_SECRET = "test-contextual-secret-key-32chars!";

describe("POST /api/interactions/contextual", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.INTERACTION_BATCH_SECRET = TEST_SECRET;
    mockGetAuthenticatedUser.mockResolvedValue({ id: "user-1" });
  });

  it("returns 401 when unauthenticated and 403 when sessionToken is invalid or drugNorm not allowed", async () => {
    mockGetAuthenticatedUser.mockResolvedValueOnce(null);
    const unauthRes = await POST(
      new Request("http://localhost/api/interactions/contextual", {
        method: "POST",
        body: JSON.stringify({}),
      }),
    );
    expect(unauthRes.status).toBe(401);

    const token = createContextualSessionToken({
      userId: "user-1",
      drugNorms: ["warfarin"],
      quotaConsumed: true,
      secret: TEST_SECRET,
    });

    const forbiddenRes = await POST(
      new Request("http://localhost/api/interactions/contextual", {
        method: "POST",
        body: JSON.stringify({
          type: "food",
          sessionToken: token,
          drugs: [
            {
              drugNorm: "ibuprofen",
              displayName: "Ibuprofen",
              usanName: "Ibuprofen",
              searchTerms: ["ibuprofen"],
              sourceBrands: [],
            },
          ],
        }),
      }),
    );
    expect(forbiddenRes.status).toBe(403);
    const forbiddenJson = await forbiddenRes.json();
    expect(forbiddenJson.code).toBe("INVALID_BATCH_TOKEN");
  });

  it("serves 100% cache hits without calling resolveAiAccess or consuming quota", async () => {
    const token = createContextualSessionToken({
      userId: "user-1",
      drugNorms: ["warfarin"],
      quotaConsumed: false,
      secret: TEST_SECRET,
    });

    mockFetchCachedContextualBatch.mockResolvedValueOnce([
      {
        id: 1,
        drug_norm: "warfarin",
        drug_display: "Warfarin",
        interaction_type: "food",
        overall_status: "has_interactions",
        entries: [
          {
            entryKey: "warfarin::food::alkohol",
            targetLabelId: "Alkohol",
            category: "alcohol",
            severity: "major",
            summaryId: "Meningkatkan risiko perdarahan.",
            mechanismId: "CYP2C9",
            clinicalEffectId: "Perdarahan",
            managementId: "Hindari alkohol.",
            monitoringParameters: ["INR"],
          },
        ],
        reference_links: [],
        primary_source: "Drugs.com",
        source_tier: "drugs_com",
        verified_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    ]);

    const res = await POST(
      new Request("http://localhost/api/interactions/contextual", {
        method: "POST",
        body: JSON.stringify({
          type: "food",
          sessionToken: token,
          drugs: [
            {
              drugNorm: "warfarin",
              displayName: "Warfarin",
              usanName: "Warfarin",
              searchTerms: ["warfarin"],
              sourceBrands: ["Simarc-2"],
            },
          ],
        }),
      }),
    );

    expect(res.status).toBe(200);
    expect(mockResolveAiAccess).not.toHaveBeenCalled();
    const json = await res.json();
    expect(json.drugResults).toHaveLength(1);
    expect(json.drugResults[0].fromCache).toBe(true);
    expect(json.aiAccessUsed).toBe(false);
  });

  it("consumes quota once and returns refreshedSessionToken when quotaConsumed=false and cache misses occur, and splits >3 missing drugs in progressive mode", async () => {
    const drugNorms = ["warfarin", "ibuprofen", "captopril", "metformin"];
    const token = createContextualSessionToken({
      userId: "user-1",
      drugNorms,
      quotaConsumed: false,
      secret: TEST_SECRET,
    });

    mockFetchCachedContextualBatch.mockResolvedValueOnce([]);
    mockResolveAiAccess.mockResolvedValueOnce({
      ok: true,
      apiKey: "server-key",
      quota: {
        featureKey: "interaction_check",
        used: 1,
        remaining: 2,
        limit: 3,
        resetAt: "00:00 WIB",
        resetDate: "2026-12-26",
      },
    });

    const res = await POST(
      new Request("http://localhost/api/interactions/contextual", {
        method: "POST",
        body: JSON.stringify({
          type: "disease",
          sessionToken: token,
          batchMode: "progressive",
          drugs: drugNorms.map((norm) => ({
            drugNorm: norm,
            displayName: norm,
            usanName: norm,
            searchTerms: [norm],
            sourceBrands: [],
          })),
        }),
      }),
    );

    expect(res.status).toBe(200);
    expect(mockResolveAiAccess).toHaveBeenCalledWith(
      expect.objectContaining({
        featureKey: "interaction_check",
        skipQuotaConsumption: false,
      }),
    );
    const json = await res.json();
    expect(json.pendingDrugs).toHaveLength(4);
    expect(json.batchSize).toBe(3);
    expect(typeof json.refreshedSessionToken).toBe("string");
    expect(json.aiAccessUsed).toBe(true);
    expect(mockResolveContextualDrugsWithConcurrency).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `.\node_modules\.bin\vitest.cmd run src/app/api/interactions/contextual/route.test.ts`
Expected: FAIL — module `@/app/api/interactions/contextual/route` does not exist.

- [ ] **Step 3: Implement `src/app/api/interactions/contextual/route.ts`**

Create `src/app/api/interactions/contextual/route.ts`:

```ts
import { NextResponse } from "next/server";
import { z } from "zod";
import {
  createAiAccessErrorResponse,
  resolveAiAccess,
} from "@/lib/auth/ai-access";
import {
  CONTEXTUAL_BATCH_SIZE,
  CONTEXTUAL_INTERACTION_TYPES,
  pendingContextualDrugSchema,
  type ContextualDrugOutcome,
  type ContextualInteractionResponse,
  type PendingContextualDrug,
} from "@/lib/clinical/contextual-interactions";
import { normalizeDrugIngredient } from "@/lib/clinical/drug-name-aliases";
import {
  createContextualSessionToken,
  verifyContextualSessionToken,
} from "@/lib/clinical/interaction-batch-token";
import {
  INTERACTION_CLINICAL_DISCLAIMER,
  MAX_INTERACTION_ITEMS_SERVER_SAFETY_CAP,
} from "@/lib/clinical/interaction-engine";
import {
  createDefaultContextualLazyCacheDeps,
  fetchCachedContextualBatch,
  isContextualCacheStale,
  mapCachedContextualRowToOutcome,
  resolveContextualDrugsWithConcurrency,
} from "@/lib/services/contextual-interaction-lazy-cache";
import { isGeminiProviderAuthError } from "@/lib/services/interaction-lazy-cache";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getAuthenticatedUser } from "@/lib/supabase/server";

export const maxDuration = 60;

const contextualRequestSchema = z.object({
  type: z.enum(CONTEXTUAL_INTERACTION_TYPES),
  sessionToken: z.string().min(10, "Token sesi pemeriksaan tidak valid."),
  drugs: z
    .array(pendingContextualDrugSchema)
    .min(1, "Minimal 1 zat aktif diperlukan.")
    .max(
      MAX_INTERACTION_ITEMS_SERVER_SAFETY_CAP,
      `Maksimal ${MAX_INTERACTION_ITEMS_SERVER_SAFETY_CAP} zat aktif per permintaan.`,
    ),
  batchMode: z.enum(["full", "progressive"]).optional().default("progressive"),
});

function canonicalizeContextualDrugs(
  drugs: readonly PendingContextualDrug[],
): PendingContextualDrug[] | null {
  const seen = new Set<string>();
  const out: PendingContextualDrug[] = [];

  for (const drug of drugs) {
    const key = drug.drugNorm.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);

    const normalized = normalizeDrugIngredient(key);
    out.push({
      drugNorm: key,
      displayName: normalized?.displayName ?? drug.displayName,
      usanName: normalized?.usanName ?? drug.usanName,
      searchTerms: normalized?.searchTerms?.length
        ? normalized.searchTerms
        : drug.searchTerms,
      sourceBrands: drug.sourceBrands,
    });
  }

  return out.length > 0 ? out : null;
}

export async function POST(request: Request) {
  const authUser = await getAuthenticatedUser(request);
  if (!authUser) {
    return NextResponse.json(
      {
        code: "AUTH_REQUIRED",
        action: "LOGIN",
        featureKey: "interaction_check",
        error:
          "Masuk ke akun Appoteker terlebih dahulu untuk memeriksa interaksi obat.",
      },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { code: "INVALID_JSON", error: "Format body JSON tidak valid." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const parsed = contextualRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        code: "VALIDATION_ERROR",
        error: "Permintaan pemeriksaan interaksi kontekstual tidak valid.",
      },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const canonicalDrugs = canonicalizeContextualDrugs(parsed.data.drugs);
  if (!canonicalDrugs) {
    return NextResponse.json(
      {
        code: "VALIDATION_ERROR",
        error: "Daftar zat aktif tidak valid.",
      },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  try {
    const verified = verifyContextualSessionToken({
      token: parsed.data.sessionToken,
      expectedUserId: authUser.id,
      requestedDrugNorms: canonicalDrugs.map((d) => d.drugNorm),
    });

    if (!verified.ok) {
      return NextResponse.json(
        {
          code: "INVALID_BATCH_TOKEN",
          error:
            "Sesi pemeriksaan sudah berakhir atau tidak valid. Jalankan Periksa Interaksi kembali untuk memulai sesi baru.",
        },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      );
    }

    const supabaseAdmin = createSupabaseAdminClient();
    const cachedRows = await fetchCachedContextualBatch(
      supabaseAdmin,
      parsed.data.type,
      canonicalDrugs.map((d) => d.drugNorm),
    );
    const cachedMap = new Map(cachedRows.map((row) => [row.drug_norm, row]));

    const drugResults: ContextualDrugOutcome[] = [];
    const missingDrugs: PendingContextualDrug[] = [];
    const nowMs = Date.now();

    for (const drug of canonicalDrugs) {
      const cached = cachedMap.get(drug.drugNorm);
      if (cached && !isContextualCacheStale(cached.verified_at, nowMs)) {
        drugResults.push(mapCachedContextualRowToOutcome(cached, drug));
      } else {
        missingDrugs.push(drug);
      }
    }

    if (missingDrugs.length === 0) {
      const payload: ContextualInteractionResponse = {
        type: parsed.data.type,
        drugResults,
        pendingDrugs: [],
        batchSize: CONTEXTUAL_BATCH_SIZE,
        aiAccessUsed: false,
        quota: null,
        disclaimer: INTERACTION_CLINICAL_DISCLAIMER,
      };
      return NextResponse.json(payload, {
        status: 200,
        headers: { "Cache-Control": "no-store" },
      });
    }

    const access = await resolveAiAccess({
      featureKey: "interaction_check",
      request,
      skipQuotaConsumption: verified.quotaConsumed,
    });
    if (!access.ok) {
      return createAiAccessErrorResponse(access);
    }

    const refreshedSessionToken = !verified.quotaConsumed
      ? createContextualSessionToken({
          userId: authUser.id,
          drugNorms: Array.from(verified.allowedDrugNorms),
          quotaConsumed: true,
        })
      : null;

    // Progressive mode when > CONTEXTUAL_BATCH_SIZE uncached drugs: return cache hits + pendingDrugs
    if (
      parsed.data.batchMode === "progressive" &&
      missingDrugs.length > CONTEXTUAL_BATCH_SIZE
    ) {
      const payload: ContextualInteractionResponse = {
        type: parsed.data.type,
        drugResults,
        pendingDrugs: missingDrugs,
        batchSize: CONTEXTUAL_BATCH_SIZE,
        aiAccessUsed: true,
        quota: access.quota,
        ...(refreshedSessionToken ? { refreshedSessionToken } : {}),
        disclaimer: INTERACTION_CLINICAL_DISCLAIMER,
      };
      return NextResponse.json(payload, {
        status: 200,
        headers: { "Cache-Control": "no-store" },
      });
    }

    const deps = createDefaultContextualLazyCacheDeps(supabaseAdmin);
    const resolvedMissing = await resolveContextualDrugsWithConcurrency({
      drugs: missingDrugs,
      type: parsed.data.type,
      apiKey: access.apiKey,
      deps,
    });

    const payload: ContextualInteractionResponse = {
      type: parsed.data.type,
      drugResults: [...drugResults, ...resolvedMissing],
      pendingDrugs: [],
      batchSize: CONTEXTUAL_BATCH_SIZE,
      aiAccessUsed: true,
      quota: access.quota,
      ...(refreshedSessionToken ? { refreshedSessionToken } : {}),
      disclaimer: INTERACTION_CLINICAL_DISCLAIMER,
    };

    return NextResponse.json(payload, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error: unknown) {
    if (isGeminiProviderAuthError(error)) {
      return NextResponse.json(
        {
          code: "INVALID_BYOK_KEY",
          action: "OPEN_BYOK_MODAL",
          featureKey: "interaction_check",
          error:
            "Kunci API Gemini (BYOK) Anda tidak valid atau ditolak oleh Google. Perbarui kunci melalui Pengaturan API Key (BYOK).",
        },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      );
    }

    const message =
      error instanceof Error ? error.message : "Terjadi kesalahan internal.";
    console.error("[POST /api/interactions/contextual] Error:", message);
    return NextResponse.json(
      {
        code: "INTERNAL_ERROR",
        error: "Gagal memeriksa interaksi obat kontekstual.",
      },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `.\node_modules\.bin\vitest.cmd run src/app/api/interactions/contextual/route.test.ts`
Expected: PASS (3 tests passed).

- [ ] **Step 5: Commit**

```bash
git add src/app/api/interactions/contextual/route.ts src/app/api/interactions/contextual/route.test.ts
git commit -m "feat(api): add POST /api/interactions/contextual with HMAC session auth and 3-drug progressive batching"
```

---

### Task 5: Client Helpers, Progressive Contextual Batch Runner & SOAP Clipboard Integration

**Files:**
- Modify: `src/components/clinical/interaction-helpers.ts`
- Modify: `src/components/clinical/InteractionSharedCards.tsx`
- Test: `src/components/clinical/interaction-ui.test.tsx`

**Interfaces:**
- Consumes:
  - `ContextualDrugOutcome`, `ContextualInteractionType`, `PendingContextualDrug`, `flattenAndSortContextualOutcomes`, `CONTEXTUAL_BATCH_SIZE` from `@/lib/clinical/contextual-interactions`
  - `ProgressiveBatchLoopOutcome` from `@/components/clinical/InteractionSharedCards`
- Produces:
  - `mergeContextualDrugOutcomes(current: readonly ContextualDrugOutcome[], incoming: readonly ContextualDrugOutcome[]): ContextualDrugOutcome[]`
  - `formatInteractionSummaryForClipboard(items, result, contextual?: { foodResults?: readonly ContextualDrugOutcome[]; diseaseResults?: readonly ContextualDrugOutcome[] }): string`
  - `runProgressiveContextualBatchLoop(params: { type: ContextualInteractionType; pendingDrugs: readonly PendingContextualDrug[]; sessionToken: string; batchSize?: number; signal: AbortSignal; fetchFn?: typeof fetch; buildHeaders?: () => HeadersInit; onChunkSuccess: (outcomes: ContextualDrugOutcome[], completed: number, total: number, refreshedSessionToken?: string | null) => void }): Promise<ProgressiveBatchLoopOutcome>`

- [ ] **Step 1: Write the failing tests**

Append to `src/components/clinical/interaction-ui.test.tsx`:

```ts
describe("Contextual Food & Disease helpers, progressive loop, and SOAP export", () => {
  it("merges retried contextual outcomes without duplicating drugNorm and appends Food/Disease sections to SOAP clipboard", () => {
    const initialUnverified: ContextualDrugOutcome = {
      drugNorm: "warfarin",
      drugDisplay: "Warfarin",
      drugUsan: "Warfarin",
      interactionType: "food",
      overallStatus: "unknown",
      verificationStatus: "unverified",
      entries: [],
      sourceBrands: ["Simarc-2"],
      referenceLinks: [],
      primarySource: "Belum Terverifikasi",
      sourceTier: null,
      fromCache: false,
      verifiedAt: null,
    };

    const retriedVerified: ContextualDrugOutcome = {
      ...initialUnverified,
      overallStatus: "has_interactions",
      verificationStatus: "verified",
      sourceBrands: [],
      primarySource: "Drugs.com",
      sourceTier: "drugs_com",
      verifiedAt: "2026-12-26T00:00:00.000Z",
      entries: [
        {
          entryKey: "warfarin::food::alkohol",
          targetLabelId: "Alkohol",
          category: "alcohol",
          severity: "major",
          summaryId: "Alkohol meningkatkan risiko perdarahan bersama warfarin.",
          mechanismId: "Modulasi metabolisme CYP2C9.",
          clinicalEffectId: "Fluktuasi INR dan perdarahan.",
          managementId: "Hindari konsumsi alkohol berlebih dan pantau INR.",
          monitoringParameters: ["INR"],
        },
      ],
      referenceLinks: [
        {
          title: "Warfarin Food Interactions — Drugs.com",
          url: "https://www.drugs.com/food-interactions/warfarin.html",
          domain: "drugs.com",
          isSpecificInteractionPage: true,
          verifiedFromGrounding: true,
        },
      ],
    };

    const merged = mergeContextualDrugOutcomes([initialUnverified], [retriedVerified]);
    expect(merged).toHaveLength(1);
    expect(merged[0].verificationStatus).toBe("verified");
    expect(merged[0].sourceBrands).toEqual(["Simarc-2"]);

    const soap = formatInteractionSummaryForClipboard([], sampleFullResponse, {
      foodResults: merged,
    });
    expect(soap).toContain("INTERAKSI OBAT–MAKANAN:");
    expect(soap).toContain("[MAJOR] Warfarin [Simarc-2] × Alkohol");
    expect(soap).not.toContain("INTERAKSI OBAT–PENYAKIT:");
  });

  it("runProgressiveContextualBatchLoop sends 3-drug chunks and aborts cleanly", async () => {
    const controller = new AbortController();
    const seenChunkSizes: number[] = [];
    const pendingDrugs = ["warfarin", "ibuprofen", "captopril", "metformin"].map((n) => ({
      drugNorm: n,
      displayName: n,
      usanName: n,
      searchTerms: [n],
      sourceBrands: [],
    }));

    const outcome = await runProgressiveContextualBatchLoop({
      type: "disease",
      pendingDrugs,
      sessionToken: "tok-1",
      signal: controller.signal,
      fetchFn: (async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { drugs: unknown[] };
        seenChunkSizes.push(body.drugs.length);
        controller.abort();
        return new Response(
          JSON.stringify({ drugResults: [], refreshedSessionToken: "tok-2" }),
          { status: 200 },
        );
      }) as typeof fetch,
      onChunkSuccess: vi.fn(),
    });

    expect(seenChunkSizes).toEqual([3]);
    expect(outcome).toEqual({ status: "aborted" });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `.\node_modules\.bin\vitest.cmd run src/components/clinical/interaction-ui.test.tsx`
Expected: FAIL — `mergeContextualDrugOutcomes` and `runProgressiveContextualBatchLoop` are not exported.

- [ ] **Step 3: Implement helpers in `interaction-helpers.ts` and `runProgressiveContextualBatchLoop` in `InteractionSharedCards.tsx`**

In `src/components/clinical/interaction-helpers.ts`:
- Add `mergeContextualDrugOutcomes(current, incoming)`:
  ```ts
  export function mergeContextualDrugOutcomes(
    current: readonly ContextualDrugOutcome[],
    incoming: readonly ContextualDrugOutcome[],
  ): ContextualDrugOutcome[] {
    const byNorm = new Map<string, ContextualDrugOutcome>();
    for (const item of current) {
      byNorm.set(item.drugNorm, item);
    }
    for (const nextItem of incoming) {
      const existing = byNorm.get(nextItem.drugNorm);
      byNorm.set(nextItem.drugNorm, {
        ...nextItem,
        sourceBrands:
          nextItem.sourceBrands.length > 0
            ? nextItem.sourceBrands
            : (existing?.sourceBrands ?? []),
      });
    }
    return Array.from(byNorm.values());
  }
  ```
- Extend `formatInteractionSummaryForClipboard` signature to accept optional third parameter `contextual?: { foodResults?: readonly ContextualDrugOutcome[]; diseaseResults?: readonly ContextualDrugOutcome[] }` and append formatted `INTERAKSI OBAT–MAKANAN:` and `INTERAKSI OBAT–PENYAKIT:` blocks (using `flattenAndSortContextualOutcomes`) right before the final `Catatan: ${result.disclaimer}` line.

In `src/components/clinical/InteractionSharedCards.tsx`, add `runProgressiveContextualBatchLoop`:

```ts
export async function runProgressiveContextualBatchLoop(params: {
  type: ContextualInteractionType;
  pendingDrugs: readonly PendingContextualDrug[];
  sessionToken: string;
  batchSize?: number;
  signal: AbortSignal;
  fetchFn?: typeof fetch;
  buildHeaders?: () => HeadersInit;
  onChunkSuccess: (
    outcomes: ContextualDrugOutcome[],
    completed: number,
    total: number,
    refreshedSessionToken?: string | null,
  ) => void;
}): Promise<ProgressiveBatchLoopOutcome> {
  const total = params.pendingDrugs.length;
  const chunkSize = Math.max(1, params.batchSize ?? CONTEXTUAL_BATCH_SIZE);
  const doFetch = params.fetchFn ?? fetch;
  const getHeaders =
    params.buildHeaders ??
    (() => buildAiRequestHeaders({ "Content-Type": "application/json" }));

  let completedCount = 0;
  let activeToken = params.sessionToken;

  try {
    for (let i = 0; i < total; i += chunkSize) {
      if (params.signal.aborted) {
        return { status: "aborted" };
      }

      const chunk = params.pendingDrugs.slice(i, i + chunkSize);
      const res = await doFetch("/api/interactions/contextual", {
        method: "POST",
        headers: getHeaders(),
        body: JSON.stringify({
          type: params.type,
          sessionToken: activeToken,
          drugs: chunk,
          batchMode: "full",
        }),
        signal: params.signal,
        cache: "no-store",
      });

      if (!res.ok) {
        const errPayload = (await res
          .json()
          .catch(() => ({}))) as InteractionApiErrorPayload;
        const mappedError = mapInteractionApiError(res.status, errPayload);
        if (mappedError.type === "auth_required") {
          return { status: "auth_required" };
        }
        return { status: "error", mappedError };
      }

      const data = (await res.json().catch(() => ({}))) as {
        drugResults?: ContextualDrugOutcome[];
        refreshedSessionToken?: string | null;
      };
      if (params.signal.aborted) {
        return { status: "aborted" };
      }

      if (data.refreshedSessionToken) {
        activeToken = data.refreshedSessionToken;
      }

      const outcomes = Array.isArray(data.drugResults) ? data.drugResults : [];
      completedCount = Math.min(completedCount + chunk.length, total);
      params.onChunkSuccess(
        outcomes,
        completedCount,
        total,
        data.refreshedSessionToken ?? null,
      );
    }

    return params.signal.aborted ? { status: "aborted" } : { status: "completed" };
  } catch (error: unknown) {
    if (isAbortException(error, params.signal)) {
      return { status: "aborted" };
    }
    return { status: "network_error" };
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `.\node_modules\.bin\vitest.cmd run src/components/clinical/interaction-ui.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/components/clinical/interaction-helpers.ts src/components/clinical/InteractionSharedCards.tsx src/components/clinical/interaction-ui.test.tsx
git commit -m "feat(interactions): add contextual batch loop runner and SOAP clipboard helpers"
```

---

### Task 6: `ContextualInteractionCard` Component & Session Context 3-Tab Lazy State

**Files:**
- Create: `src/components/clinical/ContextualInteractionCard.tsx`
- Modify: `src/components/clinical/index.ts`
- Modify: `src/components/clinical/interaction-session-context.tsx`
- Test: `src/components/clinical/interaction-ui.test.tsx`

**Interfaces:**
- Consumes:
  - `ContextualFlattenedItem`, `ContextualDrugOutcome`, `ContextualInteractionType`, `PendingContextualDrug` from `@/lib/clinical/contextual-interactions`
  - `getSeverityDisplayMeta`, `getInteractionSourceLabel`, `selectFocusedDisplayReferenceLinks`, `mergeContextualDrugOutcomes` from `@/components/clinical/interaction-helpers`
  - `runProgressiveContextualBatchLoop` from `@/components/clinical/InteractionSharedCards`
  - `ClinicalNumericText` from `@/components/clinical/ClinicalNumericText`
- Produces:
  - `ContextualInteractionCard` (`defaultExpanded?: boolean` defaulting to `false`, `onRetryUnverified?: (drugNorm: string) => void`, `isRetrying?: boolean`)
  - Context additions on `InteractionSessionContextValue`:
    - `activeResultTab: "drug" | "food" | "disease"`
    - `foodTabState: ContextualTabSessionState`
    - `diseaseTabState: ContextualTabSessionState`
    - `handleSelectResultTab: (tab: "drug" | "food" | "disease") => void`
    - `handleStopContextualBatch: (type: ContextualInteractionType) => void`
    - `handleRetryUnverifiedContextualDrug: (type: ContextualInteractionType, drugNorm: string) => Promise<void>`
    - `setShowContextualNoneSection: (type: ContextualInteractionType, updater: boolean | ((prev: boolean) => boolean)) => void`

- [ ] **Step 1: Write the failing test**

Append to `src/components/clinical/interaction-ui.test.tsx`:

```tsx
describe("ContextualInteractionCard rendering (collapsed default & expanded detail)", () => {
  it("renders Food/Disease interaction cards collapsed by default and reveals clinical details & links when expanded", () => {
    const sampleFoodItem: ContextualFlattenedItem = {
      itemKey: "warfarin::food::alkohol",
      kind: "entry",
      interactionType: "food",
      drugNorm: "warfarin",
      drugDisplay: "Warfarin",
      sourceBrands: ["Simarc-2"],
      targetLabelId: "Alkohol",
      category: "alcohol",
      severity: "major",
      verificationStatus: "verified",
      summaryId: "Alkohol meningkatkan risiko perdarahan pada terapi warfarin.",
      mechanismId: "Modulasi aktivitas enzim CYP2C9 hepatik.",
      clinicalEffectId: "Peningkatan INR dan risiko perdarahan saluran cerna.",
      managementId: "Hindari konsumsi alkohol berlebihan dan pantau INR tiap 1–2 minggu.",
      monitoringParameters: ["INR", "Tanda perdarahan"],
      referenceLinks: [
        {
          title: "Warfarin Food Interactions — Drugs.com",
          url: "https://www.drugs.com/food-interactions/warfarin.html",
          resolvedUrl: "https://www.drugs.com/food-interactions/warfarin.html",
          domain: "drugs.com",
          isSpecificInteractionPage: true,
          verifiedFromGrounding: true,
        },
      ],
      primarySource: "Drugs.com",
      sourceTier: "drugs_com",
      fromCache: true,
      verifiedAt: "2026-12-26T00:00:00.000Z",
    };

    const collapsedHtml = renderToStaticMarkup(
      <ContextualInteractionCard item={sampleFoodItem} />,
    );
    expect(collapsedHtml).toContain('aria-expanded="false"');
    expect(collapsedHtml).toContain("Lihat detail");
    expect(collapsedHtml).toContain("Warfarin");
    expect(collapsedHtml).toContain("Alkohol");
    expect(collapsedHtml).toContain("border-l-4 border-l-clinical-danger");
    expect(collapsedHtml).not.toContain("Ringkasan Klinis");

    const expandedHtml = renderToStaticMarkup(
      <ContextualInteractionCard item={sampleFoodItem} defaultExpanded />,
    );
    expect(expandedHtml).toContain('aria-expanded="true"');
    expect(expandedHtml).toContain("Ringkasan Klinis");
    expect(expandedHtml).toContain("Rekomendasi Manajemen Apoteker");
    expect(expandedHtml).toContain("border-l-brand-primary");
    expect(expandedHtml).toContain("Simarc-2");
    expect(expandedHtml).toContain('href="https://www.drugs.com/food-interactions/warfarin.html"');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `.\node_modules\.bin\vitest.cmd run src/components/clinical/interaction-ui.test.tsx`
Expected: FAIL — `ContextualInteractionCard` does not exist.

- [ ] **Step 3: Create `ContextualInteractionCard.tsx`, export it in `index.ts`, and add lazy tab state to `interaction-session-context.tsx`**

Create `src/components/clinical/ContextualInteractionCard.tsx` mirroring `InteractionCard.tsx` styling verbatim:
- Header shows `[Severity Badge]` + source (`Drugs.com` or `Sumber Klinis Sekunder · <label>`) + `· Tersimpan` (if `item.fromCache`) + right-aligned `Lihat detail` / `Sembunyikan` + `ChevronDown`.
- Title line: when `item.targetLabelId` exists, renders `{item.drugDisplay} × {item.targetLabelId}` (with `×` styled in `mx-2 font-mono text-sm font-normal text-muted-foreground`); when `kind === "drug_status"`, renders `{item.drugDisplay}`.
- Brand origin line (`Asal merek ...`) when `item.sourceBrands.length > 0`.
- Expanded panel renders: `unverified` warning banner + `Coba Verifikasi Ulang` button (if `isUnverified`), `Ringkasan Klinis` (`ClinicalNumericText`), `Rekomendasi Manajemen Apoteker` (`border-l-2 border-l-brand-primary pl-4`), `Mekanisme` & `Dampak Klinis` grid, `Parameter Monitoring` chips, and `Tautan Referensi Primer` links.

Update `src/components/clinical/interaction-session-context.tsx`:
- Add `ContextualTabSessionState` interface (`status: "idle" | "loading" | "batching" | "ready" | "error"`, `drugResults`, `pendingDrugs`, `batchProgress`, `batchWasStopped`, `accessNotice`, `retryingDrugNorm`, `showNoneSection`).
- Add `initialActiveResultTab`, `initialFoodTabState`, `initialDiseaseTabState` optional props to `InteractionSessionInitialState` for deterministic SSR testing.
- Maintain separate `AbortController` refs for `food` and `disease` tabs (`abortContextualTabs()` called inside `handleRunCheck` and on unmount).
- Update `loadingStageIndex` rotation effect to run whenever `isChecking || isBatching || foodTabState.status === "loading" || foodTabState.status === "batching" || diseaseTabState.status === "loading" || diseaseTabState.status === "batching"`.
- Implement `loadContextualTab(type)`:
  - Builds `PendingContextualDrug[]` from `result.resolvedIngredients`.
  - Calls `POST /api/interactions/contextual` with `sessionToken: activeContextualSessionToken` and `batchMode: "progressive"`.
  - Syncs `refreshedSessionToken` and `quota` (`updateFeatureQuota`) when returned.
  - If `pendingDrugs.length > 0`, runs `runProgressiveContextualBatchLoop` updating `drugResults` and `batchProgress` per 3-drug chunk.
- `handleSelectResultTab(tab)` switches `activeResultTab` immediately and triggers `void loadContextualTab(tab)` if `tab !== "drug"` and that tab's `status === "idle"` (and `result` + `contextualSessionToken` are present).
- Update `handleCopySummary` to pass `{ foodResults: foodTabState.status === "ready" ? foodTabState.drugResults : undefined, diseaseResults: diseaseTabState.status === "ready" ? diseaseTabState.drugResults : undefined }` into `formatInteractionSummaryForClipboard`.

- [ ] **Step 4: Run test to verify it passes**

Run: `.\node_modules\.bin\vitest.cmd run src/components/clinical/interaction-ui.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/components/clinical/ContextualInteractionCard.tsx src/components/clinical/index.ts src/components/clinical/interaction-session-context.tsx src/components/clinical/interaction-ui.test.tsx
git commit -m "feat(interactions): add ContextualInteractionCard and 3-tab lazy session state"
```

---

### Task 7: 3-Tab `InteractionResultsView` Integration & Full Verification

**Files:**
- Modify: `src/components/clinical/InteractionResultsView.tsx`
- Modify: `src/components/clinical/InteractionCheckerWorkspace.tsx` (pass through `initialActiveResultTab`, `initialFoodTabState`, `initialDiseaseTabState`)
- Test: `src/components/clinical/interaction-ui.test.tsx`

**Interfaces:**
- Consumes:
  - `Tabs`, `TabsList`, `TabsTrigger`, `TabsContent` from `@/components/ui/tabs`
  - `ContextualInteractionCard` from `@/components/clinical/ContextualInteractionCard`
  - `ClinicalLoadingCard`, `ClinicalCardSkeleton` from `@/components/clinical/ClinicalLoadingState`
  - `flattenAndSortContextualOutcomes` from `@/lib/clinical/contextual-interactions`
  - `activeResultTab`, `foodTabState`, `diseaseTabState`, `handleSelectResultTab`, `handleStopContextualBatch`, `handleRetryUnverifiedContextualDrug`, `setShowContextualNoneSection` from `@/components/clinical/interaction-session-context`
- Produces: Full 3-tab `/interaksi/hasil` workspace (`Obat–Obat`, `Obat–Makanan`, `Obat–Penyakit`).

- [ ] **Step 1: Write the failing UI integration tests**

Append to `src/components/clinical/interaction-ui.test.tsx`:

```tsx
describe("3-Tab InteractionResultsView (Obat–Obat, Obat–Makanan, Obat–Penyakit)", () => {
  it("renders 3 tabs, unified ClinicalLoadingCard during Food tab load, and collapsed severity-sorted Disease cards", () => {
    const defaultHtml = renderToStaticMarkup(
      <InteractionCheckerWorkspace initialResult={sampleFullResponse} />,
    );
    expect(defaultHtml).toContain("Obat–Obat");
    expect(defaultHtml).toContain("Obat–Makanan");
    expect(defaultHtml).toContain("Obat–Penyakit");

    const loadingFoodHtml = renderToStaticMarkup(
      <InteractionCheckerWorkspace
        initialResult={sampleFullResponse}
        initialActiveResultTab="food"
        initialFoodTabState={{
          status: "loading",
          drugResults: [],
          pendingDrugs: [],
          batchProgress: null,
          batchWasStopped: false,
          accessNotice: null,
          retryingDrugNorm: null,
          showNoneSection: false,
        }}
      />,
    );
    expect(loadingFoodHtml).toContain("Memeriksa interaksi obat–makanan");
    expect(loadingFoodHtml).toContain("clinical-indeterminate-bar");
    expect(loadingFoodHtml).not.toContain("Salin Ringkasan Interaksi");

    const readyDiseaseHtml = renderToStaticMarkup(
      <InteractionCheckerWorkspace
        initialResult={sampleFullResponse}
        initialActiveResultTab="disease"
        initialDiseaseTabState={{
          status: "ready",
          drugResults: [
            {
              drugNorm: "ibuprofen",
              drugDisplay: "Ibuprofen",
              drugUsan: "Ibuprofen",
              interactionType: "disease",
              overallStatus: "has_interactions",
              verificationStatus: "verified",
              entries: [
                {
                  entryKey: "ibuprofen::disease::tukak-lambung",
                  targetLabelId: "Tukak Lambung",
                  category: "disease",
                  severity: "major",
                  summaryId: "Risiko perdarahan lambung.",
                  mechanismId: null,
                  clinicalEffectId: null,
                  managementId: "Hindari pada tukak lambung aktif.",
                  monitoringParameters: [],
                },
              ],
              sourceBrands: [],
              referenceLinks: [],
              primarySource: "Drugs.com",
              sourceTier: "drugs_com",
              fromCache: true,
              verifiedAt: "2026-12-26T00:00:00.000Z",
            },
            {
              drugNorm: "paracetamol",
              drugDisplay: "Paracetamol",
              drugUsan: "Acetaminophen",
              interactionType: "disease",
              overallStatus: "none",
              verificationStatus: "verified",
              entries: [],
              sourceBrands: [],
              referenceLinks: [],
              primarySource: "Drugs.com",
              sourceTier: "drugs_com",
              fromCache: true,
              verifiedAt: "2026-12-26T00:00:00.000Z",
            },
          ],
          pendingDrugs: [],
          batchProgress: null,
          batchWasStopped: false,
          accessNotice: null,
          retryingDrugNorm: null,
          showNoneSection: false,
        }}
      />,
    );
    expect(readyDiseaseHtml).toContain("Ibuprofen");
    expect(readyDiseaseHtml).toContain("Tukak Lambung");
    expect(readyDiseaseHtml).toContain('aria-expanded="false"');
    expect(readyDiseaseHtml).toContain("Tidak Ditemukan Interaksi Penyakit");
    expect(readyDiseaseHtml).not.toContain("cache instan");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `.\node_modules\.bin\vitest.cmd run src/components/clinical/interaction-ui.test.tsx`
Expected: FAIL — `Obat–Makanan` and `Obat–Penyakit` tabs not yet rendered.

- [ ] **Step 3: Implement 3-tab layout inside `InteractionResultsView.tsx` and pass initial tab props in `InteractionCheckerWorkspace.tsx`**

In `src/components/clinical/InteractionResultsView.tsx`:
- Add a focused internal helper component `ContextualTabPanel` rendering for `type: "food" | "disease"`:
  - `status === "loading"` → `<ClinicalLoadingCard title={type === "food" ? "Memeriksa interaksi obat–makanan" : "Memeriksa interaksi obat–penyakit"} subtitle={loadingStageText} />` + `<ClinicalCardSkeleton variant="interaction-list" count={2} />`.
  - `status === "batching"` → `<ProgressiveBatchStatusCard ... hasVisibleResults={...} />`.
  - BYOK / Quota / Error notices (reusing `InteractionByokGateNotice`, `InteractionQuotaExceededNotice`, alert banner, and `"Coba muat ulang"` button if `status === "error"`).
  - Batch-stopped status banner when `batchWasStopped && pendingDrugs.length > 0`.
  - All-clear green banner when `status === "ready" && !batchWasStopped && pendingDrugs.length === 0 && notableItems.length === 0 && noneDrugs.length > 0`.
  - Notable findings list (`Interaksi obat–makanan` / `Interaksi obat–penyakit`) rendering `<ContextualInteractionCard defaultExpanded={false} ... />`.
  - Collapsible `"Tidak Ditemukan Interaksi Makanan"` / `"Tidak Ditemukan Interaksi Penyakit"` card listing `noneDrugs` cleanly.
- Wrap Tab 1 (existing Obat–Obat content), Tab 2 (`<ContextualTabPanel type="food" />`), and Tab 3 (`<ContextualTabPanel type="disease" />`) inside `<Tabs value={activeResultTab} onValueChange={(v) => handleSelectResultTab(v as "drug" | "food" | "disease")}>` with `<TabsList variant="line" className="w-full justify-start border-b border-border">`!
- Show `"Salin Ringkasan Interaksi"` in the header only when `!isChecking && !isBatching && activeTabNotBusy && result`.

- [ ] **Step 4: Run full verification suite**

Run: `npm run typecheck; if ($LASTEXITCODE -eq 0) { npm run lint }; if ($LASTEXITCODE -eq 0) { npm run test }`
Expected:
- `tsc --noEmit`: 0 errors
- `eslint`: 0 errors
- `vitest run`: 100% pass across all test files (including new `contextual-interactions.test.ts`, `contextual-interaction-lazy-cache.test.ts`, `api/interactions/contextual/route.test.ts`, and updated `interaction-ui.test.tsx`).

- [ ] **Step 5: Anti-Slop Audit & Final Commit**

Verify across all new/modified UI components:
- Zero emojis in UI labels, zero neon/purple gradients, zero `animate-pulse`/`animate-bounce`.
- All interaction cards default collapsed (`aria-expanded="false"`).
- All clinical numbers wrapped in `ClinicalNumericText` or `font-mono tabular-nums`.
- `<DisclaimerBanner />` intact in `src/app/interaksi/layout.tsx`.

```bash
git add src/components/clinical/InteractionResultsView.tsx src/components/clinical/InteractionCheckerWorkspace.tsx src/components/clinical/interaction-ui.test.tsx
git commit -m "feat(interactions): integrate 3-tab Obat-Obat, Obat-Makanan, and Obat-Penyakit results UI"
```

---

## Deployment & Manual Verification Checklist

1. **Jalankan Migrasi SQL di Supabase SQL Editor:** jalankan isi file `supabase/migrations/012_drug_contextual_interactions.sql` sebelum atau bersamaan saat deploy ke Vercel.
2. **Uji Manual End-to-End:**
   - Buka `/interaksi`, masukkan 2 obat (mis. `Warfarin` + `Ibuprofen` atau `Cotrimoxazole` + `Captopril`), klik **Periksa Interaksi**.
   - Pastikan Tab **Obat–Obat** tampil cepat seperti biasa.
   - Klik Tab **Obat–Makanan**: pastikan loading `ClinicalLoadingCard` + shimmer muncul, lalu daftar kartu dropdown tertutup default (mis. `Warfarin × Makanan Tinggi Vitamin K`, `Warfarin × Alkohol`) muncul terurut dari keparahan tertinggi, dan klik salah satu kartu membuka detail + tautan `Drugs.com` / `DailyMed` yang bisa diklik.
   - Klik Tab **Obat–Penyakit**: pastikan daftar interaksi penyakit (mis. `Ibuprofen × Tukak Lambung`, `Ibuprofen × Gangguan Ginjal`) tampil terurut dari Major ke Minor, dan klik kembali Tab **Obat–Makanan** berlangsung instan tanpa loading ulang.
   - Klik **Salin Ringkasan Interaksi** dan tempel ke notepad untuk memverifikasi format SOAP memuat Obat–Obat, Obat–Makanan, dan Obat–Penyakit.
