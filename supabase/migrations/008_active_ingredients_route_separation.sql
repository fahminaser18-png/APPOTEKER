-- ============================================================================
-- Appoteker — 008_active_ingredients_route_separation.sql
-- Tahap A Peningkatan Fitur 1: Pemisahan Zat Aktif Berdasarkan Rute Pemberian
--
-- Tujuan:
-- 1. Memperbarui tabel `public.active_ingredients` secara non-destruktif
--    (seluruh data lama dan relasi `product_ingredients` tetap utuh):
--    - `base_name_norm` (`text not null`): nama zat aktif kanonik tanpa rute
--      (mis. 'ketoconazole', 'chloramphenicol', 'betamethasone').
--    - `route_group` (`text not null default 'oral'`): kelompok rute klinis baku.
--    - `route_label_id` (`text not null default 'Oral'`): label UI Bahasa Indonesia.
-- 2. Backfill aman untuk seluruh baris lama:
--    - Isi `base_name_norm` dari normalisasi `inn_name` yang ada.
--    - Set `route_group = 'unspecified'` & `route_label_id = 'Umum'` agar tidak
--      ada data legacy yang keliru diklaim sebagai sediaan oral.
-- 3. Lepas constraint unik lama pada `inn_name` & `rxcui` (karena satu zat aktif
--    seperti Ketoconazole Oral & Topikal berbagi nama generik & RxCUI yang sama),
--    pertahankan `slug` unik (`<base-slug>-<route_group>`), serta tambahkan
--    `UNIQUE (base_name_norm, route_group)` dan indeks `base_name_norm`.
-- 4. Perbarui RPC `search_drugs_by_generic` & `search_drugs_by_brand` agar
--    menyertakan `base_name_norm`, `route_group`, dan `route_label_id`.
-- 5. Sinkronisasi kebijakan RLS `active_ingredients`:
--    - `authenticated` hanya boleh `SELECT`.
--    - Mutasi (`INSERT`/`UPDATE`/`DELETE`) hanya melalui `service_role`.
-- ============================================================================

-- 1. Tambah kolom pemisahan rute secara idempotent
ALTER TABLE public.active_ingredients
  ADD COLUMN IF NOT EXISTS base_name_norm text,
  ADD COLUMN IF NOT EXISTS route_group text NOT NULL DEFAULT 'oral',
  ADD COLUMN IF NOT EXISTS route_label_id text NOT NULL DEFAULT 'Oral';

-- 2. Tambahkan CHECK constraint nilai baku klinis secara idempotent
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'active_ingredients_route_group_check'
      AND conrelid = 'public.active_ingredients'::regclass
  ) THEN
    ALTER TABLE public.active_ingredients
      ADD CONSTRAINT active_ingredients_route_group_check
      CHECK (
        route_group IN (
          'oral',
          'topical',
          'parenteral',
          'ophthalmic',
          'otic',
          'inhalation',
          'nasal',
          'rectal_vaginal',
          'unspecified'
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'active_ingredients_route_label_id_check'
      AND conrelid = 'public.active_ingredients'::regclass
  ) THEN
    ALTER TABLE public.active_ingredients
      ADD CONSTRAINT active_ingredients_route_label_id_check
      CHECK (
        route_label_id IN (
          'Oral',
          'Topikal',
          'Parenteral / Injeksi',
          'Oftalmik / Mata',
          'Otik / Telinga',
          'Inhalasi',
          'Intranasal',
          'Rektal / Vaginal',
          'Umum'
        )
      );
  END IF;
END
$$;

-- 3. Helper pemetaan deterministik route_group -> route_label_id
CREATE OR REPLACE FUNCTION public.active_ingredient_route_label_id(p_route_group text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE p_route_group
    WHEN 'oral' THEN 'Oral'
    WHEN 'topical' THEN 'Topikal'
    WHEN 'parenteral' THEN 'Parenteral / Injeksi'
    WHEN 'ophthalmic' THEN 'Oftalmik / Mata'
    WHEN 'otic' THEN 'Otik / Telinga'
    WHEN 'inhalation' THEN 'Inhalasi'
    WHEN 'nasal' THEN 'Intranasal'
    WHEN 'rectal_vaginal' THEN 'Rektal / Vaginal'
    ELSE 'Umum'
  END;
$$;

-- 4. Backfill aman untuk seluruh baris lama (hanya baris yang belum memiliki base_name_norm)
--    Menjamin tidak ada baris lama yang keliru ditandai sebagai 'oral' dan mencegah
--    benturan UNIQUE (base_name_norm, route_group) bila terdapat variasi kapitalisasi legacy.
WITH legacy_candidates AS (
  SELECT
    ai.id,
    ai.slug,
    lower(trim(regexp_replace(coalesce(ai.inn_name, ai.slug), '\s+', ' ', 'g'))) AS computed_norm,
    row_number() OVER (
      PARTITION BY lower(trim(regexp_replace(coalesce(ai.inn_name, ai.slug), '\s+', ' ', 'g')))
      ORDER BY ai.clinical_synced_at DESC NULLS LAST, ai.created_at ASC, ai.id ASC
    ) AS rn
  FROM public.active_ingredients ai
  WHERE ai.base_name_norm IS NULL OR trim(ai.base_name_norm) = ''
)
UPDATE public.active_ingredients ai
SET
  base_name_norm = CASE
    WHEN lc.rn = 1 THEN lc.computed_norm
    ELSE lower(trim(lc.slug)) || '-' || substr(lc.id::text, 1, 8)
  END,
  route_group = 'unspecified',
  route_label_id = 'Umum'
FROM legacy_candidates lc
WHERE ai.id = lc.id;

-- Pastikan kolom base_name_norm NOT NULL dan selalu lowercase ter-trim
ALTER TABLE public.active_ingredients
  ALTER COLUMN base_name_norm SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'active_ingredients_base_name_norm_check'
      AND conrelid = 'public.active_ingredients'::regclass
  ) THEN
    ALTER TABLE public.active_ingredients
      ADD CONSTRAINT active_ingredients_base_name_norm_check
      CHECK (
        base_name_norm = lower(trim(base_name_norm))
        AND char_length(base_name_norm) > 0
      );
  END IF;
END
$$;

-- 5. Trigger normalisasi otomatis agar insert/upsert yang belum mengirim base_name_norm
--    atau route_label_id tetap konsisten dan aman
CREATE OR REPLACE FUNCTION public.normalize_active_ingredient_route_fields()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.base_name_norm IS NULL OR trim(NEW.base_name_norm) = '' THEN
    NEW.base_name_norm := lower(trim(regexp_replace(coalesce(NEW.inn_name, NEW.slug), '\s+', ' ', 'g')));
  ELSE
    NEW.base_name_norm := lower(trim(regexp_replace(NEW.base_name_norm, '\s+', ' ', 'g')));
  END IF;

  IF NEW.route_group IS NULL OR trim(NEW.route_group) = '' THEN
    NEW.route_group := 'unspecified';
  END IF;

  NEW.route_label_id := public.active_ingredient_route_label_id(NEW.route_group);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_active_ingredients_normalize_route ON public.active_ingredients;
CREATE TRIGGER trg_active_ingredients_normalize_route
  BEFORE INSERT OR UPDATE ON public.active_ingredients
  FOR EACH ROW
  EXECUTE FUNCTION public.normalize_active_ingredient_route_fields();

-- 6. Lepas constraint UNIQUE lama pada kolom tunggal `inn_name` dan `rxcui`
--    agar satu zat aktif dapat memiliki beberapa baris rute (mis. ketoconazole-oral & ketoconazole-topical).
--    Kolom `slug` tetap UNIQUE.
DO $$
DECLARE
  v_conname text;
BEGIN
  FOR v_conname IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_attribute a
      ON a.attrelid = c.conrelid
     AND a.attnum = ANY(c.conkey)
    WHERE c.conrelid = 'public.active_ingredients'::regclass
      AND c.contype = 'u'
      AND array_length(c.conkey, 1) = 1
      AND a.attname IN ('inn_name', 'rxcui')
  LOOP
    EXECUTE format('ALTER TABLE public.active_ingredients DROP CONSTRAINT IF EXISTS %I', v_conname);
  END LOOP;
END
$$;

-- 7. Pasang indeks `base_name_norm`, `route_group`, `rxcui`, dan constraint unik `(base_name_norm, route_group)`
CREATE INDEX IF NOT EXISTS idx_active_ingredients_base_name_norm
  ON public.active_ingredients (base_name_norm);

CREATE INDEX IF NOT EXISTS idx_active_ingredients_base_name_norm_trgm
  ON public.active_ingredients USING gin (base_name_norm gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_active_ingredients_route_group
  ON public.active_ingredients (route_group);

CREATE INDEX IF NOT EXISTS idx_active_ingredients_rxcui
  ON public.active_ingredients (rxcui)
  WHERE rxcui IS NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'uq_active_ingredients_base_name_route'
      AND conrelid = 'public.active_ingredients'::regclass
  ) THEN
    ALTER TABLE public.active_ingredients
      ADD CONSTRAINT uq_active_ingredients_base_name_route
      UNIQUE (base_name_norm, route_group);
  END IF;
END
$$;

-- 8. Perbarui RPC `search_drugs_by_brand` agar menyertakan metadata rute pada JSONB `ingredients`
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
    CASE pp.source_type
      WHEN 'admin_verified' THEN 0
      WHEN 'indeks_obat_2021' THEN 1
      ELSE 2
    END ASC,
    pp.brand_name ASC
  LIMIT v_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.search_drugs_by_brand(text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.search_drugs_by_brand(text, integer) FROM anon;
GRANT EXECUTE ON FUNCTION public.search_drugs_by_brand(text, integer) TO authenticated, service_role;

-- 9. Perbarui RPC `search_drugs_by_generic` untuk mengembalikan `base_name_norm`, `route_group`, & `route_label_id`
--    serta mengurutkan entri rute secara deterministik (Oral -> Topikal -> Parenteral -> ... -> Umum)
DROP FUNCTION IF EXISTS public.search_drugs_by_generic(text, integer);

CREATE OR REPLACE FUNCTION public.search_drugs_by_generic(
  p_query text,
  p_limit integer DEFAULT 20
)
RETURNS TABLE (
  id uuid,
  slug text,
  base_name_norm text,
  route_group text,
  route_label_id text,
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
      ai.base_name_norm AS matched_term,
      'inn_name'::text AS matched_via,
      0 AS via_priority,
      greatest(
        similarity(ai.base_name_norm, v_q_lower),
        word_similarity(v_q_lower, ai.base_name_norm)
      )::real AS sim_score,
      m.is_exact,
      m.is_word_exact,
      m.is_prefix,
      m.best_edit_dist,
      m.matched_span_len
    FROM public.active_ingredients ai
    CROSS JOIN LATERAL public.clinical_match_metrics(v_q_lower, ai.base_name_norm) m
    WHERE
      ai.base_name_norm <> lower(ai.inn_name)
      AND (
        ai.base_name_norm % v_q
        OR v_q <% ai.base_name_norm
        OR ai.base_name_norm ILIKE ('%' || v_q || '%')
      )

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
        WHEN ss.has_exact THEN
          (
            b.is_exact
            OR lower(b.matched_term) LIKE (v_q_lower || ' %')
            OR lower(b.matched_term) LIKE (v_q_lower || '-%')
          )
        WHEN ss.has_direct_match THEN
          (b.is_exact OR b.is_word_exact OR b.is_prefix)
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
    ai.base_name_norm,
    ai.route_group,
    ai.route_label_id,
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
    ai.base_name_norm ASC,
    CASE ai.route_group
      WHEN 'oral' THEN 0
      WHEN 'topical' THEN 1
      WHEN 'parenteral' THEN 2
      WHEN 'ophthalmic' THEN 3
      WHEN 'otic' THEN 4
      WHEN 'inhalation' THEN 5
      WHEN 'nasal' THEN 6
      WHEN 'rectal_vaginal' THEN 7
      ELSE 8
    END ASC,
    ai.inn_name ASC
  LIMIT v_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.search_drugs_by_generic(text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.search_drugs_by_generic(text, integer) FROM anon;
GRANT EXECUTE ON FUNCTION public.search_drugs_by_generic(text, integer) TO authenticated, service_role;

-- 10. Sinkronisasi Kebijakan RLS `public.active_ingredients`:
--     `authenticated` hanya boleh `SELECT`; tulis/mutasi HANYA via `service_role`.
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
