-- ============================================================================
-- Appoteker — 011_prewarm_candidates_rpc.sql
-- Seleksi kandidat pre-warm monografi obat langsung di PostgreSQL (RPC)
--
-- Tujuan:
-- Mengeliminasi full-table dump (active_ingredients + ingredient_synonyms +
-- product_ingredients) pada setiap panggilan POST /api/cron/prewarm dan CLI
-- scripts/prewarm-drugs.ts sehingga egress per eksekusi turun dari ~11,9 MB
-- menjadi ~15–25 KB (< 1 KB ketika antrean sudah selesai / remaining = 0).
--
-- Prasyarat:
-- Jalankan migrasi 010_dosing_grounding_and_section_citations.sql terlebih dulu.
-- ============================================================================

-- 1. Helper pendeteksi boilerplate konsumen OTC (selaras dengan drug-lazy-cache.ts & drug-prewarm.ts)
CREATE OR REPLACE FUNCTION public.is_prewarm_otc_boilerplate(p_text text)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
DECLARE
  v_clean text;
  v_has_en_boilerplate boolean;
  v_has_en_substance boolean;
  v_has_id_boilerplate boolean;
  v_has_id_substance boolean;
BEGIN
  IF p_text IS NULL THEN
    RETURN false;
  END IF;

  v_clean := trim(regexp_replace(p_text, '\s+', ' ', 'g'));
  IF v_clean = '' THEN
    RETURN false;
  END IF;

  -- Pola boilerplate konsumen OTC berbahasa Inggris
  v_has_en_boilerplate :=
    v_clean ~* '\mask\s+a\s+(health\s+professional|doctor|physician|pharmacist|doctor\s+or\s+pharmacist)\s+before\s+use\M'
    OR v_clean ~* '\mconsult\s+a\s+(health\s+professional|doctor|physician|pharmacist|healthcare\s+provider)\s+before\s+use\M'
    OR v_clean ~* '\mif\s+pregnant\s+or\s+breast\s*-?\s*feeding\s*,?\s*(ask|consult)\M'
    OR v_clean ~* '\mstop\s+use\s+and\s+ask\s+a\s+doctor\M'
    OR v_clean ~* '\mkeep\s+out\s+of\s+reach\s+of\s+children\M';

  IF v_has_en_boilerplate THEN
    v_has_en_substance :=
      (
        v_clean ~* '\mpregnancy\s+category\s*[:\-–—]?\s*[abcdx]\M'
        AND v_clean !~* '\m(tga|australian)\s+pregnancy\s+category\M'
      )
      OR v_clean ~* '\m8\.[123]\s+(pregnancy|lactation|nursing\s+mothers)\M'
      OR v_clean ~* '\m(pregnancy\s+risk\s+summary|teratogenic\s+effects|clinical\s+considerations)\M'
      OR v_clean ~* '\m(animal\s+(reproduction\s+)?stud(y|ies)|human\s+stud(y|ies)|epidemiolog(ic|ical)|clinical\s+(stud(y|ies)|trials?)|published\s+(data|literature|studies)|pharmacokinetic|placenta(l)?|excreted\s+in\s+(human|breast)\s+milk|present\s+in\s+(human|breast)\s+milk|concentration(s)?\s+in\s+(human\s+|breast\s*)?milk|relative\s+infant\s+dose|half-life|ductus\s+arteriosus|oligohydramnios|teratogen(ic|icity)?|congenital\s+malformation|birth\s+defects?|fetal\s+(harm|toxicity|risk)|mg/kg|mcg/ml|ng/ml)\M';

    IF NOT v_has_en_substance THEN
      RETURN true;
    END IF;
  END IF;

  -- Pola boilerplate konsumen OTC berbahasa Indonesia
  v_has_id_boilerplate :=
    v_clean ~* '\m(jika|apabila|bila)\s+hamil\s+(atau|dan)\s+menyusui\s*,?\s*(tanyakan|konsultasikan|hubungi)\M'
    OR v_clean ~* '\m(tanyakan|konsultasikan)\s+(kepada|dengan)\s+(dokter|apoteker|tenaga\s+(medis|kesehatan)|profesional\s+kesehatan)\s+sebelum\s+(menggunakan|penggunaan)\M'
    OR v_clean ~* '\mhentikan\s+penggunaan\s+dan\s+(tanyakan|hubungi)\s+dokter\M'
    OR v_clean ~* '\mjauhkan\s+dari\s+jangkauan\s+anak(-anak)?\M';

  IF v_has_id_boilerplate THEN
    v_has_id_substance :=
      v_clean ~* '\m(plasenta|diekskresikan\s+(ke\s+)?(dalam\s+)?asi|kadar\s+(dalam\s+)?asi|studi\s+(hewan|manusia|klinis|epidemiologi)|teratogen(ik|isitas)?|duktus\s+arteriosus|oligohidramnion|malformasi|cacat\s+lahir|trimester|waktu\s+paruh|farmakokinetik|paparan\s+bayi|dosis\s+relatif\s+bayi|kategori\s+[abcdx]|mg/kg|mcg/ml|ng/ml|penyesuaian\s+dosis)\M';

    IF NOT v_has_id_substance THEN
      RETURN true;
    END IF;
  END IF;

  RETURN false;
END;
$$;

-- 2. Helper penilai kelengkapan 1 baris active_ingredients (selaras dengan inspectIngredientCompleteness)
CREATE OR REPLACE FUNCTION public.is_prewarm_ingredient_incomplete(
  p_clinical_synced_at timestamptz,
  p_monograph_schema_version integer,
  p_pregnancy_profile jsonb,
  p_lactation_profile jsonb,
  p_indications text,
  p_adult_dosing text,
  p_refresh_incomplete boolean DEFAULT true,
  p_stale_days integer DEFAULT 180,
  p_target_schema_version integer DEFAULT 2
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
  v_fda jsonb;
  v_fda_format text;
  v_lact_source text;
  v_lact_status text;
  v_lact_summary text;
  v_has_lactmed_ref boolean;
  v_non_tga_statement text;
BEGIN
  -- 1. Belum pernah tersinkron atau kedaluwarsa (> stale_days)
  IF p_clinical_synced_at IS NULL THEN
    RETURN true;
  END IF;

  IF p_clinical_synced_at < now() - make_interval(days => GREATEST(1, coalesce(p_stale_days, 180))) THEN
    RETURN true;
  END IF;

  IF NOT coalesce(p_refresh_incomplete, true) THEN
    RETURN false;
  END IF;

  -- 2. Versi skema monografi masih lama (mis. v1 < v2)
  IF coalesce(p_monograph_schema_version, 1) < GREATEST(1, coalesce(p_target_schema_version, 2)) THEN
    RETURN true;
  END IF;

  -- 3. Struktur FDA Pregnancy (pregnancy_profile.fda) belum valid
  IF p_pregnancy_profile IS NULL OR jsonb_typeof(p_pregnancy_profile) <> 'object' THEN
    RETURN true;
  END IF;

  v_fda := p_pregnancy_profile -> 'fda';
  IF v_fda IS NULL OR jsonb_typeof(v_fda) <> 'object' THEN
    RETURN true;
  END IF;

  v_fda_format := lower(trim(coalesce(v_fda ->> 'format', '')));
  IF v_fda_format NOT IN ('legacy_letter', 'pllr', 'unavailable') THEN
    RETURN true;
  END IF;

  -- 4. Profil menyusui / LactMed belum lengkap
  IF p_lactation_profile IS NULL OR jsonb_typeof(p_lactation_profile) <> 'object' THEN
    RETURN true;
  END IF;

  v_lact_source := lower(trim(coalesce(p_lactation_profile ->> 'source', '')));
  v_lact_status := lower(trim(coalesce(p_lactation_profile ->> 'status', '')));
  v_lact_summary := trim(regexp_replace(coalesce(p_lactation_profile ->> 'summary', ''), '\s+', ' ', 'g'));

  IF v_lact_source NOT IN ('lactmed', 'openfda', 'unavailable') OR v_lact_status = '' THEN
    RETURN true;
  END IF;

  IF v_lact_source IN ('lactmed', 'openfda') AND (
    v_lact_summary = ''
    OR lower(v_lact_summary) = 'informasi tidak tersedia pada referensi'
  ) THEN
    RETURN true;
  END IF;

  v_has_lactmed_ref :=
    trim(coalesce(p_lactation_profile ->> 'accession_id', '')) <> ''
    OR trim(coalesce(p_lactation_profile ->> 'lactmed_url', '')) <> ''
    OR coalesce(p_lactation_profile ->> 'url', '') ~* 'ncbi\.nlm\.nih\.gov/books/NBK';

  IF v_has_lactmed_ref AND v_lact_source <> 'lactmed' THEN
    RETURN true;
  END IF;

  -- 5. Masih mengandung boilerplate konsumen OTC tanpa substansi klinis
  v_non_tga_statement := CASE
    WHEN lower(coalesce(p_pregnancy_profile ->> 'source', '')) NOT LIKE '%tga%'
      THEN p_pregnancy_profile ->> 'safety_statement'
    ELSE NULL
  END;

  IF public.is_prewarm_otc_boilerplate(v_fda ->> 'raw_text')
    OR public.is_prewarm_otc_boilerplate(v_fda ->> 'risk_summary_id')
    OR public.is_prewarm_otc_boilerplate(p_pregnancy_profile ->> 'openfda_summary')
    OR public.is_prewarm_otc_boilerplate(v_non_tga_statement)
    OR public.is_prewarm_otc_boilerplate(p_lactation_profile ->> 'raw_text')
    OR public.is_prewarm_otc_boilerplate(p_lactation_profile ->> 'summary')
    OR public.is_prewarm_otc_boilerplate(p_indications)
    OR public.is_prewarm_otc_boilerplate(p_adult_dosing)
  THEN
    RETURN true;
  END IF;

  RETURN false;
END;
$$;

-- 3. RPC utama: hanya mengembalikan `p_limit` kandidat incomplete berurutan + `total_incomplete`
CREATE OR REPLACE FUNCTION public.get_prewarm_candidates(
  p_priority text DEFAULT 'all',
  p_limit integer DEFAULT 3,
  p_refresh_incomplete boolean DEFAULT true,
  p_stale_days integer DEFAULT 180,
  p_target_schema_version integer DEFAULT 2,
  p_popular_entries jsonb DEFAULT '[]'::jsonb
)
RETURNS TABLE (
  total_incomplete integer,
  tier text,
  query_name text,
  linked_brand_count integer,
  ingredient_id uuid
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH params AS (
    SELECT
      CASE lower(trim(coalesce(p_priority, 'all')))
        WHEN 'linked' THEN 'linked'
        WHEN 'popular' THEN 'popular'
        ELSE 'all'
      END AS priority_mode,
      LEAST(GREATEST(coalesce(p_limit, 3), 1), 200) AS row_limit,
      coalesce(p_refresh_incomplete, true) AS refresh_incomplete,
      GREATEST(1, coalesce(p_stale_days, 180)) AS stale_days,
      GREATEST(1, coalesce(p_target_schema_version, 2)) AS target_schema_version
  ),
  linked_counts AS (
    SELECT
      pi.ingredient_id,
      COUNT(*)::integer AS brand_count
    FROM public.product_ingredients pi
    GROUP BY pi.ingredient_id
  ),
  linked_all AS (
    SELECT
      ai.id,
      lower(ai.slug) AS slug_lower,
      ai.inn_name,
      lc.brand_count,
      public.is_prewarm_ingredient_incomplete(
        ai.clinical_synced_at,
        ai.monograph_schema_version,
        ai.pregnancy_profile,
        ai.lactation_profile,
        ai.indications,
        ai.adult_dosing,
        p.refresh_incomplete,
        p.stale_days,
        p.target_schema_version
      ) AS is_incomplete
    FROM public.active_ingredients ai
    JOIN linked_counts lc ON lc.ingredient_id = ai.id
    CROSS JOIN params p
    WHERE p.priority_mode IN ('linked', 'all')
      AND lc.brand_count > 0
  ),
  popular_input AS (
    SELECT
      coalesce((elem ->> 'ord')::integer, ordinality::integer) AS ord,
      trim(coalesce(elem ->> 'query_name', '')) AS raw_query_name,
      lower(trim(coalesce(elem ->> 'raw_slug', ''))) AS raw_slug,
      lower(trim(coalesce(elem ->> 'canonical_slug', ''))) AS canonical_slug,
      lower(trim(coalesce(elem ->> 'inn_lower', ''))) AS inn_lower,
      lower(trim(coalesce(elem ->> 'usan_lower', ''))) AS usan_lower
    FROM params p
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE
        WHEN jsonb_typeof(coalesce(p_popular_entries, '[]'::jsonb)) = 'array'
          THEN coalesce(p_popular_entries, '[]'::jsonb)
        ELSE '[]'::jsonb
      END
    ) WITH ORDINALITY AS t(elem, ordinality)
    WHERE p.priority_mode IN ('popular', 'all')
      AND trim(coalesce(elem ->> 'query_name', '')) <> ''
  ),
  popular_matched AS (
    SELECT
      pi_in.ord,
      pi_in.raw_query_name,
      pi_in.raw_slug,
      pi_in.canonical_slug,
      matched.id AS matched_id,
      matched.inn_name AS matched_inn_name,
      coalesce(lc.brand_count, 0) AS brand_count,
      CASE
        WHEN matched.id IS NULL THEN true
        ELSE public.is_prewarm_ingredient_incomplete(
          matched.clinical_synced_at,
          matched.monograph_schema_version,
          matched.pregnancy_profile,
          matched.lactation_profile,
          matched.indications,
          matched.adult_dosing,
          p.refresh_incomplete,
          p.stale_days,
          p.target_schema_version
        )
      END AS is_incomplete
    FROM popular_input pi_in
    CROSS JOIN params p
    LEFT JOIN LATERAL (
      SELECT
        ai.id,
        ai.inn_name,
        ai.clinical_synced_at,
        ai.monograph_schema_version,
        ai.pregnancy_profile,
        ai.lactation_profile,
        ai.indications,
        ai.adult_dosing
      FROM public.active_ingredients ai
      WHERE
        (pi_in.raw_slug <> '' AND lower(ai.slug) = pi_in.raw_slug)
        OR (pi_in.canonical_slug <> '' AND lower(ai.slug) = pi_in.canonical_slug)
        OR lower(ai.inn_name) = lower(pi_in.raw_query_name)
        OR lower(coalesce(ai.usan_name, '')) = lower(pi_in.raw_query_name)
        OR (pi_in.inn_lower <> '' AND (lower(ai.inn_name) = pi_in.inn_lower OR lower(coalesce(ai.usan_name, '')) = pi_in.inn_lower))
        OR (pi_in.usan_lower <> '' AND (lower(ai.inn_name) = pi_in.usan_lower OR lower(coalesce(ai.usan_name, '')) = pi_in.usan_lower))
        OR EXISTS (
          SELECT 1
          FROM public.ingredient_synonyms s
          WHERE s.ingredient_id = ai.id
            AND lower(s.synonym_term) = lower(pi_in.raw_query_name)
        )
      ORDER BY
        CASE
          WHEN pi_in.raw_slug <> '' AND lower(ai.slug) = pi_in.raw_slug THEN 1
          WHEN pi_in.canonical_slug <> '' AND lower(ai.slug) = pi_in.canonical_slug THEN 2
          WHEN lower(ai.inn_name) = lower(pi_in.raw_query_name) THEN 3
          WHEN lower(coalesce(ai.usan_name, '')) = lower(pi_in.raw_query_name) THEN 4
          WHEN pi_in.inn_lower <> '' AND lower(ai.inn_name) = pi_in.inn_lower THEN 5
          WHEN pi_in.inn_lower <> '' AND lower(coalesce(ai.usan_name, '')) = pi_in.inn_lower THEN 6
          WHEN pi_in.usan_lower <> '' AND lower(ai.inn_name) = pi_in.usan_lower THEN 7
          WHEN pi_in.usan_lower <> '' AND lower(coalesce(ai.usan_name, '')) = pi_in.usan_lower THEN 8
          ELSE 9
        END ASC,
        ai.inn_name ASC,
        ai.id ASC
      LIMIT 1
    ) matched ON true
    LEFT JOIN linked_counts lc ON lc.ingredient_id = matched.id
  ),
  popular_deduped AS (
    SELECT
      pm.*,
      row_number() OVER (
        PARTITION BY coalesce(pm.matched_id::text, 'slug:' || coalesce(NULLIF(pm.canonical_slug, ''), pm.raw_slug))
        ORDER BY pm.ord ASC
      ) AS dedup_rn
    FROM popular_matched pm
    CROSS JOIN params p
    WHERE NOT (
      p.priority_mode = 'all'
      AND (
        (pm.matched_id IS NOT NULL AND EXISTS (SELECT 1 FROM linked_all la WHERE la.id = pm.matched_id))
        OR (
          pm.matched_id IS NULL
          AND EXISTS (
            SELECT 1
            FROM linked_all la
            WHERE (pm.canonical_slug <> '' AND la.slug_lower = pm.canonical_slug)
              OR (pm.raw_slug <> '' AND la.slug_lower = pm.raw_slug)
          )
        )
      )
    )
  ),
  popular_final AS (
    SELECT *
    FROM popular_deduped
    WHERE dedup_rn = 1
  ),
  remaining_incomplete AS (
    SELECT
      ai.id,
      ai.inn_name,
      coalesce(lc.brand_count, 0) AS brand_count
    FROM public.active_ingredients ai
    CROSS JOIN params p
    LEFT JOIN linked_counts lc ON lc.ingredient_id = ai.id
    WHERE p.priority_mode = 'all'
      AND NOT EXISTS (SELECT 1 FROM linked_all la WHERE la.id = ai.id)
      AND NOT EXISTS (SELECT 1 FROM popular_final pf WHERE pf.matched_id = ai.id)
      AND public.is_prewarm_ingredient_incomplete(
        ai.clinical_synced_at,
        ai.monograph_schema_version,
        ai.pregnancy_profile,
        ai.lactation_profile,
        ai.indications,
        ai.adult_dosing,
        p.refresh_incomplete,
        p.stale_days,
        p.target_schema_version
      )
  ),
  combined_incomplete AS (
    SELECT
      1 AS tier_rank,
      'linked'::text AS tier,
      la.inn_name AS query_name,
      la.brand_count AS linked_brand_count,
      la.id AS ingredient_id,
      la.brand_count AS sort_brand_desc,
      0 AS sort_ord_asc,
      lower(la.inn_name) AS sort_name_lower,
      la.inn_name AS sort_name_exact
    FROM linked_all la
    WHERE la.is_incomplete

    UNION ALL

    SELECT
      2 AS tier_rank,
      'popular'::text AS tier,
      coalesce(pf.matched_inn_name, pf.raw_query_name) AS query_name,
      pf.brand_count AS linked_brand_count,
      pf.matched_id AS ingredient_id,
      0 AS sort_brand_desc,
      pf.ord AS sort_ord_asc,
      lower(coalesce(pf.matched_inn_name, pf.raw_query_name)) AS sort_name_lower,
      coalesce(pf.matched_inn_name, pf.raw_query_name) AS sort_name_exact
    FROM popular_final pf
    WHERE pf.is_incomplete

    UNION ALL

    SELECT
      3 AS tier_rank,
      'remaining'::text AS tier,
      ri.inn_name AS query_name,
      ri.brand_count AS linked_brand_count,
      ri.id AS ingredient_id,
      0 AS sort_brand_desc,
      0 AS sort_ord_asc,
      lower(ri.inn_name) AS sort_name_lower,
      ri.inn_name AS sort_name_exact
    FROM remaining_incomplete ri
  ),
  counted AS (
    SELECT
      COUNT(*) OVER ()::integer AS total_incomplete,
      ci.tier,
      ci.query_name,
      ci.linked_brand_count,
      ci.ingredient_id,
      ci.tier_rank,
      ci.sort_brand_desc,
      ci.sort_ord_asc,
      ci.sort_name_lower,
      ci.sort_name_exact
    FROM combined_incomplete ci
  )
  SELECT
    c.total_incomplete,
    c.tier,
    c.query_name,
    c.linked_brand_count,
    c.ingredient_id
  FROM counted c
  ORDER BY
    c.tier_rank ASC,
    c.sort_brand_desc DESC,
    c.sort_ord_asc ASC,
    c.sort_name_lower ASC,
    c.sort_name_exact ASC,
    c.ingredient_id ASC NULLS LAST
  LIMIT (SELECT row_limit FROM params);
$$;

-- 4. Kunci izin eksekusi: hanya service_role (server/cron/CLI admin)
REVOKE ALL ON FUNCTION public.is_prewarm_otc_boilerplate(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_prewarm_otc_boilerplate(text) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_prewarm_otc_boilerplate(text) TO service_role;

REVOKE ALL ON FUNCTION public.is_prewarm_ingredient_incomplete(
  timestamptz, integer, jsonb, jsonb, text, text, boolean, integer, integer
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_prewarm_ingredient_incomplete(
  timestamptz, integer, jsonb, jsonb, text, text, boolean, integer, integer
) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_prewarm_ingredient_incomplete(
  timestamptz, integer, jsonb, jsonb, text, text, boolean, integer, integer
) TO service_role;

REVOKE ALL ON FUNCTION public.get_prewarm_candidates(
  text, integer, boolean, integer, integer, jsonb
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_prewarm_candidates(
  text, integer, boolean, integer, integer, jsonb
) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_prewarm_candidates(
  text, integer, boolean, integer, integer, jsonb
) TO service_role;
