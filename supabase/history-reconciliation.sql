-- supabase/history-reconciliation.sql
-- Read-only. Run in the Supabase SQL Editor to see exactly which local migration
-- timestamps the CLI is missing and which `supabase migration repair` commands
-- would record them.
--
-- Context: the first sixteen migrations were applied through the hosted SQL
-- Editor, so `supabase_migrations.schema_migrations.version` holds the *apply
-- timestamp* (20261205110146, …) rather than the local filename timestamp
-- (20261204090000, …). The schema already contains their SQL; the CLI just cannot
-- match the versions. Because `version` is the only key it compares,
-- `supabase db push` sees sixteen "unapplied" files and refuses.
--
-- This query never writes. Recording the mapping is a separate, explicitly
-- authorised step (`supabase migration repair --status applied <version>`, which
-- only inserts history rows and executes no migration SQL).
--
-- Keep this VALUES list in sync with supabase/migration-history.json; the file
-- scripts/check-migration-history.mjs reads the JSON.

with local(version, name) as (
  values
    ('20261204090000', '20261204090000_helpers'),
    ('20261204090100', '20261204090100_sources_items'),
    ('20261204090200', '20261204090200_module_details'),
    ('20261204090300', '20261204090300_loksewa'),
    ('20261204090400', '20261204090400_operations'),
    ('20261204090500', '20261204090500_indexes'),
    ('20261204090600', '20261204090600_rls'),
    ('20261204090700', '20261204090700_maintenance'),
    ('20261204100000', '20261204100000_candidate_membership'),
    ('20261204100100', '20261204100100_service_role_grants'),
    ('20261205090000', '20261205090000_owner_settings'),
    ('20261205090100', '20261205090100_delivery_slots'),
    ('20261206090000', '20261206090000_news_details'),
    ('20261206091000', '20261206091000_news_details_ai'),
    ('20261206092000', '20261206092000_ai_usage_reservation'),
    ('20261207090000', '20261207090000_automation_schedules')
)
select
  l.version,
  l.name,
  h.version as hosted_version,
  h.name as hosted_name,
  case when h.version is null then 'MISSING — repair required' else 'OK' end as status,
  case
    when h.version is null then 'supabase migration repair --status applied ' || l.version
    else null
  end as repair_command
from local l
left join supabase_migrations.schema_migrations h on h.version = l.version
order by l.version;

-- Hosted rows the CLI cannot map back to a local filename. Expect exactly the
-- sixteen legacy apply-timestamp rows; they are harmless once the local
-- timestamps are recorded above. Anything else needs an explanation before
-- pushing.
with local(version) as (
  values
    ('20261204090000'), ('20261204090100'), ('20261204090200'), ('20261204090300'),
    ('20261204090400'), ('20261204090500'), ('20261204090600'), ('20261204090700'),
    ('20261204100000'), ('20261204100100'), ('20261205090000'), ('20261205090100'),
    ('20261206090000'), ('20261206091000'), ('20261206092000'), ('20261207090000'),
    ('20261207100000'), ('20261207110000'), ('20261207120000')
)
select h.version, h.name
from supabase_migrations.schema_migrations h
where h.version not in (select version from local)
order by h.version;
