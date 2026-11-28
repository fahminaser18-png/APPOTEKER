-- ============================================================================
-- Appoteker — 001_initial_schema.sql
-- Skema Database PostgreSQL (Supabase) sesuai AGENTS.md & PRD.md
-- Mencakup ekstensi pg_trgm, indeks GIN fuzzy search, Row Level Security (RLS),
-- katalog berlapis (indeks_obat_2021 / openfda_global / admin_verified),
-- refresh klinis 180 hari (clinical_synced_at), antrean usulan merek lokal
-- (drug_brand_requests), serta distributed lock (ingredient_fetch_locks).
-- ============================================================================

-- 1. Extensions
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 2. Utility Trigger Function: Auto-update updated_at
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- ============================================================================
-- 3. Core Tables
-- ============================================================================

-- 3.1 Profiles (User Roles, Hybrid BYOK Free Tester Credits, Pro Subscription)
CREATE TABLE public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  tester_credits_used integer NOT NULL DEFAULT 0 CHECK (tester_credits_used >= 0),
  pro_expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- Helper function for RLS admin checks (SECURITY DEFINER avoids recursive RLS on profiles)
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE id = auth.uid()
      AND role = 'admin'
  );
$$;

-- Auto-create profile row whenever a new auth user signs up
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.profiles (id, role, tester_credits_used)
  VALUES (NEW.id, 'user', 0)
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_user();

-- Atomic RPC for Free Tester credit consumption (Hybrid BYOK server-side only)
CREATE OR REPLACE FUNCTION public.consume_tester_credit(
  p_user_id uuid,
  p_max_credits integer DEFAULT 3
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_updated_credits integer;
BEGIN
  UPDATE public.profiles
  SET tester_credits_used = tester_credits_used + 1
  WHERE id = p_user_id
    AND tester_credits_used < p_max_credits
  RETURNING tester_credits_used INTO v_updated_credits;

  RETURN v_updated_credits;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_tester_credit(uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.consume_tester_credit(uuid, integer) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_tester_credit(uuid, integer) TO service_role;

-- 3.2 Active Ingredients (Monografi Klinis Generik + Lazy Cache / Auto-Discovery)
CREATE TABLE public.active_ingredients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  inn_name text NOT NULL UNIQUE,
  usan_name text,
  rxcui text UNIQUE,
  atc_code text,
  drug_class text,
  indications text,
  adult_dosing text,
  pediatric_dosing text,
  renal_hepatic_adjustment text,
  adverse_effects jsonb,
  pregnancy_profile jsonb,
  lactation_profile jsonb,
  raw_openfda_interactions text,
  source_citations jsonb NOT NULL DEFAULT '[]'::jsonb,
  needs_review boolean NOT NULL DEFAULT false,
  clinical_synced_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_active_ingredients_inn_name_trgm
  ON public.active_ingredients USING gin (inn_name gin_trgm_ops);
CREATE INDEX idx_active_ingredients_usan_name_trgm
  ON public.active_ingredients USING gin (usan_name gin_trgm_ops);
CREATE INDEX idx_active_ingredients_clinical_synced_at
  ON public.active_ingredients (clinical_synced_at);
CREATE INDEX idx_active_ingredients_needs_review
  ON public.active_ingredients (needs_review)
  WHERE needs_review = true;

CREATE TRIGGER trg_active_ingredients_updated_at
  BEFORE UPDATE ON public.active_ingredients
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- 3.3 Drug Products (Katalog Merek: Indeks Obat 2021, openFDA Global, Admin Verified)
CREATE TABLE public.drug_products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  source_key text NOT NULL UNIQUE,
  source_type text NOT NULL DEFAULT 'indeks_obat_2021'
    CHECK (source_type IN ('indeks_obat_2021', 'openfda_global', 'admin_verified')),
  nie_bpom text,
  brand_name text NOT NULL,
  is_generic_branded boolean NOT NULL DEFAULT false,
  manufacturer text,
  dosage_form text,
  packaging text,
  registration_status text NOT NULL DEFAULT 'Aktif',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_drug_products_brand_name_trgm
  ON public.drug_products USING gin (brand_name gin_trgm_ops);
CREATE INDEX idx_drug_products_source_type
  ON public.drug_products (source_type);
CREATE INDEX idx_drug_products_nie_bpom
  ON public.drug_products (nie_bpom)
  WHERE nie_bpom IS NOT NULL;

CREATE TRIGGER trg_drug_products_updated_at
  BEFORE UPDATE ON public.drug_products
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- 3.4 Product Ingredients (Relasi Merek -> Zat Aktif + Kekuatan Sediaan)
CREATE TABLE public.product_ingredients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL REFERENCES public.drug_products(id) ON DELETE CASCADE,
  ingredient_id uuid NOT NULL REFERENCES public.active_ingredients(id) ON DELETE CASCADE,
  strength_value numeric,
  strength_unit text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_product_ingredients_product_ingredient UNIQUE (product_id, ingredient_id)
);

CREATE INDEX idx_product_ingredients_product_id
  ON public.product_ingredients (product_id);
CREATE INDEX idx_product_ingredients_ingredient_id
  ON public.product_ingredients (ingredient_id);

-- 3.5 Ingredient Synonyms (Pencarian Fuzzy INN / USAN / Singkatan Klinis)
CREATE TABLE public.ingredient_synonyms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ingredient_id uuid NOT NULL REFERENCES public.active_ingredients(id) ON DELETE CASCADE,
  synonym_term text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_ingredient_synonyms_ingredient_term UNIQUE (ingredient_id, synonym_term)
);

CREATE INDEX idx_ingredient_synonyms_term_trgm
  ON public.ingredient_synonyms USING gin (synonym_term gin_trgm_ops);
CREATE INDEX idx_ingredient_synonyms_ingredient_id
  ON public.ingredient_synonyms (ingredient_id);

-- 3.6 Drug Brand Requests (Antrean Usulan Merek Lokal Baru -> Moderasi Admin)
CREATE TABLE public.drug_brand_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_name text NOT NULL,
  active_ingredient_text text NOT NULL,
  manufacturer text,
  dosage_form text,
  submitted_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected')),
  admin_notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_drug_brand_requests_status_created
  ON public.drug_brand_requests (status, created_at DESC);

CREATE TRIGGER trg_drug_brand_requests_updated_at
  BEFORE UPDATE ON public.drug_brand_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- 3.7 Drug Interactions (Format 5 Kolom CSV DDInter, Pencarian Simetris)
CREATE TABLE public.drug_interactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ddinter_id_a text NOT NULL,
  drug_a_name text NOT NULL CHECK (drug_a_name = lower(drug_a_name)),
  ddinter_id_b text NOT NULL,
  drug_b_name text NOT NULL CHECK (drug_b_name = lower(drug_b_name)),
  severity text NOT NULL CHECK (severity IN ('Major', 'Moderate', 'Minor', 'Unknown')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_drug_interactions_ddinter_pair UNIQUE (ddinter_id_a, ddinter_id_b)
);

CREATE INDEX idx_drug_interactions_drug_a_name
  ON public.drug_interactions (drug_a_name);
CREATE INDEX idx_drug_interactions_drug_b_name
  ON public.drug_interactions (drug_b_name);
CREATE INDEX idx_drug_interactions_pair_ab
  ON public.drug_interactions (drug_a_name, drug_b_name);
CREATE INDEX idx_drug_interactions_pair_ba
  ON public.drug_interactions (drug_b_name, drug_a_name);

-- 3.8 Essential Dosing Rules (Batas Dosis Deterministik untuk Kalkulator)
CREATE TABLE public.essential_dosing_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ingredient_id uuid NOT NULL REFERENCES public.active_ingredients(id) ON DELETE CASCADE,
  population text NOT NULL,
  min_mg_per_kg_day numeric,
  max_mg_per_kg_day numeric,
  max_single_dose_mg numeric,
  max_daily_dose_mg numeric,
  frequency_options jsonb NOT NULL DEFAULT '[]'::jsonb,
  reference_source text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_essential_dosing_rules_ingredient_population UNIQUE (ingredient_id, population)
);

CREATE INDEX idx_essential_dosing_rules_ingredient_id
  ON public.essential_dosing_rules (ingredient_id);

CREATE TRIGGER trg_essential_dosing_rules_updated_at
  BEFORE UPDATE ON public.essential_dosing_rules
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- 3.9 Literature Cache (Cache PubMed + OpenAlex TTL 14 Hari)
CREATE TABLE public.literature_cache (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  query_hash text NOT NULL UNIQUE,
  query_text text NOT NULL,
  result_json jsonb NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_literature_cache_expires_at
  ON public.literature_cache (expires_at);

CREATE TRIGGER trg_literature_cache_updated_at
  BEFORE UPDATE ON public.literature_cache
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- 3.10 Farmagazine Articles (Multi-Agent News dengan Human-in-the-Loop Admin)
CREATE TABLE public.farmagazine_articles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  title text NOT NULL,
  summary text NOT NULL,
  body_markdown text NOT NULL,
  source_urls jsonb NOT NULL DEFAULT '[]'::jsonb,
  agent_review_notes text,
  status text NOT NULL DEFAULT 'pending_review'
    CHECK (status IN ('draft', 'pending_review', 'published', 'rejected')),
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_farmagazine_articles_status_published
  ON public.farmagazine_articles (status, published_at DESC);

CREATE TRIGGER trg_farmagazine_articles_updated_at
  BEFORE UPDATE ON public.farmagazine_articles
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- 3.11 Ingredient Fetch Locks (Anti-Thundering Herd untuk Lazy Caching & Auto-Discovery)
CREATE TABLE public.ingredient_fetch_locks (
  lock_key text PRIMARY KEY,
  locked_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_ingredient_fetch_locks_locked_at
  ON public.ingredient_fetch_locks (locked_at);

-- 3.12 User Usage Logs (Pelacakan Kuota Harian Pro & Audit Penggunaan AI tanpa PII)
CREATE TABLE public.user_usage_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  feature text NOT NULL CHECK (
    feature IN (
      'prescription_ocr',
      'interaction_explain',
      'drp_pcne',
      'lit_review',
      'smart_calculator',
      'drug_discovery'
    )
  ),
  key_source text NOT NULL CHECK (key_source IN ('pro_server', 'free_tester', 'byok')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_user_usage_logs_user_created
  ON public.user_usage_logs (user_id, created_at DESC);

-- 3.13 Payment Transactions (Idempotent Midtrans Webhook Ledger)
CREATE TABLE public.payment_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  order_id text NOT NULL UNIQUE,
  plan_code text NOT NULL,
  gross_amount integer NOT NULL CHECK (gross_amount > 0),
  transaction_status text NOT NULL DEFAULT 'pending',
  payment_type text,
  midtrans_transaction_id text,
  raw_payload jsonb,
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_payment_transactions_user_created
  ON public.payment_transactions (user_id, created_at DESC);

CREATE TRIGGER trg_payment_transactions_updated_at
  BEFORE UPDATE ON public.payment_transactions
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- 4. Row Level Security (RLS) Policies
-- ============================================================================

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.active_ingredients ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.drug_products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_ingredients ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ingredient_synonyms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.drug_brand_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.drug_interactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.essential_dosing_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.literature_cache ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.farmagazine_articles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ingredient_fetch_locks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_usage_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_transactions ENABLE ROW LEVEL SECURITY;

-- 4.1 profiles: user hanya membaca profil sendiri; admin membaca semua; mutasi hanya via service_role
CREATE POLICY "profiles_select_own_or_admin"
  ON public.profiles
  FOR SELECT
  TO authenticated
  USING (auth.uid() = id OR public.is_admin());

-- 4.2 active_ingredients: baca publik (Fitur 1 tanpa login); tulis khusus admin/service_role
CREATE POLICY "active_ingredients_public_select"
  ON public.active_ingredients
  FOR SELECT
  TO anon, authenticated
  USING (true);

CREATE POLICY "active_ingredients_admin_all"
  ON public.active_ingredients
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- 4.3 drug_products: baca publik; tulis khusus admin/service_role
CREATE POLICY "drug_products_public_select"
  ON public.drug_products
  FOR SELECT
  TO anon, authenticated
  USING (true);

CREATE POLICY "drug_products_admin_all"
  ON public.drug_products
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- 4.4 product_ingredients: baca publik; tulis khusus admin/service_role
CREATE POLICY "product_ingredients_public_select"
  ON public.product_ingredients
  FOR SELECT
  TO anon, authenticated
  USING (true);

CREATE POLICY "product_ingredients_admin_all"
  ON public.product_ingredients
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- 4.5 ingredient_synonyms: baca publik; tulis khusus admin/service_role
CREATE POLICY "ingredient_synonyms_public_select"
  ON public.ingredient_synonyms
  FOR SELECT
  TO anon, authenticated
  USING (true);

CREATE POLICY "ingredient_synonyms_admin_all"
  ON public.ingredient_synonyms
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- 4.6 drug_brand_requests:
-- Publik/user boleh INSERT usulan baru (wajib status='pending', admin_notes NULL);
-- Hanya admin yang boleh SELECT antrean, UPDATE status, atau DELETE.
CREATE POLICY "drug_brand_requests_public_insert"
  ON public.drug_brand_requests
  FOR INSERT
  TO anon, authenticated
  WITH CHECK (
    status = 'pending'
    AND admin_notes IS NULL
    AND (submitted_by IS NULL OR submitted_by = auth.uid())
  );

CREATE POLICY "drug_brand_requests_admin_select"
  ON public.drug_brand_requests
  FOR SELECT
  TO authenticated
  USING (public.is_admin());

CREATE POLICY "drug_brand_requests_admin_update"
  ON public.drug_brand_requests
  FOR UPDATE
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY "drug_brand_requests_admin_delete"
  ON public.drug_brand_requests
  FOR DELETE
  TO authenticated
  USING (public.is_admin());

-- 4.7 drug_interactions: baca publik/terautentikasi; tulis khusus admin/service_role
CREATE POLICY "drug_interactions_public_select"
  ON public.drug_interactions
  FOR SELECT
  TO anon, authenticated
  USING (true);

CREATE POLICY "drug_interactions_admin_all"
  ON public.drug_interactions
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- 4.8 essential_dosing_rules: baca publik (kalkulator form gratis); tulis khusus admin/service_role
CREATE POLICY "essential_dosing_rules_public_select"
  ON public.essential_dosing_rules
  FOR SELECT
  TO anon, authenticated
  USING (true);

CREATE POLICY "essential_dosing_rules_admin_all"
  ON public.essential_dosing_rules
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- 4.9 literature_cache: baca untuk pengguna login (cache valid); tulis via service_role/admin
CREATE POLICY "literature_cache_authenticated_select"
  ON public.literature_cache
  FOR SELECT
  TO authenticated
  USING (expires_at > now());

CREATE POLICY "literature_cache_admin_all"
  ON public.literature_cache
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- 4.10 farmagazine_articles: publik hanya membaca artikel published; admin mengelola semua status
CREATE POLICY "farmagazine_articles_public_select_published"
  ON public.farmagazine_articles
  FOR SELECT
  TO anon, authenticated
  USING (status = 'published');

CREATE POLICY "farmagazine_articles_admin_all"
  ON public.farmagazine_articles
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- 4.11 ingredient_fetch_locks:
-- Tidak ada policy anon/authenticated — tabel lock ini 100% dikelola sisi server via service_role.

-- 4.12 user_usage_logs: user hanya membaca log miliknya sendiri; admin membaca semua
CREATE POLICY "user_usage_logs_select_own_or_admin"
  ON public.user_usage_logs
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id OR public.is_admin());

-- 4.13 payment_transactions: user hanya membaca transaksi miliknya sendiri; admin membaca semua
CREATE POLICY "payment_transactions_select_own_or_admin"
  ON public.payment_transactions
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id OR public.is_admin());
