-- supabase/verify.sql
-- Read-only verification of a hosted Supabase project against this repository's
-- migration set. Run in the Supabase SQL Editor (or psql) after applying all
-- migrations. It only reads pg_catalog / information_schema; it never modifies
-- or deletes data. Review the result rows; any row with status <> 'OK' means a
-- required object is missing or misconfigured.

-- 1. Required tables present + RLS enabled.
select
  t.table_name as object,
  case when c.relrowsecurity then 'OK' else 'MISSING RLS' end as status
from information_schema.tables t
join pg_class c on c.relname = t.table_name
join pg_namespace n on n.oid = c.relnamespace and n.nspname = t.table_schema
where t.table_schema = 'public'
  and t.table_type = 'BASE TABLE'
  and t.table_name in (
    'sources','items','item_modules','earning_opportunities','career_opportunities',
    'news_details','news_clusters','news_briefs','telegram_users','subscriptions','runs',
    'deliveries','ai_usage','ai_budget','dashboard_login_attempts','owner_settings'
  )
order by t.table_name;

-- 2. Required RPCs present.
select
  p.proname as object,
  case when p.proname is not null then 'OK' else 'MISSING' end as status
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in ('claim_delivery','expire_stale_delivery_leases','prune_operations','reserve_ai_attempt','set_updated_at')
order by p.proname;

-- 3. anon must not have table privileges.
select
  grantee, table_name, privilege_type
from information_schema.role_table_grants
where grantee = 'anon' and table_schema = 'public';

-- 4. service_role must have SELECT on every public table.
select
  (select count(*) from information_schema.tables
     where table_schema = 'public' and table_type = 'BASE TABLE') as public_tables,
  (select count(distinct table_name) from information_schema.role_table_grants
     where grantee = 'service_role' and table_schema = 'public' and privilege_type = 'SELECT') as service_role_select_tables;

-- 5. owner_settings singleton row.
select id, age, country, timezone, deliveries_per_day, delivery_times,
       earning_collection_enabled, earning_collection_time,
       career_collection_enabled, career_collection_time,
       news_collection_enabled, news_collection_time
from public.owner_settings where id = 'owner';

-- 6. Unique constraints that back idempotency.
select conname, pg_get_constraintdef(oid) as definition
from pg_constraint
where conrelid in (
  'public.items'::regclass, 'public.item_modules'::regclass,
  'public.deliveries'::regclass, 'public.runs'::regclass,
  'public.owner_settings'::regclass
)
and contype in ('u','p')
order by conrelid::text, conname;

-- 7. Daily News detail columns and AI provenance.
select column_name, data_type
from information_schema.columns
where table_schema = 'public' and table_name = 'news_details'
order by ordinal_position;

-- 8. No Loksewa objects remain in the active schema.
select table_name from information_schema.tables
where table_schema = 'public'
  and table_name in ('loksewa_topics','loksewa_questions','loksewa_attempts','loksewa_reviews');

-- 9. No check constraint still allows the retired module. Any row here means a
--    module allow-list was not narrowed by 20261207100000.
select conrelid::regclass::text as table_name, conname,
       pg_get_constraintdef(oid) as definition
from pg_constraint
where contype = 'c'
  and connamespace = 'public'::regnamespace
  and pg_get_constraintdef(oid) ilike '%loksewa%'
order by conname;

-- 10. Collection must precede the first delivery, otherwise the day's briefing
--     waits for the delivery sweeper's three-day look-back. Expect status NULL;
--     collection_not_before_delivery warnings surface in the settings API.
select id,
       earning_collection_time, career_collection_time, news_collection_time,
       delivery_times[1] as first_delivery_time,
       case
         when earning_collection_enabled and earning_collection_time >= delivery_times[1]
           then 'WARN earning collects at or after delivery'
         when career_collection_enabled and career_collection_time >= delivery_times[1]
           then 'WARN career collects at or after delivery'
         when news_collection_enabled and news_collection_time >= delivery_times[1]
           then 'WARN news collects at or after delivery'
       end as status
from public.owner_settings
where id = 'owner';

-- 11. rls_auto_enable must not be executable by PUBLIC / anon / authenticated.
--     The event trigger still fires because it runs as the function owner.
select p.proname as object,
       has_function_privilege('anon', p.oid, 'execute') as anon_can_execute,
       has_function_privilege('authenticated', p.oid, 'execute') as authenticated_can_execute,
       exists (
         select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
          where a.grantee = 0 and a.privilege_type = 'EXECUTE'
       ) as public_can_execute
from pg_proc p
where p.oid = to_regprocedure('public.rls_auto_enable()');

-- 12. Hosted migration history vs this repository. Run supabase/history-reconciliation.sql
--     for the per-file mapping and the exact `supabase migration repair` commands
--     (applied for the sixteen local timestamps, then reverted for the sixteen
--     legacy apply timestamps); this query only counts the recorded rows.
--     Before `db push` the count is 16; afterwards it is 19.
select count(*) as recorded_versions from supabase_migrations.schema_migrations;
