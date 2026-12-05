-- 20261205090000_owner_settings.sql
-- Stage 6B: persistent, owner-editable settings.
--
-- One row, always `id = 'owner'`: this project has exactly one owner and no
-- multi-tenant model (AGENTS.md §3.4). Values here *replace* the OWNER_AGE /
-- OWNER_COUNTRY environment defaults once the dashboard has been saved, so the
-- eligibility gates and the delivery scheduler read from one place.
--
-- `timezone` is pinned to Asia/Kathmandu by a constraint: the requirement is one
-- consistent Nepal-time interpretation, not a per-user timezone feature. Delivery
-- times are wall-clock `HH:MM` strings in that zone (Nepal has no DST, so the
-- fixed +05:45 offset is exact).
--
-- Module preferences (earning/career/news/loksewa) are NOT duplicated here: they
-- already live in `subscriptions(chat_id, module, is_enabled)`.

create table if not exists public.owner_settings (
  id text primary key default 'owner',
  age smallint not null default 17,
  country text not null default 'NP',
  -- Empty array = "use the default Nepal-usable payout list".
  payout_methods text[] not null default '{}',
  notifications_enabled boolean not null default true,
  deliveries_per_day smallint not null default 1,
  -- Wall-clock delivery times in Asia/Kathmandu, ascending, e.g. {'06:00','18:00'}.
  delivery_times text[] not null default array['06:00'],
  timezone text not null default 'Asia/Kathmandu',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint owner_settings_singleton check (id = 'owner'),
  constraint owner_settings_age_range check (age between 13 and 120),
  constraint owner_settings_country_format check (country ~ '^[A-Z]{2}$'),
  constraint owner_settings_timezone_fixed check (timezone = 'Asia/Kathmandu'),
  constraint owner_settings_deliveries_per_day_range check (deliveries_per_day between 1 and 2),
  constraint owner_settings_delivery_times_count check (
    array_length(delivery_times, 1) = deliveries_per_day
  ),
  -- 00:00–23:59, one or two values, nothing else. Rejects a malformed time before
  -- it can reach the scheduler.
  constraint owner_settings_delivery_times_format check (
    array_to_string(delivery_times, ',') ~ '^([01][0-9]|2[0-3]):[0-5][0-9](,([01][0-9]|2[0-3]):[0-5][0-9])?$'
  ),
  constraint owner_settings_payout_methods_format check (
    coalesce(array_length(payout_methods, 1), 0) <= 20
  )
);

drop trigger if exists owner_settings_set_updated_at on public.owner_settings;
create trigger owner_settings_set_updated_at
  before update on public.owner_settings
  for each row execute function public.set_updated_at();

-- Same posture as every other table: RLS on, no policy, service role only.
alter table public.owner_settings enable row level security;
revoke all on public.owner_settings from anon;
revoke all on public.owner_settings from authenticated;
grant all privileges on public.owner_settings to service_role;

insert into public.owner_settings (id) values ('owner') on conflict (id) do nothing;

comment on table public.owner_settings is
  'Single-owner editable settings: eligibility profile and Nepal-time delivery schedule.';
