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
    'news_clusters','news_briefs','loksewa_topics','loksewa_questions','loksewa_attempts',
    'loksewa_reviews','telegram_users','subscriptions','runs','deliveries','ai_usage',
    'dashboard_login_attempts','owner_settings'
  )
order by t.table_name;

-- 2. Required RPCs present.
select
  p.proname as object,
  case when p.proname is not null then 'OK' else 'MISSING' end as status
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in ('claim_delivery','expire_stale_delivery_leases','prune_operations','set_updated_at')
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
select id, age, country, timezone, deliveries_per_day, delivery_times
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
