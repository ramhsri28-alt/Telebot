-- 20261204090400_operations.sql
-- Operations tables: telegram users, subscriptions, runs, deliveries, AI usage,
-- dashboard login throttling.
--
-- Two decisions are encoded as constraints here, not just in code:
--   1. a `partial` run must carry a degradation notice -> it can never be
--      delivered as if it were complete;
--   2. `sent` requires confirmed Telegram message ids -> a delivery cannot be
--      marked sent before Telegram acknowledged it, and an interrupted send is
--      escalated to `unknown` rather than retried blindly.

create table if not exists public.telegram_users (
  id uuid primary key default gen_random_uuid(),
  chat_id bigint not null,
  username text,
  first_name text,
  role text not null default 'subscriber',
  language text not null default 'en',
  is_active boolean not null default true,
  quiet_hours_start time,
  quiet_hours_end time,
  last_seen_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint telegram_users_chat_id_key unique (chat_id),
  -- `owner` is derived from TELEGRAM_OWNER_CHAT_ID on boot, never from a message.
  constraint telegram_users_role_allowed check (role in ('owner', 'subscriber')),
  constraint telegram_users_language_allowed check (language in ('ne', 'en'))
);

drop trigger if exists telegram_users_set_updated_at on public.telegram_users;
create trigger telegram_users_set_updated_at
  before update on public.telegram_users
  for each row execute function public.set_updated_at();

create table if not exists public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  chat_id bigint not null,
  module text not null,
  is_enabled boolean not null default true,
  delivery_mode text not null default 'push',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint subscriptions_chat_module_key unique (chat_id, module),
  constraint subscriptions_module_allowed check (module in ('earning', 'career', 'news', 'loksewa')),
  constraint subscriptions_delivery_mode_allowed check (delivery_mode in ('push', 'digest', 'off'))
);

drop trigger if exists subscriptions_set_updated_at on public.subscriptions;
create trigger subscriptions_set_updated_at
  before update on public.subscriptions
  for each row execute function public.set_updated_at();

create table if not exists public.runs (
  id uuid primary key default gen_random_uuid(),
  module text not null,
  run_key date not null,
  status text not null default 'running',
  started_at timestamptz not null default now(),
  heartbeat_at timestamptz not null default now(),
  finished_at timestamptz,
  sources_ok integer not null default 0,
  sources_failed integer not null default 0,
  items_new integer not null default 0,
  items_updated integer not null default 0,
  items_skipped integer not null default 0,
  catchup_days integer not null default 0,
  ai_calls integer not null default 0,
  ai_fallbacks integer not null default 0,
  degradation_notice text,
  error text,
  stats jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Readiness key: a re-fire of the same Nepali day updates, never duplicates.
  constraint runs_module_run_key_key unique (module, run_key),
  constraint runs_module_allowed check (module in ('earning', 'career', 'news', 'loksewa')),
  constraint runs_status_allowed check (status in ('running', 'ok', 'partial', 'failed')),
  constraint runs_catchup_days_range check (catchup_days between 0 and 3),
  constraint runs_finished_when_terminal check (status = 'running' or finished_at is not null),
  constraint runs_partial_requires_notice check (
    status <> 'partial'
    or (degradation_notice is not null and char_length(degradation_notice) between 1 and 500)
  ),
  constraint runs_stats_object check (jsonb_typeof(stats) = 'object'),
  constraint runs_counts_non_negative check (
    sources_ok >= 0 and sources_failed >= 0 and items_new >= 0
    and items_updated >= 0 and items_skipped >= 0 and ai_calls >= 0 and ai_fallbacks >= 0
  )
);

drop trigger if exists runs_set_updated_at on public.runs;
create trigger runs_set_updated_at
  before update on public.runs
  for each row execute function public.set_updated_at();

create table if not exists public.deliveries (
  id uuid primary key default gen_random_uuid(),
  chat_id bigint not null,
  module text not null,
  run_key date not null,
  status text not null default 'pending',
  item_ids uuid[] not null default '{}',
  message_ids bigint[] not null default '{}',
  attempt integer not null default 0,
  lease_owner text,
  lease_expires_at timestamptz,
  claimed_at timestamptz,
  sent_at timestamptz,
  failed_at timestamptz,
  unknown_at timestamptz,
  resolved_at timestamptz,
  error text,
  degradation_notice text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Claim key: exactly one message per chat/module/Nepali-day, ever.
  constraint deliveries_chat_module_run_key_key unique (chat_id, module, run_key),
  constraint deliveries_module_allowed check (module in ('earning', 'career', 'news', 'loksewa')),
  constraint deliveries_status_allowed check (
    status in ('pending', 'sending', 'sent', 'failed', 'unknown')
  ),
  constraint deliveries_attempt_non_negative check (attempt >= 0),
  -- A lease exists only while a send is in flight.
  constraint deliveries_lease_only_while_sending check (
    (status = 'sending') = (lease_expires_at is not null)
  ),
  constraint deliveries_sending_needs_owner check (status <> 'sending' or lease_owner is not null),
  -- Never `sent` before Telegram confirmed: confirmation means message ids.
  constraint deliveries_sent_requires_confirmation check (
    status <> 'sent' or (sent_at is not null and cardinality(message_ids) > 0)
  ),
  constraint deliveries_sent_clears_lease check (
    status <> 'sent' or (lease_owner is null and lease_expires_at is null)
  ),
  constraint deliveries_failure_has_reason check (status <> 'failed' or error is not null),
  -- `unknown` = the send may or may not have reached the chat. Needs a reason.
  constraint deliveries_unknown_has_reason check (status <> 'unknown' or error is not null),
  constraint deliveries_attempt_recorded check (
    status not in ('sending', 'sent', 'unknown') or attempt >= 1
  )
);

drop trigger if exists deliveries_set_updated_at on public.deliveries;
create trigger deliveries_set_updated_at
  before update on public.deliveries
  for each row execute function public.set_updated_at();

-- Atomic claim (decision 2). Either creates the pending claim row or re-claims a
-- `failed` one; a `sending` row with a live lease, a `sent` row and an `unknown`
-- row are never re-claimed, so a crash or a double fire cannot duplicate a send.
-- A crash in the middle of a send leaves `sending` until
-- expire_stale_delivery_leases() escalates it to `unknown` — it is never retried
-- automatically, because the message may already be in the chat.
create or replace function public.claim_delivery(
  p_chat_id bigint,
  p_module text,
  p_run_key date,
  p_lease_ms integer,
  p_lease_owner text
)
returns setof public.deliveries
language plpgsql
as $$
declare
  v_claimed public.deliveries;
begin
  if p_lease_ms is null or p_lease_ms <= 0 then
    raise exception 'claim_delivery requires a positive lease duration'
      using errcode = 'check_violation';
  end if;

  if p_lease_owner is null or char_length(p_lease_owner) = 0 then
    raise exception 'claim_delivery requires a lease owner'
      using errcode = 'check_violation';
  end if;

  insert into public.deliveries (chat_id, module, run_key, status)
  values (p_chat_id, p_module, p_run_key, 'pending')
  on conflict (chat_id, module, run_key) do nothing;

  update public.deliveries d
     set status = 'sending',
         attempt = d.attempt + 1,
         lease_owner = p_lease_owner,
         lease_expires_at = now() + (p_lease_ms::text || ' milliseconds')::interval,
         claimed_at = now(),
         error = null,
         updated_at = now()
   where d.chat_id = p_chat_id
     and d.module = p_module
     and d.run_key = p_run_key
     and d.status in ('pending', 'failed')
     and d.lease_expires_at is null
  returning * into v_claimed;

  if v_claimed.id is null then
    return;
  end if;

  return next v_claimed;
end;
$$;

comment on function public.claim_delivery(bigint, text, date, integer, text) is
  'Idempotent delivery claim. Empty result means already sent, in flight, or ambiguous.';

create table if not exists public.ai_usage (
  id uuid primary key default gen_random_uuid(),
  module text,
  task text not null,
  provider text,
  model text,
  prompt_chars integer,
  output_chars integer,
  tokens_in integer,
  tokens_out integer,
  latency_ms integer,
  -- Default false: the row is written BEFORE the call, so a crash still counts.
  ok boolean not null default false,
  error_code text,
  attempt_kind text not null default 'initial',
  created_at timestamptz not null default now(),
  constraint ai_usage_module_allowed check (
    module is null or module in ('earning', 'career', 'news', 'loksewa')
  ),
  constraint ai_usage_attempt_kind_allowed check (attempt_kind in ('initial', 'repair')),
  constraint ai_usage_counts_non_negative check (
    (prompt_chars is null or prompt_chars >= 0)
    and (output_chars is null or output_chars >= 0)
    and (tokens_in is null or tokens_in >= 0)
    and (tokens_out is null or tokens_out >= 0)
    and (latency_ms is null or latency_ms >= 0)
  )
);

-- Dashboard login throttling (decision 4). Serverless instances cannot keep
-- counters in memory, so attempts are persisted. Only a salted hash of the
-- client address is stored — never the raw address.
create table if not exists public.dashboard_login_attempts (
  id uuid primary key default gen_random_uuid(),
  lock_key text not null,
  succeeded boolean not null default false,
  created_at timestamptz not null default now(),
  constraint dashboard_login_attempts_lock_key_length check (
    char_length(lock_key) between 1 and 200
  )
);
