-- 20261218091000_item_identity_history.sql
-- Keep alternate listing identities and an append-only history for items.
-- Canonical identity stays items.url_hash; aliases point at that one item.
create table if not exists public.item_aliases (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references public.items (id) on delete cascade,
  source_id uuid references public.sources (id) on delete set null,
  external_id text,
  alias_url text not null,
  alias_url_hash text not null,
  created_at timestamptz not null default now(),
  constraint item_aliases_url_hash_key unique (alias_url_hash),
  constraint item_aliases_url_http check (alias_url ~* '^https?://'),
  constraint item_aliases_hash_format check (alias_url_hash ~ '^[0-9a-f]{64}$'),
  constraint item_aliases_external_id_length check (external_id is null or char_length(external_id) between 1 and 500)
);

create index if not exists item_aliases_item_id_idx on public.item_aliases (item_id);
create index if not exists item_aliases_source_external_idx
  on public.item_aliases (source_id, external_id)
  where source_id is not null and external_id is not null;
create unique index if not exists item_aliases_source_external_key
  on public.item_aliases (source_id, external_id)
  where source_id is not null and external_id is not null;

alter table public.item_aliases enable row level security;
grant select, insert, update, delete on public.item_aliases to service_role;

create table if not exists public.item_events (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references public.items (id) on delete cascade,
  module text not null,
  event_type text not null,
  run_key text,
  event_key text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint item_events_event_key_key unique (event_key),
  constraint item_events_module_allowed check (module in ('earning', 'career', 'news')),
  constraint item_events_type_allowed check (
    event_type in ('seen', 'duplicate_seen', 'status_changed', 'expired', 'rejected', 'delivered', 'feedback')
  ),
  constraint item_events_details_object check (jsonb_typeof(details) = 'object'),
  constraint item_events_event_key_length check (char_length(event_key) between 1 and 500)
);

create index if not exists item_events_item_created_idx
  on public.item_events (item_id, created_at desc);
create index if not exists item_events_module_type_idx
  on public.item_events (module, event_type, created_at desc);

alter table public.item_events enable row level security;
grant select, insert, update, delete on public.item_events to service_role;
