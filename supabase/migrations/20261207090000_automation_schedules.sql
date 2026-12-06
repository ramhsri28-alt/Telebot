-- Additive: UI-controlled automation collection schedules.
-- These columns store the owner's desired collection times and enable flags.
-- The application synchronises them to Vercel Schedules on settings save.

alter table public.owner_settings
  add column if not exists earning_collection_enabled boolean not null default true,
  add column if not exists earning_collection_time text not null default '07:00',
  add column if not exists news_collection_enabled boolean not null default true,
  add column if not exists news_collection_time text not null default '07:15';

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'owner_settings_earning_collection_time_format'
  ) then
    alter table public.owner_settings
      add constraint owner_settings_earning_collection_time_format
      check (earning_collection_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
  end if;
  if not exists (
    select 1 from pg_constraint where conname = 'owner_settings_news_collection_time_format'
  ) then
    alter table public.owner_settings
      add constraint owner_settings_news_collection_time_format
      check (news_collection_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
  end if;
end
$$;