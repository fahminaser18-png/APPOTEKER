-- ============================================================================
-- Appoteker — 002_drug_search_and_moderation.sql
-- Fungsi RPC PostgreSQL untuk Fitur 1:
-- 1. Pencarian fuzzy pg_trgm Mode Merek (search_drugs_by_brand)
-- 2. Pencarian fuzzy pg_trgm Mode Generik + Sinonim (search_drugs_by_generic)
-- 3. Atomic distributed lock untuk Lazy Caching / Auto-Discovery
-- 4. Transaksi atomik Admin Approval usulan merek lokal baru
-- ============================================================================

-- 1. Fuzzy Search Mode Merek (drug_products.brand_name + linked ingredients)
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
STABLE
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

-- 2. Fuzzy Search Mode Generik (active_ingredients.inn_name, usan_name, + ingredient_synonyms)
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
STABLE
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

  RETURN QUERY
  WITH raw_candidates AS (
    -- Match on INN name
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

    -- Match on USAN name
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

    -- Match on Synonyms (Parasetamol, PCT, Acetaminophen, dll.)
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

-- 3. Atomic Distributed Lock Acquisition (Anti-Thundering Herd)
CREATE OR REPLACE FUNCTION public.acquire_ingredient_fetch_lock(
  p_lock_key text,
  p_ttl_seconds integer DEFAULT 30
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_inserted text;
  v_ttl integer := greatest(5, least(coalesce(p_ttl_seconds, 30), 300));
BEGIN
  DELETE FROM public.ingredient_fetch_locks
  WHERE lock_key = p_lock_key
    AND locked_at < (now() - make_interval(secs => v_ttl));

  INSERT INTO public.ingredient_fetch_locks (lock_key, locked_at)
  VALUES (p_lock_key, now())
  ON CONFLICT (lock_key) DO NOTHING
  RETURNING lock_key INTO v_inserted;

  RETURN v_inserted IS NOT NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.acquire_ingredient_fetch_lock(text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.acquire_ingredient_fetch_lock(text, integer) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.acquire_ingredient_fetch_lock(text, integer) TO service_role;

-- 4. Atomic Admin Approval Transaction for New Local Brand Requests
CREATE OR REPLACE FUNCTION public.approve_drug_brand_request(
  p_request_id uuid,
  p_brand_name text,
  p_slug text,
  p_source_key text,
  p_manufacturer text DEFAULT NULL,
  p_dosage_form text DEFAULT NULL,
  p_packaging text DEFAULT NULL,
  p_nie_bpom text DEFAULT NULL,
  p_is_generic_branded boolean DEFAULT false,
  p_admin_notes text DEFAULT NULL,
  p_ingredient_links jsonb DEFAULT '[]'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_request public.drug_brand_requests%ROWTYPE;
  v_product_id uuid;
  v_final_slug text := p_slug;
  v_link jsonb;
  v_ingredient_id uuid;
  v_strength_value numeric;
  v_strength_unit text;
  v_link_count integer := 0;
BEGIN
  SELECT * INTO v_request
  FROM public.drug_brand_requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'REQUEST_NOT_FOUND';
  END IF;

  IF v_request.status <> 'pending' THEN
    RAISE EXCEPTION 'REQUEST_ALREADY_PROCESSED';
  END IF;

  IF jsonb_typeof(p_ingredient_links) <> 'array' OR jsonb_array_length(p_ingredient_links) = 0 THEN
    RAISE EXCEPTION 'INGREDIENT_LINKS_REQUIRED';
  END IF;

  -- Verify all referenced active_ingredients exist before mutating
  FOR v_link IN SELECT * FROM jsonb_array_elements(p_ingredient_links)
  LOOP
    v_ingredient_id := (v_link ->> 'ingredient_id')::uuid;
    IF NOT EXISTS (SELECT 1 FROM public.active_ingredients WHERE id = v_ingredient_id) THEN
      RAISE EXCEPTION 'INGREDIENT_NOT_FOUND:%', v_ingredient_id;
    END IF;
    v_link_count := v_link_count + 1;
  END LOOP;

  -- Ensure slug does not collide with another product carrying a different source_key
  IF EXISTS (
    SELECT 1
    FROM public.drug_products
    WHERE slug = v_final_slug
      AND source_key <> p_source_key
  ) THEN
    v_final_slug := v_final_slug || '-' || substr(md5(p_source_key), 1, 6);
  END IF;

  INSERT INTO public.drug_products (
    slug,
    source_key,
    source_type,
    nie_bpom,
    brand_name,
    is_generic_branded,
    manufacturer,
    dosage_form,
    packaging,
    registration_status
  )
  VALUES (
    v_final_slug,
    p_source_key,
    'admin_verified',
    p_nie_bpom,
    p_brand_name,
    coalesce(p_is_generic_branded, false),
    p_manufacturer,
    p_dosage_form,
    p_packaging,
    'Aktif'
  )
  ON CONFLICT (source_key) DO UPDATE SET
    source_type = 'admin_verified',
    nie_bpom = coalesce(EXCLUDED.nie_bpom, public.drug_products.nie_bpom),
    brand_name = EXCLUDED.brand_name,
    is_generic_branded = EXCLUDED.is_generic_branded,
    manufacturer = coalesce(EXCLUDED.manufacturer, public.drug_products.manufacturer),
    dosage_form = coalesce(EXCLUDED.dosage_form, public.drug_products.dosage_form),
    packaging = coalesce(EXCLUDED.packaging, public.drug_products.packaging),
    registration_status = 'Aktif'
  RETURNING id INTO v_product_id;

  FOR v_link IN SELECT * FROM jsonb_array_elements(p_ingredient_links)
  LOOP
    v_ingredient_id := (v_link ->> 'ingredient_id')::uuid;
    v_strength_value := NULLIF(v_link ->> 'strength_value', '')::numeric;
    v_strength_unit := NULLIF(trim(coalesce(v_link ->> 'strength_unit', '')), '');

    INSERT INTO public.product_ingredients (
      product_id,
      ingredient_id,
      strength_value,
      strength_unit
    )
    VALUES (
      v_product_id,
      v_ingredient_id,
      v_strength_value,
      v_strength_unit
    )
    ON CONFLICT (product_id, ingredient_id) DO UPDATE SET
      strength_value = EXCLUDED.strength_value,
      strength_unit = EXCLUDED.strength_unit;
  END LOOP;

  UPDATE public.drug_brand_requests
  SET
    status = 'approved',
    admin_notes = p_admin_notes
  WHERE id = p_request_id;

  RETURN jsonb_build_object(
    'request_id', p_request_id,
    'product_id', v_product_id,
    'slug', v_final_slug,
    'source_type', 'admin_verified',
    'linked_ingredients_count', v_link_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.approve_drug_brand_request(uuid, text, text, text, text, text, text, text, boolean, text, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.approve_drug_brand_request(uuid, text, text, text, text, text, text, text, boolean, text, jsonb) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.approve_drug_brand_request(uuid, text, text, text, text, text, text, text, boolean, text, jsonb) TO service_role;
