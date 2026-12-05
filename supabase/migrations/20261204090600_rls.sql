-- 20261204090600_rls.sql
-- Row Level Security on every table, no permissive policy.
--
-- Server code uses the service role, which bypasses RLS; the anon/authenticated
-- roles get no table privileges and no policy, so a leaked client key reads
-- nothing. Repository reads still scope by chat_id explicitly — RLS is defence in
-- depth, not a substitute for scoping (AGENTS.md §3.4).

do $$
declare
  v_table text;
  v_tables text[] := array[
    'sources',
    'items',
    'item_modules',
    'earning_opportunities',
    'career_opportunities',
    'news_clusters',
    'news_briefs',
    'loksewa_topics',
    'loksewa_questions',
    'loksewa_attempts',
    'loksewa_reviews',
    'telegram_users',
    'subscriptions',
    'runs',
    'deliveries',
    'ai_usage',
    'dashboard_login_attempts'
  ];
begin
  foreach v_table in array v_tables loop
    execute format('alter table public.%I enable row level security', v_table);
  end loop;
end
$$;

-- Supabase provisions these roles; a local/disposable Postgres may not have them.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin noinherit;
  end if;
end
$$;

revoke all on all tables in schema public from anon;
revoke all on all tables in schema public from authenticated;
revoke all on all sequences in schema public from anon;
revoke all on all sequences in schema public from authenticated;

alter default privileges in schema public revoke all on tables from anon;
alter default privileges in schema public revoke all on tables from authenticated;

-- Functions are executable by PUBLIC by default; the RPCs are server-only.
-- Maintenance-function revokes live in the maintenance migration, after those
-- functions are created.
revoke all on function public.claim_delivery(bigint, text, date, integer, text) from public;
