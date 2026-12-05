-- 20261204090100_sources_items.sql
-- Core identity tables: `sources`, `items` (global), `item_modules` (membership).
--
-- Identity is global and membership is many-to-many (ARCHITECTURE.md §6.1):
--   * `items.url_hash` is UNIQUE  -> one row per canonical URL, worldwide.
--   * `item_modules` is UNIQUE (item_id, module) -> one item may be in two modules.
-- Never re-add a `module` column to `items`: that is what made one opportunity
-- unable to belong to both `earning` and `career`.

create table if not exists public.sources (
  id uuid primary key default gen_random_uuid(),
  module text not null,
  name text not null,
  url text not null,
  kind text not null default 'rss',
  parser_key text,
  language text not null default 'en',
  trust smallint not null default 50,
  is_enabled boolean not null default true,
  fetch_order integer not null default 100,
  last_fetched_at timestamptz,
  last_status integer,
  last_error text,
  failure_count integer not null default 0,
  etag text,
  last_modified text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint sources_module_url_key unique (module, url),
  constraint sources_module_allowed check (module in ('earning', 'career', 'news', 'loksewa')),
  constraint sources_kind_allowed check (kind in ('rss', 'json', 'html_list', 'manual')),
  constraint sources_language_allowed check (language in ('ne', 'en', 'other')),
  constraint sources_url_http_only check (url ~* '^https?://'),
  constraint sources_trust_range check (trust between 0 and 100),
  constraint sources_failure_count_non_negative check (failure_count >= 0)
);

drop trigger if exists sources_set_updated_at on public.sources;
create trigger sources_set_updated_at
  before update on public.sources
  for each row execute function public.set_updated_at();

create table if not exists public.items (
  id uuid primary key default gen_random_uuid(),
  source_id uuid references public.sources (id) on delete set null,
  external_id text,
  url text not null,
  canonical_url text not null,
  url_hash text not null,
  identity_key text not null,
  title text not null,
  title_norm text not null,
  summary text,
  body_excerpt text,
  language text not null default 'en',
  category text,
  tags text[] not null default '{}',
  published_at timestamptz,
  fetched_at timestamptz not null default now(),
  deadline date,
  ai_enriched boolean not null default false,
  ai_provider text,
  ai_model text,
  raw jsonb,
  cluster_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Global identity: sha256 of the canonical URL (hex). One URL -> one item.
  constraint items_url_hash_key unique (url_hash),
  -- Feed entries without a usable URL fall back to a content hash. Also global.
  constraint items_identity_key_key unique (identity_key),
  constraint items_url_http_only check (url ~* '^https?://'),
  constraint items_url_hash_format check (url_hash ~ '^[0-9a-f]{64}$'),
  constraint items_identity_key_format check (identity_key ~ '^[0-9a-f]{64}$'),
  constraint items_language_allowed check (language in ('ne', 'en', 'other')),
  constraint items_title_length check (char_length(title) between 1 and 500),
  constraint items_body_excerpt_length check (body_excerpt is null or char_length(body_excerpt) <= 4000),
  -- Free-tier guard: never park a whole article body in `raw`.
  constraint items_raw_size check (raw is null or pg_column_size(raw) <= 262144),
  -- Provenance: AI text is never stored unlabelled.
  constraint items_ai_provenance check (
    ai_enriched = false or (ai_provider is not null and ai_model is not null)
  )
);

drop trigger if exists items_set_updated_at on public.items;
create trigger items_set_updated_at
  before update on public.items
  for each row execute function public.set_updated_at();

-- Eligibility verdicts (decision 5): exactly four owner-facing outcomes plus a
-- manual-review state. `unknown` never silently becomes `ineligible`:
--   * `ineligible` requires an explicit `{"verdict":"fail"}` verdict in the array.
--   * `directly_eligible` / `guardian_permitted` require a `pass` on age, country AND payment.
create table if not exists public.item_modules (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references public.items (id) on delete cascade,
  module text not null,
  score real not null default 0,
  score_breakdown jsonb,
  priority_class text,
  eligibility_status text,
  eligibility_verdicts jsonb not null default '[]'::jsonb,
  manual_review_status text not null default 'none',
  manual_review_note text,
  status text not null default 'active',
  first_seen_run date,
  last_scored_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint item_modules_item_module_key unique (item_id, module),
  constraint item_modules_module_allowed check (module in ('earning', 'career', 'news', 'loksewa')),
  constraint item_modules_status_allowed check (status in ('candidate', 'active', 'expired', 'rejected')),
  constraint item_modules_priority_allowed check (
    priority_class is null
    or priority_class in (
      'coding_micro', 'website_build', 'ai_automation', 'scraping',
      'testing_qa', 'competition', 'other_paid'
    )
  ),
  constraint item_modules_eligibility_status_allowed check (
    eligibility_status is null
    or eligibility_status in (
      'directly_eligible', 'guardian_permitted', 'needs_confirmation',
      'manual_review', 'ineligible'
    )
  ),
  constraint item_modules_manual_review_status_allowed check (
    manual_review_status in ('none', 'pending', 'approved', 'rejected')
  ),
  constraint item_modules_score_range check (score >= 0 and score <= 100),
  constraint item_modules_verdicts_array check (jsonb_typeof(eligibility_verdicts) = 'array'),
  -- Eligibility is evaluated before scoring for opportunity modules, and is
  -- meaningless for content modules.
  constraint item_modules_eligibility_required check (
    (module in ('earning', 'career')) = (eligibility_status is not null)
  ),
  constraint item_modules_ineligible_requires_fail check (
    eligibility_status is distinct from 'ineligible'
    or eligibility_verdicts @> '[{"verdict": "fail"}]'::jsonb
  ),
  constraint item_modules_eligible_requires_all_gates_pass check (
    eligibility_status not in ('directly_eligible', 'guardian_permitted')
    or (
      eligibility_verdicts @> '[{"gate": "age", "verdict": "pass"}]'::jsonb
      and eligibility_verdicts @> '[{"gate": "country", "verdict": "pass"}]'::jsonb
      and eligibility_verdicts @> '[{"gate": "payment", "verdict": "pass"}]'::jsonb
    )
  )
);

drop trigger if exists item_modules_set_updated_at on public.item_modules;
create trigger item_modules_set_updated_at
  before update on public.item_modules
  for each row execute function public.set_updated_at();
