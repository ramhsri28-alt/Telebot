-- 20261204090500_indexes.sql
-- Query-shaped indexes only. Unique constraints already index their key columns;
-- everything here supports a specific read path named in the comment.

-- Items
create index if not exists items_published_at_idx
  on public.items (published_at desc nulls last);
create index if not exists items_title_norm_idx on public.items (title_norm);
create index if not exists items_deadline_idx
  on public.items (deadline) where deadline is not null;
create index if not exists items_cluster_id_idx
  on public.items (cluster_id) where cluster_id is not null;
create index if not exists items_source_id_idx on public.items (source_id);

-- Module membership: the read path is "today's active items for module X by score".
create index if not exists item_modules_module_status_score_idx
  on public.item_modules (module, status, score desc);
create index if not exists item_modules_module_eligibility_idx
  on public.item_modules (module, eligibility_status)
  where status = 'active';
create index if not exists item_modules_manual_review_idx
  on public.item_modules (module, manual_review_status)
  where manual_review_status <> 'none';

-- Sources
create index if not exists sources_enabled_idx
  on public.sources (module, is_enabled, fetch_order);

-- Runs: readiness + last-successful lookup.
create index if not exists runs_module_status_run_key_idx
  on public.runs (module, status, run_key desc);
create index if not exists runs_stale_running_idx
  on public.runs (heartbeat_at)
  where status = 'running';

-- Deliveries: the sweeper reads pending/failed rows; the lease sweep reads
-- sending rows by expiry.
create index if not exists deliveries_sweep_idx
  on public.deliveries (module, run_key, status)
  where status in ('pending', 'failed');
create index if not exists deliveries_lease_idx
  on public.deliveries (lease_expires_at)
  where status = 'sending';
create index if not exists deliveries_chat_run_idx
  on public.deliveries (chat_id, run_key desc);

-- AI budget window: counted over an explicit [from, to) range, never a date cast.
create index if not exists ai_usage_created_at_idx on public.ai_usage (created_at);
create index if not exists ai_usage_module_created_at_idx
  on public.ai_usage (module, created_at);

-- Subscriptions
create index if not exists subscriptions_module_enabled_idx
  on public.subscriptions (module, is_enabled);

-- Lok Sewa
create index if not exists loksewa_questions_topic_review_idx
  on public.loksewa_questions (topic_id, review_status);
create index if not exists loksewa_attempts_chat_answered_idx
  on public.loksewa_attempts (chat_id, answered_at desc);
create index if not exists loksewa_reviews_due_idx
  on public.loksewa_reviews (chat_id, due_at);

-- News
create index if not exists news_briefs_digest_date_idx
  on public.news_briefs (module, digest_date desc);

-- Dashboard login throttling
create index if not exists dashboard_login_attempts_lock_created_idx
  on public.dashboard_login_attempts (lock_key, created_at desc);
