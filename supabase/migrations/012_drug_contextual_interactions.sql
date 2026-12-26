-- ============================================================================
-- Appoteker — 012_drug_contextual_interactions.sql
-- Tabel lazy cache per zat aktif untuk Interaksi Obat–Makanan ('food')
-- dan Interaksi Obat–Penyakit ('disease').
--
-- Kebijakan Utama:
-- 1. Kunci unik per zat aktif kanonik (lowercase) & tipe:
--    UNIQUE (drug_norm, interaction_type)
-- 2. TTL 180 hari (verified_at) dengan grounding Drugs.com-First + fallback openFDA/SmPC.
-- 3. RLS ketat: authenticated hanya boleh SELECT; tulis cache hanya lewat service_role.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.drug_contextual_interactions (
  id bigserial PRIMARY KEY,
  drug_norm text NOT NULL
    CHECK (drug_norm = lower(trim(drug_norm)) AND char_length(drug_norm) > 0),
  drug_display text NOT NULL CHECK (char_length(trim(drug_display)) > 0),
  interaction_type text NOT NULL
    CHECK (interaction_type IN ('food', 'disease')),
  overall_status text NOT NULL
    CHECK (overall_status IN ('has_interactions', 'none', 'unknown')),
  entries jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(entries) = 'array'),
  reference_links jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(reference_links) = 'array'),
  primary_source text NOT NULL CHECK (char_length(trim(primary_source)) > 0),
  source_tier text NOT NULL
    CHECK (source_tier IN ('drugs_com', 'secondary_clinical')),
  verified_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_drug_contextual_interactions_norm_type UNIQUE (drug_norm, interaction_type)
);

CREATE INDEX IF NOT EXISTS idx_drug_contextual_interactions_type_norm
  ON public.drug_contextual_interactions (interaction_type, drug_norm);

CREATE INDEX IF NOT EXISTS idx_drug_contextual_interactions_verified_at
  ON public.drug_contextual_interactions (verified_at);

DROP TRIGGER IF EXISTS trg_drug_contextual_interactions_updated_at
  ON public.drug_contextual_interactions;

CREATE TRIGGER trg_drug_contextual_interactions_updated_at
  BEFORE UPDATE ON public.drug_contextual_interactions
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.drug_contextual_interactions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "drug_contextual_interactions_authenticated_select"
  ON public.drug_contextual_interactions;

CREATE POLICY "drug_contextual_interactions_authenticated_select"
  ON public.drug_contextual_interactions
  FOR SELECT
  TO authenticated
  USING (true);

REVOKE ALL ON TABLE public.drug_contextual_interactions FROM PUBLIC;
REVOKE ALL ON TABLE public.drug_contextual_interactions FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.drug_contextual_interactions FROM authenticated;
GRANT SELECT ON TABLE public.drug_contextual_interactions TO authenticated;
GRANT ALL ON TABLE public.drug_contextual_interactions TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.drug_contextual_interactions_id_seq TO service_role;
