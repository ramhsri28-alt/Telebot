# `supabase` — database migrations

Status: **12 ordered migrations written** (Stages 2–3, plus Stage 6A/6B). They have been executed twice
against an in-process Postgres (PGlite) by `src/core/db/migrations.test.ts`, including the grant checks and
the new settings/slot constraints. They have **not** been applied to any hosted Supabase project.

## Files

| File | Contents |
|---|---|
| `20261204090000_helpers.sql` | `set_updated_at()` trigger function |
| `20261204090100_sources_items.sql` | `sources`, `items` (global identity), `item_modules` (membership + eligibility) |
| `20261204090200_module_details.sql` | `earning_opportunities`, `career_opportunities`, `news_clusters`, `news_briefs` |
| `20261204090300_loksewa.sql` | topics, questions (provenance-guarded), attempts, reviews |
| `20261204090400_operations.sql` | `telegram_users`, `subscriptions`, `runs`, `deliveries` + `claim_delivery()`, `ai_usage`, `dashboard_login_attempts` |
| `20261204090500_indexes.sql` | query-shaped indexes |
| `20261204090600_rls.sql` | RLS on every table, no permissive policy, no anon/authenticated privileges |
| `20261204090700_maintenance.sql` | `expire_stale_delivery_leases()`, `prune_operations()` |
| `20261204100000_candidate_membership.sql` | candidates may exist before eligibility is evaluated |
| `20261204100100_service_role_grants.sql` | explicit `service_role` grants + default privileges |
| `20261205090000_owner_settings.sql` | single-row `owner_settings`: age, country, payout routes, notifications, 1–2 Nepal-time deliveries, timezone pinned to `Asia/Kathmandu`, RLS on |
| `20261205090100_delivery_slots.sql` | `deliveries.slot` + unique `(chat_id, module, run_key, slot)`; `claim_delivery` replaced with a six-argument version (slot defaults to 0) so a Nepal day can be delivered twice |

## Conventions

- Plain SQL only, filename `YYYYMMDDHHMMSS_<description>.sql`, applied in filename order.
- Forward-only and **idempotent**: `create table if not exists`, `create index if not exists`,
  `do $$ ... $$` guards for constraints added later. Re-running the whole set is safe.
- `enable row level security` on every table, with **no permissive policy**. Access is server-side via
  the service role, which is never exposed to a client.
- Unique constraints are the idempotency guarantees — do not remove one to "fix" duplicate rows; fix the
  write path.
- Pruning of `deliveries` / `runs` / `ai_usage` older than 90 days is a bounded function
  (`prune_operations`) invoked from the daily news cron, not a separate job.
- No extensions are required: `gen_random_uuid()` is core in PostgreSQL 13+.

## Verification helpers

- `supabase/verify.sql` — read-only SQL checks (tables, RLS, RPCs, grants,
  singleton row, idempotency constraints). Run in the Supabase SQL Editor.
- `scripts/verify-supabase.mjs` — Node check using the service-role key:
  `node --env-file=.env.local scripts/verify-supabase.mjs`. Never prints secrets
  and never writes data.

## Still needs hosted Postgres verification

The local PGlite run proves the SQL, constraints, indexes and grant statements, but **not** Supabase's
environment. Before trusting the hosted schema, verify on the real project:

1. **`service_role` BYPASSRLS.** The migration grants table/sequence/function privileges and creates the
   role locally without BYPASSRLS. Supabase's own `service_role` has the attribute; RLS-enabled tables
   with no policies will return nothing to a role without it. Confirm repository reads work with the
   service-role key.
2. **Default privileges on an existing project.** `alter default privileges` only affects objects created
   by the role that ran it. If the migrations are applied as `postgres` via the Supabase CLI this is
   correct; confirm new tables created later are still reachable by `service_role`.
3. **PostgREST exposure and RPC permissions.** `claim_delivery(bigint, text, date, integer, text,
   integer)`, `expire_stale_delivery_leases` and `prune_operations` are revoked from `PUBLIC`; confirm
   they are callable with the service-role key, that the repository's `p_slot` argument matches the
   function signature, and that none is exposed to `anon`.
4. **`bigint` JSON representation.** `chat_id` and `message_ids` come back through PostgREST; confirm
   they arrive as JSON numbers for real Telegram ids (above 2^32) and that the row schemas still parse.
5. **Statement timeout / pooler behaviour.** `prune_operations` and the delivery lease sweep are
   unbounded deletes by design but small in practice; confirm they finish inside the project's statement
   timeout through the pooler.
6. **Migration ordering via the Supabase CLI.** Apply the files to a disposable branch project in
   filename order and confirm a second `db push` is a no-op (local idempotency is already tested).
