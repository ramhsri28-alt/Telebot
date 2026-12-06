-- 20261206092000_ai_usage_reservation.sql
-- Atomic daily AI budget reservation.
--
-- Counting in application code (`select count(*)` then `insert`) is a
-- check-then-act race: two concurrent serverless invocations can both read
-- `n-1` attempts and both insert, exceeding `AI_MAX_CALLS_PER_DAY`. The cap is a
-- cost control, so it has to be strict.
--
-- Enforcement therefore lives in one row per budget window, incremented with
-- `insert ... on conflict do update ... where used < limit`. PostgreSQL takes a
-- row lock for the update and re-evaluates the `where` clause against the
-- committed value, so concurrent reservations queue instead of racing. (An
-- advisory lock would also serialise, but only if each call is its own
-- transaction — which is true through PostgREST yet cannot be proven locally, and
-- a lock that only sometimes holds is worse than none.)
--
-- `ai_budget` is the counter; `ai_usage` stays the audit ledger. Both statements run
-- inside this single PostgreSQL function, so they execute in the same transaction:
-- if the `ai_usage` insert fails, the transaction rolls back the `ai_budget`
-- counter update as well. The counter and ledger therefore do not drift on a
-- failed insert. An attempt that is actually reserved (including a crash after
-- this function returns) remains counted, which is intended.
--
-- Additive and idempotent: a second run is a no-op.

create table if not exists public.ai_budget (
  window_start timestamptz primary key,
  window_end timestamptz not null,
  used integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint ai_budget_used_non_negative check (used >= 0),
  constraint ai_budget_window_valid check (window_end > window_start)
);

drop trigger if exists ai_budget_set_updated_at on public.ai_budget;
create trigger ai_budget_set_updated_at
  before update on public.ai_budget
  for each row execute function public.set_updated_at();

-- No policy, like every other table: only the server-side service role reads it.
alter table public.ai_budget enable row level security;

grant select, insert, update on public.ai_budget to service_role;

create or replace function public.reserve_ai_attempt(
  p_window_start timestamptz,
  p_window_end timestamptz,
  p_max_attempts integer,
  p_module text,
  p_task text,
  p_provider text,
  p_model text,
  p_prompt_chars integer,
  p_attempt_kind text
)
returns setof public.ai_usage
language plpgsql
as $$
declare
  v_used integer;
  v_row public.ai_usage;
begin
  if p_window_start is null or p_window_end is null or p_window_end <= p_window_start then
    raise exception 'reserve_ai_attempt requires a positive budget window'
      using errcode = 'check_violation';
  end if;

  if p_task is null or char_length(p_task) = 0 then
    raise exception 'reserve_ai_attempt requires a task'
      using errcode = 'check_violation';
  end if;

  if p_max_attempts is null or p_max_attempts < 0 then
    raise exception 'reserve_ai_attempt requires a non-negative attempt limit'
      using errcode = 'check_violation';
  end if;

  -- A zero allowance means AI is capped off, not unlimited.
  if p_max_attempts = 0 then
    return;
  end if;

  v_used := null;

  insert into public.ai_budget as b (window_start, window_end, used)
  values (p_window_start, p_window_end, 1)
  on conflict (window_start) do update
     set used = b.used + 1,
         window_end = excluded.window_end
   where b.used < p_max_attempts
  returning b.used into v_used;

  -- No row returned: the allowance is spent. Exhaustion is a supported state,
  -- so it is an empty result rather than an exception.
  if v_used is null then
    return;
  end if;

  insert into public.ai_usage
    (module, task, provider, model, prompt_chars, ok, error_code, attempt_kind)
  values
    (p_module, p_task, p_provider, p_model, p_prompt_chars, false, 'attempt',
     coalesce(p_attempt_kind, 'initial'))
  returning * into v_row;

  return next v_row;
end;
$$;

comment on function public.reserve_ai_attempt(
  timestamptz, timestamptz, integer, text, text, text, text, integer, text
) is
  'Atomically reserve one AI attempt inside a budget window. Empty result means the allowance is spent.';

revoke all on function public.reserve_ai_attempt(
  timestamptz, timestamptz, integer, text, text, text, text, integer, text
) from public;

grant execute on function public.reserve_ai_attempt(
  timestamptz, timestamptz, integer, text, text, text, text, integer, text
) to service_role;
