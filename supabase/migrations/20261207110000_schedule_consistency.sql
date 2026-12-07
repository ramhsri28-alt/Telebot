-- 20261207110000_schedule_consistency.sql
-- Makes collection happen before delivery by default.
--
-- 20261207090000_automation_schedules.sql introduced the collection columns with
-- schema defaults of 07:00 (earning) and 07:15 (news), while the product defaults
-- in `src/core/settings` are 05:00 / 05:05 / 05:15 and the static Vercel crons
-- fire at 05:00 / 05:05 / 05:15 Nepal time, before the default 06:00 delivery.
-- A brand-new singleton row therefore collected *after* delivery, so the day's
-- briefing could only go out on the following day's sweep.
--
-- Decision recorded here (see supabase/README.md): the schema defaults are the
-- bug, not the owner's schedule. Only a value that still equals the previous
-- schema default is moved — a value the owner saved in the dashboard never is.

alter table public.owner_settings
  alter column earning_collection_time set default '05:00',
  alter column news_collection_time set default '05:15';

-- Reconcile the existing singleton row, but only where it still holds the value
-- the previous migration wrote. An explicit owner choice (for example 07:30) is
-- preserved. Idempotent: after the first run the condition no longer matches.
update public.owner_settings
   set earning_collection_time = '05:00'
 where id = 'owner'
   and earning_collection_time = '07:00';

update public.owner_settings
   set news_collection_time = '05:15'
 where id = 'owner'
   and news_collection_time = '07:15';

comment on column public.owner_settings.earning_collection_time is
  'Owner-chosen Nepal-time earning collection time; must precede the first delivery time.';
comment on column public.owner_settings.news_collection_time is
  'Owner-chosen Nepal-time news collection time; must precede the first delivery time.';
