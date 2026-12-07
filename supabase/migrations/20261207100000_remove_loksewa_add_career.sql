-- 20261207100000_remove_loksewa_add_career.sql
-- Forward-only scope change:
--   * Loksewa/Nayab Subba is no longer a product module.
--   * Daily News loses its Loksewa relevance fields.
--   * Career becomes a first-class module with persisted eligibility evidence and
--     an owner-controlled collection schedule.
--
-- Historical migrations are intentionally untouched. This migration is additive
-- first and destructive only for the retired Loksewa objects. It is written to be
-- safe to run twice.

-- 1. Career eligibility evidence. The original career table deliberately had no
--    gate evidence; store it now so delivery can explain its decisions.
alter table public.career_opportunities
  add column if not exists min_age smallint,
  add column if not exists country_scope text,
  add column if not exists payment_methods text[] not null default '{}',
  add column if not exists eligibility_verdicts jsonb not null default '[]'::jsonb;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'career_min_age_range'
  ) then
    alter table public.career_opportunities
      add constraint career_min_age_range check (min_age is null or min_age between 13 and 99);
  end if;
  if not exists (
    select 1 from pg_constraint where conname = 'career_verdicts_array'
  ) then
    alter table public.career_opportunities
      add constraint career_verdicts_array check (jsonb_typeof(eligibility_verdicts) = 'array');
  end if;
end
$$;

-- 2. Owner-controlled career collection schedule. Defaults sit before the 06:00 delivery.
alter table public.owner_settings
  add column if not exists career_collection_enabled boolean not null default true,
  add column if not exists career_collection_time text not null default '05:05';

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'owner_settings_career_collection_time_format'
  ) then
    alter table public.owner_settings
      add constraint owner_settings_career_collection_time_format
      check (career_collection_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
  end if;
end
$$;

-- 3. News: remove the retired relevance columns. Dropping a column also drops
--    constraints that reference it, so recreate the AI provenance constraint
--    without the Loksewa field.
alter table public.news_details
  drop column if exists loksewa_relevance,
  drop column if exists loksewa_relevance_ai;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'news_details_ai_provenance_present'
  ) then
    alter table public.news_details
      add constraint news_details_ai_provenance_present check (
        ai_enriched = false
        or (
          ai_provider is not null
          and ai_model is not null
          and (
            headline_en_ai is not null
            or headline_ne_ai is not null
            or summary_en_ai is not null
            or summary_ne_ai is not null
          )
        )
      );
  end if;
end
$$;

-- 4. Remove retired rows before any constraint stops allowing them. This must
--    run *before* step 5 narrows `news_briefs_module_allowed`: adding the
--    constraint while a `module = 'loksewa'` row still exists fails, and the
--    delete would then have no valid path back. Ordering is asserted by
--    src/core/db/migrations.test.ts.
delete from public.subscriptions where module = 'loksewa';
delete from public.deliveries where module = 'loksewa';
delete from public.runs where module = 'loksewa';
delete from public.item_modules where module = 'loksewa';
delete from public.news_briefs where module = 'loksewa';
delete from public.ai_usage where module = 'loksewa';

-- 5. Every remaining module allow-list loses the retired module. The historical
--    migration files keep their original constraint text; narrowing happens here
--    so a re-run of the history stays valid.
alter table public.news_briefs
  drop constraint if exists news_briefs_module_allowed;

alter table public.news_briefs
  add constraint news_briefs_module_allowed check (module in ('earning', 'career', 'news'));

alter table public.sources
  drop constraint if exists sources_module_allowed;

alter table public.sources
  add constraint sources_module_allowed check (module in ('earning', 'career', 'news'));

alter table public.item_modules
  drop constraint if exists item_modules_module_allowed;

alter table public.item_modules
  add constraint item_modules_module_allowed check (module in ('earning', 'career', 'news'));

alter table public.item_modules
  drop constraint if exists item_modules_content_no_eligibility;

alter table public.item_modules
  add constraint item_modules_content_no_eligibility check (
    module <> 'news' or eligibility_status is null
  );

alter table public.subscriptions
  drop constraint if exists subscriptions_module_allowed;

alter table public.subscriptions
  add constraint subscriptions_module_allowed check (module in ('earning', 'career', 'news'));

alter table public.runs
  drop constraint if exists runs_module_allowed;

alter table public.runs
  add constraint runs_module_allowed check (module in ('earning', 'career', 'news'));

alter table public.deliveries
  drop constraint if exists deliveries_module_allowed;

alter table public.deliveries
  add constraint deliveries_module_allowed check (module in ('earning', 'career', 'news'));

alter table public.ai_usage
  drop constraint if exists ai_usage_module_allowed;

alter table public.ai_usage
  add constraint ai_usage_module_allowed check (
    module is null or module in ('earning', 'career', 'news')
  );

-- 6. Drop dependent tables in reverse dependency order.
drop table if exists public.loksewa_reviews cascade;
drop table if exists public.loksewa_attempts cascade;
drop table if exists public.loksewa_questions cascade;
drop table if exists public.loksewa_topics cascade;
