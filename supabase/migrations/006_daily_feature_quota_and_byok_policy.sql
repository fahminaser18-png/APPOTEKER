-- ============================================================================
-- Appoteker — 006_daily_feature_quota_and_byok_policy.sql
-- Pembaruan Kebijakan Akses Langkah 8:
-- 1. Pastikan kolom profiles (role, tier, full_name), trigger on_auth_user_created,
--    dan RLS ketat anti privilege escalation (idempotent atas migrasi 001–005).
-- 2. Tabel user_daily_feature_usage (PK: user_id, feature_key, usage_date)
--    dengan RLS user hanya boleh SELECT miliknya sendiri.
-- 3. RPC atomik consume_daily_feature_quota(p_user_id, p_feature_key, p_daily_limit)
--    memakai tanggal zona waktu Asia/Jakarta (reset otomatis 00.00 WIB).
-- 4. RPC read-only get_daily_feature_usage_summary untuk ringkasan kuota harian.
-- ============================================================================

-- 1. Pastikan struktur & perlindungan tabel public.profiles tetap lengkap & idempotent
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS full_name text,
  ADD COLUMN IF NOT EXISTS tier text NOT NULL DEFAULT 'free';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'profiles_tier_check'
      AND conrelid = 'public.profiles'::regclass
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_tier_check
      CHECK (tier IN ('free', 'pro'));
  END IF;
END
$$;

-- Trigger on_auth_user_created idempotent pada auth.users
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_full_name text;
BEGIN
  v_full_name := NULLIF(
    trim(
      coalesce(
        NEW.raw_user_meta_data ->> 'full_name',
        NEW.raw_user_meta_data ->> 'name',
        ''
      )
    ),
    ''
  );

  INSERT INTO public.profiles (
    id,
    full_name,
    role,
    tier
  )
  VALUES (
    NEW.id,
    v_full_name,
    'user',
    'free'
  )
  ON CONFLICT (id) DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_user();

-- Pastikan seluruh user auth.users yang sudah ada memiliki baris profiles
INSERT INTO public.profiles (id, full_name, role, tier)
SELECT
  u.id,
  NULLIF(
    trim(
      coalesce(
        u.raw_user_meta_data ->> 'full_name',
        u.raw_user_meta_data ->> 'name',
        ''
      )
    ),
    ''
  ),
  'user',
  'free'
FROM auth.users u
ON CONFLICT (id) DO NOTHING;

-- RLS ketat & hak kolom pada public.profiles (user hanya boleh baca profil sendiri & edit full_name)
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "profiles_select_own_or_admin" ON public.profiles;
CREATE POLICY "profiles_select_own_or_admin"
  ON public.profiles
  FOR SELECT
  TO authenticated
  USING (auth.uid() = id OR public.is_admin());

DROP POLICY IF EXISTS "profiles_update_own_full_name" ON public.profiles;
CREATE POLICY "profiles_update_own_full_name"
  ON public.profiles
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

REVOKE INSERT, UPDATE, DELETE ON public.profiles FROM anon, authenticated;
GRANT UPDATE (full_name) ON public.profiles TO authenticated;

CREATE OR REPLACE FUNCTION public.prevent_profile_privilege_escalation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF current_user IN ('anon', 'authenticated') THEN
    IF NEW.role IS DISTINCT FROM OLD.role
       OR NEW.tier IS DISTINCT FROM OLD.tier
       OR NEW.tester_credits_used IS DISTINCT FROM OLD.tester_credits_used
       OR NEW.pro_expires_at IS DISTINCT FROM OLD.pro_expires_at
    THEN
      RAISE EXCEPTION 'PROFILE_SENSITIVE_FIELDS_PROTECTED'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_profiles_guard_sensitive_fields ON public.profiles;
CREATE TRIGGER trg_profiles_guard_sensitive_fields
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_profile_privilege_escalation();

-- 2. Tabel user_daily_feature_usage (Kuota 3x/Fitur/Hari, Zona Waktu Asia/Jakarta)
CREATE TABLE IF NOT EXISTS public.user_daily_feature_usage (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  feature_key text NOT NULL CHECK (char_length(trim(feature_key)) > 0),
  usage_date date NOT NULL DEFAULT (timezone('Asia/Jakarta', now()))::date,
  usage_count integer NOT NULL DEFAULT 0 CHECK (usage_count >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, feature_key, usage_date)
);

CREATE INDEX IF NOT EXISTS idx_user_daily_feature_usage_user_date
  ON public.user_daily_feature_usage (user_id, usage_date);

DROP TRIGGER IF EXISTS trg_user_daily_feature_usage_updated_at
  ON public.user_daily_feature_usage;
CREATE TRIGGER trg_user_daily_feature_usage_updated_at
  BEFORE UPDATE ON public.user_daily_feature_usage
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.user_daily_feature_usage ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "user_daily_feature_usage_select_own_or_admin"
  ON public.user_daily_feature_usage;
CREATE POLICY "user_daily_feature_usage_select_own_or_admin"
  ON public.user_daily_feature_usage
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id OR public.is_admin());

-- Mutasi kuota hanya boleh melalui RPC SECURITY DEFINER / service_role (anti manipulasi client)
REVOKE INSERT, UPDATE, DELETE ON public.user_daily_feature_usage FROM anon, authenticated;

-- 3. RPC Atomik consume_daily_feature_quota (Zona Waktu Asia/Jakarta, Reset 00:00 WIB)
CREATE OR REPLACE FUNCTION public.consume_daily_feature_quota(
  p_user_id uuid,
  p_feature_key text,
  p_daily_limit integer DEFAULT 3
)
RETURNS TABLE (
  allowed boolean,
  used integer,
  remaining integer,
  "limit" integer,
  reset_date date
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_feature text := lower(trim(coalesce(p_feature_key, '')));
  v_limit integer := GREATEST(1, COALESCE(p_daily_limit, 3));
  v_today date := (timezone('Asia/Jakarta', now()))::date;
  v_reset_date date := ((timezone('Asia/Jakarta', now()))::date + 1);
  v_used integer;
BEGIN
  IF v_feature = '' THEN
    RAISE EXCEPTION 'FEATURE_KEY_REQUIRED' USING ERRCODE = '22023';
  END IF;

  -- Upsert kondisional atomik: hanya menambah usage_count bila < v_limit (anti race condition)
  INSERT INTO public.user_daily_feature_usage (
    user_id,
    feature_key,
    usage_date,
    usage_count
  )
  VALUES (
    p_user_id,
    v_feature,
    v_today,
    1
  )
  ON CONFLICT (user_id, feature_key, usage_date)
  DO UPDATE SET
    usage_count = public.user_daily_feature_usage.usage_count + 1,
    updated_at = now()
  WHERE public.user_daily_feature_usage.usage_count < v_limit
  RETURNING public.user_daily_feature_usage.usage_count
  INTO v_used;

  IF FOUND THEN
    RETURN QUERY SELECT
      true,
      v_used,
      GREATEST(0, v_limit - v_used),
      v_limit,
      v_reset_date;
    RETURN;
  END IF;

  -- Tidak ter-update karena kuota harian fitur tersebut sudah habis
  SELECT u.usage_count
  INTO v_used
  FROM public.user_daily_feature_usage u
  WHERE u.user_id = p_user_id
    AND u.feature_key = v_feature
    AND u.usage_date = v_today;

  v_used := COALESCE(v_used, v_limit);

  RETURN QUERY SELECT
    false,
    v_used,
    GREATEST(0, v_limit - v_used),
    v_limit,
    v_reset_date;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_daily_feature_quota(uuid, text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.consume_daily_feature_quota(uuid, text, integer) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_daily_feature_quota(uuid, text, integer) TO service_role;

-- 4. RPC Read-Only get_daily_feature_usage_summary (Ringkasan Pemakaian Harian Seluruh Fitur)
CREATE OR REPLACE FUNCTION public.get_daily_feature_usage_summary(
  p_user_id uuid DEFAULT auth.uid(),
  p_daily_limit integer DEFAULT 3
)
RETURNS TABLE (
  feature_key text,
  used integer,
  remaining integer,
  "limit" integer,
  usage_date date,
  reset_date date
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_target_user uuid := COALESCE(p_user_id, auth.uid());
  v_limit integer := GREATEST(1, COALESCE(p_daily_limit, 3));
  v_today date := (timezone('Asia/Jakarta', now()))::date;
  v_reset_date date := ((timezone('Asia/Jakarta', now()))::date + 1);
BEGIN
  IF v_target_user IS NULL THEN
    RETURN;
  END IF;

  -- Cegah pengguna authenticated membaca kuota pengguna lain (kecuali admin/service_role)
  IF current_user IN ('anon', 'authenticated')
     AND v_target_user IS DISTINCT FROM auth.uid()
     AND NOT public.is_admin()
  THEN
    RAISE EXCEPTION 'FORBIDDEN_QUOTA_READ' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    u.feature_key,
    u.usage_count AS used,
    GREATEST(0, v_limit - u.usage_count) AS remaining,
    v_limit AS "limit",
    u.usage_date,
    v_reset_date AS reset_date
  FROM public.user_daily_feature_usage u
  WHERE u.user_id = v_target_user
    AND u.usage_date = v_today
  ORDER BY u.feature_key ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_daily_feature_usage_summary(uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_daily_feature_usage_summary(uuid, integer) FROM anon;
GRANT EXECUTE ON FUNCTION public.get_daily_feature_usage_summary(uuid, integer) TO authenticated, service_role;
