-- 20261218094000_disable_remotive_career.sql
-- Keep the Remotive career source disabled: its robots.txt disallows /api/*.
-- Additive and safe to re-run.
update public.sources
   set is_enabled = false,
       notes = case
         when notes = '' then 'Disabled 2026-12-17: remotive.com/robots.txt disallows /api/*.'
         else notes
       end
 where module = 'career'
   and url = 'https://remotive.com/api/remote-jobs?search=internship'
   and is_enabled = true;
