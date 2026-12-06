-- 20261206090000_news_details.sql
-- Additive: 1:1 detail row for the daily-news module.
--
-- No existing table is altered. `items` stays the global identity row; this table
-- carries only news-specific fields (category, verbatim bilingual headlines,
-- summaries, publisher, original URL, publication date, optional Loksewa note).
-- It mirrors `earning_opportunities`: primary key `item_id`, cascade on delete,
-- upserts keyed by `item_id`, RLS on with no permissive policy, service-role only.

create table if not exists public.news_details (
  item_id uuid primary key references public.items (id) on delete cascade,
  category text not null,
  headline_en text,
  headline_ne text,
  summary_en text,
  summary_ne text,
  publisher text,
  source_url text not null,
  published_at timestamptz,
  loksewa_relevance text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint news_details_category_allowed check (
    category in ('nepal', 'world', 'technology', 'ai', 'science', 'business')
  ),
  -- Only http(s) is ever a news source; the same guard the core tables use.
  constraint news_details_source_url_http_only check (source_url ~* '^https?://'),
  -- A headline is required somewhere: an item with neither language is useless.
  constraint news_details_headline_present check (headline_en is not null or headline_ne is not null),
  constraint news_details_headline_en_length check (
    headline_en is null or char_length(headline_en) between 1 and 500
  ),
  constraint news_details_headline_ne_length check (
    headline_ne is null or char_length(headline_ne) between 1 and 500
  ),
  constraint news_details_summary_en_length check (
    summary_en is null or char_length(summary_en) <= 600
  ),
  constraint news_details_summary_ne_length check (
    summary_ne is null or char_length(summary_ne) <= 600
  ),
  constraint news_details_publisher_length check (
    publisher is null or char_length(publisher) between 1 and 200
  ),
  constraint news_details_loksewa_relevance_length check (
    loksewa_relevance is null or char_length(loksewa_relevance) <= 300
  )
);

drop trigger if exists news_details_set_updated_at on public.news_details;
create trigger news_details_set_updated_at
  before update on public.news_details
  for each row execute function public.set_updated_at();

-- Read path: the digest groups by category and orders by publication time.
create index if not exists news_details_category_published_idx
  on public.news_details (category, published_at desc nulls last);

-- Security posture: identical to every other table. RLS on, no policy, the
-- browse roles get nothing, the server role gets explicit privileges.
alter table public.news_details enable row level security;

revoke all on public.news_details from anon;
revoke all on public.news_details from authenticated;

grant all privileges on public.news_details to service_role;
