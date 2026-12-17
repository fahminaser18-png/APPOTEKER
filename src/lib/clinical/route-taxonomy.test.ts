import { describe, expect, it, vi } from "vitest";
import {
  ROUTE_GROUPS,
  ROUTE_LABELS_ID,
  buildOpenFdaRouteCountUrl,
  buildOpenFdaRouteFilterClause,
  buildRouteSeparatedSlug,
  clearOpenFdaRouteCache,
  compareRouteGroupPriority,
  discoverAvailableRoutesFromOpenFda,
  formatGenericRouteDisplayTitle,
  getRouteLabelId,
  isLocalOrMinimalSystemicRoute,
  mapIndonesianDosageFormToRouteGroup,
  mapOpenFdaRouteToGroup,
  mapOpenFdaRoutesToGroups,
  matchesOpenFdaLabelRouteGroup,
  normalizeBaseIngredientName,
  parseRouteFromSlug,
  resolveMoleculeBaseKey,
  type RouteGroup,
} from "./route-taxonomy";

describe("route-taxonomy", () => {
  it("exposes all 9 canonical route groups with exact Bahasa Indonesia labels", () => {
    expect(ROUTE_GROUPS).toEqual([
      "oral",
      "topical",
      "parenteral",
      "ophthalmic",
      "otic",
      "inhalation",
      "nasal",
      "rectal_vaginal",
      "unspecified",
    ]);

    expect(ROUTE_LABELS_ID).toEqual({
      oral: "Oral",
      topical: "Topikal",
      parenteral: "Parenteral / Injeksi",
      ophthalmic: "Oftalmik / Mata",
      otic: "Otik / Telinga",
      inhalation: "Inhalasi",
      nasal: "Intranasal",
      rectal_vaginal: "Rektal / Vaginal",
      unspecified: "Umum",
    });

    for (const rg of ROUTE_GROUPS) {
      expect(getRouteLabelId(rg)).toBe(ROUTE_LABELS_ID[rg]);
    }
  });

  it("maps openFDA routes deterministically to canonical route_group", () => {
    expect(mapOpenFdaRouteToGroup("ORAL")).toBe("oral");
    expect(mapOpenFdaRouteToGroup("SUBLINGUAL")).toBe("oral");
    expect(mapOpenFdaRouteToGroup("BUCCAL")).toBe("oral");
    expect(mapOpenFdaRouteToGroup("TOPICAL")).toBe("topical");
    expect(mapOpenFdaRouteToGroup("CUTANEOUS")).toBe("topical");
    expect(mapOpenFdaRouteToGroup("TRANSDERMAL")).toBe("topical");
    expect(mapOpenFdaRouteToGroup("INTRAVENOUS")).toBe("parenteral");
    expect(mapOpenFdaRouteToGroup("INTRAMUSCULAR")).toBe("parenteral");
    expect(mapOpenFdaRouteToGroup("SUBCUTANEOUS")).toBe("parenteral");
    expect(mapOpenFdaRouteToGroup("PARENTERAL")).toBe("parenteral");
    expect(mapOpenFdaRouteToGroup("INTRATHECAL")).toBe("parenteral");
    expect(mapOpenFdaRouteToGroup("OPHTHALMIC")).toBe("ophthalmic");
    expect(mapOpenFdaRouteToGroup("INTRAOCULAR")).toBe("ophthalmic");
    expect(mapOpenFdaRouteToGroup("INTRAVITREAL")).toBe("ophthalmic");
    expect(mapOpenFdaRouteToGroup("OTIC")).toBe("otic");
    expect(mapOpenFdaRouteToGroup("AURICULAR")).toBe("otic");
    expect(mapOpenFdaRouteToGroup("RESPIRATORY (INHALATION)")).toBe("inhalation");
    expect(mapOpenFdaRouteToGroup("INHALATION")).toBe("inhalation");
    expect(mapOpenFdaRouteToGroup("NASAL")).toBe("nasal");
    expect(mapOpenFdaRouteToGroup("INTRANASAL")).toBe("nasal");
    expect(mapOpenFdaRouteToGroup("RECTAL")).toBe("rectal_vaginal");
    expect(mapOpenFdaRouteToGroup("VAGINAL")).toBe("rectal_vaginal");
    expect(mapOpenFdaRouteToGroup("")).toBe("unspecified");
    expect(mapOpenFdaRouteToGroup("UNKNOWN_ROUTE")).toBe("unspecified");
  });

  it("maps Indonesian dosage forms deterministically without cross-route confusion", () => {
    // Oral
    expect(mapIndonesianDosageFormToRouteGroup("Tablet")).toBe("oral");
    expect(mapIndonesianDosageFormToRouteGroup("Kaplet Salut Selaput")).toBe("oral");
    expect(mapIndonesianDosageFormToRouteGroup("Kapsul")).toBe("oral");
    expect(mapIndonesianDosageFormToRouteGroup("Sirup")).toBe("oral");
    expect(mapIndonesianDosageFormToRouteGroup("Suspensi Oral")).toBe("oral");
    expect(mapIndonesianDosageFormToRouteGroup("Drops")).toBe("oral");

    // Topical
    expect(mapIndonesianDosageFormToRouteGroup("Krim")).toBe("topical");
    expect(mapIndonesianDosageFormToRouteGroup("Salep")).toBe("topical");
    expect(mapIndonesianDosageFormToRouteGroup("Sampo")).toBe("topical");
    expect(mapIndonesianDosageFormToRouteGroup("Shampoo 2%")).toBe("topical");
    expect(mapIndonesianDosageFormToRouteGroup("Gel")).toBe("topical");
    expect(mapIndonesianDosageFormToRouteGroup("Losion")).toBe("topical");
    expect(mapIndonesianDosageFormToRouteGroup("Patch Transdermal")).toBe("topical");

    // Ophthalmic (MUST take precedence over Salep/Tetes/Gel!)
    expect(mapIndonesianDosageFormToRouteGroup("Tetes Mata")).toBe("ophthalmic");
    expect(mapIndonesianDosageFormToRouteGroup("Salep Mata")).toBe("ophthalmic");
    expect(mapIndonesianDosageFormToRouteGroup("Gel Mata")).toBe("ophthalmic");

    // Otic (MUST take precedence over Tetes!)
    expect(mapIndonesianDosageFormToRouteGroup("Tetes Telinga")).toBe("otic");

    // Parenteral (MUST take precedence over Serbuk/Suspensi!)
    expect(mapIndonesianDosageFormToRouteGroup("Injeksi")).toBe("parenteral");
    expect(mapIndonesianDosageFormToRouteGroup("Serbuk Injeksi IV")).toBe("parenteral");
    expect(mapIndonesianDosageFormToRouteGroup("Infus Intravena")).toBe("parenteral");

    // Inhalation & Nasal (Nasal MUST take precedence over Semprot/Tetes)
    expect(mapIndonesianDosageFormToRouteGroup("Inhaler")).toBe("inhalation");
    expect(mapIndonesianDosageFormToRouteGroup("Cairan Inhalasi Nebulizer")).toBe("inhalation");
    expect(mapIndonesianDosageFormToRouteGroup("Semprot Hidung")).toBe("nasal");
    expect(mapIndonesianDosageFormToRouteGroup("Tetes Hidung")).toBe("nasal");

    // Rectal / Vaginal (MUST take precedence over Krim/Tablet/Gel)
    expect(mapIndonesianDosageFormToRouteGroup("Supositoria")).toBe("rectal_vaginal");
    expect(mapIndonesianDosageFormToRouteGroup("Ovula")).toBe("rectal_vaginal");
    expect(mapIndonesianDosageFormToRouteGroup("Krim Vagina")).toBe("rectal_vaginal");
    expect(mapIndonesianDosageFormToRouteGroup("Tablet Vagina")).toBe("rectal_vaginal");
    expect(mapIndonesianDosageFormToRouteGroup("Enema Rektal")).toBe("rectal_vaginal");

    // Unspecified
    expect(mapIndonesianDosageFormToRouteGroup(null)).toBe("unspecified");
    expect(mapIndonesianDosageFormToRouteGroup("")).toBe("unspecified");
  });

  it("builds and parses route-separated slugs, display titles, and canonical base_name_norm", () => {
    expect(buildRouteSeparatedSlug("ketoconazole", "oral")).toBe("ketoconazole-oral");
    expect(buildRouteSeparatedSlug("ketoconazole", "topical")).toBe("ketoconazole-topical");
    expect(buildRouteSeparatedSlug("metronidazole", "rectal_vaginal")).toBe(
      "metronidazole-rectal-vaginal",
    );
    expect(buildRouteSeparatedSlug("ketoconazole", "unspecified")).toBe("ketoconazole");

    expect(parseRouteFromSlug("ketoconazole-oral")).toEqual({
      baseSlug: "ketoconazole",
      routeGroup: "oral",
    });
    expect(parseRouteFromSlug("ketoconazole-topical")).toEqual({
      baseSlug: "ketoconazole",
      routeGroup: "topical",
    });
    expect(parseRouteFromSlug("metronidazole-rectal-vaginal")).toEqual({
      baseSlug: "metronidazole",
      routeGroup: "rectal_vaginal",
    });
    expect(parseRouteFromSlug("ketoconazole")).toEqual({
      baseSlug: "ketoconazole",
      routeGroup: null,
    });

    expect(formatGenericRouteDisplayTitle("Ketoconazole", "oral")).toBe("Ketoconazole — Oral");
    expect(formatGenericRouteDisplayTitle("Ketoconazole", "topical")).toBe(
      "Ketoconazole — Topikal",
    );
    expect(formatGenericRouteDisplayTitle("Ketoconazole", "unspecified")).toBe("Ketoconazole");

    expect(normalizeBaseIngredientName("Ketokonazol")).toBe("ketoconazole");
    expect(normalizeBaseIngredientName("Kloramfenikol")).toBe("chloramphenicol");
    expect(normalizeBaseIngredientName("Betametason")).toBe("betamethasone");
    expect(normalizeBaseIngredientName("  Ketoconazole (Topical)  ")).toBe("ketoconazole");

    expect(isLocalOrMinimalSystemicRoute("topical")).toBe(true);
    expect(isLocalOrMinimalSystemicRoute("ophthalmic")).toBe(true);
    expect(isLocalOrMinimalSystemicRoute("oral")).toBe(false);
    expect(isLocalOrMinimalSystemicRoute("parenteral")).toBe(false);
  });

  it("builds openFDA route filter clauses and strictly isolates labels per route", () => {
    expect(buildOpenFdaRouteFilterClause("oral")).toContain('openfda.route:"ORAL"');
    expect(buildOpenFdaRouteFilterClause("topical")).toContain('openfda.route:"TOPICAL"');
    expect(buildOpenFdaRouteFilterClause("ophthalmic")).toContain('openfda.route:"OPHTHALMIC"');
    expect(buildOpenFdaRouteFilterClause("inhalation")).toContain(
      'openfda.route:"RESPIRATORY (INHALATION)"',
    );
    expect(buildOpenFdaRouteFilterClause("unspecified")).toBeNull();

    expect(matchesOpenFdaLabelRouteGroup(["ORAL"], "oral")).toBe(true);
    expect(matchesOpenFdaLabelRouteGroup(["ORAL"], "topical")).toBe(false);
    expect(matchesOpenFdaLabelRouteGroup(["TOPICAL"], "topical")).toBe(true);
    expect(matchesOpenFdaLabelRouteGroup(["TOPICAL"], "oral")).toBe(false);
    expect(matchesOpenFdaLabelRouteGroup(["INTRAVENOUS", "INTRAMUSCULAR"], "parenteral")).toBe(
      true,
    );
    expect(matchesOpenFdaLabelRouteGroup([], "topical")).toBe(false);
    expect(matchesOpenFdaLabelRouteGroup(["ORAL"], "unspecified")).toBe(true);

    const groups: RouteGroup[] = ["topical", "ophthalmic", "oral", "parenteral"];
    expect([...groups].sort(compareRouteGroupPriority)).toEqual([
      "oral",
      "topical",
      "parenteral",
      "ophthalmic",
    ]);
    expect(mapOpenFdaRoutesToGroups(["TOPICAL", "ORAL", "CUTANEOUS"])).toEqual([
      "oral",
      "topical",
    ]);
  });

  it("discovers available routes deterministically via openFDA count aggregation URL with optional API key", async () => {
    clearOpenFdaRouteCache();

    const urlWithoutKey = buildOpenFdaRouteCountUrl("Ketoconazole", null);
    expect(urlWithoutKey).toBe(
      `https://api.fda.gov/drug/label.json?search=${encodeURIComponent('openfda.generic_name:"Ketoconazole"')}&count=openfda.route.exact`,
    );

    const urlWithKey = buildOpenFdaRouteCountUrl("Ketoconazole", "secret-fda-key");
    expect(urlWithKey).toContain("&api_key=secret-fda-key");

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          results: [
            { term: "TOPICAL", count: 142 },
            { term: "ORAL", count: 38 },
            { term: "CUTANEOUS", count: 5 },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const routes = await discoverAvailableRoutesFromOpenFda("ketokonazol", {
      fetchImpl: fetchMock as unknown as typeof fetch,
      apiKey: "fda-test-key",
      bypassCache: true,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const calledUrl = String(fetchMock.mock.calls[0]?.[0] ?? "");
    expect(calledUrl).toContain("count=openfda.route.exact");
    expect(calledUrl).toContain(encodeURIComponent('openfda.generic_name:"Ketoconazole"'));
    expect(calledUrl).toContain("api_key=fda-test-key");

    expect(routes).toEqual([
      {
        routeGroup: "oral",
        routeLabelId: "Oral",
        labelCount: 38,
        rawRoutes: ["ORAL"],
      },
      {
        routeGroup: "topical",
        routeLabelId: "Topikal",
        labelCount: 147,
        rawRoutes: ["TOPICAL", "CUTANEOUS"],
      },
    ]);
  });

  it("returns empty list safely when openFDA route lookup fails or times out", async () => {
    clearOpenFdaRouteCache();
    const failingFetch = vi.fn().mockRejectedValue(new Error("timeout"));

    const routes = await discoverAvailableRoutesFromOpenFda("ketoconazole", {
      fetchImpl: failingFetch as unknown as typeof fetch,
      bypassCache: true,
    });

    expect(routes).toEqual([]);
  });

  it("normalizes salt-form ingredient names to canonical molecule base key while protecting inorganic salts and combinations", () => {
    expect(resolveMoleculeBaseKey("Ruxolitinib")).toBe("ruxolitinib");
    expect(resolveMoleculeBaseKey("Ruxolitinib phosphate")).toBe("ruxolitinib");
    expect(resolveMoleculeBaseKey("Ruxolitinib — Oral")).toBe("ruxolitinib");
    expect(resolveMoleculeBaseKey("Sildenafil citrate")).toBe("sildenafil");
    expect(resolveMoleculeBaseKey("Lurasidone hydrochloride")).toBe("lurasidone");
    expect(resolveMoleculeBaseKey("Sodium chloride")).toBe("sodium chloride");
    expect(resolveMoleculeBaseKey("Calcium carbonate")).toBe("calcium carbonate");
    expect(resolveMoleculeBaseKey("Amoxicillin and clavulanic acid")).toBe(
      "amoxicillin and clavulanic acid",
    );
  });
});
