-- 20261204090200_module_details.sql
-- Per-module detail tables. They are 1:1 with `items`, so an item that is both
-- an earning opportunity and a career opportunity can carry both detail rows.

create table if not exists public.earning_opportunities (
  item_id uuid primary key references public.items (id) on delete cascade,
  pay_min numeric(12, 2),
  pay_max numeric(12, 2),
  currency char(3),
  pay_period text,
  is_remote boolean,
  location text,
  eligibility text,
  deadline date,
  min_age smallint,
  country_scope text,
  payment_methods text[] not null default '{}',
  priority_class text,
  eligibility_verdicts jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint earning_pay_order check (pay_max is null or pay_min is null or pay_max >= pay_min),
  constraint earning_pay_non_negative check (
    (pay_min is null or pay_min >= 0) and (pay_max is null or pay_max >= 0)
  ),
  constraint earning_pay_period_allowed check (
    pay_period is null or pay_period in ('project', 'month', 'year', 'hour')
  ),
  constraint earning_currency_format check (currency is null or currency ~ '^[A-Z]{3}$'),
  constraint earning_min_age_range check (min_age is null or min_age between 13 and 99),
  constraint earning_priority_allowed check (
    priority_class is null
    or priority_class in (
      'coding_micro', 'website_build', 'ai_automation', 'scraping',
      'testing_qa', 'competition', 'other_paid'
    )
  ),
  constraint earning_verdicts_array check (jsonb_typeof(eligibility_verdicts) = 'array')
);

drop trigger if exists earning_opportunities_set_updated_at on public.earning_opportunities;
create trigger earning_opportunities_set_updated_at
  before update on public.earning_opportunities
  for each row execute function public.set_updated_at();

create table if not exists public.career_opportunities (
  item_id uuid primary key references public.items (id) on delete cascade,
  opportunity_type text,
  organisation text,
  eligibility text,
  deadline date,
  cost_type text,
  is_remote boolean,
  location text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint career_type_allowed check (
    opportunity_type is null
    or opportunity_type in (
      'internship', 'scholarship', 'fellowship', 'conference',
      'workshop', 'volunteer', 'vacancy', 'programme'
    )
  ),
  -- Free vs paid programme must stay distinguishable, never merged.
  constraint career_cost_type_allowed check (
    cost_type is null or cost_type in ('free', 'paid', 'stipend')
  )
);

drop trigger if exists career_opportunities_set_updated_at on public.career_opportunities;
create trigger career_opportunities_set_updated_at
  before update on public.career_opportunities
  for each row execute function public.set_updated_at();

create table if not exists public.news_clusters (
  id uuid primary key default gen_random_uuid(),
  story_key text not null,
  first_seen_at timestamptz not null default now(),
  item_count integer not null default 0,
  lead_item_id uuid references public.items (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint news_clusters_story_key_key unique (story_key),
  constraint news_clusters_item_count_non_negative check (item_count >= 0)
);

drop trigger if exists news_clusters_set_updated_at on public.news_clusters;
create trigger news_clusters_set_updated_at
  before update on public.news_clusters
  for each row execute function public.set_updated_at();

-- `items.cluster_id` is declared in the core migration; its FK lands here so the
-- two tables can be created in reviewable order.
do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'items_cluster_id_fkey'
  ) then
    alter table public.items
      add constraint items_cluster_id_fkey
      foreign key (cluster_id) references public.news_clusters (id) on delete set null;
  end if;
end
$$;

create table if not exists public.news_briefs (
  id uuid primary key default gen_random_uuid(),
  digest_date date not null,
  module text not null default 'news',
  payload jsonb not null default '{}'::jsonb,
  item_ids uuid[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint news_briefs_date_module_key unique (digest_date, module),
  constraint news_briefs_module_allowed check (module in ('earning', 'career', 'news', 'loksewa')),
  constraint news_briefs_payload_object check (jsonb_typeof(payload) = 'object')
);

drop trigger if exists news_briefs_set_updated_at on public.news_briefs;
create trigger news_briefs_set_updated_at
  before update on public.news_briefs
  for each row execute function public.set_updated_at();
