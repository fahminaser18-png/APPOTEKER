# Multi-Pass Dosing Grounding, Per-Card Verified Citations & Full-Width Collapsible Monograph Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Upgrade Pusat Informasi Obat with a 4-tier anti-hallucination dosing pipeline (Curated Local → openFDA/DailyMed Full + Tables → Tavily `drugs.com/dosage/` → Tavily UK/EMA SmPC), verified clickable citations inside every monograph card, automatic schema v2 lazy re-sync, full-width `AppShell` + `DrugCombinationTabs`, equal 50/50 paired cards, and default-collapsed monograph dropdown cards with concise status indicators.

**Architecture:** Isolate multi-pass dosing acquisition, HTML table parsing, OTC combination rejection, and URL-verified evidence mapping in `src/lib/clinical/monograph-dosing.ts` and `src/lib/services/dosing-grounding.ts`. Wire them into `src/lib/services/drug-lazy-cache.ts` (using an Evidence ID Registry so Gemini can never invent URLs), persist `dosing_profile`, `section_citations`, and `monograph_schema_version = 2` via Supabase migration `010`, and render the monograph through a reusable `MonographAccordionCard` with per-card `SectionCitationFooter` inside an equal-width full-screen workspace.

**Tech Stack:** Next.js 16 App Router, React 19, TypeScript (`strict: true`), Tailwind CSS v4, Supabase PostgreSQL (`@supabase/supabase-js`), Vercel AI SDK (`ai` + `@ai-sdk/google`), Tavily Search API, Zod, Lucide React (`strokeWidth={1.5}`), Vitest.

## Global Constraints

- **No LLM Math (`AGENTS.md §4.1`):** All dosing calculations and curated numeric rules remain deterministic TypeScript/PostgreSQL; Gemini only translates/structures grounded source text at `temperature: 0`.
- **Zero URL Hallucination (`AGENTS.md §4.4`):** Gemini never outputs raw URLs for citations; it selects deterministic evidence IDs (`E0`..`E5`) mapped server-side via `verifySectionCitations()` against backend-fetched URLs and `isSafeHttpUrl()`.
- **No Runtime Scraping (`AGENTS.md §6.6`):** External runtime data comes strictly from official REST APIs (RxNav, openFDA/DailyMed, NCBI LactMed/PubChem) and Tavily Search API (`drugs.com/dosage/`, `medicines.org.uk`, `ema.europa.eu`, `products.mhra.gov.uk`). Never call `pionas.pom.go.id` or `bnf.nice.org.uk` at runtime.
- **Anti-OTC-Combination Purity:** Single-ingredient queries must reject multi-substance openFDA labels and OTC Cold & Flu caplet boilerplate before synthesizing dosing.
- **UI Pharmacopoeia Ledger System:** Keep IBM Plex Sans + IBM Plex Mono (`font-mono tabular-nums`), warm paper Light / pure graphite Dark palette, uniform `strokeWidth={1.5}`, `ease-unslop`, zero emojis, zero uppercase tracked labels, and `<DisclaimerBanner />` on clinical pages.
- **Full-Width & Equal-Width Rules:** Remove `max-w-[1440px]` from `AppShell` desktop header and `<main>`; distribute `DrugCombinationTabs` full-width for 2–4 ingredients; enforce `grid-cols-1 gap-4 lg:grid-cols-2 items-start` on all paired cards; default all monograph content cards collapsed (`aria-expanded="false"`, `hidden`) with 1-line header status pill, `Buka semua`/`Tutup semua` toggle, and permanently visible `ClinicalSafetyStrip` + `needs_review` alert.
- **Safe Schema v2 Auto-Upgrade:** Outdated v1 cache rows auto-upgrade lazily when opened (`upgradeIfOutdated: true`); if Free user lacks BYOK or daily quota is exhausted, gracefully return existing v1 cached data with HTTP `200` and `upgradeSkippedReason`.

---

## File Structure

- **Create:**
  - `supabase/migrations/010_dosing_grounding_and_section_citations.sql` — adds `dosing_profile`, `section_citations`, `monograph_schema_version` on `active_ingredients` and structured curated fields on `essential_dosing_rules`.
  - `src/lib/clinical/monograph-dosing.ts` — canonical types, Zod schemas, `CURRENT_MONOGRAPH_SCHEMA_VERSION = 2`, `verifySectionCitations`, `normalizeSectionCitationsMap`, `parseStructuredDosingProfile`, `needsMonographSchemaUpgrade`, and per-section status label helpers.
  - `src/lib/clinical/monograph-dosing.test.ts` — unit tests for citation guardrail, schema version detection, and dosing profile parsing.
  - `src/lib/services/dosing-grounding.ts` — HTML table parser (`extractHtmlTableToClinicalText`), OTC combination purity guard (`isUsableSingleIngredientDosingLabel`), Pass 0 (`loadCuratedLocalDosing`), Pass 2A (`fetchTavilyDrugsComDosage` + `isSpecificDrugsComDosageUrl`), Pass 2B (`fetchTavilySmpcDosage` + `isSpecificSmpcUrl`), `extractTargetedDosageChunks`, and `resolveMultiPassDosingEvidence`.
  - `src/lib/services/dosing-grounding.test.ts` — unit tests for Triprolidine OTC rejection, table parsing, URL gates, chunk extraction, and 4-pass orchestration.
  - `data_master/essential_dosing.csv` — verified starter curated dosing catalog for high-frequency Indonesian / non-FDA drugs with official reference URLs.
  - `scripts/lib/dosing-parser.ts` & `scripts/lib/dosing-parser.test.ts` — Zod-validated CSV parser for `data_master/essential_dosing.csv`.
  - `scripts/seed-dosing.ts` — idempotent CLI seeder populating `essential_dosing_rules`.
  - `src/components/clinical/MonographAccordionCard.tsx` — accessible default-collapsed monograph dropdown card with status pill and per-card verified citation footer.
  - `src/components/clinical/IngredientMonographView.test.tsx` — UI tests for collapsed default state, `Buka semua`/`Tutup semua`, equal 2-col grid, per-card clickable citations, full-width `AppShell` & `DrugCombinationTabs`, and structured per-indication dosing display.
- **Modify:**
  - `src/lib/ai/schemas.ts` — extend `clinicalMonographSummarySchema` with optional structured `dosing_regimens` (`adult`, `pediatric`) and `section_evidence_ids` (evidence IDs only, never raw URLs).
  - `src/lib/services/drug-lazy-cache.ts` — upgrade `RawOpenFdaResult` (`dosage_and_administration_table`, `geriatric_use`, 9000-char dosage budget), wire `resolveMultiPassDosingEvidence`, build deterministic Evidence Registry prompts, persist `dosing_profile`, `section_citations`, `monograph_schema_version = 2`, support `upgradeIfOutdated` & `forceRefresh`.
  - `src/lib/services/drug-lazy-cache.test.ts` — tests for v2 persistence, evidence ID resolution, `upgradeIfOutdated`, `forceRefresh`, and OTC fallback trigger.
  - `src/app/api/drugs/discover/route.ts` — pass `upgradeIfOutdated` & `forceRefresh` to `discoverGenericDrug` and gracefully serve cached v1 data on BYOK/quota denial during auto-upgrade.
  - `src/lib/services/drug-detail.ts` & `src/lib/services/drug-detail.test.ts` — select and normalize `dosing_profile`, `section_citations`, and `monograph_schema_version`.
  - `src/components/layout/AppShell.tsx` — full-width desktop header and `<main>` (remove `max-w-[1440px]`).
  - `src/components/clinical/DrugCombinationTabs.tsx` — full-width evenly distributed tabs for 2–4 ingredients.
  - `src/components/clinical/SourceCitationBadge.tsx` — add `sectionLabel` support and `SectionCitationFooter` component.
  - `src/components/clinical/IngredientMonographView.tsx` & `src/components/clinical/GenericDetailView.tsx` — equal 50/50 grid, `MonographAccordionCard` default collapsed, `Buka semua`/`Tutup semua`, manual `Perbarui referensi`, automatic non-blocking v1→v2 lazy upgrade, structured per-indication dosing rendering, and per-card clickable citations.
  - `src/components/clinical/index.ts` — export `MonographAccordionCard`, `SectionCitationFooter`.

---

### Task 1: Database Migration & Canonical Monograph Dosing / Citation Contracts

**Files:**
- Create: `supabase/migrations/010_dosing_grounding_and_section_citations.sql`
- Create: `src/lib/clinical/monograph-dosing.ts`
- Modify: `src/lib/ai/schemas.ts`
- Test: `src/lib/clinical/monograph-dosing.test.ts`

**Interfaces:**
- Produces in `src/lib/clinical/monograph-dosing.ts`:
  - `CURRENT_MONOGRAPH_SCHEMA_VERSION = 2`
  - `MONOGRAPH_SECTION_KEYS`, `type MonographSectionKey`
  - `type DosingSourceTier = "curated_local" | "openfda_dailymed" | "drugs_com" | "smpc_uk_ema" | "unavailable"`
  - `type DosingCompleteness = "complete" | "partial" | "unavailable"`
  - `interface DosingRegimenEntry`, `interface StructuredDosingProfile`, `interface SectionCitation`, `type SectionCitationsMap`
  - `verifySectionCitations(rawBySection, allowedById): SectionCitationsMap`
  - `normalizeSectionCitationsMap(raw: unknown): SectionCitationsMap`
  - `parseStructuredDosingProfile(raw: unknown): StructuredDosingProfile | null`
  - `needsMonographSchemaUpgrade(ingredient: { clinical_synced_at: string | null; monograph_schema_version?: number | null }): boolean`
  - `formatDosingSourceLabel(tier: DosingSourceTier): string`

- [ ] **Step 1: Write the failing test**

Create `src/lib/clinical/monograph-dosing.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import {
  CURRENT_MONOGRAPH_SCHEMA_VERSION,
  formatDosingSourceLabel,
  needsMonographSchemaUpgrade,
  normalizeSectionCitationsMap,
  parseStructuredDosingProfile,
  verifySectionCitations,
  type RegisteredEvidenceSource,
} from "@/lib/clinical/monograph-dosing";

describe("monograph-dosing contracts and Citation Guardrail", () => {
  it("resolves only registered safe HTTPS evidence IDs and strips unknown or unsafe URLs", () => {
    const registry: Record<string, RegisteredEvidenceSource> = {
      E1: {
        id: "E1",
        source: "DailyMed (US FDA)",
        sectionLabel: "Dosage and Administration",
        url: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=abc-123",
        tier: "openfda_dailymed",
        quoteSnippet: "Adults: 500 mg every 8 hours.",
        verifiedAt: "2026-12-25T00:00:00.000Z",
      },
      E2: {
        id: "E2",
        source: "Drugs.com Dosage",
        sectionLabel: "Usual Adult Dose",
        url: "https://www.drugs.com/dosage/triprolidine.html",
        tier: "drugs_com",
        quoteSnippet: "2.5 mg orally every 4 to 6 hours; max 10 mg/day.",
        verifiedAt: "2026-12-25T00:00:00.000Z",
      },
      EVIL: {
        id: "EVIL",
        source: "Fake",
        sectionLabel: "XSS",
        url: "javascript:alert(1)",
        tier: "drugs_com",
      },
    };

    const verified = verifySectionCitations(
      {
        adult_dosing: ["E2", "HALLUCINATED_ID", "EVIL", "E2"],
        indications: ["E1"],
      },
      registry,
    );

    expect(verified.adult_dosing).toHaveLength(1);
    expect(verified.adult_dosing?.[0]?.url).toBe(
      "https://www.drugs.com/dosage/triprolidine.html",
    );
    expect(verified.adult_dosing?.[0]?.sectionLabel).toBe("Usual Adult Dose");
    expect(verified.indications?.[0]?.source).toBe("DailyMed (US FDA)");
  });

  it("flags synced v1 records for automatic lazy schema upgrade and skips v2 or unsynced rows", () => {
    expect(
      needsMonographSchemaUpgrade({
        clinical_synced_at: "2026-12-01T00:00:00.000Z",
        monograph_schema_version: 1,
      }),
    ).toBe(true);

    expect(
      needsMonographSchemaUpgrade({
        clinical_synced_at: "2026-12-01T00:00:00.000Z",
        monograph_schema_version: undefined,
      }),
    ).toBe(true);

    expect(
      needsMonographSchemaUpgrade({
        clinical_synced_at: "2026-12-25T00:00:00.000Z",
        monograph_schema_version: CURRENT_MONOGRAPH_SCHEMA_VERSION,
      }),
    ).toBe(false);

    expect(
      needsMonographSchemaUpgrade({
        clinical_synced_at: null,
        monograph_schema_version: 1,
      }),
    ).toBe(false);
  });

  it("normalizes stored section_citations JSON safely and drops unsafe URLs", () => {
    const normalized = normalizeSectionCitationsMap({
      adult_dosing: [
        {
          source: "Drugs.com Dosage",
          sectionLabel: "Usual Adult Dose",
          url: "https://www.drugs.com/dosage/paracetamol.html",
          tier: "drugs_com",
        },
        {
          source: "Bad",
          sectionLabel: "Bad",
          url: "javascript:void(0)",
          tier: "drugs_com",
        },
      ],
      unknown_section: [
        {
          source: "Ignored",
          sectionLabel: "Ignored",
          url: "https://example.com",
          tier: "drugs_com",
        },
      ],
    });

    expect(normalized.adult_dosing).toHaveLength(1);
    expect(
      (normalized as Record<string, unknown>).unknown_section,
    ).toBeUndefined();
  });

  it("parses structured dosing_profile JSON and returns readable Indonesian source labels", () => {
    const parsed = parseStructuredDosingProfile({
      sourceTier: "curated_local",
      completeness: "complete",
      isCuratedVerified: true,
      verifiedBy: "apt. Tim Kurasi Appoteker",
      verifiedAt: "2026-12-25T00:00:00.000Z",
      adultRegimens: [
        {
          indication: "Demam & Nyeri Ringan-Sedang",
          route: "Oral",
          dose: "500–1000 mg",
          interval: "tiap 4–6 jam",
          maxDose: "4000 mg/hari",
          notes: "Kurangi dosis maksimal menjadi 2000–3000 mg/hari pada gangguan hati.",
        },
      ],
      pediatricRegimens: [
        {
          indication: "Demam & Nyeri Anak",
          route: "Oral",
          dose: "10–15 mg/kgBB/dosis",
          interval: "tiap 4–6 jam",
          maxDose: "60 mg/kgBB/hari (maks. 4000 mg/hari)",
          notes: null,
        },
      ],
      renalHepaticSummary: "Perpanjang interval menjadi tiap 6–8 jam bila CrCl < 50 mL/menit.",
    });

    expect(parsed).not.toBeNull();
    expect(parsed?.adultRegimens).toHaveLength(1);
    expect(parsed?.adultRegimens[0]?.maxDose).toBe("4000 mg/hari");
    expect(formatDosingSourceLabel("curated_local")).toBe("Terverifikasi Apoteker");
    expect(formatDosingSourceLabel("drugs_com")).toBe("Drugs.com Dosage");
    expect(formatDosingSourceLabel("smpc_uk_ema")).toBe("SmPC UK/EMA");
    expect(formatDosingSourceLabel("openfda_dailymed")).toBe("US FDA / DailyMed");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/lib/clinical/monograph-dosing.test.ts`
Expected: FAIL with module not found `@/lib/clinical/monograph-dosing`.

- [ ] **Step 3: Create SQL migration, `src/lib/clinical/monograph-dosing.ts`, and update `src/lib/ai/schemas.ts`**

Create `supabase/migrations/010_dosing_grounding_and_section_citations.sql`:

```sql
-- 010_dosing_grounding_and_section_citations.sql
-- Menambahkan profil dosis terstruktur, sitasi terverifikasi per bagian monografi,
-- versioning skema monografi (v2), dan kolom kurasi klinis pada essential_dosing_rules.

ALTER TABLE public.active_ingredients
  ADD COLUMN IF NOT EXISTS dosing_profile jsonb,
  ADD COLUMN IF NOT EXISTS section_citations jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS monograph_schema_version integer NOT NULL DEFAULT 1;

CREATE INDEX IF NOT EXISTS idx_active_ingredients_outdated_schema
  ON public.active_ingredients (monograph_schema_version)
  WHERE clinical_synced_at IS NOT NULL AND monograph_schema_version < 2;

ALTER TABLE public.essential_dosing_rules
  ADD COLUMN IF NOT EXISTS route_group text NOT NULL DEFAULT 'oral',
  ADD COLUMN IF NOT EXISTS dosing_text_id text,
  ADD COLUMN IF NOT EXISTS regimens jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS renal_hepatic_note text,
  ADD COLUMN IF NOT EXISTS reference_url text,
  ADD COLUMN IF NOT EXISTS verified_by text,
  ADD COLUMN IF NOT EXISTS verified_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_essential_dosing_rules_ingredient_route
  ON public.essential_dosing_rules (ingredient_id, route_group);
```

Create `src/lib/clinical/monograph-dosing.ts`:

```ts
import { z } from "zod";

export const CURRENT_MONOGRAPH_SCHEMA_VERSION = 2;

export const MONOGRAPH_SECTION_KEYS = [
  "indications",
  "adult_dosing",
  "pediatric_dosing",
  "renal_hepatic_adjustment",
  "adverse_effects",
  "pregnancy_tga",
  "pregnancy_fda",
  "lactation",
] as const;

export type MonographSectionKey = (typeof MONOGRAPH_SECTION_KEYS)[number];

export const DOSING_SOURCE_TIERS = [
  "curated_local",
  "openfda_dailymed",
  "drugs_com",
  "smpc_uk_ema",
  "unavailable",
] as const;

export type DosingSourceTier = (typeof DOSING_SOURCE_TIERS)[number];

export const CITATION_TIERS = [
  "curated_local",
  "openfda_dailymed",
  "drugs_com",
  "smpc_uk_ema",
  "lactmed",
  "tga",
] as const;

export type CitationTier = (typeof CITATION_TIERS)[number];

export const DOSING_COMPLETENESS_VALUES = [
  "complete",
  "partial",
  "unavailable",
] as const;

export type DosingCompleteness = (typeof DOSING_COMPLETENESS_VALUES)[number];

export const dosingRegimenEntrySchema = z.object({
  indication: z.string().min(1),
  route: z.string().nullable().optional().default(null),
  dose: z.string().min(1),
  interval: z.string().nullable().optional().default(null),
  maxDose: z.string().nullable().optional().default(null),
  notes: z.string().nullable().optional().default(null),
});

export type DosingRegimenEntry = z.infer<typeof dosingRegimenEntrySchema>;

export const structuredDosingProfileSchema = z.object({
  sourceTier: z.enum(DOSING_SOURCE_TIERS),
  completeness: z.enum(DOSING_COMPLETENESS_VALUES).default("complete"),
  adultRegimens: z.array(dosingRegimenEntrySchema).default([]),
  pediatricRegimens: z.array(dosingRegimenEntrySchema).default([]),
  renalHepaticSummary: z.string().nullable().optional().default(null),
  isCuratedVerified: z.boolean().default(false),
  verifiedBy: z.string().nullable().optional().default(null),
  verifiedAt: z.string().nullable().optional().default(null),
  rejectedOpenFdaCombo: z.boolean().optional().default(false),
});

export type StructuredDosingProfile = z.infer<typeof structuredDosingProfileSchema>;

export interface SectionCitation {
  source: string;
  sectionLabel: string;
  url: string;
  tier: CitationTier;
  quoteSnippet?: string | null;
  verifiedAt?: string | null;
}

export type SectionCitationsMap = Partial<
  Record<MonographSectionKey, SectionCitation[]>
>;

export interface RegisteredEvidenceSource {
  id: string;
  source: string;
  sectionLabel: string;
  url: string;
  tier: CitationTier;
  quoteSnippet?: string | null;
  verifiedAt?: string | null;
}

const VALID_SECTION_KEY_SET = new Set<string>(MONOGRAPH_SECTION_KEYS);
const VALID_CITATION_TIER_SET = new Set<string>(CITATION_TIERS);

export function isVerifiedHttpUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function needsMonographSchemaUpgrade(ingredient: {
  clinical_synced_at: string | null;
  monograph_schema_version?: number | null;
}): boolean {
  if (!ingredient.clinical_synced_at) return false;
  const version =
    typeof ingredient.monograph_schema_version === "number" &&
    Number.isFinite(ingredient.monograph_schema_version)
      ? ingredient.monograph_schema_version
      : 1;
  return version < CURRENT_MONOGRAPH_SCHEMA_VERSION;
}

export function formatDosingSourceLabel(tier: DosingSourceTier): string {
  switch (tier) {
    case "curated_local":
      return "Terverifikasi Apoteker";
    case "openfda_dailymed":
      return "US FDA / DailyMed";
    case "drugs_com":
      return "Drugs.com Dosage";
    case "smpc_uk_ema":
      return "SmPC UK/EMA";
    case "unavailable":
    default:
      return "Referensi tidak tersedia";
  }
}

export function verifySectionCitations(
  rawEvidenceIdsBySection: Partial<Record<MonographSectionKey, string[]>> | null | undefined,
  registry: Record<string, RegisteredEvidenceSource>,
): SectionCitationsMap {
  if (!rawEvidenceIdsBySection) return {};

  const result: SectionCitationsMap = {};
  for (const key of MONOGRAPH_SECTION_KEYS) {
    const ids = rawEvidenceIdsBySection[key];
    if (!Array.isArray(ids) || ids.length === 0) continue;

    const deduped: SectionCitation[] = [];
    const seen = new Set<string>();

    for (const rawId of ids) {
      if (typeof rawId !== "string") continue;
      const entry = registry[rawId.trim()];
      if (!entry || !isVerifiedHttpUrl(entry.url)) continue;

      const dedupeKey = `${entry.url.replace(/\/+$/, "").toLowerCase()}|${entry.sectionLabel.toLowerCase()}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      deduped.push({
        source: entry.source,
        sectionLabel: entry.sectionLabel,
        url: entry.url.trim(),
        tier: entry.tier,
        ...(entry.quoteSnippet ? { quoteSnippet: entry.quoteSnippet.slice(0, 220) } : {}),
        ...(entry.verifiedAt ? { verifiedAt: entry.verifiedAt } : {}),
      });
    }

    if (deduped.length > 0) {
      result[key] = deduped;
    }
  }

  return result;
}

export function normalizeSectionCitationsMap(raw: unknown): SectionCitationsMap {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }

  const record = raw as Record<string, unknown>;
  const normalized: SectionCitationsMap = {};

  for (const [key, value] of Object.entries(record)) {
    if (!VALID_SECTION_KEY_SET.has(key) || !Array.isArray(value)) continue;

    const cleanItems: SectionCitation[] = [];
    const seen = new Set<string>();

    for (const item of value) {
      if (!item || typeof item !== "object") continue;
      const entry = item as Record<string, unknown>;
      const source = typeof entry.source === "string" ? entry.source.trim() : "";
      const sectionLabel =
        typeof entry.sectionLabel === "string" ? entry.sectionLabel.trim() : "";
      const url = typeof entry.url === "string" ? entry.url.trim() : "";
      const rawTier = typeof entry.tier === "string" ? entry.tier.trim() : "";

      if (!source || !sectionLabel || !isVerifiedHttpUrl(url)) continue;
      const tier: CitationTier = VALID_CITATION_TIER_SET.has(rawTier)
        ? (rawTier as CitationTier)
        : "openfda_dailymed";

      const dedupeKey = `${url.replace(/\/+$/, "").toLowerCase()}|${sectionLabel.toLowerCase()}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      cleanItems.push({
        source,
        sectionLabel,
        url,
        tier,
        ...(typeof entry.quoteSnippet === "string" && entry.quoteSnippet.trim()
          ? { quoteSnippet: entry.quoteSnippet.trim().slice(0, 220) }
          : {}),
        ...(typeof entry.verifiedAt === "string" && entry.verifiedAt.trim()
          ? { verifiedAt: entry.verifiedAt.trim() }
          : {}),
      });
    }

    if (cleanItems.length > 0) {
      normalized[key as MonographSectionKey] = cleanItems;
    }
  }

  return normalized;
}

export function parseStructuredDosingProfile(
  raw: unknown,
): StructuredDosingProfile | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const parsed = structuredDosingProfileSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}
```

Update `src/lib/ai/schemas.ts` to add optional `adult_regimens`, `pediatric_regimens`, and `section_evidence_ids` (IDs only — never URLs):

```ts
import { z } from "zod";
import { dosingRegimenEntrySchema } from "@/lib/clinical/monograph-dosing";

export const MISSING_REFERENCE_FALLBACK = "Informasi tidak tersedia pada referensi";

export const sectionEvidenceIdsSchema = z
  .object({
    indications: z.array(z.string().min(1)).default([]),
    adult_dosing: z.array(z.string().min(1)).default([]),
    pediatric_dosing: z.array(z.string().min(1)).default([]),
    renal_hepatic_adjustment: z.array(z.string().min(1)).default([]),
    adverse_effects: z.array(z.string().min(1)).default([]),
    pregnancy_fda: z.array(z.string().min(1)).default([]),
    lactation: z.array(z.string().min(1)).default([]),
  })
  .optional();

// Add these 3 optional fields inside clinicalMonographSummarySchema:
// adult_regimens: z.array(dosingRegimenEntrySchema).optional().default([]),
// pediatric_regimens: z.array(dosingRegimenEntrySchema).optional().default([]),
// section_evidence_ids: sectionEvidenceIdsSchema,
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/lib/clinical/monograph-dosing.test.ts`
Expected: PASS (4 passed).

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/010_dosing_grounding_and_section_citations.sql src/lib/clinical/monograph-dosing.ts src/lib/clinical/monograph-dosing.test.ts src/lib/ai/schemas.ts
git commit -m "feat(drugs): add v2 dosing schema, migration 010, and verifiable section citation contracts"
```

---

### Task 2: OpenFDA Table Extraction & Anti-OTC-Combination Purity Guard

**Files:**
- Create: `src/lib/services/dosing-grounding.ts`
- Modify: `src/lib/services/drug-lazy-cache.ts:178-205,1720-1890`
- Test: `src/lib/services/dosing-grounding.test.ts`

**Interfaces:**
- Consumes: `OpenFdaLabelData` from `src/lib/services/drug-lazy-cache.ts`, `RouteGroup` from `src/lib/clinical/route-taxonomy.ts`
- Produces in `src/lib/services/dosing-grounding.ts`:
  - `extractHtmlTableToClinicalText(htmlTables: string[] | undefined, maxChars?: number): string`
  - `isUsableSingleIngredientDosingLabel(label: OpenFdaLabelData, isSingleIngredientQuery: boolean, targetDrugName?: string): { usable: boolean; reason: string | null }`
  - `buildDailyMedSectionUrl(setId: string | null, fallbackUrl: string): string`

- [ ] **Step 1: Write the failing test**

Create `src/lib/services/dosing-grounding.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import {
  extractHtmlTableToClinicalText,
  isUsableSingleIngredientDosingLabel,
} from "@/lib/services/dosing-grounding";
import type { OpenFdaLabelData } from "@/lib/services/drug-lazy-cache";

function makeBaseOpenFdaLabel(
  overrides: Partial<OpenFdaLabelData> = {},
): OpenFdaLabelData {
  return {
    setId: "set-123",
    citationUrl: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=set-123",
    productType: "HUMAN PRESCRIPTION DRUG",
    routes: ["ORAL"],
    brandNames: ["TestDrug"],
    genericNames: ["TRIPROLIDINE HYDROCHLORIDE"],
    substanceNames: ["TRIPROLIDINE HYDROCHLORIDE"],
    manufacturer: "Test Pharma",
    dosageForm: "ORAL",
    pharmClass: "Histamine-1 Receptor Antagonist",
    rxcui: "10862",
    indicationsAndUsage: "Allergic rhinitis.",
    dosageAndAdministration: "Adults: 2.5 mg every 4 to 6 hours; max 10 mg/day.",
    dosageAndAdministrationTable: "",
    pediatricUse: "",
    geriatricUse: "",
    specificPopulations: "",
    adverseReactions: "Drowsiness.",
    pregnancy: "",
    nursingMothers: "",
    drugInteractions: "",
    ...overrides,
  };
}

describe("dosing-grounding openFDA table parsing & OTC combo purity guard", () => {
  it("converts openFDA dosage_and_administration_table HTML rows without dropping doses or CrCl cutoffs", () => {
    const html = [
      "<table><thead><tr><th>CrCl (mL/min)</th><th>Adult Dose</th><th>Interval</th></tr></thead>" +
        "<tbody><tr><td>&gt; 30</td><td>500 mg</td><td>Every 12 hours</td></tr>" +
        "<tr><td>10 - 30</td><td>250 mg</td><td>Every 12 hours</td></tr>" +
        "<tr><td>&lt; 10</td><td>250 mg</td><td>Every 24 hours</td></tr></tbody></table>",
    ];

    const text = extractHtmlTableToClinicalText(html, 4000);
    expect(text).toContain("CrCl (mL/min) | Adult Dose | Interval");
    expect(text).toContain("> 30 | 500 mg | Every 12 hours");
    expect(text).toContain("10 - 30 | 250 mg | Every 12 hours");
    expect(text).toContain("< 10 | 250 mg | Every 24 hours");
  });

  it("rejects OTC multi-ingredient Cold & Flu caplet labels for single-ingredient Triprolidine", () => {
    const triprolidineOtcCombo = makeBaseOpenFdaLabel({
      productType: "HUMAN OTC DRUG",
      brandNames: ["Day & Night Severe Cold & Flu"],
      genericNames: [
        "ACETAMINOPHEN, DEXTROMETHORPHAN HYDROBROMIDE, PHENYLEPHRINE HYDROCHLORIDE, TRIPROLIDINE HYDROCHLORIDE",
      ],
      substanceNames: [
        "ACETAMINOPHEN",
        "DEXTROMETHORPHAN HYDROBROMIDE",
        "PHENYLEPHRINE HYDROCHLORIDE",
        "TRIPROLIDINE HYDROCHLORIDE",
      ],
      dosageAndAdministration:
        "Adults and children 12 years and over: take 2 caplets every 4 hours. Do not exceed 8 caplets in 24 hours for Night Severe Cold & Flu or 12 caplets in 24 hours for Day Cold & Flu.",
    });

    const check = isUsableSingleIngredientDosingLabel(
      triprolidineOtcCombo,
      true,
      "Triprolidine",
    );
    expect(check.usable).toBe(false);
    expect(check.reason).toBe("multi_ingredient_otc_combination");
  });

  it("accepts clean single-ingredient Rx labels", () => {
    const clean = makeBaseOpenFdaLabel({
      genericNames: ["AMOXICILLIN"],
      substanceNames: ["AMOXICILLIN"],
      dosageAndAdministration:
        "Adults: 500 mg every 8 hours or 875 mg every 12 hours. Severe renal impairment (GFR 10 to 30 mL/min): 500 mg or 250 mg every 12 hours.",
    });

    const check = isUsableSingleIngredientDosingLabel(clean, true, "Amoxicillin");
    expect(check.usable).toBe(true);
    expect(check.reason).toBeNull();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/lib/services/dosing-grounding.test.ts`
Expected: FAIL with module not found `@/lib/services/dosing-grounding`.

- [ ] **Step 3: Implement table parser + OTC combo guard in `src/lib/services/dosing-grounding.ts` and wire `dosage_and_administration_table` in `src/lib/services/drug-lazy-cache.ts`**

Create `src/lib/services/dosing-grounding.ts` (Part 1 — Part 2 added in Task 3):

```ts
import { normalizeWhitespace } from "@/lib/drugs/normalize";
import type { OpenFdaLabelData } from "@/lib/services/drug-lazy-cache";

const OTC_COMBO_TEXT_PATTERN =
  /\b(?:night\s+severe\s+cold|day\s+cold\s*&?\s*flu|cold\s*&?\s*flu|multi[-\s]?symptom|sinus\s*&?\s*allergy\s+caplets?|do\s+not\s+take\s+more\s+than\s+\d+\s+(?:caplets?|liquicaps?|gelcaps?)\s+in\s+24\s+hours\s+for\s+(?:day|night))\b/i;

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#8805;|&ge;/gi, ">=")
    .replace(/&#8804;|&le;/gi, "<=")
    .replace(/&#8211;|&ndash;/gi, "-")
    .replace(/&#8212;|&mdash;/gi, "-");
}

export function extractHtmlTableToClinicalText(
  htmlTables: string[] | undefined,
  maxChars = 4000,
): string {
  if (!Array.isArray(htmlTables) || htmlTables.length === 0) return "";

  const lines: string[] = [];
  for (const rawTable of htmlTables) {
    if (typeof rawTable !== "string" || !rawTable.trim()) continue;
    const rowMatches = rawTable.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi) ?? [];
    for (const rowHtml of rowMatches) {
      const cellMatches = rowHtml.match(/<(?:th|td)\b[^>]*>[\s\S]*?<\/(?:th|td)>/gi) ?? [];
      const cells = cellMatches
        .map((cell) =>
          normalizeWhitespace(
            decodeHtmlEntities(cell.replace(/<[^>]+>/g, " ")),
          ),
        )
        .filter((cell) => cell.length > 0);
      if (cells.length > 0) {
        lines.push(cells.join(" | "));
      }
    }
  }

  const joined = lines.join("\n").trim();
  if (!joined) return "";
  return joined.length <= maxChars ? joined : `${joined.slice(0, maxChars - 3).trim()}...`;
}

export function isUsableSingleIngredientDosingLabel(
  label: OpenFdaLabelData,
  isSingleIngredientQuery: boolean,
  targetDrugName?: string,
): { usable: boolean; reason: string | null } {
  if (!isSingleIngredientQuery) {
    return { usable: true, reason: null };
  }

  const isOtc = (label.productType ?? "").toUpperCase().includes("OTC");
  if (label.substanceNames.length > 1) {
    return {
      usable: false,
      reason: isOtc ? "multi_ingredient_otc_combination" : "multi_ingredient_label",
    };
  }

  const hasMultiGeneric = label.genericNames.some((g) => /\band\b|\/|\+|;|,/i.test(g));
  if (hasMultiGeneric) {
    return {
      usable: false,
      reason: isOtc ? "multi_ingredient_otc_combination" : "multi_ingredient_label",
    };
  }

  const combinedDosage = `${label.brandNames.join(" ")} ${label.dosageAndAdministration}`;
  if (OTC_COMBO_TEXT_PATTERN.test(combinedDosage)) {
    return { usable: false, reason: "multi_ingredient_otc_combination" };
  }

  // If OTC caplet/tablet unit-only dosing lacks mg/mcg/mL concentration for the single ingredient
  if (
    isOtc &&
    /\b\d+\s+(?:caplets?|liquicaps?|gelcaps?)\b/i.test(label.dosageAndAdministration) &&
    !/\b\d+(?:\.\d+)?\s*(?:mg|mcg|g|mL|IU)\b/i.test(label.dosageAndAdministration)
  ) {
    return { usable: false, reason: "otc_unit_only_without_strength" };
  }

  void targetDrugName;
  return { usable: true, reason: null };
}

export function buildDailyMedSectionUrl(
  setId: string | null,
  fallbackUrl: string,
): string {
  if (setId && setId.trim()) {
    return `https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=${encodeURIComponent(setId.trim())}`;
  }
  return fallbackUrl;
}
```

In `src/lib/services/drug-lazy-cache.ts`:
- Add `dosageAndAdministrationTable?: string;` and `geriatricUse?: string;` to `OpenFdaLabelData` (lines 178–202).
- Add `dosage_and_administration_table?: string[];` and `geriatric_use?: string[];` to `RawOpenFdaResult` (lines 1730–1742).
- In `mapRawOpenFdaLabel` (lines 1766–1777):
  - Raise `dosageAndAdministration: joinOpenFdaField(raw.dosage_and_administration, 9000)` (up from `4000`).
  - Populate `dosageAndAdministrationTable: extractHtmlTableToClinicalText(raw.dosage_and_administration_table, 4000)`.
  - Populate `geriatricUse: joinOpenFdaField(raw.geriatric_use, 1500)`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run src/lib/services/dosing-grounding.test.ts src/lib/services/drug-lazy-cache.test.ts`
Expected: PASS (all tests in both suites pass).

- [ ] **Step 5: Commit**

```bash
git add src/lib/services/dosing-grounding.ts src/lib/services/dosing-grounding.test.ts src/lib/services/drug-lazy-cache.ts
git commit -m "feat(drugs): parse openFDA dosage tables and reject OTC combination leaks"
```

---

### Task 3: Multi-Pass Dosing Grounding (Pass 0 Curated Local → Pass 1 openFDA → Pass 2A `drugs.com/dosage/` → Pass 2B UK/EMA SmPC)

**Files:**
- Modify: `src/lib/services/dosing-grounding.ts`
- Modify: `src/lib/services/dosing-grounding.test.ts`

**Interfaces:**
- Consumes: `RegisteredEvidenceSource`, `DosingSourceTier`, `DosingCompleteness`, `StructuredDosingProfile`, `DosingRegimenEntry` from `src/lib/clinical/monograph-dosing.ts`; `resolveTavilyApiKey` from `src/lib/services/interaction-lazy-cache.ts` (or `process.env.TAVILY_API_KEY`).
- Produces in `src/lib/services/dosing-grounding.ts`:
  - `isSpecificDrugsComDosageUrl(url: string, drugNames: string[]): boolean`
  - `isSpecificSmpcUrl(url: string, drugNames: string[]): boolean`
  - `extractTargetedDosageChunks(rawText: string, maxChars?: number): string`
  - `loadCuratedLocalDosing(supabaseAdmin, params): Promise<CuratedLocalDosingResult | null>`
  - `fetchTavilyDrugsComDosage(drugNames: string[], routeGroup?: RouteGroup, deps?): Promise<ExternalDosingEvidence | null>`
  - `fetchTavilySmpcDosage(drugNames: string[], routeGroup?: RouteGroup, deps?): Promise<ExternalDosingEvidence | null>`
  - `resolveMultiPassDosingEvidence(input, deps): Promise<MultiPassDosingResolution>`

- [ ] **Step 1: Append failing tests to `src/lib/services/dosing-grounding.test.ts`**

Add tests covering:
1. `isSpecificDrugsComDosageUrl` accepts `https://www.drugs.com/dosage/triprolidine.html` and `https://www.drugs.com/pro/amoxicillin.html`, rejects `https://www.drugs.com/international/triprolidine.html`, `https://www.drugs.com/mtm/triprolidine.html`, and unrelated drugs (`https://www.drugs.com/dosage/ibuprofen.html` when querying `triprolidine`).
2. `isSpecificSmpcUrl` accepts `https://www.medicines.org.uk/emc/product/1234/smpc` (when title/content matches `Domperidone`), `https://www.ema.europa.eu/en/documents/product-information/x-epar-product-information_en.pdf`, and rejects unrelated domains.
3. `extractTargetedDosageChunks` prioritizes *Usual Adult Dose*, *Usual Pediatric Dose*, *Renal Dose Adjustments*, *Liver Dose Adjustments*, *4.2 Posology* so Max Dose and CrCl cutoffs are kept even inside 30,000-char pages.
4. `resolveMultiPassDosingEvidence`:
   - Pass 0 hit returns `sourceTier: "curated_local"`, `completeness: "complete"`, and calls neither Pass 2A nor Pass 2B.
   - Pass 1 rejected OTC combo triggers Pass 2A (`drugs.com/dosage/`), sets `rejectedOpenFdaCombo: true`, and returns `sourceTier: "drugs_com"`.
   - Pass 1 missing + Pass 2A empty triggers Pass 2B (UK/EMA SmPC) and returns `sourceTier: "smpc_uk_ema"`.
   - Short Tavily snippet without `raw_content` marks `completeness: "partial"`.
   - Missing `TAVILY_API_KEY` or HTTP 429 degrades gracefully without throwing.

```ts
// Append to src/lib/services/dosing-grounding.test.ts
import {
  extractTargetedDosageChunks,
  isSpecificDrugsComDosageUrl,
  isSpecificSmpcUrl,
  resolveMultiPassDosingEvidence,
} from "@/lib/services/dosing-grounding";

describe("URL gates, targeted chunk extraction, and 4-pass orchestration", () => {
  it("accepts only drug-matched drugs.com /dosage/ or /pro/ URLs and rejects /international/ and /mtm/", () => {
    expect(
      isSpecificDrugsComDosageUrl(
        "https://www.drugs.com/dosage/triprolidine.html",
        ["Triprolidine"],
      ),
    ).toBe(true);
    expect(
      isSpecificDrugsComDosageUrl(
        "https://www.drugs.com/pro/triprolidine.html",
        ["Triprolidine"],
      ),
    ).toBe(true);
    expect(
      isSpecificDrugsComDosageUrl(
        "https://www.drugs.com/international/triprolidine.html",
        ["Triprolidine"],
      ),
    ).toBe(false);
    expect(
      isSpecificDrugsComDosageUrl(
        "https://www.drugs.com/mtm/triprolidine.html",
        ["Triprolidine"],
      ),
    ).toBe(false);
    expect(
      isSpecificDrugsComDosageUrl(
        "https://www.drugs.com/dosage/ibuprofen.html",
        ["Triprolidine"],
      ),
    ).toBe(false);
  });

  it("accepts specific SmPC URLs from medicines.org.uk, ema.europa.eu, and products.mhra.gov.uk", () => {
    expect(
      isSpecificSmpcUrl(
        "https://www.medicines.org.uk/emc/product/5432/smpc",
        ["Domperidone"],
        "Domperidone 10 mg Tablets - Summary of Product Characteristics (SmPC)",
      ),
    ).toBe(true);
    expect(
      isSpecificSmpcUrl(
        "https://pionas.pom.go.id/monografi/domperidon",
        ["Domperidone"],
        "Domperidon",
      ),
    ).toBe(false);
  });

  it("extracts Usual Adult, Pediatric, Renal, and Max Dose sections ahead of boilerplate", () => {
    const filler = "Navigation menu privacy policy cookie banner ".repeat(300);
    const body = `${filler}\n## Usual Adult Dose for Allergic Rhinitis\n2.5 mg orally every 4 to 6 hours. Maximum dose: 10 mg/day.\n## Usual Pediatric Dose for Allergic Rhinitis\n6 to 11 years: 1.25 mg every 4 to 6 hours.\n## Renal Dose Adjustments\nData not available.\n`;
    const extracted = extractTargetedDosageChunks(body, 1200);
    expect(extracted).toContain("2.5 mg orally every 4 to 6 hours");
    expect(extracted).toContain("Maximum dose: 10 mg/day");
    expect(extracted).toContain("1.25 mg every 4 to 6 hours");
  });

  it("falls back from rejected openFDA OTC combo to Pass 2A drugs.com/dosage/ and then Pass 2B SmPC", async () => {
    const rejectedCombo = makeBaseOpenFdaLabel({
      productType: "HUMAN OTC DRUG",
      substanceNames: ["ACETAMINOPHEN", "TRIPROLIDINE HYDROCHLORIDE"],
      dosageAndAdministration: "Take 2 caplets every 4 hours for Day Cold & Flu.",
    });

    const res2A = await resolveMultiPassDosingEvidence(
      {
        ingredientId: "ing-trip",
        innName: "Triprolidine",
        usanName: "Triprolidine",
        routeGroup: "oral",
        isSingleIngredientQuery: true,
        openFda: rejectedCombo,
      },
      {
        loadCurated: async () => null,
        fetchDrugsComDosage: async () => ({
          tier: "drugs_com",
          source: "Drugs.com Dosage",
          sectionLabel: "Usual Adult & Pediatric Dose",
          url: "https://www.drugs.com/dosage/triprolidine.html",
          text: "Usual Adult Dose: 2.5 mg orally every 4 to 6 hours; max 10 mg/day.",
          completeness: "complete",
          quoteSnippet: "Usual Adult Dose: 2.5 mg orally every 4 to 6 hours; max 10 mg/day.",
        }),
        fetchSmpcDosage: async () => null,
      },
    );

    expect(res2A.sourceTier).toBe("drugs_com");
    expect(res2A.rejectedOpenFdaCombo).toBe(true);
    expect(res2A.dosingEvidence?.url).toBe(
      "https://www.drugs.com/dosage/triprolidine.html",
    );

    const res2B = await resolveMultiPassDosingEvidence(
      {
        ingredientId: "ing-domp",
        innName: "Domperidone",
        usanName: null,
        routeGroup: "oral",
        isSingleIngredientQuery: true,
        openFda: null,
      },
      {
        loadCurated: async () => null,
        fetchDrugsComDosage: async () => null,
        fetchSmpcDosage: async () => ({
          tier: "smpc_uk_ema",
          source: "SmPC UK/EMA",
          sectionLabel: "Section 4.2 Posology",
          url: "https://www.medicines.org.uk/emc/product/5432/smpc",
          text: "4.2 Posology: Adults and adolescents (>=12 years and >=35 kg): 10 mg up to three times daily with a maximum dose of 30 mg per day.",
          completeness: "complete",
          quoteSnippet: "Adults and adolescents: 10 mg up to three times daily; max 30 mg/day.",
        }),
      },
    );

    expect(res2B.sourceTier).toBe("smpc_uk_ema");
    expect(res2B.dosingEvidence?.url).toBe(
      "https://www.medicines.org.uk/emc/product/5432/smpc",
    );
  });
});
```

- [ ] **Step 2: Run test to verify new tests fail**

Run: `npx vitest run src/lib/services/dosing-grounding.test.ts`
Expected: FAIL because `isSpecificDrugsComDosageUrl`, `isSpecificSmpcUrl`, `extractTargetedDosageChunks`, and `resolveMultiPassDosingEvidence` are not yet exported.

- [ ] **Step 3: Implement Pass 0, Pass 2A, Pass 2B, and `resolveMultiPassDosingEvidence` in `src/lib/services/dosing-grounding.ts`**

Add to `src/lib/services/dosing-grounding.ts`:
- `TAVILY_SEARCH_ENDPOINT = "https://api.tavily.com/search"`, `TAVILY_TIMEOUT_MS = 8_000`, `TAVILY_QUOTA_STATUSES = new Set([401, 402, 429, 432])`.
- `isSpecificDrugsComDosageUrl(url, drugNames)`: validates host ends with `drugs.com`, pathname matches `/^\/(?:dosage|pro)\/[a-z0-9-]+\.html$/i`, rejects `/international/`, `/mtm/`, `/cdi/`, `/sfx/`, `/answers/`, `/news/`, and verifies normalized drug token appears in slug.
- `isSpecificSmpcUrl(url, drugNames, titleOrContent?)`: validates host is `medicines.org.uk` (requiring `/smpc` in path), `ema.europa.eu`, or `products.mhra.gov.uk`, and checks normalized drug name matches URL/title/content.
- `extractTargetedDosageChunks(rawText, maxChars = 6500)`: locates headings/markers for `Usual Adult Dose`, `Usual Pediatric Dose`, `Renal Dose Adjustments`, `Liver Dose Adjustments`, `Dose Adjustments`, `Maximum`, `4.2 Posology`, `Posology and method of administration`, `4.1 Therapeutic indications`, `4.8 Undesirable effects`; slices clean windows around those headings up to `maxChars` so dosing limits and CrCl tables are never crowded out by nav boilerplate.
- `loadCuratedLocalDosing(supabaseAdmin, params)`: queries `essential_dosing_rules` matching `ingredient_id` (and `route_group` when specific) where `verified_at IS NOT NULL`, parses `regimens`, builds `StructuredDosingProfile` (`sourceTier: "curated_local"`, `isCuratedVerified: true`, `completeness: "complete"`) and verified `SectionCitation` entries.
- `fetchTavilyDrugsComDosage(drugNames, routeGroup, options)` & `fetchTavilySmpcDosage(drugNames, routeGroup, options)`: calls Tavily with `search_depth: "advanced"`, `include_raw_content: "markdown"`, `max_results: 4`, runs URL gate, uses `extractTargetedDosageChunks(item.raw_content)` when available (`completeness: "complete"` if adult/max dose markers present, else `"partial"`), and returns `null` silently on missing key or quota/timeout errors (never throws).
- `resolveMultiPassDosingEvidence(input, deps)`: executes **Pass 0 (Curated) → Pass 1 (openFDA + purity guard + tables) → Pass 2A (`drugs.com/dosage/`) → Pass 2B (UK/EMA SmPC)**. Also triggers Pass 2A enrichment when Pass 1 openFDA lacks pediatric/renal detail or was rejected as OTC combo.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run src/lib/services/dosing-grounding.test.ts`
Expected: PASS (all dosing-grounding tests pass).

- [ ] **Step 5: Commit**

```bash
git add src/lib/services/dosing-grounding.ts src/lib/services/dosing-grounding.test.ts
git commit -m "feat(drugs): implement 4-pass dosing grounding (curated, openFDA, drugs.com, SmPC)"
```

---

### Task 4: Wire Multi-Pass Dosing, Evidence Registry Citations, & Schema v2 Auto Lazy Re-Sync into `drug-lazy-cache.ts`, `drug-detail.ts`, & `/api/drugs/discover`

**Files:**
- Modify: `src/lib/services/drug-lazy-cache.ts`
- Modify: `src/app/api/drugs/discover/route.ts`
- Modify: `src/lib/services/drug-detail.ts`
- Test: `src/lib/services/drug-lazy-cache.test.ts`
- Test: `src/lib/services/drug-detail.test.ts`

**Interfaces:**
- `ActiveIngredientRecord` gains optional fields:
  - `dosing_profile?: StructuredDosingProfile | null;`
  - `section_citations?: SectionCitationsMap;`
  - `monograph_schema_version?: number;`
- `drugDiscoverInputSchema` gains:
  - `upgradeIfOutdated: z.boolean().optional().default(false)`
  - `forceRefresh: z.boolean().optional().default(false)`
- `GenericDiscoveryResult` adds `"upgraded"` to `source` union and optional `upgradeSkippedReason?: "byok_required" | "quota_exceeded"`.

- [ ] **Step 1: Write failing tests in `src/lib/services/drug-lazy-cache.test.ts` and `src/lib/services/drug-detail.test.ts`**

Add tests asserting:
1. `discoverGenericDrug` persists `monograph_schema_version: 2`, `dosing_profile`, and `section_citations` resolved strictly from backend Evidence Registry IDs (never raw LLM URLs).
2. When an existing cached ingredient has `monograph_schema_version: 1` and `upgradeIfOutdated: true` is passed, `discoverGenericDrug` acquires lock, upgrades the record to v2, and returns `source: "upgraded"`.
3. When `upgradeIfOutdated: true` hits `AiAccessDeniedError` (missing BYOK or quota exceeded), `/api/drugs/discover` gracefully returns `status: 200`, `source: "cache"`, `upgradeSkippedReason: "byok_required" | "quota_exceeded"`, preserving existing cached data.
4. `drug-detail.ts` selects and normalizes `dosing_profile`, `section_citations`, and `monograph_schema_version`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run src/lib/services/drug-lazy-cache.test.ts src/lib/services/drug-detail.test.ts`
Expected: FAIL on newly added assertions.

- [ ] **Step 3: Implement wiring across `drug-lazy-cache.ts`, `drug-detail.ts`, and `/api/drugs/discover/route.ts`**

1. In `src/lib/services/drug-lazy-cache.ts`:
   - Add `dosing_profile`, `section_citations`, `monograph_schema_version` to `ActiveIngredientRecord`, `UpsertIngredientPayload`, and `INGREDIENT_SELECT_COLUMNS`.
   - Add optional `resolveMultiPassDosing` dependency to `DrugLazyCacheDeps` (wired by default in `createDefaultDrugLazyCacheDeps` to `resolveMultiPassDosingEvidence` using `loadCuratedLocalDosing`, `fetchTavilyDrugsComDosage`, `fetchTavilySmpcDosage`).
   - In `fetchAndPersistClinicalProfile`:
     - Run `resolveMultiPassDosing` after fetching `openFda` and `lactMed`.
     - Build deterministic `evidenceRegistry: Record<string, RegisteredEvidenceSource>` (`E0` Curated Local, `E1_IND`/`E1_DOS`/`E1_AE`/`E1_PREG`/`E1_LACT` DailyMed US FDA, `E2` Drugs.com Dosage, `E3` SmPC UK/EMA, `E4` NCBI LactMed, `E5` TGA Australia).
     - Include `[EVIDENCE ID: E...]` markers in `combinedSourceText` and instruct Gemini in `buildClinicalMonographPrompts` to populate `section_evidence_ids` ONLY using provided IDs (and structured `adult_regimens` / `pediatric_regimens` preserving all numbers verbatim).
     - If Pass 0 (`curated_local`) is present, overwrite dosing fields & `dosing_profile` deterministically from curated rules (bypassing LLM for dosing numbers!).
     - Run `validateClinicalNumbers(combinedSourceText, summary)` AND verify structured dosing numbers against `dosingSourceText`.
     - Build `section_citations` via `verifySectionCitations(summary.section_evidence_ids, evidenceRegistry)` + deterministic fallback assignment per non-empty section (so every populated card always has at least 1 clickable verified citation from its real source!).
     - Merge new `source_citations` (including Drugs.com Dosage / SmPC UK/EMA / Kurasi Apoteker) and persist `monograph_schema_version: CURRENT_MONOGRAPH_SCHEMA_VERSION`.
   - In `discoverGenericDrug`:
     - Accept `upgradeIfOutdated?: boolean` and `forceRefresh?: boolean` in `DiscoveryOptions`.
     - When `existing && existing.clinical_synced_at`: if `options.forceRefresh` or (`options.upgradeIfOutdated && needsMonographSchemaUpgrade(existing)`), run lock-protected upgrade returning `source: "upgraded"`.
2. In `src/app/api/drugs/discover/route.ts`:
   - Accept `upgradeIfOutdated` & `forceRefresh` in POST body / GET query.
   - If `parsed.data.upgradeIfOutdated` is true and `AiAccessDeniedError` occurs after finding an existing cached v1 row, return HTTP `200` with the cached v1 row and `upgradeSkippedReason`.
3. In `src/lib/services/drug-detail.ts`:
   - Add `dosing_profile, section_citations, monograph_schema_version` to `INGREDIENT_DETAIL_COLUMNS` and normalize them in `normalizeIngredientRow` using `parseStructuredDosingProfile` and `normalizeSectionCitationsMap`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run src/lib/services/drug-lazy-cache.test.ts src/lib/services/drug-detail.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/services/drug-lazy-cache.ts src/lib/services/drug-lazy-cache.test.ts src/lib/services/drug-detail.ts src/lib/services/drug-detail.test.ts src/app/api/drugs/discover/route.ts
git commit -m "feat(drugs): integrate multi-pass dosing, evidence-ID citations, and schema v2 lazy upgrade"
```

---

### Task 5: Curated Local Dosing Starter Dataset & Idempotent Seeder (Lapis 0)

**Files:**
- Create: `scripts/lib/dosing-parser.ts`
- Create: `data_master/essential_dosing.csv`
- Create: `scripts/seed-dosing.ts`
- Test: `scripts/lib/dosing-parser.test.ts`

**Interfaces:**
- Produces in `scripts/lib/dosing-parser.ts`:
  - `parseEssentialDosingCsv(csvText: string): ParsedEssentialDosingRow[]` (strict Zod validation on numeric bounds, URL safety, and JSON regimens)

- [ ] **Step 1: Write the failing test**

Create `scripts/lib/dosing-parser.test.ts` verifying:
- Valid CSV rows parse into typed `ParsedEssentialDosingRow` with `regimens`, `max_daily_dose_mg`, `reference_source`, and verified `reference_url`.
- Rows with invalid URLs (`javascript:...`) or negative/inverted bounds (`min_mg_per_kg_day > max_mg_per_kg_day`) throw explicit validation errors.
- Parsing the real `data_master/essential_dosing.csv` succeeds with zero silent skips and unique `(inn_name, route_group, population)` keys.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run scripts/lib/dosing-parser.test.ts`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `scripts/lib/dosing-parser.ts`, starter `data_master/essential_dosing.csv`, and `scripts/seed-dosing.ts`**

- `scripts/lib/dosing-parser.ts`: RFC-4180 CSV parser + Zod validation (`min <= max`, valid `https://` `reference_url`, structured `regimens`).
- `data_master/essential_dosing.csv`: Curated verified starter rows for high-frequency Indonesian & non-FDA drugs (*Paracetamol*, *Amoxicillin*, *Ambroxol*, *Domperidone*, *Betahistine*, *Cinnarizine*, *Triprolidine*, *Pseudoephedrine*, *Cetirizine*, *Omeprazole*, *Metformin*, *Amlodipine*) with official WHO / DailyMed / EMA-MHRA SmPC reference URLs.
- `scripts/seed-dosing.ts`: Reads `path.join(process.cwd(), "data_master", "essential_dosing.csv")` (throws explicit path error if missing per `AGENTS.md §7.1`), matches `active_ingredients` by `(base_name_norm, route_group)`, upserts idempotently into `essential_dosing_rules` on `(ingredient_id, population)`, supports `--dry-run`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run scripts/lib/dosing-parser.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add scripts/lib/dosing-parser.ts scripts/lib/dosing-parser.test.ts scripts/seed-dosing.ts data_master/essential_dosing.csv
git commit -m "feat(drugs): add curated essential_dosing.csv starter dataset and idempotent seeder"
```

---

### Task 6: Full-Width `AppShell` & Full-Width `DrugCombinationTabs`

**Files:**
- Modify: `src/components/layout/AppShell.tsx:55-73`
- Modify: `src/components/clinical/DrugCombinationTabs.tsx:54-89`
- Test: `src/components/clinical/IngredientMonographView.test.tsx` (initial suite for layout & tabs)

**Interfaces:**
- Preserves existing `AppShellProps` and `DrugCombinationTabsProps` signatures 100%.

- [ ] **Step 1: Write the failing test**

Create `src/components/clinical/IngredientMonographView.test.tsx` (Part 1):

```tsx
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DrugCombinationTabs } from "@/components/clinical/DrugCombinationTabs";
import { AppShell } from "@/components/layout/AppShell";

// (Mock next/navigation & account-provider at top of test file)

describe("Full-width AppShell & DrugCombinationTabs layout", () => {
  it("renders AppShell desktop header and main at full width without max-w-[1440px] cap", () => {
    const html = renderToStaticMarkup(
      <AppShell>
        <div>Workspace Content</div>
      </AppShell>,
    );
    expect(html).not.toContain("max-w-[1440px]");
    expect(html).toContain("w-full");
  });

  it("distributes 2-4 DrugCombinationTabs evenly across full width without side gaps", () => {
    const html = renderToStaticMarkup(
      <DrugCombinationTabs
        ingredients={[
          { id: "1", slug: "pseudoephedrine-oral", innName: "Pseudoephedrine", strengthLabel: "30 mg" },
          { id: "2", slug: "triprolidine-oral", innName: "Triprolidine", strengthLabel: "1.25 mg" },
        ]}
      />,
    );
    expect(html).toContain("grid-cols-2");
    expect(html).not.toContain("w-max");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/components/clinical/IngredientMonographView.test.tsx`
Expected: FAIL (`max-w-[1440px]` still present in `AppShell`, `w-max` still present in `DrugCombinationTabs`).

- [ ] **Step 3: Implement full-width updates in `AppShell.tsx` and `DrugCombinationTabs.tsx`**

In `src/components/layout/AppShell.tsx`:
```tsx
        {/* Quiet full-width desktop context bar aligned to sidebar header h-14 */}
        <header className="sticky top-0 z-20 hidden h-14 w-full shrink-0 items-center border-b border-border bg-background md:flex">
          <div className="flex w-full items-center px-4 sm:px-6 md:px-8">
            {topBarContent ?? <DesktopContextBar />}
          </div>
        </header>

        {/* Full-width clinical workspace */}
        <main
          id="main-content"
          tabIndex={-1}
          className={cn(
            "flex w-full flex-1 flex-col px-4 pt-6 pb-24 outline-none sm:px-6 md:px-8 md:py-8",
            mainClassName,
          )}
        >
          {children}
        </main>
```

In `src/components/clinical/DrugCombinationTabs.tsx`:
```tsx
  const isEvenFullWidth = ingredients.length <= 4;
  const evenColsClass =
    ingredients.length === 2
      ? "grid-cols-2"
      : ingredients.length === 3
        ? "grid-cols-3"
        : ingredients.length === 4
          ? "grid-cols-2 sm:grid-cols-4"
          : "grid-cols-1";

  // Inside Tabs:
      <div className="w-full overflow-x-auto border-b border-border no-scrollbar">
        <TabsList
          variant="line"
          aria-label="Daftar zat aktif penyusun obat kombinasi"
          className={cn(
            "h-auto rounded-none bg-transparent p-0",
            isEvenFullWidth
              ? `grid w-full ${evenColsClass}`
              : "flex w-max min-w-full justify-start gap-2",
          )}
        >
          {ingredients.map((item) => {
            const strength =
              item.strengthLabel?.trim() ||
              formatStrength(item.strengthValue, item.strengthUnit);

            return (
              <TabsTrigger
                key={item.id}
                value={item.id}
                className={cn(
                  "min-h-11 gap-2 rounded-none px-4 py-2 text-sm font-medium text-text-secondary after:bottom-0 after:h-0.5 data-active:text-foreground",
                  isEvenFullWidth ? "w-full justify-center" : "flex-none",
                )}
              >
                <span className="truncate">{item.innName}</span>
                {strength ? (
                  <span className="shrink-0 font-mono text-xs font-normal tabular-nums text-muted-foreground">
                    {strength}
                  </span>
                ) : null}
              </TabsTrigger>
            );
          })}
        </TabsList>
      </div>
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run src/components/clinical/IngredientMonographView.test.tsx src/components/layout/navigation.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/components/layout/AppShell.tsx src/components/clinical/DrugCombinationTabs.tsx src/components/clinical/IngredientMonographView.test.tsx
git commit -m "feat(ui): make AppShell workspace and DrugCombinationTabs full-width"
```

---

### Task 7: `MonographAccordionCard`, Per-Card Clickable Citations, Equal 50/50 Grid, & Auto Lazy Upgrade UX

**Files:**
- Modify: `src/components/clinical/SourceCitationBadge.tsx`
- Create: `src/components/clinical/MonographAccordionCard.tsx`
- Modify: `src/components/clinical/IngredientMonographView.tsx`
- Modify: `src/components/clinical/GenericDetailView.tsx`
- Modify: `src/components/clinical/index.ts`
- Test: `src/components/clinical/IngredientMonographView.test.tsx`
- Test: `src/components/clinical/DrugSearchWorkspace.test.tsx`

**Interfaces:**
- Produces in `src/components/clinical/SourceCitationBadge.tsx`:
  - `SectionCitationFooter({ citations, emptyFallbackLabel, className })` rendering clickable verified `<a href={c.url} target="_blank" rel="noopener noreferrer">` chips (`source · sectionLabel ↗`) + optional verbatim `quoteSnippet`.
- Produces in `src/components/clinical/MonographAccordionCard.tsx`:
  - `MonographAccordionCard({ id, title, isOpen, onToggle, statusLabel, statusTone, accentTone, citations, children, className })`
  - Accessible `<button aria-expanded={isOpen} aria-controls={panelId}>` header + `<div id={panelId} role="region" aria-labelledby={headingId} hidden={!isOpen}>` body + `SectionCitationFooter`.

- [ ] **Step 1: Add failing tests to `src/components/clinical/IngredientMonographView.test.tsx`**

Test assertions:
1. All monograph section cards (`Indikasi klinis`, `Dosis dewasa`, `Dosis anak (pediatrik)`, `Penyesuaian ginjal & hati`, `Efek samping umum & serius`, `Keamanan kehamilan`, `Keamanan Menyusui`, `Referensi & sitasi klinis`) default to collapsed (`aria-expanded="false"`, panel has `hidden` attribute).
2. Each card header renders a concise 1-line status pill (e.g., `1 indikasi · Drugs.com Dosage`, `Tidak tersedia`, `2 umum · 1 serius`, `TGA: A · FDA: PLLR`, `Menyusui: Waspada`).
3. Top control bar includes `"Buka semua"` button and `"Perbarui referensi"` button.
4. `ClinicalSafetyStrip` and `needs_review` alert banner remain permanently visible (outside any `hidden` panel).
5. Paired cards use equal-width `lg:grid-cols-2` with `items-start` (no `lg:col-span-5` / `lg:col-span-7` zig-zag).
6. Each card renders its own specific clickable citation link (`href`, `target="_blank"`, `rel="noopener noreferrer"`, displaying `source` and `sectionLabel`) and blocks unsafe URLs.
7. Structured per-indication dosing regimens render with `font-mono tabular-nums` dosage & max-dose values inside `Dosis dewasa` / `Dosis anak (pediatrik)`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/components/clinical/IngredientMonographView.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement `SectionCitationFooter`, `MonographAccordionCard`, and refactor `IngredientMonographView.tsx` + `GenericDetailView.tsx`**

1. In `src/components/clinical/SourceCitationBadge.tsx`:
   - Add optional `sectionLabel?: string | null` prop to `SourceCitationBadge` (displays `source · sectionLabel` when present).
   - Export `SectionCitationFooter` rendering a quiet hairline footer (`border-t border-border bg-muted/25 px-5 py-3 md:px-6`) with `"Sumber terverifikasi:"` label + clickable `SourceCitationBadge` items filtered strictly through `isSafeHttpUrl`, plus optional short verified quote snippet tooltip/caption.
2. Create `src/components/clinical/MonographAccordionCard.tsx`:
   - Controlled `isOpen` + `onToggle`, button header (`px-5 py-4 md:px-6`), status pill on right, `ChevronDown` rotating 180° via `transition-transform duration-150 ease-unslop`, semantic `<div id={panelId} role="region" aria-labelledby={headingId} hidden={!isOpen}>` body, and `SectionCitationFooter` at bottom of the revealed body when `citations.length > 0`.
3. In `src/components/clinical/IngredientMonographView.tsx`:
   - Add `openSections: Record<string, boolean>` state defaulting to `{}` (all closed), `allSectionKeys`, `areAllOpen`, `handleToggleSection(key)`, and `handleToggleAll()` (`Buka semua` / `Tutup semua`).
   - Add `needsSchemaUpgrade = hasSyncedProfile && needsMonographSchemaUpgrade(current)` effect triggering non-blocking `POST /api/drugs/discover` with `upgradeIfOutdated: true` (deduped via `upgradedAttemptRef` per ingredient ID so it fires at most once) and manual `handleManualRefresh()` sending `forceRefresh: true`.
   - Render top control bar above cards: subtle section counter + upgrading indicator (when upgrading v1 → v2) + `Perbarui referensi` button + `Buka semua` / `Tutup semua` toggle button.
   - Replace `lg:grid-cols-12` (`col-span-5` / `col-span-7`) with **`grid-cols-1 gap-4 lg:grid-cols-2 items-start`** for both the top 4 cards (2 rows × 2 equal 50% cards) and bottom row (`Keamanan Menyusui` 50% | `Referensi & sitasi klinis` 50%).
   - Wrap `Indikasi klinis`, `Dosis dewasa`, `Dosis anak (pediatrik)`, `Penyesuaian ginjal & hati`, `Efek samping umum & serius` (full-width), `Keamanan kehamilan (TGA Australia & US FDA)` (full-width), `Keamanan Menyusui`, and `Referensi & sitasi klinis` in `MonographAccordionCard` with per-section citations resolved from `current.section_citations` (with deterministic fallback from `current.source_citations` for v1 cached rows before upgrade finishes!).
   - Inside `Dosis dewasa` & `Dosis anak (pediatrik)`, render structured per-indication regimens when `dosingProfile` has entries (showing source badge, `completeness === "partial"` notice if partial, indication title, mono dose + interval, max dose), falling back cleanly to `<ClinicalNumericText />`.
4. In `src/components/clinical/GenericDetailView.tsx`:
   - Make `DosagePresentationsCard` use `MonographAccordionCard` (default collapsed, status pill `${presentations.length} kelompok sediaan`, full-width).
5. Re-export `MonographAccordionCard` and `SectionCitationFooter` from `src/components/clinical/index.ts`.

- [ ] **Step 4: Run all UI & unit tests**

Run: `npx vitest run src/components/clinical/IngredientMonographView.test.tsx src/components/clinical/DrugSearchWorkspace.test.tsx src/components/clinical/ClinicalSafetyStrip.test.tsx`
Expected: PASS (all assertions pass including existing `DrugSearchWorkspace.test.tsx` SSR checks).

- [ ] **Step 5: Commit**

```bash
git add src/components/clinical/SourceCitationBadge.tsx src/components/clinical/MonographAccordionCard.tsx src/components/clinical/IngredientMonographView.tsx src/components/clinical/GenericDetailView.tsx src/components/clinical/index.ts src/components/clinical/IngredientMonographView.test.tsx
git commit -m "feat(ui): add equal-width collapsible monograph cards with per-card clickable citations"
```

---

### Task 8: Full Verification (Typecheck, Lint, Full Vitest Suite, & Live Browser Visual Check)

**Files:**
- Verify all touched files across `src/`, `scripts/`, and `supabase/migrations/`.

- [ ] **Step 1: Run full static & automated verification**

Run:
```powershell
npm run typecheck; npm run lint; npm run test
```
Expected: `typecheck` exit 0, `lint` exit 0, all Vitest suites & tests pass (0 failures).

- [ ] **Step 2: Run live browser visual check (wide desktop & mobile, Light & Dark)**

- Start `npm run dev` as a background daemon.
- Use `browser` subagent to inspect desktop wide (`1600x900` & `1440x900`) and mobile (`390x844`) across Light & Dark modes, verifying:
  - Full-width layout with zero left/right empty margin bands.
  - Evenly distributed full-width combination tabs.
  - Equal 50/50 paired cards with crisp vertical center alignment and `items-start` (collapsed neighbor stays compact when opposite card opens).
  - All description cards collapsed by default with concise header status pills, `Buka semua`/`Tutup semua` working cleanly, `ClinicalSafetyStrip` & `needs_review` banner always visible, and clickable per-card citations opening verified links cleanly.
  - Zero horizontal overflow and zero console errors.
- Stop dev server daemon after visual verification.

- [ ] **Step 3: Report migration & deployment steps to user**

Provide the exact Supabase SQL migration command / SQL file (`supabase/migrations/010_dosing_grounding_and_section_citations.sql`), optional seed command (`npx tsx scripts/seed-dosing.ts`), and required env vars (`TAVILY_API_KEY`, `GEMINI_API_KEY`, `OPENFDA_API_KEY` optional).
