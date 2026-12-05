-- 20261205090100_delivery_slots.sql
-- Stage 6B: twice-daily delivery.
--
-- The Stage 3 claim key was unique (chat_id, module, run_key) — exactly one
-- message per chat/module/Nepal-day. That is correct for a single daily digest
-- and impossible for "send at 06:00 and 18:00": the second slot would collide
-- with the first row.
--
-- Slot 0 is the first configured delivery time of the day, slot 1 the second.
-- A deployment that only ever sends once uses slot 0 and behaves exactly as
-- before, so this is additive.
--
-- `claim_delivery` is replaced (not overloaded): the 5-argument version is
-- dropped so there is exactly one RPC signature. The new `p_slot` has a default
-- so an older caller would still work, but the repository always passes it.

alter table public.deliveries add column if not exists slot smallint not null default 0;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'deliveries_slot_range'
       and conrelid = 'public.deliveries'::regclass
  ) then
    alter table public.deliveries
      add constraint deliveries_slot_range check (slot between 0 and 1);
  end if;
end
$$;

-- Forward-only: replace the narrower key. The new key still prevents duplicates —
-- one message per chat, module, Nepal-day *and slot*.
alter table public.deliveries drop constraint if exists deliveries_chat_module_run_key_key;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'deliveries_chat_module_run_slot_key'
       and conrelid = 'public.deliveries'::regclass
  ) then
    alter table public.deliveries
      add constraint deliveries_chat_module_run_slot_key
      unique (chat_id, module, run_key, slot);
  end if;
end
$$;

drop function if exists public.claim_delivery(bigint, text, date, integer, text);

create or replace function public.claim_delivery(
  p_chat_id bigint,
  p_module text,
  p_run_key date,
  p_lease_ms integer,
  p_lease_owner text,
  p_slot integer default 0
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

  if p_slot is null or p_slot < 0 then
    raise exception 'claim_delivery requires a non-negative slot'
      using errcode = 'check_violation';
  end if;

  insert into public.deliveries (chat_id, module, run_key, status, slot)
  values (p_chat_id, p_module, p_run_key, 'pending', p_slot)
  on conflict (chat_id, module, run_key, slot) do nothing;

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
     and d.slot = p_slot
     and d.status in ('pending', 'failed')
     and d.lease_expires_at is null
  returning * into v_claimed;

  if v_claimed.id is null then
    return;
  end if;

  return next v_claimed;
end;
$$;

comment on function public.claim_delivery(bigint, text, date, integer, text, integer) is
  'Idempotent per-slot delivery claim. Empty result means already sent, in flight, or ambiguous.';

-- A new function is executable by PUBLIC by default; restore the server-only posture.
revoke all on function public.claim_delivery(bigint, text, date, integer, text, integer) from public;
grant execute on function public.claim_delivery(bigint, text, date, integer, text, integer)
  to service_role;

create index if not exists deliveries_chat_slot_idx
  on public.deliveries (chat_id, module, run_key, slot);
