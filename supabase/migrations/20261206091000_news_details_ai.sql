-- 20261206091000_news_details_ai.sql
-- Additive: optional, provenance-labelled AI output for the daily-news module.
--
-- The deterministic columns on `news_details` keep exactly what the outlet
-- published. A machine translation, a generated summary or a model-suggested
-- section therefore lives in its own `*_ai` column, never in the source column,
-- and `ai_enriched` / `ai_provider` / `ai_model` record where it came from.
--
-- Nothing here is required: with AI disabled every `*_ai` column stays null and
-- `ai_enriched` stays false, which is a complete, supported state.
--
-- Only columns and constraints are added. No existing column, row or policy is
-- changed, and a second run of this file is a no-op.

alter table public.news_details
  add column if not exists headline_en_ai text,
  add column if not exists headline_ne_ai text,
  add column if not exists summary_en_ai text,
  add column if not exists summary_ne_ai text,
  add column if not exists category_ai text,
  add column if not exists loksewa_relevance_ai text,
  add column if not exists ai_enriched boolean not null default false,
  add column if not exists ai_provider text,
  add column if not exists ai_model text;

alter table public.news_details
  add column if not exists ai_prompt_version text;

do $$
begin
  -- Same category allow-list as the deterministic column.
  alter table public.news_details
    add constraint news_details_ai_category_allowed check (
      category_ai is null
      or category_ai in ('nepal', 'world', 'technology', 'ai', 'science', 'business')
    );
exception
  when duplicate_object then null;
end;
$$;

do $$
begin
  alter table public.news_details
    add constraint news_details_ai_headline_en_length check (
      headline_en_ai is null or char_length(headline_en_ai) between 1 and 500
    );
exception
  when duplicate_object then null;
end;
$$;

do $$
begin
  alter table public.news_details
    add constraint news_details_ai_headline_ne_length check (
      headline_ne_ai is null or char_length(headline_ne_ai) between 1 and 500
    );
exception
  when duplicate_object then null;
end;
$$;

do $$
begin
  alter table public.news_details
    add constraint news_details_ai_summary_length check (
      (summary_en_ai is null or char_length(summary_en_ai) <= 600)
      and (summary_ne_ai is null or char_length(summary_ne_ai) <= 600)
    );
exception
  when duplicate_object then null;
end;
$$;

do $$
begin
  alter table public.news_details
    add constraint news_details_ai_loksewa_relevance_length check (
      loksewa_relevance_ai is null or char_length(loksewa_relevance_ai) <= 300
    );
exception
  when duplicate_object then null;
end;
$$;

-- Provenance is not optional: a row marked `ai_enriched` must name the provider
-- and the model that produced the text, so a reader can always trace it.
do $$
begin
  alter table public.news_details
    add constraint news_details_ai_provenance_present check (
      ai_enriched = false
      or (ai_provider is not null and ai_model is not null)
      and (
        headline_en_ai is not null
        or headline_ne_ai is not null
        or summary_en_ai is not null
        or summary_ne_ai is not null
        or loksewa_relevance_ai is not null
      )
    );
exception
  when duplicate_object then null;
end;
$$;

-- AI output is never required: dropping every trace is a legal state, which is
-- what "optional enrichment" has to mean at the storage layer.
comment on column public.news_details.headline_en_ai is
  'Model-translated English headline. The source headline stays in headline_en.';
comment on column public.news_details.headline_ne_ai is
  'Model-translated Nepali (Devanagari) headline. The source headline stays in headline_ne.';
