-- 20261204090700_maintenance.sql
-- Bounded maintenance functions. They are called from a cron route with a row
-- limit-free but time-windowed delete; no separate background job exists.

-- Escalates an interrupted send to `unknown`. A lease that outlived its window
-- means the process died between "sending" and Telegram's answer, so the message
-- may already be in the chat: it must never be retried automatically, only shown
-- to the owner for a manual decision.
create or replace function public.expire_stale_delivery_leases(p_now timestamptz default now())
returns integer
language plpgsql
as $$
declare
  v_count integer;
begin
  update public.deliveries
     set status = 'unknown',
         unknown_at = p_now,
         lease_owner = null,
         lease_expires_at = null,
         error = coalesce(error, 'lease expired before Telegram confirmation'),
         updated_at = p_now
   where status = 'sending'
     and lease_expires_at is not null
     and lease_expires_at < p_now;

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

comment on function public.expire_stale_delivery_leases(timestamptz) is
  'Crash recovery: in-flight sends whose lease expired become unknown (never auto-retried).';

-- Retention: deliveries/runs/ai_usage are operational data, 90 days is plenty;
-- `items` and study tables are the product and are never pruned here.
create or replace function public.prune_operations(
  p_retention_days integer default 90,
  p_now timestamptz default now()
)
returns table (
  deliveries_deleted integer,
  runs_deleted integer,
  ai_usage_deleted integer,
  login_attempts_deleted integer
)
language plpgsql
as $$
declare
  v_cutoff timestamptz;
  v_deliveries integer := 0;
  v_runs integer := 0;
  v_ai integer := 0;
  v_logins integer := 0;
begin
  if p_retention_days is null or p_retention_days < 7 then
    raise exception 'prune_operations retention must be at least 7 days'
      using errcode = 'check_violation';
  end if;

  v_cutoff := p_now - (p_retention_days::text || ' days')::interval;

  -- Unresolved deliveries are kept regardless of age: they are the audit trail
  -- for a message whose outcome is unknown.
  delete from public.deliveries
   where created_at < v_cutoff
     and status in ('sent', 'failed');
  get diagnostics v_deliveries = row_count;

  delete from public.runs where created_at < v_cutoff;
  get diagnostics v_runs = row_count;

  delete from public.ai_usage where created_at < v_cutoff;
  get diagnostics v_ai = row_count;

  delete from public.dashboard_login_attempts
   where created_at < p_now - interval '7 days';
  get diagnostics v_logins = row_count;

  return query select v_deliveries, v_runs, v_ai, v_logins;
end;
$$;

comment on function public.prune_operations(integer, timestamptz) is
  'Bounded retention sweep for operational tables; never touches items or study data.';

revoke all on function public.prune_operations(integer, timestamptz) from public;
revoke all on function public.expire_stale_delivery_leases(timestamptz) from public;
