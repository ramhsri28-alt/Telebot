-- 20261204090000_helpers.sql
-- Shared helper functions. Forward-only and idempotent: re-running the whole
-- migration set must be safe (docs/ARCHITECTURE.md §6.4).
--
-- No extensions are created here on purpose. `gen_random_uuid()` is core
-- PostgreSQL 13+ (Supabase runs 15+), so `create extension pgcrypto` is not
-- required and would fail on managed roles that cannot install extensions.

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

comment on function public.set_updated_at() is
  'BEFORE UPDATE trigger: keeps updated_at honest without trusting the caller.';
