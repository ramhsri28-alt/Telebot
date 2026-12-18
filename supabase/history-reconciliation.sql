-- supabase/history-reconciliation.sql
-- Read-only. Run in the Supabase SQL Editor to see both directions of the hosted
-- migration-history reconciliation and the exact `supabase migration repair`
-- commands, without writing anything.
--
-- WHY TWO DIRECTIONS ARE NEEDED
-- The first sixteen migrations were applied through the hosted SQL Editor, so
-- supabase_migrations.schema_migrations holds the *apply timestamp* of each run
-- (20261205110146, …) instead of the local filename timestamp
-- (20261204090000_helpers, …). The schema already contains their SQL. The CLI
-- compares `version` strings only, so today every local file looks unapplied AND
-- the table holds sixteen version rows that no local file can ever match.
-- Inserting the local timestamps alone is therefore not enough: the legacy rows
-- stay behind, and `supabase db push` still refuses because the remote history
-- contains versions that are not in supabase/migrations. A clean history needs
-- both:
--
--   A. insert the sixteen local timestamps  (repair --status applied  -> INSERT)
--   B. delete the sixteen legacy timestamps (repair --status reverted -> DELETE)
--
-- ORDER MATTERS: A before B. `--status reverted` deletes a row, so reverting
-- first would open a window in which a migration whose SQL *is* in the hosted
-- schema has no history row; an interrupted run plus an unaware `db push` would
-- then run that SQL a second time. Applying A first keeps the history a superset
-- of the truth at every intermediate step, so an interruption can only produce
-- the noisy but harmless "remote versions not found locally" error. Neither
-- command touches the schema: `--status applied` inserts one history row,
-- `--status reverted` deletes one. No migration SQL is executed either way.
--
-- Nothing here is applied. These statements only print the commands; running them
-- is a separate, explicitly authorised act. The three pending migrations
-- (20261207100000, 20261207110000, 20261207120000) are deliberately absent from
-- both lists: they must stay pending and be applied by `supabase db push`.
--
-- Keep the VALUES lists in sync with supabase/migration-history.json, which
-- scripts/check-migration-history.mjs and src/core/db/migration-history.test.ts read.

-- (1) Direction A — local timestamps that must be recorded as applied.
--     Expect: sixteen MISSING rows, sixteen commands, no OK rows beforehand.
with local(version, name, hosted_version) as (
  values
    ('20261204090000', '20261204090000_helpers', '20261205110146'),
    ('20261204090100', '20261204090100_sources_items', '20261205110209'),
    ('20261204090200', '20261204090200_module_details', '20261205110230'),
    ('20261204090300', '20261204090300_loksewa', '20261205110249'),
    ('20261204090400', '20261204090400_operations', '20261205110318'),
    ('20261204090500', '20261204090500_indexes', '20261205110335'),
    ('20261204090600', '20261204090600_rls', '20261205110346'),
    ('20261204090700', '20261204090700_maintenance', '20261205110401'),
    ('20261204100000', '20261204100000_candidate_membership', '20261205110412'),
    ('20261204100100', '20261204100100_service_role_grants', '20261205110421'),
    ('20261205090000', '20261205090000_owner_settings', '20261205110435'),
    ('20261205090100', '20261205090100_delivery_slots', '20261205110452'),
    ('20261206090000', '20261206090000_news_details', '20261206120000'),
    ('20261206091000', '20261206091000_news_details_ai', '20261206120001'),
    ('20261206092000', '20261206092000_ai_usage_reservation', '20261206120002'),
    ('20261207090000', '20261207090000_automation_schedules', '20261207013703')
)
select
  l.version,
  l.name,
  l.hosted_version,
  h.version as recorded_as,
  case when h.version is null then 'MISSING — apply required' else 'OK' end as status,
  case
    when h.version is null
      then 'supabase migration repair --status applied ' || l.version || ' --remote'
  end as command
from local l
left join supabase_migrations.schema_migrations h on h.version = l.version
order by l.version;

-- (2) Direction B — the legacy apply-timestamp rows that must be deleted.
--     Expect: sixteen PRESENT rows before the repair, sixteen GONE rows after it.
with legacy(legacy_version, local_version) as (
  values
    ('20261205110146', '20261204090000'),
    ('20261205110209', '20261204090100'),
    ('20261205110230', '20261204090200'),
    ('20261205110249', '20261204090300'),
    ('20261205110318', '20261204090400'),
    ('20261205110335', '20261204090500'),
    ('20261205110346', '20261204090600'),
    ('20261205110401', '20261204090700'),
    ('20261205110412', '20261204100000'),
    ('20261205110421', '20261204100100'),
    ('20261205110435', '20261205090000'),
    ('20261205110452', '20261205090100'),
    ('20261206120000', '20261206090000'),
    ('20261206120001', '20261206091000'),
    ('20261206120002', '20261206092000'),
    ('20261207013703', '20261207090000')
)
select
  lg.legacy_version,
  lg.local_version,
  h.name as recorded_name,
  case
    when h.version is null then 'GONE — already reverted'
    else 'PRESENT — revert required'
  end as status,
  case
    when h.version is not null
      then 'supabase migration repair --status reverted ' || lg.legacy_version || ' --remote'
  end as command
from legacy lg
left join supabase_migrations.schema_migrations h on h.version = lg.legacy_version
order by lg.legacy_version;

-- (3) Anything in the history that is neither a local timestamp nor an expected
--     legacy timestamp. Expect zero rows; a row here needs an explanation before
--     any repair is run, because it may be a migration applied outside this repo.
with expected(version) as (
  values
    ('20261204090000'), ('20261204090100'), ('20261204090200'), ('20261204090300'),
    ('20261204090400'), ('20261204090500'), ('20261204090600'), ('20261204090700'),
    ('20261204100000'), ('20261204100100'), ('20261205090000'), ('20261205090100'),
    ('20261206090000'), ('20261206091000'), ('20261206092000'), ('20261207090000'),
    ('20261207100000'), ('20261207110000'), ('20261207120000'),
    ('20261218090000'), ('20261218091000'), ('20261218092000'), ('20261218093000'), ('20261218094000'),
    ('20261218100000'),
    ('20261205110146'), ('20261205110209'), ('20261205110230'), ('20261205110249'),
    ('20261205110318'), ('20261205110335'), ('20261205110346'), ('20261205110401'),
    ('20261205110412'), ('20261205110421'), ('20261205110435'), ('20261205110452'),
    ('20261206120000'), ('20261206120001'), ('20261206120002'), ('20261207013703')
)
select h.version, h.name
from supabase_migrations.schema_migrations h
where h.version not in (select version from expected)
order by h.version;

-- (4) Verdict. Expect local_recorded = 16, legacy_remaining = 0, total rows = 16
--     before `supabase db push`, and 19 afterwards (16 recorded + 3 pushed).
with local(version) as (
  values
    ('20261204090000'), ('20261204090100'), ('20261204090200'), ('20261204090300'),
    ('20261204090400'), ('20261204090500'), ('20261204090600'), ('20261204090700'),
    ('20261204100000'), ('20261204100100'), ('20261205090000'), ('20261205090100'),
    ('20261206090000'), ('20261206091000'), ('20261206092000'), ('20261207090000')
),
legacy(version) as (
  values
    ('20261205110146'), ('20261205110209'), ('20261205110230'), ('20261205110249'),
    ('20261205110318'), ('20261205110335'), ('20261205110346'), ('20261205110401'),
    ('20261205110412'), ('20261205110421'), ('20261205110435'), ('20261205110452'),
    ('20261206120000'), ('20261206120001'), ('20261206120002'), ('20261207013703')
)
select
  (select count(*) from supabase_migrations.schema_migrations h
    where h.version in (select version from local)) as local_recorded,
  (select count(*) from local) as local_expected,
  (select count(*) from supabase_migrations.schema_migrations h
    where h.version in (select version from legacy)) as legacy_remaining,
  (select count(*) from supabase_migrations.schema_migrations) as history_rows,
  case
    when (select count(*) from supabase_migrations.schema_migrations h
           where h.version in (select version from local)) = (select count(*) from local)
     and (select count(*) from supabase_migrations.schema_migrations h
           where h.version in (select version from legacy)) = 0
      then 'RECONCILED — db push should show only the three pending migrations'
      else 'NOT RECONCILED — run A (applied) then B (reverted), then check again'
  end as verdict;
