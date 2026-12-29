-- Isolate radar tables in schema `radar` so a radar query/lock storm cannot
-- share the public search_path with auth, sessions, instances, or credits.
-- Historical migrations still create the tables in public; this migration
-- moves them. Unqualified radar SQL keeps working when search_path is
-- `radar,public`. Cross-schema FKs to public.users are preserved.

CREATE SCHEMA IF NOT EXISTS radar;

DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'radar_notices',
    'radar_notice_versions',
    'radar_rules',
    'radar_runs',
    'radar_matches',
    'radar_followups',
    'radar_notifications',
    'radar_provider_cursors',
    'radar_notice_details',
    'radar_call_attempts',
    'radar_contact_checks',
    'radar_contact_usage',
    'radar_notice_enrichment'
  ]
  LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.tables
       WHERE table_schema = 'public' AND table_name = tbl
    ) THEN
      EXECUTE format('ALTER TABLE public.%I SET SCHEMA radar', tbl);
    END IF;
  END LOOP;
END $$;
