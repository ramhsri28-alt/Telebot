-- 20261204100100_service_role_grants.sql
-- Explicit privileges for the server role.
--
-- Supabase's `service_role` is normally granted on the public schema by default
-- privileges, but relying on that is implicit and breaks if a table is created by
-- a different role or a project changes its defaults. This migration makes the
-- requirement explicit and testable:
--   * usage on `public`,
--   * all table/sequence privileges in `public`,
--   * execute on the server-side RPCs,
--   * the same grants for future objects via default privileges.
--
-- Browse-role isolation is unchanged: `anon` and `authenticated` were revoked in
-- 20261204090600_rls.sql and receive nothing here.
--
-- NOT granted here: `BYPASSRLS`. That attribute is set by Supabase for
-- `service_role`; a migration cannot (and should not) hand it out. Locally the
-- role therefore has grants but not RLS bypass — see supabase/README.md for what
-- still needs hosted verification.

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin noinherit;
  end if;
end
$$;

grant usage on schema public to service_role;
grant all privileges on all tables in schema public to service_role;
grant all privileges on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;

alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;
alter default privileges in schema public grant execute on functions to service_role;
