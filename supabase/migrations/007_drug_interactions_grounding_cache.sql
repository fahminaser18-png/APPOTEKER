-- ============================================================================
-- Appoteker — 007_drug_interactions_grounding_cache.sql
-- Tahap 1 Modul Cek Interaksi Obat:
-- Menggantikan skema legacy DDInter (jika masih ada dari 001_initial_schema.sql)
-- dengan tabel lazy cache Search Grounding Drugs.com-First (`public.drug_interactions`).
--
-- Kebijakan Utama:
-- 1. Pasangan zat aktif kanonik (USAN lowercase) terurut alfabetis ketat:
--    `drug_a_norm < drug_b_norm` dengan `UNIQUE (drug_a_norm, drug_b_norm)`.
-- 2. Skala keparahan selaras Drugs.com: major | moderate | minor | none | unknown.
-- 3. `reference_links` menyimpan tautan terverifikasi grounding (Drugs.com prioritas 1).
-- 4. RLS ketat: `authenticated` hanya boleh `SELECT`; `INSERT/UPDATE/DELETE`
--    cache hanya dapat dilakukan server melalui `SUPABASE_SERVICE_ROLE_KEY`.
-- ============================================================================

-- 1. Hapus tabel legacy DDInter secara aman & idempotent hanya bila kolom lama masih ada
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'drug_interactions'
      AND column_name = 'ddinter_id_a'
  ) THEN
    DROP TABLE public.drug_interactions CASCADE;
  END IF;
END
$$;

-- 2. Buat tabel public.drug_interactions (Search Grounding Drugs.com-First + Lazy Cache)
CREATE TABLE IF NOT EXISTS public.drug_interactions (
  id bigserial PRIMARY KEY,
  drug_a_norm text NOT NULL
    CHECK (drug_a_norm = lower(trim(drug_a_norm)) AND char_length(drug_a_norm) > 0),
  drug_b_norm text NOT NULL
    CHECK (drug_b_norm = lower(trim(drug_b_norm)) AND char_length(drug_b_norm) > 0),
  drug_a_display text NOT NULL CHECK (char_length(trim(drug_a_display)) > 0),
  drug_b_display text NOT NULL CHECK (char_length(trim(drug_b_display)) > 0),
  severity text NOT NULL
    CHECK (severity IN ('major', 'moderate', 'minor', 'none', 'unknown')),
  summary_id text,
  mechanism_id text,
  clinical_effect_id text,
  management_id text,
  monitoring_parameters jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(monitoring_parameters) = 'array'),
  reference_links jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(reference_links) = 'array'),
  primary_source text NOT NULL CHECK (char_length(trim(primary_source)) > 0),
  source_tier text NOT NULL
    CHECK (source_tier IN ('drugs_com', 'secondary_clinical')),
  verified_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_drug_interactions_canonical_order CHECK (drug_a_norm COLLATE "C" < drug_b_norm COLLATE "C"),
  CONSTRAINT uq_drug_interactions_pair_norm UNIQUE (drug_a_norm, drug_b_norm)
);

-- 3. Indeks B-Tree untuk pencarian batch pasangan maupun per zat aktif
CREATE INDEX IF NOT EXISTS idx_drug_interactions_pair_norm
  ON public.drug_interactions (drug_a_norm, drug_b_norm);

CREATE INDEX IF NOT EXISTS idx_drug_interactions_drug_a_norm
  ON public.drug_interactions (drug_a_norm);

CREATE INDEX IF NOT EXISTS idx_drug_interactions_drug_b_norm
  ON public.drug_interactions (drug_b_norm);

CREATE INDEX IF NOT EXISTS idx_drug_interactions_verified_at
  ON public.drug_interactions (verified_at);

-- 4. Trigger auto-update updated_at
DROP TRIGGER IF EXISTS trg_drug_interactions_updated_at
  ON public.drug_interactions;

CREATE TRIGGER trg_drug_interactions_updated_at
  BEFORE UPDATE ON public.drug_interactions
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- 5. Row Level Security (RLS) & Hak Akses Ketat
-- `authenticated` hanya boleh SELECT; tulis cache HANYA lewat server (service_role)
ALTER TABLE public.drug_interactions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "drug_interactions_public_select" ON public.drug_interactions;
DROP POLICY IF EXISTS "drug_interactions_admin_all" ON public.drug_interactions;
DROP POLICY IF EXISTS "drug_interactions_authenticated_select" ON public.drug_interactions;

CREATE POLICY "drug_interactions_authenticated_select"
  ON public.drug_interactions
  FOR SELECT
  TO authenticated
  USING (true);

REVOKE ALL ON TABLE public.drug_interactions FROM PUBLIC;
REVOKE ALL ON TABLE public.drug_interactions FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.drug_interactions FROM authenticated;
GRANT SELECT ON TABLE public.drug_interactions TO authenticated;
GRANT ALL ON TABLE public.drug_interactions TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.drug_interactions_id_seq TO service_role;
