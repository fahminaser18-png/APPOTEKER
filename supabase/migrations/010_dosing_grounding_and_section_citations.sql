-- 010_dosing_grounding_and_section_citations.sql
-- Menambahkan profil dosis terstruktur, sitasi terverifikasi per bagian monografi,
-- versioning skema monografi (v2), dan kolom kurasi klinis pada essential_dosing_rules.

ALTER TABLE public.active_ingredients
  ADD COLUMN IF NOT EXISTS dosing_profile jsonb,
  ADD COLUMN IF NOT EXISTS section_citations jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS monograph_schema_version integer NOT NULL DEFAULT 1;

CREATE INDEX IF NOT EXISTS idx_active_ingredients_outdated_schema
  ON public.active_ingredients (monograph_schema_version)
  WHERE clinical_synced_at IS NOT NULL AND monograph_schema_version < 2;

ALTER TABLE public.essential_dosing_rules
  ADD COLUMN IF NOT EXISTS route_group text NOT NULL DEFAULT 'oral',
  ADD COLUMN IF NOT EXISTS dosing_text_id text,
  ADD COLUMN IF NOT EXISTS regimens jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS renal_hepatic_note text,
  ADD COLUMN IF NOT EXISTS reference_url text,
  ADD COLUMN IF NOT EXISTS verified_by text,
  ADD COLUMN IF NOT EXISTS verified_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_essential_dosing_rules_ingredient_route
  ON public.essential_dosing_rules (ingredient_id, route_group);
