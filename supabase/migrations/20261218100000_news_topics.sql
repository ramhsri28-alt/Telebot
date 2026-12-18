-- 20261218100000_news_topics.sql
-- Additive: digest topic grouping and story freshness for the daily-news module.
--
-- The old six-value `news_details.category` stays in place for ranking and AI
-- compatibility. The digest now groups by a broader subtopic inside one of two
-- big groups (NEPALI NEWS / INTERNATIONAL NEWS):
--   * news_details.topic / topic_group — per item;
--   * news_clusters.topic / topic_group — per story;
--   * news_clusters.last_seen_at — when the story last appeared in a run, so a
--     later day can reuse the same cluster while same-day repeats are filtered.
--
-- Nullable columns keep existing rows valid. Only columns and constraints are
-- added; no existing row, column or policy is changed, and a second run of this
-- file is a no-op.

alter table public.news_details
  add column if not exists topic text,
  add column if not exists topic_group text;

alter table public.news_clusters
  add column if not exists topic text,
  add column if not exists topic_group text,
  add column if not exists last_seen_at timestamptz;

do $$
begin
  alter table public.news_details
    add constraint news_details_topic_allowed check (
      topic is null
      or topic in ('business', 'sports', 'health', 'politics', 'education', 'war', 'ai_tech', 'other')
    );
exception
  when duplicate_object then null;
end;
$$;

do $$
begin
  alter table public.news_details
    add constraint news_details_topic_group_allowed check (
      topic_group is null or topic_group in ('nepali', 'international')
    );
exception
  when duplicate_object then null;
end;
$$;

do $$
begin
  alter table public.news_clusters
    add constraint news_clusters_topic_allowed check (
      topic is null
      or topic in ('business', 'sports', 'health', 'politics', 'education', 'war', 'ai_tech', 'other')
    );
exception
  when duplicate_object then null;
end;
$$;

do $$
begin
  alter table public.news_clusters
    add constraint news_clusters_topic_group_allowed check (
      topic_group is null or topic_group in ('nepali', 'international')
    );
exception
  when duplicate_object then null;
end;
$$;

comment on column public.news_clusters.last_seen_at is
  'Last run that saw this story; used to reuse clusters across days.';
comment on column public.news_details.topic is
  'Digest subtopic inside topic_group. The six-value category column is unchanged.';
