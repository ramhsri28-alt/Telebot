-- 20261204090300_loksewa.sql
-- Bilingual Nayab Subba exam tables. Generated questions are always labelled by
-- `provenance` and tied to a syllabus topic; official papers must cite a URL
-- (REQUIREMENTS.md §4.5, ARCHITECTURE.md §4.4).

create table if not exists public.loksewa_topics (
  id uuid primary key default gen_random_uuid(),
  parent_id uuid references public.loksewa_topics (id) on delete cascade,
  subject text not null,
  topic text not null,
  topic_ne text,
  weight smallint not null default 50,
  syllabus_ref text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint loksewa_topics_subject_topic_key unique (subject, topic),
  constraint loksewa_topics_weight_range check (weight between 0 and 100)
);

drop trigger if exists loksewa_topics_set_updated_at on public.loksewa_topics;
create trigger loksewa_topics_set_updated_at
  before update on public.loksewa_topics
  for each row execute function public.set_updated_at();

create table if not exists public.loksewa_questions (
  id uuid primary key default gen_random_uuid(),
  topic_id uuid not null references public.loksewa_topics (id) on delete cascade,
  difficulty text not null default 'medium',
  stem_ne text not null,
  stem_en text,
  options jsonb not null,
  correct_index smallint not null,
  explanation_ne text,
  explanation_en text,
  provenance text not null,
  source_url text,
  syllabus_ref text not null,
  review_status text not null default 'draft',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Re-generating the same stem for a topic must not create a second question.
  constraint loksewa_questions_topic_stem_key unique (topic_id, stem_ne),
  constraint loksewa_questions_difficulty_allowed check (difficulty in ('easy', 'medium', 'hard')),
  constraint loksewa_questions_provenance_allowed check (
    provenance in ('official_paper', 'generated_from_syllabus', 'curated')
  ),
  constraint loksewa_questions_review_allowed check (review_status in ('draft', 'approved', 'rejected')),
  constraint loksewa_questions_options_array check (
    jsonb_typeof(options) = 'array' and jsonb_array_length(options) = 4
  ),
  constraint loksewa_questions_correct_index_range check (correct_index between 0 and 3),
  constraint loksewa_questions_official_needs_source check (
    provenance <> 'official_paper' or source_url is not null
  ),
  constraint loksewa_questions_source_http_only check (
    source_url is null or source_url ~* '^https?://'
  )
);

drop trigger if exists loksewa_questions_set_updated_at on public.loksewa_questions;
create trigger loksewa_questions_set_updated_at
  before update on public.loksewa_questions
  for each row execute function public.set_updated_at();

create table if not exists public.loksewa_attempts (
  id uuid primary key default gen_random_uuid(),
  chat_id bigint not null,
  question_id uuid not null references public.loksewa_questions (id) on delete cascade,
  chosen_index smallint not null,
  is_correct boolean not null,
  answered_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  constraint loksewa_attempts_chosen_index_range check (chosen_index between 0 and 3)
);

create table if not exists public.loksewa_reviews (
  id uuid primary key default gen_random_uuid(),
  chat_id bigint not null,
  question_id uuid not null references public.loksewa_questions (id) on delete cascade,
  due_at timestamptz not null default now(),
  interval_index smallint not null default 0,
  streak smallint not null default 0,
  ease real not null default 2.5,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint loksewa_reviews_chat_question_key unique (chat_id, question_id),
  constraint loksewa_reviews_interval_index_non_negative check (interval_index >= 0),
  constraint loksewa_reviews_streak_non_negative check (streak >= 0)
);

drop trigger if exists loksewa_reviews_set_updated_at on public.loksewa_reviews;
create trigger loksewa_reviews_set_updated_at
  before update on public.loksewa_reviews
  for each row execute function public.set_updated_at();
