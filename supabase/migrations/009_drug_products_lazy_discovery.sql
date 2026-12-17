-- ============================================================================
-- Appoteker — 009_drug_products_lazy_discovery.sql
-- Tahap B Peningkatan Fitur 1: Provenance Merek Lazy Discovery (KFA Kemenkes
-- Prioritas 1 -> Fallback Katalog Farmasi Indonesia -> Pengayaan Per Rute)
--
-- Tujuan:
-- 1. Menambahkan kolom provenance pada `public.drug_products` secara idempotent:
--    - `source_origin` (`text not null default 'seed_indeks_obat'`, CHECK in
--      'seed_indeks_obat', 'kfa_lazy_cache', 'bpom_fallback_cache', 'user_verified')
--    - `source_url` (`text`, URL asli terverifikasi dari respons HTTP Tavily)
--    - `kfa_code` (`text`), `nie_bpom` (`text`)
--    - `verified_at` (`timestamptz`)
-- 2. Memperbarui RPC `search_drugs_by_brand` agar mengembalikan metadata provenance
--    merek (`source_origin`, `source_url`, `kfa_code`, `verified_at`).
-- 3. Memperbarui RPC `approve_drug_brand_request` agar mengisi `source_origin = 'user_verified'`
--    dan `verified_at = now()`.
-- 4. Menegakkan RLS ketat: `authenticated` HANYA boleh `SELECT`; seluruh `INSERT`/`UPDATE`
--    ke `drug_products`, `product_ingredients`, dan `active_ingredients` hanya dilakukan
--    server menggunakan `SUPABASE_SERVICE_ROLE_KEY` (`service_role`).
-- ============================================================================

-- 1. Tambah kolom provenance pada public.drug_products secara idempotent
ALTER TABLE public.drug_products
  ADD COLUMN IF NOT EXISTS source_origin text NOT NULL DEFAULT 'seed_indeks_obat',
  ADD COLUMN IF NOT EXISTS source_url text,
  ADD COLUMN IF NOT EXISTS kfa_code text,
  ADD COLUMN IF NOT EXISTS nie_bpom text,
  ADD COLUMN IF NOT EXISTS verified_at timestamptz;

-- 2. Tambahkan CHECK constraint provenance & URL aman secara idempotent
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'drug_products_source_origin_check'
      AND conrelid = 'public.drug_products'::regclass
  ) THEN
    ALTER TABLE public.drug_products
      ADD CONSTRAINT drug_products_source_origin_check
      CHECK (
        source_origin IN (
          'seed_indeks_obat',
          'kfa_lazy_cache',
          'bpom_fallback_cache',
          'user_verified'
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'drug_products_source_url_check'
      AND conrelid = 'public.drug_products'::regclass
  ) THEN
    ALTER TABLE public.drug_products
      ADD CONSTRAINT drug_products_source_url_check
      CHECK (source_url IS NULL OR source_url ~* '^https?://');
  END IF;
END
$$;

-- 3. Backfill non-destruktif untuk baris admin_verified yang sudah ada sebelumnya
UPDATE public.drug_products
SET source_origin = 'user_verified'
WHERE source_type = 'admin_verified'
  AND source_origin = 'seed_indeks_obat';

-- 4. Indeks pendukung query provenance & kode KFA
CREATE INDEX IF NOT EXISTS idx_drug_products_source_origin
  ON public.drug_products (source_origin);

CREATE INDEX IF NOT EXISTS idx_drug_products_kfa_code
  ON public.drug_products (kfa_code)
  WHERE kfa_code IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_drug_products_verified_at
  ON public.drug_products (verified_at)
  WHERE verified_at IS NOT NULL;

-- 5. Perbarui RPC `search_drugs_by_brand` agar menyertakan metadata provenance merek
DROP FUNCTION IF EXISTS public.search_drugs_by_brand(text, integer);

CREATE OR REPLACE FUNCTION public.search_drugs_by_brand(
  p_query text,
  p_limit integer DEFAULT 20
)
RETURNS TABLE (
  id uuid,
  slug text,
  source_type text,
  source_origin text,
  source_url text,
  kfa_code text,
  verified_at timestamptz,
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
      dp.source_origin,
      dp.source_url,
      dp.kfa_code,
      dp.verified_at,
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
        WHEN ss.has_direct_match THEN
          (ep.is_exact OR ep.is_word_exact OR ep.is_prefix)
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
    pp.source_origin,
    pp.source_url,
    pp.kfa_code,
    pp.verified_at,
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
            'base_name_norm', ai.base_name_norm,
            'route_group', ai.route_group,
            'route_label_id', ai.route_label_id,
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
    CASE pp.source_origin
      WHEN 'user_verified' THEN 0
      WHEN 'kfa_lazy_cache' THEN 1
      WHEN 'seed_indeks_obat' THEN 2
      ELSE 3
    END ASC,
    pp.brand_name ASC
  LIMIT v_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.search_drugs_by_brand(text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.search_drugs_by_brand(text, integer) FROM anon;
GRANT EXECUTE ON FUNCTION public.search_drugs_by_brand(text, integer) TO authenticated, service_role;

-- 6. Perbarui RPC `approve_drug_brand_request` agar ikut mengisi `source_origin` & `verified_at`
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

  FOR v_link IN SELECT * FROM jsonb_array_elements(p_ingredient_links)
  LOOP
    v_ingredient_id := (v_link ->> 'ingredient_id')::uuid;
    IF NOT EXISTS (SELECT 1 FROM public.active_ingredients WHERE id = v_ingredient_id) THEN
      RAISE EXCEPTION 'INGREDIENT_NOT_FOUND:%', v_ingredient_id;
    END IF;
    v_link_count := v_link_count + 1;
  END LOOP;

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
    source_origin,
    nie_bpom,
    brand_name,
    is_generic_branded,
    manufacturer,
    dosage_form,
    packaging,
    registration_status,
    verified_at
  )
  VALUES (
    v_final_slug,
    p_source_key,
    'admin_verified',
    'user_verified',
    p_nie_bpom,
    p_brand_name,
    coalesce(p_is_generic_branded, false),
    p_manufacturer,
    p_dosage_form,
    p_packaging,
    'Aktif',
    now()
  )
  ON CONFLICT (source_key) DO UPDATE SET
    source_type = 'admin_verified',
    source_origin = 'user_verified',
    nie_bpom = coalesce(EXCLUDED.nie_bpom, public.drug_products.nie_bpom),
    brand_name = EXCLUDED.brand_name,
    is_generic_branded = EXCLUDED.is_generic_branded,
    manufacturer = coalesce(EXCLUDED.manufacturer, public.drug_products.manufacturer),
    dosage_form = coalesce(EXCLUDED.dosage_form, public.drug_products.dosage_form),
    packaging = coalesce(EXCLUDED.packaging, public.drug_products.packaging),
    registration_status = 'Aktif',
    verified_at = now()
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

-- 7. Kebijakan RLS Ketat untuk `drug_products`, `product_ingredients`, & `active_ingredients`:
--    `authenticated` HANYA boleh `SELECT`; seluruh `INSERT`/`UPDATE`/`DELETE`
--    hanya dilakukan server melalui `SUPABASE_SERVICE_ROLE_KEY` (`service_role`).

-- 7.1 public.drug_products
ALTER TABLE public.drug_products ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "drug_products_public_select" ON public.drug_products;
DROP POLICY IF EXISTS "drug_products_admin_all" ON public.drug_products;
DROP POLICY IF EXISTS "drug_products_authenticated_select" ON public.drug_products;

CREATE POLICY "drug_products_authenticated_select"
  ON public.drug_products
  FOR SELECT
  TO authenticated
  USING (true);

REVOKE ALL ON TABLE public.drug_products FROM PUBLIC;
REVOKE ALL ON TABLE public.drug_products FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.drug_products FROM authenticated;
GRANT SELECT ON TABLE public.drug_products TO authenticated;
GRANT ALL ON TABLE public.drug_products TO service_role;

-- 7.2 public.product_ingredients
ALTER TABLE public.product_ingredients ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "product_ingredients_public_select" ON public.product_ingredients;
DROP POLICY IF EXISTS "product_ingredients_admin_all" ON public.product_ingredients;
DROP POLICY IF EXISTS "product_ingredients_authenticated_select" ON public.product_ingredients;

CREATE POLICY "product_ingredients_authenticated_select"
  ON public.product_ingredients
  FOR SELECT
  TO authenticated
  USING (true);

REVOKE ALL ON TABLE public.product_ingredients FROM PUBLIC;
REVOKE ALL ON TABLE public.product_ingredients FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.product_ingredients FROM authenticated;
GRANT SELECT ON TABLE public.product_ingredients TO authenticated;
GRANT ALL ON TABLE public.product_ingredients TO service_role;

-- 7.3 public.active_ingredients (sinkronisasi ulang idempotent)
ALTER TABLE public.active_ingredients ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "active_ingredients_public_select" ON public.active_ingredients;
DROP POLICY IF EXISTS "active_ingredients_admin_all" ON public.active_ingredients;
DROP POLICY IF EXISTS "active_ingredients_authenticated_select" ON public.active_ingredients;

CREATE POLICY "active_ingredients_authenticated_select"
  ON public.active_ingredients
  FOR SELECT
  TO authenticated
  USING (true);

REVOKE ALL ON TABLE public.active_ingredients FROM PUBLIC;
REVOKE ALL ON TABLE public.active_ingredients FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.active_ingredients FROM authenticated;
GRANT SELECT ON TABLE public.active_ingredients TO authenticated;
GRANT ALL ON TABLE public.active_ingredients TO service_role;
