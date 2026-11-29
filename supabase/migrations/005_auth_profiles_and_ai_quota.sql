-- ============================================================================
-- Appoteker — 005_auth_profiles_and_ai_quota.sql
-- Langkah 8: Supabase Auth, Profil Pengguna, RLS Ketat, & Kuota Free Tester 3x Atomik
-- Kompatibel penuh dengan 001_initial_schema.sql (idempotent, tanpa bentrok tabel).
-- ============================================================================

-- 1. Lengkapi kolom tabel public.profiles secara idempotent
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS full_name text,
  ADD COLUMN IF NOT EXISTS tier text NOT NULL DEFAULT 'free',
  ADD COLUMN IF NOT EXISTS free_ai_quota_used integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS free_ai_quota_limit integer NOT NULL DEFAULT 3;

-- Tambahkan CHECK constraint secara idempotent (hindari error bila dijalankan ulang)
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

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'profiles_free_ai_quota_used_check'
      AND conrelid = 'public.profiles'::regclass
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_free_ai_quota_used_check
      CHECK (free_ai_quota_used >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'profiles_free_ai_quota_limit_check'
      AND conrelid = 'public.profiles'::regclass
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_free_ai_quota_limit_check
      CHECK (free_ai_quota_limit >= 0);
  END IF;
END
$$;

-- 2. Sinkronisasi data profil lama (bila sudah ada pengguna terdaftar dari migrasi 001)
UPDATE public.profiles
SET
  free_ai_quota_used = GREATEST(free_ai_quota_used, COALESCE(tester_credits_used, 0)),
  tier = CASE
    WHEN pro_expires_at IS NOT NULL AND pro_expires_at > now() THEN 'pro'
    ELSE tier
  END
WHERE
  free_ai_quota_used < COALESCE(tester_credits_used, 0)
  OR (pro_expires_at IS NOT NULL AND pro_expires_at > now() AND tier <> 'pro');

-- Pastikan seluruh akun auth.users yang sudah ada memiliki baris public.profiles
INSERT INTO public.profiles (
  id,
  full_name,
  role,
  tier,
  free_ai_quota_used,
  free_ai_quota_limit,
  tester_credits_used
)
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
  'free',
  0,
  3,
  0
FROM auth.users u
ON CONFLICT (id) DO NOTHING;

-- 3. Trigger on_auth_user_created idempotent pada auth.users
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
    tier,
    free_ai_quota_used,
    free_ai_quota_limit,
    tester_credits_used
  )
  VALUES (
    NEW.id,
    v_full_name,
    'user',
    'free',
    0,
    3,
    0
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

-- 4. RLS ketat + perlindungan kolom sensitif (anti privilege escalation dari client)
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

-- Kunci hak akses tingkat kolom: client authenticated HANYA boleh UPDATE full_name
REVOKE INSERT, UPDATE, DELETE ON public.profiles FROM anon, authenticated;
GRANT UPDATE (full_name) ON public.profiles TO authenticated;

-- Defense-in-depth trigger: cegah client mengubah role, tier, atau kuota sendiri
CREATE OR REPLACE FUNCTION public.prevent_profile_privilege_escalation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF current_user IN ('anon', 'authenticated') THEN
    IF NEW.role IS DISTINCT FROM OLD.role
       OR NEW.tier IS DISTINCT FROM OLD.tier
       OR NEW.free_ai_quota_used IS DISTINCT FROM OLD.free_ai_quota_used
       OR NEW.free_ai_quota_limit IS DISTINCT FROM OLD.free_ai_quota_limit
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

-- 5. Fungsi RPC atomik consume_free_ai_quota(p_user_id uuid) — anti race condition
CREATE OR REPLACE FUNCTION public.consume_free_ai_quota(
  p_user_id uuid
)
RETURNS TABLE (
  allowed boolean,
  quota_used integer,
  quota_limit integer,
  quota_remaining integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_used integer;
  v_limit integer;
BEGIN
  -- Pembaruan kondisional atomik dengan row-level lock PostgreSQL
  UPDATE public.profiles
  SET
    free_ai_quota_used = free_ai_quota_used + 1,
    tester_credits_used = free_ai_quota_used + 1
  WHERE id = p_user_id
    AND free_ai_quota_used < free_ai_quota_limit
  RETURNING free_ai_quota_used, free_ai_quota_limit
  INTO v_used, v_limit;

  IF FOUND THEN
    RETURN QUERY SELECT
      true,
      v_used,
      v_limit,
      GREATEST(0, v_limit - v_used);
    RETURN;
  END IF;

  -- Tidak ter-update: kuota habis atau profil belum ditemukan
  SELECT p.free_ai_quota_used, p.free_ai_quota_limit
  INTO v_used, v_limit
  FROM public.profiles p
  WHERE p.id = p_user_id;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 0, 3, 0;
    RETURN;
  END IF;

  RETURN QUERY SELECT
    false,
    v_used,
    v_limit,
    GREATEST(0, v_limit - v_used);
END;
$$;

REVOKE ALL ON FUNCTION public.consume_free_ai_quota(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.consume_free_ai_quota(uuid) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_free_ai_quota(uuid) TO service_role;

-- Jaga fungsi lama consume_tester_credit tetap selaras bila dipanggil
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
  SET
    free_ai_quota_used = free_ai_quota_used + 1,
    tester_credits_used = free_ai_quota_used + 1
  WHERE id = p_user_id
    AND free_ai_quota_used < LEAST(free_ai_quota_limit, p_max_credits)
  RETURNING free_ai_quota_used INTO v_updated_credits;

  RETURN v_updated_credits;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_tester_credit(uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.consume_tester_credit(uuid, integer) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_tester_credit(uuid, integer) TO service_role;
