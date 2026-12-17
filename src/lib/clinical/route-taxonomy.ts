import { stripPharmaceuticalSalts } from "@/lib/clinical/drug-name-aliases";
import {
  canonicalizeIngredientName,
  normalizeWhitespace,
  slugify,
} from "@/lib/drugs/normalize";

export const ROUTE_GROUPS = [
  "oral",
  "topical",
  "parenteral",
  "ophthalmic",
  "otic",
  "inhalation",
  "nasal",
  "rectal_vaginal",
  "unspecified",
] as const;

export type RouteGroup = (typeof ROUTE_GROUPS)[number];

export const SPECIFIC_ROUTE_GROUPS = [
  "oral",
  "topical",
  "parenteral",
  "ophthalmic",
  "otic",
  "inhalation",
  "nasal",
  "rectal_vaginal",
] as const;

export type SpecificRouteGroup = (typeof SPECIFIC_ROUTE_GROUPS)[number];

export const ROUTE_LABELS_ID: Readonly<Record<RouteGroup, string>> = {
  oral: "Oral",
  topical: "Topikal",
  parenteral: "Parenteral / Injeksi",
  ophthalmic: "Oftalmik / Mata",
  otic: "Otik / Telinga",
  inhalation: "Inhalasi",
  nasal: "Intranasal",
  rectal_vaginal: "Rektal / Vaginal",
  unspecified: "Umum",
};

const ROUTE_PRIORITY_ORDER: Readonly<Record<RouteGroup, number>> = {
  oral: 0,
  topical: 1,
  parenteral: 2,
  ophthalmic: 3,
  otic: 4,
  inhalation: 5,
  nasal: 6,
  rectal_vaginal: 7,
  unspecified: 8,
};

const ROUTE_GROUP_SET = new Set<string>(ROUTE_GROUPS);

export function isValidRouteGroup(value: unknown): value is RouteGroup {
  return typeof value === "string" && ROUTE_GROUP_SET.has(value);
}

export function isSpecificRouteGroup(
  value: RouteGroup | null | undefined,
): value is SpecificRouteGroup {
  return Boolean(value && value !== "unspecified" && ROUTE_GROUP_SET.has(value));
}

export function normalizeRouteGroup(value: unknown): RouteGroup {
  if (typeof value !== "string") return "unspecified";
  const cleaned = value.trim().toLowerCase().replace(/-/g, "_");
  if (isValidRouteGroup(cleaned)) {
    return cleaned;
  }
  return "unspecified";
}

export function getRouteLabelId(routeGroup: RouteGroup | null | undefined): string {
  const safe = routeGroup && isValidRouteGroup(routeGroup) ? routeGroup : "unspecified";
  return ROUTE_LABELS_ID[safe];
}

export function compareRouteGroupPriority(
  a: RouteGroup | null | undefined,
  b: RouteGroup | null | undefined,
): number {
  const rankA = ROUTE_PRIORITY_ORDER[normalizeRouteGroup(a)];
  const rankB = ROUTE_PRIORITY_ORDER[normalizeRouteGroup(b)];
  return rankA - rankB;
}

export function isLocalOrMinimalSystemicRoute(
  routeGroup: RouteGroup | null | undefined,
): boolean {
  const normalized = normalizeRouteGroup(routeGroup);
  return (
    normalized === "topical" ||
    normalized === "ophthalmic" ||
    normalized === "otic" ||
    normalized === "nasal" ||
    normalized === "rectal_vaginal"
  );
}

// ============================================================================
// Pemetaan Rute openFDA -> route_group
// ============================================================================

const OPENFDA_EXACT_ROUTE_MAP: Readonly<Record<string, SpecificRouteGroup>> = {
  // Oral
  ORAL: "oral",
  SUBLINGUAL: "oral",
  BUCCAL: "oral",
  DENTAL: "oral",
  OROPHARYNGEAL: "oral",
  ENTERAL: "oral",
  TRANSMUCOSAL: "oral",

  // Topical
  TOPICAL: "topical",
  CUTANEOUS: "topical",
  TRANSDERMAL: "topical",
  PERCUTANEOUS: "topical",
  DERMAL: "topical",
  EXTERNAL: "topical",

  // Parenteral
  INTRAVENOUS: "parenteral",
  INTRAMUSCULAR: "parenteral",
  SUBCUTANEOUS: "parenteral",
  PARENTERAL: "parenteral",
  INTRADERMAL: "parenteral",
  INTRATHECAL: "parenteral",
  EPIDURAL: "parenteral",
  "INTRA-ARTICULAR": "parenteral",
  INTRAARTICULAR: "parenteral",
  INTRALESIONAL: "parenteral",
  INTRAARTERIAL: "parenteral",
  "INTRA-ARTERIAL": "parenteral",
  INTRACARDIAC: "parenteral",
  INTRAPERITONEAL: "parenteral",
  INTRASYNOVIAL: "parenteral",
  INFILTRATION: "parenteral",
  INFUSION: "parenteral",
  INJECTION: "parenteral",
  "SOFT TISSUE": "parenteral",
  INTRACAVERNOUS: "parenteral",
  INTRACAVITARY: "parenteral",
  INTRAVESICAL: "parenteral",
  "INTRA-PLEURAL": "parenteral",
  INTRAPLEURAL: "parenteral",

  // Ophthalmic
  OPHTHALMIC: "ophthalmic",
  INTRAOCULAR: "ophthalmic",
  INTRAVITREAL: "ophthalmic",
  CONJUNCTIVAL: "ophthalmic",
  OCULAR: "ophthalmic",
  SUBCONJUNCTIVAL: "ophthalmic",
  RETROBULBAR: "ophthalmic",
  PERIOCULAR: "ophthalmic",

  // Otic
  OTIC: "otic",
  AURICULAR: "otic",

  // Inhalation
  "RESPIRATORY (INHALATION)": "inhalation",
  INHALATION: "inhalation",
  ENDOTRACHEAL: "inhalation",
  INTRATRACHEAL: "inhalation",
  INTRABRONCHIAL: "inhalation",
  NEBULIZATION: "inhalation",

  // Nasal
  NASAL: "nasal",
  INTRANASAL: "nasal",

  // Rectal / Vaginal
  RECTAL: "rectal_vaginal",
  VAGINAL: "rectal_vaginal",
  INTRAVAGINAL: "rectal_vaginal",
  ENDOCERVICAL: "rectal_vaginal",
  INTRAUTERINE: "rectal_vaginal",
  URETHRAL: "rectal_vaginal",
};

/**
 * Memetakan satu nilai rute openFDA (mis. `ORAL`, `TOPICAL`, `INTRAVENOUS`,
 * `RESPIRATORY (INHALATION)`) ke `route_group` klinis baku secara deterministik.
 */
export function mapOpenFdaRouteToGroup(rawRoute: string | null | undefined): RouteGroup {
  if (!rawRoute) return "unspecified";
  const upper = normalizeWhitespace(rawRoute).toUpperCase();
  if (!upper) return "unspecified";

  const exact = OPENFDA_EXACT_ROUTE_MAP[upper];
  if (exact) return exact;

  // Fallback pola kata kunci terurut (spesifik -> umum)
  if (/\b(?:OPHTHALMIC|INTRAOCULAR|INTRAVITREAL|OCULAR|CONJUNCTIVAL)\b/.test(upper)) {
    return "ophthalmic";
  }
  if (/\b(?:OTIC|AURICULAR)\b/.test(upper)) {
    return "otic";
  }
  if (/\b(?:NASAL|INTRANASAL)\b/.test(upper)) {
    return "nasal";
  }
  if (/\b(?:INHALATION|RESPIRATORY|INTRATRACHEAL|ENDOTRACHEAL|NEBULIZ)\b/.test(upper)) {
    return "inhalation";
  }
  if (/\b(?:RECTAL|VAGINAL|INTRAVAGINAL|INTRAUTERINE|ENDOCERVICAL)\b/.test(upper)) {
    return "rectal_vaginal";
  }
  if (
    /\b(?:INTRAVENOUS|INTRAMUSCULAR|SUBCUTANEOUS|PARENTERAL|INTRATHECAL|EPIDURAL|INTRADERMAL|INTRA-?ARTICULAR|INTRALESIONAL|INFUSION|INJECTION)\b/.test(
      upper,
    )
  ) {
    return "parenteral";
  }
  if (/\b(?:TOPICAL|CUTANEOUS|TRANSDERMAL|PERCUTANEOUS|DERMAL)\b/.test(upper)) {
    return "topical";
  }
  if (/\b(?:ORAL|SUBLINGUAL|BUCCAL|OROPHARYNGEAL|DENTAL)\b/.test(upper)) {
    return "oral";
  }

  return "unspecified";
}

/**
 * Mengonversi array rute openFDA (termasuk nilai gabungan dipisah `;` atau `,`)
 * menjadi daftar unik `SpecificRouteGroup` terurut sesuai prioritas klinis.
 */
export function mapOpenFdaRoutesToGroups(
  routes: readonly string[] | null | undefined,
): SpecificRouteGroup[] {
  if (!Array.isArray(routes) || routes.length === 0) return [];

  const found = new Set<SpecificRouteGroup>();
  for (const raw of routes) {
    if (typeof raw !== "string") continue;
    const parts = raw.split(/[;,]/);
    for (const part of parts) {
      const mapped = mapOpenFdaRouteToGroup(part);
      if (isSpecificRouteGroup(mapped)) {
        found.add(mapped);
      }
    }
  }

  return Array.from(found).sort(compareRouteGroupPriority);
}

const OPENFDA_SEARCH_TERMS_BY_ROUTE_GROUP: Readonly<
  Record<SpecificRouteGroup, readonly string[]>
> = {
  oral: ["ORAL", "SUBLINGUAL", "BUCCAL"],
  topical: ["TOPICAL", "CUTANEOUS", "TRANSDERMAL"],
  parenteral: [
    "INTRAVENOUS",
    "INTRAMUSCULAR",
    "SUBCUTANEOUS",
    "PARENTERAL",
    "INTRADERMAL",
    "INTRATHECAL",
    "EPIDURAL",
    "INTRA-ARTICULAR",
  ],
  ophthalmic: ["OPHTHALMIC", "INTRAOCULAR", "INTRAVITREAL"],
  otic: ["OTIC"],
  inhalation: ["RESPIRATORY (INHALATION)", "INHALATION"],
  nasal: ["NASAL", "INTRANASAL"],
  rectal_vaginal: ["RECTAL", "VAGINAL"],
};

export function getOpenFdaRouteTermsForGroup(
  routeGroup: SpecificRouteGroup,
): readonly string[] {
  return OPENFDA_SEARCH_TERMS_BY_ROUTE_GROUP[routeGroup];
}

/**
 * Membangun klausa filter `openfda.route` untuk query openFDA Drug Label API.
 * Mengembalikan `null` untuk `'unspecified'` (tidak difilter).
 */
export function buildOpenFdaRouteFilterClause(
  routeGroup: RouteGroup | null | undefined,
): string | null {
  if (!isSpecificRouteGroup(routeGroup)) {
    return null;
  }

  const terms = OPENFDA_SEARCH_TERMS_BY_ROUTE_GROUP[routeGroup];
  if (terms.length === 1) {
    return `openfda.route:"${terms[0]}"`;
  }
  return `(${terms.map((term) => `openfda.route:"${term}"`).join(" OR ")})`;
}

/**
 * Memverifikasi secara deterministik bahwa sebuah label openFDA benar-benar
 * termasuk dalam `targetRouteGroup` (mencegah kontaminasi silang label oral vs topikal).
 */
export function matchesOpenFdaLabelRouteGroup(
  rawRoutes: readonly string[] | null | undefined,
  targetRouteGroup: RouteGroup | null | undefined,
): boolean {
  if (!isSpecificRouteGroup(targetRouteGroup)) {
    return true;
  }

  const mapped = mapOpenFdaRoutesToGroups(rawRoutes);
  if (mapped.length === 0) {
    return false;
  }

  return mapped.includes(targetRouteGroup);
}

// ============================================================================
// Pemetaan Bentuk Sediaan Indonesia -> route_group
// ============================================================================

const INDONESIAN_FORM_RULES: ReadonlyArray<{
  routeGroup: SpecificRouteGroup;
  pattern: RegExp;
}> = [
  // 1. Oftalmik / Mata (harus sebelum salep/tetes/gel/larutan)
  {
    routeGroup: "ophthalmic",
    pattern:
      /\b(?:tetes\s+mata|salep\s+mata|krim\s+mata|gel\s+mata|larutan\s+mata|suspensi\s+mata|obat\s+mata|minidose\s+mata|oftalmik|ophthalmic|eye\s*(?:drop|ointment|gel|solution)s?|intraokular|intraocular|intravitreal|okular|ocular)\b/i,
  },
  // 2. Otik / Telinga (harus sebelum tetes/salep/larutan)
  {
    routeGroup: "otic",
    pattern:
      /\b(?:tetes\s+telinga|obat\s+telinga|salep\s+telinga|larutan\s+telinga|otik|otic|ear\s*(?:drop|solution)s?|auricular)\b/i,
  },
  // 3. Intranasal (harus sebelum semprot/tetes/inhalasi)
  {
    routeGroup: "nasal",
    pattern:
      /\b(?:semprot\s+hidung|tetes\s+hidung|obat\s+hidung|gel\s+hidung|salep\s+hidung|intranasal|nasal\s*(?:spray|drop|gel|solution|aerosol)?)\b/i,
  },
  // 4. Rektal / Vaginal (harus sebelum krim/gel/tablet/larutan)
  {
    routeGroup: "rectal_vaginal",
    pattern:
      /\b(?:supositoria|suppositoria|suppositorium|suppository|ovula|ovule|enema|rektal|rectal|vaginal|vagina|pesarium|pessary|douche|tablet\s+vagina|krim\s+vagina|gel\s+vagina|tube\s+rektal)\b/i,
  },
  // 5. Inhalasi
  {
    routeGroup: "inhalation",
    pattern:
      /\b(?:inhaler|inhalasi|inhalation|nebulizer|nebule|nebules|turbuhaler|diskus|respimat|breezhaler|ellipta|handihaler|rotacaps|aerosol\s+inhalasi|serbuk\s+inhalasi|cairan\s+inhalasi|larutan\s+inhalasi|respiratory|mdi|dpi)\b/i,
  },
  // 6. Parenteral / Injeksi (harus sebelum serbuk/suspensi/larutan)
  {
    routeGroup: "parenteral",
    pattern:
      /\b(?:injeksi|injection|infus|infusion|intravena|intravenous|intramuskular|intramuscular|subkutan|subcutaneous|parenteral|ampul|ampoule|vial|prefilled\s+syringe|flexpen|kwikpen|pen\s+injeksi|larutan\s+injeksi|serbuk\s+injeksi|suspensi\s+injeksi|emulsi\s+injeksi|iv|im|sc)\b/i,
  },
  // 7. Topikal (kulit / rambut / transdermal)
  {
    routeGroup: "topical",
    pattern:
      /\b(?:krim|cream|salep|ointment|sampo|shampoo|gel|emulgel|losion|lotion|bedak|pasta|paste|patch|plester|koyo|transdermal|foam|busa|topikal|topical|kutaneus|cutaneous|dermal|sabun|cleanser|linimen|liniment|tingtur|tincture|obat\s+luar|semprot\s+kulit|spray\s+kulit|larutan\s+kulit|scalp\s+solution|tetes\s+kulit)\b/i,
  },
  // 8. Oral
  {
    routeGroup: "oral",
    pattern:
      /\b(?:tablet|kaplet|caplet|kapsul|capsule|sirup|syrup|suspensi|suspension|eliksir|elixir|emulsi|emulsion|drops|tetes\s+oral|oral\s+drops|pil|pill|dragee|lozenge|lozenges|tablet\s+hisap|troches|pastiles|puyer|serbuk\s+oral|granul|granule|sachet|effervescent|kunyah|chewable|sublingual|bukal|buccal|oral|obat\s+kumur|mouthwash|gargle)\b/i,
  },
];

/**
 * Memetakan bentuk sediaan Indonesia (mis. `Tablet`, `Krim`, `Salep Mata`, `Tetes Telinga`,
 * `Injeksi`, `Semprot Hidung`, `Ovula`) ke `route_group` baku secara deterministik.
 */
export function mapIndonesianDosageFormToRouteGroup(
  dosageForm: string | null | undefined,
): RouteGroup {
  if (!dosageForm) return "unspecified";
  const cleaned = normalizeWhitespace(dosageForm);
  if (!cleaned) return "unspecified";

  // Jika input sudah berupa nilai rute openFDA (mis. "ORAL", "TOPICAL", "OPHTHALMIC")
  const directFda = mapOpenFdaRouteToGroup(cleaned);
  if (isSpecificRouteGroup(directFda)) {
    return directFda;
  }

  for (const rule of INDONESIAN_FORM_RULES) {
    if (rule.pattern.test(cleaned)) {
      return rule.routeGroup;
    }
  }

  return "unspecified";
}

// ============================================================================
// Normalisasi Nama Dasar, Slug Per Rute, & Format Judul UI
// ============================================================================

const TRAILING_ROUTE_QUALIFIER_REGEX =
  /\s*(?:\((?:oral|topical|topikal|parenteral|injeksi|injection|intravenous|intramuscular|subcutaneous|ophthalmic|oftalmik|mata|otic|otik|telinga|inhalation|inhalasi|inhaled|nasal|intranasal|rectal|rektal|vaginal|rectal\/vaginal|umum)\)|[—–-]\s*(?:oral|topical|topikal|parenteral(?:\s*\/\s*injeksi)?|oftalmik(?:\s*\/\s*mata)?|ophthalmic|otik(?:\s*\/\s*telinga)?|otic|inhalasi|inhalation|intranasal|nasal|rektal\s*\/\s*vaginal|rectal[_\s/-]vaginal|umum))\s*$/i;

/**
 * Menghasilkan `base_name_norm` kanonik lowercase tanpa rute
 * (mis. "Ketokonazol" -> "ketoconazole", "Ketoconazole (Topical)" -> "ketoconazole").
 */
export function normalizeBaseIngredientName(rawName: string): string {
  const cleaned = normalizeWhitespace(rawName).replace(TRAILING_ROUTE_QUALIFIER_REGEX, "");
  const canonical = canonicalizeIngredientName(cleaned || rawName);
  return normalizeWhitespace(canonical.innName).toLowerCase();
}

/**
 * Menghasilkan kunci molekul inti tanpa rute maupun sufiks garam farmasi
 * (mis. "Ruxolitinib phosphate" -> "ruxolitinib", "Sildenafil citrate" -> "sildenafil"),
 * sambil melindungi garam anorganik penting (mis. "Sodium chloride") dan obat kombinasi.
 */
export function resolveMoleculeBaseKey(rawName: string): string {
  const baseNoRoute = normalizeBaseIngredientName(rawName);
  if (!baseNoRoute) return "";
  if (/\band\b|\+|\/|,|;/i.test(baseNoRoute)) {
    return baseNoRoute;
  }
  const stripped = stripPharmaceuticalSalts(baseNoRoute);
  if (!stripped || stripped.length < 2) {
    return baseNoRoute;
  }
  return normalizeBaseIngredientName(stripped) || baseNoRoute;
}

export function routeGroupToSlugSegment(routeGroup: SpecificRouteGroup): string {
  return routeGroup.replace(/_/g, "-");
}

/**
 * Membentuk slug unik `<base-slug>-<route-segment>` (mis. `ketoconazole-oral`,
 * `ketoconazole-topical`, `metronidazole-rectal-vaginal`).
 * Untuk `'unspecified'`, mempertahankan `<base-slug>` legacy.
 */
export function buildRouteSeparatedSlug(
  baseNameOrSlug: string,
  routeGroup: RouteGroup,
): string {
  const baseSlug = slugify(baseNameOrSlug);
  if (!baseSlug) return "";
  if (!isSpecificRouteGroup(routeGroup)) {
    return baseSlug;
  }
  const suffix = routeGroupToSlugSegment(routeGroup);
  if (baseSlug.endsWith(`-${suffix}`)) {
    return baseSlug;
  }
  return `${baseSlug}-${suffix}`;
}

const SLUG_ROUTE_SUFFIXES: ReadonlyArray<{
  suffix: string;
  routeGroup: SpecificRouteGroup;
}> = [
  { suffix: "-rectal-vaginal", routeGroup: "rectal_vaginal" },
  { suffix: "-rectal_vaginal", routeGroup: "rectal_vaginal" },
  { suffix: "-parenteral", routeGroup: "parenteral" },
  { suffix: "-ophthalmic", routeGroup: "ophthalmic" },
  { suffix: "-inhalation", routeGroup: "inhalation" },
  { suffix: "-topical", routeGroup: "topical" },
  { suffix: "-nasal", routeGroup: "nasal" },
  { suffix: "-oral", routeGroup: "oral" },
  { suffix: "-otic", routeGroup: "otic" },
];

export function parseRouteFromSlug(slug: string): {
  baseSlug: string;
  routeGroup: SpecificRouteGroup | null;
} {
  const clean = slug.trim().toLowerCase();
  for (const entry of SLUG_ROUTE_SUFFIXES) {
    if (clean.endsWith(entry.suffix) && clean.length > entry.suffix.length) {
      return {
        baseSlug: clean.slice(0, -entry.suffix.length),
        routeGroup: entry.routeGroup,
      };
    }
  }
  return {
    baseSlug: clean,
    routeGroup: null,
  };
}

export function formatGenericRouteDisplayTitle(
  innName: string,
  routeGroup: RouteGroup | null | undefined,
): string {
  const cleanName = normalizeWhitespace(innName);
  const safeRoute = normalizeRouteGroup(routeGroup);
  if (safeRoute === "unspecified") {
    return cleanName;
  }
  return `${cleanName} — ${ROUTE_LABELS_ID[safeRoute]}`;
}

// ============================================================================
// Lookup Deterministik Rute Tersedia via openFDA Count Aggregation (Gratis)
// ============================================================================

export interface DiscoveredOpenFdaRouteOption {
  routeGroup: SpecificRouteGroup;
  routeLabelId: string;
  labelCount: number;
  rawRoutes: string[];
}

interface OpenFdaRouteCountResponse {
  results?: Array<{ term?: string; count?: number }>;
}

const OPENFDA_ROUTE_CACHE_TTL_MS = 15 * 60 * 1000;
const OPENFDA_ROUTE_CACHE_MAX_SIZE = 500;
const DEFAULT_OPENFDA_ROUTE_TIMEOUT_MS = 3_500;

const openFdaRouteCache = new Map<
  string,
  { expiresAt: number; routes: DiscoveredOpenFdaRouteOption[] }
>();

export function clearOpenFdaRouteCache(): void {
  openFdaRouteCache.clear();
}

function sanitizeOpenFdaRouteTerm(term: string): string {
  return normalizeWhitespace(term).replace(/["\\]/g, "");
}

export function buildOpenFdaRouteCountUrl(
  usanOrGenericName: string,
  apiKey: string | null | undefined = process.env.OPENFDA_API_KEY,
  field: "openfda.generic_name" | "openfda.substance_name" = "openfda.generic_name",
): string {
  const safe = sanitizeOpenFdaRouteTerm(usanOrGenericName);
  const searchClause = `${field}:"${safe}"`;
  const trimmedKey = apiKey?.trim();
  const keyParam = trimmedKey ? `&api_key=${encodeURIComponent(trimmedKey)}` : "";
  return `https://api.fda.gov/drug/label.json?search=${encodeURIComponent(searchClause)}&count=openfda.route.exact${keyParam}`;
}

function aggregateOpenFdaCountResults(
  items: Array<{ term?: string; count?: number }> | undefined,
): DiscoveredOpenFdaRouteOption[] {
  if (!Array.isArray(items) || items.length === 0) return [];

  const grouped = new Map<
    SpecificRouteGroup,
    { labelCount: number; rawRoutes: Set<string> }
  >();

  for (const item of items) {
    const rawTerm = typeof item?.term === "string" ? normalizeWhitespace(item.term) : "";
    const count = typeof item?.count === "number" && item.count > 0 ? item.count : 0;
    if (!rawTerm || count <= 0) continue;

    const parts = rawTerm.split(/[;,]/);
    for (const part of parts) {
      const mapped = mapOpenFdaRouteToGroup(part);
      if (!isSpecificRouteGroup(mapped)) continue;

      const existing = grouped.get(mapped);
      if (existing) {
        existing.labelCount += count;
        existing.rawRoutes.add(normalizeWhitespace(part).toUpperCase());
      } else {
        grouped.set(mapped, {
          labelCount: count,
          rawRoutes: new Set([normalizeWhitespace(part).toUpperCase()]),
        });
      }
    }
  }

  return Array.from(grouped.entries())
    .map(([routeGroup, info]) => ({
      routeGroup,
      routeLabelId: ROUTE_LABELS_ID[routeGroup],
      labelCount: info.labelCount,
      rawRoutes: Array.from(info.rawRoutes),
    }))
    .sort((a, b) => compareRouteGroupPriority(a.routeGroup, b.routeGroup));
}

/**
 * Mengecek rute pemberian nyata yang beredar untuk suatu zat aktif secara deterministik
 * melalui endpoint agregasi gratis openFDA:
 * `GET https://api.fda.gov/drug/label.json?search=openfda.generic_name:"<USAN>"&count=openfda.route.exact`
 */
export async function discoverAvailableRoutesFromOpenFda(
  usanOrGenericName: string,
  options?: {
    apiKey?: string | null;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
    bypassCache?: boolean;
  },
): Promise<DiscoveredOpenFdaRouteOption[]> {
  const cleaned = normalizeWhitespace(usanOrGenericName).replace(
    TRAILING_ROUTE_QUALIFIER_REGEX,
    "",
  );
  if (cleaned.length < 2) return [];

  const canonical = canonicalizeIngredientName(cleaned);
  const queryTerm = sanitizeOpenFdaRouteTerm(canonical.usanName ?? canonical.innName);
  if (queryTerm.length < 2) return [];

  const cacheKey = queryTerm.toLowerCase();
  const now = Date.now();
  if (!options?.bypassCache) {
    const cached = openFdaRouteCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return cached.routes;
    }
  }

  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_OPENFDA_ROUTE_TIMEOUT_MS;
  const apiKey =
    options?.apiKey !== undefined ? options.apiKey : process.env.OPENFDA_API_KEY;

  const queryField = async (
    field: "openfda.generic_name" | "openfda.substance_name",
  ): Promise<DiscoveredOpenFdaRouteOption[]> => {
    const url = buildOpenFdaRouteCountUrl(queryTerm, apiKey, field);
    try {
      const response = await fetchImpl(url, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
        cache: "no-store",
      });
      if (!response.ok) {
        return [];
      }
      const json = (await response.json()) as OpenFdaRouteCountResponse;
      return aggregateOpenFdaCountResults(json?.results);
    } catch {
      return [];
    }
  };

  let routes = await queryField("openfda.generic_name");
  if (routes.length === 0) {
    routes = await queryField("openfda.substance_name");
  }

  if (!options?.bypassCache) {
    if (openFdaRouteCache.size >= OPENFDA_ROUTE_CACHE_MAX_SIZE) {
      const oldestKey = openFdaRouteCache.keys().next().value;
      if (oldestKey) openFdaRouteCache.delete(oldestKey);
    }
    openFdaRouteCache.set(cacheKey, {
      expiresAt: now + OPENFDA_ROUTE_CACHE_TTL_MS,
      routes,
    });
  }

  return routes;
}
