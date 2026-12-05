-- 20261204100000_candidate_membership.sql
-- Stage 3 decision: candidate items may exist before eligibility is evaluated;
-- eligibility is enforced when the briefing is selected.
--
-- The Stage 2 constraint required eligibility for every `earning`/`career`
-- membership, which is stricter than the accepted design. It is replaced with:
--   * opportunity modules: eligibility required unless the row is a `candidate`;
--   * content modules: eligibility must stay null (it is meaningless there).
--
-- Forward-only and idempotent: the old constraint is dropped if present and the
-- new pair is added only when absent.

alter table public.item_modules drop constraint if exists item_modules_eligibility_required;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'item_modules_eligibility_required'
       and conrelid = 'public.item_modules'::regclass
  ) then
    alter table public.item_modules
      add constraint item_modules_eligibility_required check (
        module not in ('earning', 'career')
        or eligibility_status is not null
        or status = 'candidate'
      );
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'item_modules_content_no_eligibility'
       and conrelid = 'public.item_modules'::regclass
  ) then
    alter table public.item_modules
      add constraint item_modules_content_no_eligibility check (
        module not in ('news', 'loksewa') or eligibility_status is null
      );
  end if;
end
$$;

comment on constraint item_modules_eligibility_required on public.item_modules is
  'Opportunity memberships need an eligibility verdict, except while still a candidate.';
