-- ============================================================================
-- Appoteker — 004_tighten_search_precision.sql
-- Perbaikan presisi pencarian fuzzy Mode Merek & Mode Generik:
-- 1. Menambahkan fungsi pure PL/pgSQL Levenshtein (clinical_levenshtein &
--    clinical_best_edit_distance) tanpa bergantung ekstensi eksternal tambahan.
-- 2. Menaikkan floor similarity pg_trgm (0.20 -> 0.30) + validasi jarak edit
--    terhadap panjang kata agar noise akhiran/awalan pendek (seperti "-mol",
--    "-tamol", "-racetam", "para-") tidak lolos.
-- 3. Menerapkan dominant-match pruning: bila sudah ada kecocokan persis
--    (exact / sinonim) atau typo sangat dekat (<= 2 huruf / sim >= 0.60),
--    hasil ekor berskor rendah langsung dipangkas.
-- 4. Tetap menangkap typo wajar 1-2 huruf ("Actfed" -> ACTIFED, "Adna" -> ADONA,
--    "Mounjro" -> MOUNJARO, "paracetmol"/"parasetmol" -> Paracetamol).
-- ============================================================================

-- 1. Pure PL/pgSQL Levenshtein edit distance (dibatasi aman untuk string pendek/sedang)
CREATE OR REPLACE FUNCTION public.clinical_levenshtein(
  p_a text,
  p_b text
)
RETURNS integer
LANGUAGE plpgsql
IMMUTABLE
STRICT
AS $$
DECLARE
  v_a text := lower(p_a);
  v_b text := lower(p_b);
  v_len_a integer := char_length(v_a);
  v_len_b integer := char_length(v_b);
  v_prev integer[];
  v_curr integer[];
  v_i integer;
  v_j integer;
  v_cost integer;
  v_ch_a text;
BEGIN
  IF v_a = v_b THEN
    RETURN 0;
  END IF;
  IF v_len_a = 0 THEN
    RETURN v_len_b;
  END IF;
  IF v_len_b = 0 THEN
    RETURN v_len_a;
  END IF;

  -- Jalur cepat bila selisih panjang sudah terlalu jauh untuk typo klinis
  IF abs(v_len_a - v_len_b) > 8 OR v_len_a > 80 OR v_len_b > 80 THEN
    RETURN greatest(v_len_a, v_len_b);
  END IF;

  v_prev := ARRAY[]::integer[];
  FOR v_j IN 0..v_len_b LOOP
    v_prev[v_j + 1] := v_j;
  END LOOP;

  FOR v_i IN 1..v_len_a LOOP
    v_curr := ARRAY[v_i];
    v_ch_a := substr(v_a, v_i, 1);
    FOR v_j IN 1..v_len_b LOOP
      IF v_ch_a = substr(v_b, v_j, 1) THEN
        v_cost := 0;
      ELSE
        v_cost := 1;
      END IF;

      v_curr[v_j + 1] := least(
        v_prev[v_j + 1] + 1,      -- deletion
        v_curr[v_j] + 1,          -- insertion
        v_prev[v_j] + v_cost      -- substitution
      );
    END LOOP;
    v_prev := v_curr;
  END LOOP;

  RETURN v_prev[v_len_b + 1];
END;
$$;

-- 2. Evaluasi jarak edit terbaik antara kueri dan string target (full string & per-token)
CREATE OR REPLACE FUNCTION public.clinical_match_metrics(
  p_query text,
  p_target text
)
RETURNS TABLE (
  is_exact boolean,
  is_word_exact boolean,
  is_prefix boolean,
  best_edit_dist integer,
  matched_span_len integer
)
LANGUAGE plpgsql
IMMUTABLE
STRICT
AS $$
DECLARE
  v_q text := lower(trim(regexp_replace(p_query, '\s+', ' ', 'g')));
  v_t text := lower(trim(regexp_replace(p_target, '\s+', ' ', 'g')));
  v_q_compact text := regexp_replace(v_q, '[^a-z0-9]+', '', 'g');
  v_t_compact text := regexp_replace(v_t, '[^a-z0-9]+', '', 'g');
  v_has_space boolean := position(' ' in v_q) > 0;
  v_tokens text[];
  v_tok text;
  v_dist integer;
  v_best_dist integer;
  v_best_span integer;
  v_exact boolean;
  v_word_exact boolean := false;
  v_prefix boolean;
  v_q_words text[];
  v_q_word_count integer;
  v_idx integer;
  v_window text;
BEGIN
  v_exact := (v_t = v_q) OR (NOT v_has_space AND char_length(v_q_compact) >= 2 AND v_t_compact = v_q_compact);
  v_prefix := (v_t LIKE (v_q || '%'));

  v_best_dist := public.clinical_levenshtein(v_q, v_t);
  v_best_span := greatest(char_length(v_q), char_length(v_t));

  IF NOT v_has_space THEN
    -- Cek kecocokan compact untuk nama bertanda hubung (mis. "acthib" -> "act-hib")
    IF v_t_compact <> v_t AND char_length(v_q_compact) >= 4 THEN
      v_dist := public.clinical_levenshtein(v_q_compact, v_t_compact);
      IF v_dist < v_best_dist THEN
        v_best_dist := v_dist;
        v_best_span := greatest(char_length(v_q_compact), char_length(v_t_compact));
      END IF;
    END IF;

    v_tokens := regexp_split_to_array(v_t, '[^a-z0-9]+');
    FOREACH v_tok IN ARRAY v_tokens LOOP
      IF char_length(v_tok) < 2 THEN
        CONTINUE;
      END IF;
      IF v_tok = v_q THEN
        v_word_exact := true;
        v_best_dist := 0;
        v_best_span := char_length(v_q);
      END IF;
      IF v_tok LIKE (v_q || '%') THEN
        v_prefix := true;
      END IF;
      IF char_length(v_tok) >= 3 THEN
        v_dist := public.clinical_levenshtein(v_q, v_tok);
        IF v_dist < v_best_dist THEN
          v_best_dist := v_dist;
          v_best_span := greatest(char_length(v_q), char_length(v_tok));
        END IF;
      END IF;
    END LOOP;
  ELSE
    -- Kueri multi-kata: evaluasi jendela kata berurutan
    v_q_words := regexp_split_to_array(v_q, '\s+');
    v_q_word_count := array_length(v_q_words, 1);
    v_tokens := regexp_split_to_array(regexp_replace(v_t, '[^a-z0-9]+', ' ', 'g'), '\s+');
    IF v_q_word_count IS NOT NULL AND array_length(v_tokens, 1) >= v_q_word_count THEN
      FOR v_idx IN 1..(array_length(v_tokens, 1) - v_q_word_count + 1) LOOP
        v_window := array_to_string(v_tokens[v_idx:(v_idx + v_q_word_count - 1)], ' ');
        IF v_window = v_q THEN
          v_word_exact := true;
          v_best_dist := 0;
          v_best_span := char_length(v_q);
        END IF;
        IF v_window LIKE (v_q || '%') THEN
          v_prefix := true;
        END IF;
        v_dist := public.clinical_levenshtein(v_q, v_window);
        IF v_dist < v_best_dist THEN
          v_best_dist := v_dist;
          v_best_span := greatest(char_length(v_q), char_length(v_window));
        END IF;
      END LOOP;
    END IF;
  END IF;

  RETURN QUERY SELECT v_exact, v_word_exact, v_prefix, v_best_dist, v_best_span;
END;
$$;

-- 3. Aturan kelayakan kecocokan klinis (exact / prefix / typo terukur berdasarkan panjang & Levenshtein)
CREATE OR REPLACE FUNCTION public.clinical_is_eligible_match(
  p_query_len integer,
  p_is_exact boolean,
  p_is_word_exact boolean,
  p_is_prefix boolean,
  p_edit_dist integer,
  p_span_len integer,
  p_sim_score real
)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
AS $$
BEGIN
  IF p_is_exact OR p_is_word_exact OR p_is_prefix THEN
    RETURN true;
  END IF;

  -- Kueri 2-3 huruf wajib exact atau prefix (mencegah noise fuzzy liar)
  IF p_query_len < 4 THEN
    RETURN false;
  END IF;

  -- Kueri 4-6 huruf (mis. Actfed -> ACTIFED, Adna -> ADONA, Sanml -> Sanmol):
  -- maks 1 edit, selisih panjang <= 1, similarity >= 0.35
  IF p_query_len <= 6 THEN
    RETURN p_edit_dist <= 1
      AND abs(p_span_len - p_query_len) <= 1
      AND p_sim_score >= 0.35;
  END IF;

  -- Kueri >= 7 huruf (mis. paracetmol -> Paracetamol, Mounjro -> MOUNJARO):
  -- maks 2 edit, rasio edit <= 0.28, selisih panjang <= 2, similarity >= 0.35
  RETURN p_edit_dist <= 2
    AND abs(p_span_len - p_query_len) <= 2
    AND p_span_len > 0
    AND (p_edit_dist::real / p_span_len::real) <= 0.28
    AND p_sim_score >= 0.35;
END;
$$;

GRANT EXECUTE ON FUNCTION public.clinical_levenshtein(text, text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.clinical_match_metrics(text, text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.clinical_is_eligible_match(integer, boolean, boolean, boolean, integer, integer, real) TO anon, authenticated, service_role;

-- 4. Perketat RPC Mode Merek (search_drugs_by_brand)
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
  v_q_len integer := char_length(v_q_lower);
  v_limit integer := greatest(1, least(coalesce(p_limit, 20), 50));
BEGIN
  IF v_q_len < 2 THEN
    RETURN;
  END IF;

  -- Floor pg_trgm diperketat dari 0.20 -> 0.30 untuk recall GIN index yang bersih
  IF v_q_len >= 4 THEN
    PERFORM set_config('pg_trgm.similarity_threshold', '0.3', true);
    PERFORM set_config('pg_trgm.word_similarity_threshold', '0.35', true);
  END IF;

  RETURN QUERY
  WITH candidate_products AS (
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
      m.is_exact,
      m.is_word_exact,
      m.is_prefix,
      m.best_edit_dist,
      m.matched_span_len
    FROM public.drug_products dp
    CROSS JOIN LATERAL public.clinical_match_metrics(v_q_lower, dp.brand_name) m
    WHERE
      dp.brand_name % v_q
      OR v_q <% dp.brand_name
      OR dp.brand_name ILIKE ('%' || v_q || '%')
  ),
  eligible_products AS (
    SELECT *
    FROM candidate_products cp
    WHERE public.clinical_is_eligible_match(
      v_q_len,
      cp.is_exact,
      cp.is_word_exact,
      cp.is_prefix,
      cp.best_edit_dist,
      cp.matched_span_len,
      cp.sim_score
    )
  ),
  summary_stats AS (
    SELECT
      bool_or(ep.is_exact OR ep.is_word_exact OR ep.is_prefix) AS has_direct_match,
      min(ep.best_edit_dist) AS min_edit_dist,
      max(ep.sim_score) AS top_sim
    FROM eligible_products ep
  ),
  pruned_products AS (
    SELECT ep.*
    FROM eligible_products ep
    CROSS JOIN summary_stats ss
    WHERE
      CASE
        -- Bila sudah ada exact / token exact / prefix match, pangkas noise fuzzy ekor
        WHEN ss.has_direct_match THEN
          (ep.is_exact OR ep.is_word_exact OR ep.is_prefix)
        -- Bila sudah ada kecocokan typo dominan (<= 2 huruf / sim >= 0.60), pangkas ekor lemah
        WHEN ss.min_edit_dist <= 1 OR (ss.min_edit_dist <= 2 AND ss.top_sim >= 0.60) THEN
          (
            ep.best_edit_dist <= least(2, ss.min_edit_dist + 1)
            AND ep.sim_score >= greatest(0.35, ss.top_sim - 0.15)
          )
        ELSE true
      END
  )
  SELECT
    pp.id,
    pp.slug,
    pp.source_type,
    pp.brand_name,
    pp.is_generic_branded,
    pp.manufacturer,
    pp.dosage_form,
    pp.packaging,
    pp.nie_bpom,
    pp.registration_status,
    pp.sim_score AS similarity_score,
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
            'pregnancy_category', CASE
              WHEN coalesce(ai.pregnancy_profile ->> 'source', '') ILIKE '%tga%'
                THEN nullif(trim(coalesce(ai.pregnancy_profile ->> 'category', '')), '')
              ELSE NULL
            END,
            'has_clinical_profile', (ai.clinical_synced_at IS NOT NULL OR ai.indications IS NOT NULL)
          )
          ORDER BY ai.inn_name ASC
        )
        FROM public.product_ingredients pi
        JOIN public.active_ingredients ai ON ai.id = pi.ingredient_id
        WHERE pi.product_id = pp.id
      ),
      '[]'::jsonb
    ) AS ingredients
  FROM pruned_products pp
  ORDER BY
    pp.is_exact DESC,
    pp.is_word_exact DESC,
    pp.is_prefix DESC,
    pp.best_edit_dist ASC,
    pp.sim_score DESC,
    CASE pp.source_type
      WHEN 'admin_verified' THEN 0
      WHEN 'indeks_obat_2021' THEN 1
      ELSE 2
    END ASC,
    pp.brand_name ASC
  LIMIT v_limit;
END;
$$;

GRANT EXECUTE ON FUNCTION public.search_drugs_by_brand(text, integer) TO anon, authenticated, service_role;

-- 5. Perketat RPC Mode Generik (search_drugs_by_generic)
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
  v_q_len integer := char_length(v_q_lower);
  v_limit integer := greatest(1, least(coalesce(p_limit, 20), 50));
BEGIN
  IF v_q_len < 2 THEN
    RETURN;
  END IF;

  -- Floor pg_trgm diperketat dari 0.20 -> 0.30 untuk mencegah noise akhiran "-mol" / "-tamol"
  IF v_q_len >= 4 THEN
    PERFORM set_config('pg_trgm.similarity_threshold', '0.3', true);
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
      m.is_exact,
      m.is_word_exact,
      m.is_prefix,
      m.best_edit_dist,
      m.matched_span_len
    FROM public.active_ingredients ai
    CROSS JOIN LATERAL public.clinical_match_metrics(v_q_lower, ai.inn_name) m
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
      m.is_exact,
      m.is_word_exact,
      m.is_prefix,
      m.best_edit_dist,
      m.matched_span_len
    FROM public.active_ingredients ai
    CROSS JOIN LATERAL public.clinical_match_metrics(v_q_lower, ai.usan_name) m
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
      m.is_exact,
      m.is_word_exact,
      m.is_prefix,
      m.best_edit_dist,
      m.matched_span_len
    FROM public.ingredient_synonyms syn
    CROSS JOIN LATERAL public.clinical_match_metrics(v_q_lower, syn.synonym_term) m
    WHERE
      syn.synonym_term % v_q
      OR v_q <% syn.synonym_term
      OR syn.synonym_term ILIKE ('%' || v_q || '%')
  ),
  eligible_candidates AS (
    SELECT *
    FROM raw_candidates rc
    WHERE public.clinical_is_eligible_match(
      v_q_len,
      rc.is_exact,
      rc.is_word_exact,
      rc.is_prefix,
      rc.best_edit_dist,
      rc.matched_span_len,
      rc.sim_score
    )
  ),
  best_per_ingredient AS (
    SELECT DISTINCT ON (ec.ingredient_id)
      ec.ingredient_id,
      ec.matched_term,
      ec.matched_via,
      ec.sim_score,
      ec.is_exact,
      ec.is_word_exact,
      ec.is_prefix,
      ec.best_edit_dist,
      ec.via_priority
    FROM eligible_candidates ec
    ORDER BY
      ec.ingredient_id,
      ec.is_exact DESC,
      ec.is_word_exact DESC,
      ec.is_prefix DESC,
      ec.best_edit_dist ASC,
      ec.sim_score DESC,
      ec.via_priority ASC
  ),
  summary_stats AS (
    SELECT
      bool_or(b.is_exact) AS has_exact,
      bool_or(b.is_exact OR b.is_word_exact OR b.is_prefix) AS has_direct_match,
      min(b.best_edit_dist) AS min_edit_dist,
      max(b.sim_score) AS top_sim
    FROM best_per_ingredient b
  ),
  pruned_ingredients AS (
    SELECT b.*
    FROM best_per_ingredient b
    CROSS JOIN summary_stats ss
    WHERE
      CASE
        -- Exact match (mis. "parasetamol" -> Paracetamol) langsung memangkas seluruh noise fuzzy lain
        WHEN ss.has_exact THEN
          (
            b.is_exact
            OR lower(b.matched_term) LIKE (v_q_lower || ' %')
            OR lower(b.matched_term) LIKE (v_q_lower || '-%')
          )
        -- Bila ada kecocokan langsung (word exact / prefix), pangkas kandidat fuzzy lemah
        WHEN ss.has_direct_match THEN
          (b.is_exact OR b.is_word_exact OR b.is_prefix)
        -- Dominant fuzzy match (mis. "paracetmol" / "parasetmol" -> edit dist 1, sim >= 0.60)
        WHEN ss.min_edit_dist <= 1 OR (ss.min_edit_dist <= 2 AND ss.top_sim >= 0.60) THEN
          (
            b.best_edit_dist <= least(2, ss.min_edit_dist + 1)
            AND b.sim_score >= greatest(0.35, ss.top_sim - 0.15)
          )
        ELSE true
      END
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
    p.matched_term,
    p.matched_via,
    p.sim_score AS similarity_score,
    coalesce(
      (
        SELECT jsonb_agg(s.synonym_term ORDER BY s.synonym_term ASC)
        FROM public.ingredient_synonyms s
        WHERE s.ingredient_id = ai.id
      ),
      '[]'::jsonb
    ) AS synonyms
  FROM pruned_ingredients p
  JOIN public.active_ingredients ai ON ai.id = p.ingredient_id
  ORDER BY
    p.is_exact DESC,
    p.is_word_exact DESC,
    p.is_prefix DESC,
    p.best_edit_dist ASC,
    p.sim_score DESC,
    p.via_priority ASC,
    ai.inn_name ASC
  LIMIT v_limit;
END;
$$;

GRANT EXECUTE ON FUNCTION public.search_drugs_by_generic(text, integer) TO anon, authenticated, service_role;
