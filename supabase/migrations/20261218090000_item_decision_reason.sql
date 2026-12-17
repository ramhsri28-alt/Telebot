-- 20261218090000_item_decision_reason.sql
-- Store why a module decided to reject or expire an item. The status alone
-- cannot explain a decision later; this column keeps the local reason code.
alter table public.item_modules
  add column if not exists rejection_reason text;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'item_modules_rejection_reason_length'
  ) then
    alter table public.item_modules
      add constraint item_modules_rejection_reason_length
      check (rejection_reason is null or char_length(rejection_reason) between 1 and 120);
  end if;
end
$$;
