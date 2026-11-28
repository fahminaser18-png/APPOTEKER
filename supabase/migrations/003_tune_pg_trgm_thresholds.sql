-- ============================================================================
-- Appoteker — 003_tune_pg_trgm_thresholds.sql
-- Penyesuaian threshold pg_trgm pada search_drugs_by_brand & search_drugs_by_generic
-- agar typo 1 huruf pada nama merek/generik pendek atau multi-kata
-- (mis. "Actfed" -> "ACTIFED (Sirup Kuning / Reguler)", "Adna" -> "ADONA",
-- "Sanml" -> "Sanmol 500 mg") tetap tertangkap menggunakan indeks GIN pg_trgm.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.search_drugs_by_brand(
  p_query text,
  p_limit integer DEFAULT 20
)
RETURNS TABLE (
  id uuid,
  slug text,
  source_type text,
  brand_name text,
  is_generic_branded boolean,
  manufacturer text,
  dosage_form text,
  packaging text,
  nie_bpom text,
  registration_status text,
  similarity_score real,
  ingredients jsonb
)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = public, extensions
AS $$
DECLARE
  v_q text := trim(regexp_replace(coalesce(p_query, ''), '\s+', ' ', 'g'));
  v_q_lower text := lower(v_q);
  v_limit integer := greatest(1, least(coalesce(p_limit, 20), 50));
BEGIN
  IF char_length(v_q) < 2 THEN
    RETURN;
  END IF;

  -- Untuk kueri >= 4 huruf, turunkan threshold pg_trgm secara lokal di transaksi
  -- agar typo 1 huruf (mis. Actfed -> ACTIFED, Adna -> ADONA, Sanml -> Sanmol) tertangkap
  -- sambil tetap memanfaatkan indeks GIN gin_trgm_ops.
  IF char_length(v_q) >= 4 THEN
    PERFORM set_config('pg_trgm.similarity_threshold', '0.2', true);
    PERFORM set_config('pg_trgm.word_similarity_threshold', '0.35', true);
  END IF;

  RETURN QUERY
  WITH matched_products AS (
    SELECT
      dp.id,
      dp.slug,
      dp.source_type,
      dp.brand_name,
      dp.is_generic_branded,
      dp.manufacturer,
      dp.dosage_form,
      dp.packaging,
      dp.nie_bpom,
      dp.registration_status,
      greatest(
        similarity(lower(dp.brand_name), v_q_lower),
        word_similarity(v_q_lower, lower(dp.brand_name))
      )::real AS sim_score,
      (lower(dp.brand_name) = v_q_lower) AS is_exact,
      (lower(dp.brand_name) LIKE (v_q_lower || '%')) AS is_prefix
    FROM public.drug_products dp
    WHERE
      dp.brand_name % v_q
      OR v_q <% dp.brand_name
      OR dp.brand_name ILIKE ('%' || v_q || '%')
  )
  SELECT
    mp.id,
    mp.slug,
    mp.source_type,
    mp.brand_name,
    mp.is_generic_branded,
    mp.manufacturer,
    mp.dosage_form,
    mp.packaging,
    mp.nie_bpom,
    mp.registration_status,
    mp.sim_score AS similarity_score,
    coalesce(
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'id', ai.id,
            'slug', ai.slug,
            'inn_name', ai.inn_name,
            'usan_name', ai.usan_name,
            'strength_value', pi.strength_value,
            'strength_unit', pi.strength_unit,
            'pregnancy_category', ai.pregnancy_profile ->> 'category',
            'has_clinical_profile', (ai.clinical_synced_at IS NOT NULL OR ai.indications IS NOT NULL)
          )
          ORDER BY ai.inn_name ASC
        )
        FROM public.product_ingredients pi
        JOIN public.active_ingredients ai ON ai.id = pi.ingredient_id
        WHERE pi.product_id = mp.id
      ),
      '[]'::jsonb
    ) AS ingredients
  FROM matched_products mp
  ORDER BY
    mp.is_exact DESC,
    mp.is_prefix DESC,
    mp.sim_score DESC,
    CASE mp.source_type
      WHEN 'admin_verified' THEN 0
      WHEN 'indeks_obat_2021' THEN 1
      ELSE 2
    END ASC,
    mp.brand_name ASC
  LIMIT v_limit;
END;
$$;

GRANT EXECUTE ON FUNCTION public.search_drugs_by_brand(text, integer) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.search_drugs_by_generic(
  p_query text,
  p_limit integer DEFAULT 20
)
RETURNS TABLE (
  id uuid,
  slug text,
  inn_name text,
  usan_name text,
  rxcui text,
  atc_code text,
  drug_class text,
  pregnancy_profile jsonb,
  lactation_profile jsonb,
  clinical_synced_at timestamptz,
  needs_review boolean,
  matched_term text,
  matched_via text,
  similarity_score real,
  synonyms jsonb
)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = public, extensions
AS $$
DECLARE
  v_q text := trim(regexp_replace(coalesce(p_query, ''), '\s+', ' ', 'g'));
  v_q_lower text := lower(v_q);
  v_limit integer := greatest(1, least(coalesce(p_limit, 20), 50));
BEGIN
  IF char_length(v_q) < 2 THEN
    RETURN;
  END IF;

  IF char_length(v_q) >= 4 THEN
    PERFORM set_config('pg_trgm.similarity_threshold', '0.2', true);
    PERFORM set_config('pg_trgm.word_similarity_threshold', '0.35', true);
  END IF;

  RETURN QUERY
  WITH raw_candidates AS (
    SELECT
      ai.id AS ingredient_id,
      ai.inn_name AS matched_term,
      'inn_name'::text AS matched_via,
      0 AS via_priority,
      greatest(
        similarity(lower(ai.inn_name), v_q_lower),
        word_similarity(v_q_lower, lower(ai.inn_name))
      )::real AS sim_score,
      (lower(ai.inn_name) = v_q_lower) AS is_exact,
      (lower(ai.inn_name) LIKE (v_q_lower || '%')) AS is_prefix
    FROM public.active_ingredients ai
    WHERE
      ai.inn_name % v_q
      OR v_q <% ai.inn_name
      OR ai.inn_name ILIKE ('%' || v_q || '%')

    UNION ALL

    SELECT
      ai.id AS ingredient_id,
      ai.usan_name AS matched_term,
      'usan_name'::text AS matched_via,
      1 AS via_priority,
      greatest(
        similarity(lower(ai.usan_name), v_q_lower),
        word_similarity(v_q_lower, lower(ai.usan_name))
      )::real AS sim_score,
      (lower(ai.usan_name) = v_q_lower) AS is_exact,
      (lower(ai.usan_name) LIKE (v_q_lower || '%')) AS is_prefix
    FROM public.active_ingredients ai
    WHERE
      ai.usan_name IS NOT NULL
      AND (
        ai.usan_name % v_q
        OR v_q <% ai.usan_name
        OR ai.usan_name ILIKE ('%' || v_q || '%')
      )

    UNION ALL

    SELECT
      syn.ingredient_id,
      syn.synonym_term AS matched_term,
      'synonym'::text AS matched_via,
      2 AS via_priority,
      greatest(
        similarity(lower(syn.synonym_term), v_q_lower),
        word_similarity(v_q_lower, lower(syn.synonym_term))
      )::real AS sim_score,
      (lower(syn.synonym_term) = v_q_lower) AS is_exact,
      (lower(syn.synonym_term) LIKE (v_q_lower || '%')) AS is_prefix
    FROM public.ingredient_synonyms syn
    WHERE
      syn.synonym_term % v_q
      OR v_q <% syn.synonym_term
      OR syn.synonym_term ILIKE ('%' || v_q || '%')
  ),
  best_per_ingredient AS (
    SELECT DISTINCT ON (rc.ingredient_id)
      rc.ingredient_id,
      rc.matched_term,
      rc.matched_via,
      rc.sim_score,
      rc.is_exact,
      rc.is_prefix,
      rc.via_priority
    FROM raw_candidates rc
    ORDER BY
      rc.ingredient_id,
      rc.is_exact DESC,
      rc.is_prefix DESC,
      rc.sim_score DESC,
      rc.via_priority ASC
  )
  SELECT
    ai.id,
    ai.slug,
    ai.inn_name,
    ai.usan_name,
    ai.rxcui,
    ai.atc_code,
    ai.drug_class,
    ai.pregnancy_profile,
    ai.lactation_profile,
    ai.clinical_synced_at,
    ai.needs_review,
    b.matched_term,
    b.matched_via,
    b.sim_score AS similarity_score,
    coalesce(
      (
        SELECT jsonb_agg(s.synonym_term ORDER BY s.synonym_term ASC)
        FROM public.ingredient_synonyms s
        WHERE s.ingredient_id = ai.id
      ),
      '[]'::jsonb
    ) AS synonyms
  FROM best_per_ingredient b
  JOIN public.active_ingredients ai ON ai.id = b.ingredient_id
  ORDER BY
    b.is_exact DESC,
    b.is_prefix DESC,
    b.sim_score DESC,
    b.via_priority ASC,
    ai.inn_name ASC
  LIMIT v_limit;
END;
$$;

GRANT EXECUTE ON FUNCTION public.search_drugs_by_generic(text, integer) TO anon, authenticated, service_role;
