-- 20261218092000_source_management.sql
-- Shared Source Management fields for earning and news, plus check and change history.
-- Additive and safe to re-run. Server access only: RLS is enabled with no policies.

alter table public.sources
  add column if not exists platform text not null default '',
  add column if not exists notes text not null default '',
  add column if not exists category_hint text,
  add column if not exists settings jsonb not null default '{}'::jsonb,
  add column if not exists archived_at timestamptz,
  add column if not exists last_success_at timestamptz,
  add column if not exists last_item_count integer not null default 0,
  add column if not exists is_owner_added boolean not null default false;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.sources'::regclass
      and conname = 'sources_category_hint_allowed'
  ) then
    alter table public.sources
      add constraint sources_category_hint_allowed
      check (category_hint is null or category_hint in ('nepal', 'world', 'technology', 'ai', 'science', 'business'));
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.sources'::regclass
      and conname = 'sources_settings_object'
  ) then
    alter table public.sources
      add constraint sources_settings_object
      check (jsonb_typeof(settings) = 'object');
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.sources'::regclass
      and conname = 'sources_last_item_count_non_negative'
  ) then
    alter table public.sources
      add constraint sources_last_item_count_non_negative
      check (last_item_count >= 0);
  end if;
end $$;

create table if not exists public.source_checks (
  id uuid primary key default gen_random_uuid(),
  source_id uuid not null references public.sources (id) on delete cascade,
  checked_at timestamptz not null default now(),
  ok boolean not null,
  http_status integer,
  error text,
  item_count integer not null default 0,
  duration_ms integer not null default 0,
  constraint source_checks_item_count_non_negative check (item_count >= 0),
  constraint source_checks_duration_non_negative check (duration_ms >= 0)
);

create index if not exists source_checks_source_checked_idx
  on public.source_checks (source_id, checked_at desc);

create table if not exists public.source_changes (
  id uuid primary key default gen_random_uuid(),
  source_id uuid references public.sources (id) on delete set null,
  module text not null,
  action text not null,
  actor text not null default 'owner',
  changes jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint source_changes_module_allowed check (module in ('earning', 'career', 'news')),
  constraint source_changes_action_allowed check (action in ('add', 'edit', 'enable', 'pause', 'reorder', 'test', 'archive', 'flag')),
  constraint source_changes_changes_object check (jsonb_typeof(changes) = 'object')
);

create index if not exists source_changes_source_created_idx
  on public.source_changes (source_id, created_at desc);

alter table public.source_checks enable row level security;
alter table public.source_changes enable row level security;

grant select, insert, update, delete on public.source_checks to service_role;
grant select, insert on public.source_changes to service_role;
grant select, insert, update on public.sources to service_role;

-- Keep code-disabled or publisher-blocked sources disabled in the hosted data.
update public.sources
   set is_enabled = false,
       notes = case when notes = '' then 'Disabled by source management migration: blocked or retired source.' else notes end
 where is_enabled = true
   and (
     (module = 'earning' and url in (
       'https://remotive.com/api/remote-jobs?category=software-dev',
       'https://www.arbeitnow.com/api/job-board-api'
     ))
     or (module = 'news' and url in (
       'https://ekantipur.com/rss',
       'https://thehimalayantimes.com/feed/'
     ))
     or (module = 'career' and url in (
       'https://www.ngojobsnepal.com/feed/',
       'https://psc.gov.np/'
     ))
   );
