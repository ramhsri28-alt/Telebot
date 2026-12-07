-- 20261207120000_harden_rls_auto_enable.sql
-- Security advisor: `public.rls_auto_enable()` is executable by PUBLIC (and so by
-- `anon` / `authenticated`).
--
-- The function is provisioned by the Supabase platform, not by this repository,
-- and is attached to the `ensure_rls` event trigger. It runs as its owner
-- (`postgres`, SECURITY DEFINER), so removing the PUBLIC grant does not stop the
-- trigger: the owner always keeps EXECUTE, and DDL issued by `postgres` (the role
-- the CLI migrates with) still fires it. Any *other* role that creates tables in
-- `public` would need an explicit grant — none is used by this project.
--
-- Guarded because the function only exists on a hosted Supabase database. On a
-- plain Postgres (the PGlite test database) the block is a no-op.

do $$
begin
  if to_regprocedure('public.rls_auto_enable()') is not null then
    revoke execute on function public.rls_auto_enable() from public;

    if exists (select 1 from pg_roles where rolname = 'anon') then
      revoke execute on function public.rls_auto_enable() from anon;
    end if;

    if exists (select 1 from pg_roles where rolname = 'authenticated') then
      revoke execute on function public.rls_auto_enable() from authenticated;
    end if;
  end if;
end
$$;
