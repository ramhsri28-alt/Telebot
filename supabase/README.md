# `supabase` — database migrations

Status: **17 ordered migrations written** (Stages 2–3, 6A/6B, 8.1, 8.5, automation schedules and the Career/Loksewa-removal migration). They have
been executed twice against an in-process Postgres (PGlite) by `src/core/db/migrations.test.ts`, including
the grant checks, the settings/slot constraints, the news tables and a concurrent burst against the AI
budget reservation. They have **not** yet been applied to the shared hosted Supabase project; verify the
hosted migration status against that project before applying anything.

This repository uses **one shared Supabase project** for `main` and every feature branch. Do not create
another Supabase project for testing or for an individual branch.

## Files

| File | Contents |
|---|---|
| `20261204090000_helpers.sql` | `set_updated_at()` trigger function |
| `20261204090100_sources_items.sql` | `sources`, `items` (global identity), `item_modules` (membership + eligibility) |
| `20261204090200_module_details.sql` | `earning_opportunities`, `career_opportunities`, `news_clusters`, `news_briefs` |
| `20261204090300_loksewa.sql` | Historical only: Loksewa tables, created here and removed by the later forward migration. |
| `20261204090400_operations.sql` | `telegram_users`, `subscriptions`, `runs`, `deliveries` + `claim_delivery()`, `ai_usage`, `dashboard_login_attempts` |
| `20261204090500_indexes.sql` | query-shaped indexes |
| `20261204090600_rls.sql` | RLS on every table, no permissive policy, no anon/authenticated privileges |
| `20261204090700_maintenance.sql` | `expire_stale_delivery_leases()`, `prune_operations()` |
| `20261204100000_candidate_membership.sql` | candidates may exist before eligibility is evaluated |
| `20261204100100_service_role_grants.sql` | explicit `service_role` grants + default privileges |
| `20261205090000_owner_settings.sql` | single-row `owner_settings`: age, country, payout routes, notifications, 1–2 Nepal-time deliveries, timezone pinned to `Asia/Kathmandu`, RLS on |
| `20261205090100_delivery_slots.sql` | `deliveries.slot` + unique `(chat_id, module, run_key, slot)`; `claim_delivery` replaced with a six-argument version (slot defaults to 0) so a Nepal day can be delivered twice |
| `20261206090000_news_details.sql` | `news_details` (1:1 with `items`): category allow-list, http(s) source URL, headline-presence guard, RLS on, service-role grant |
| `20261206091000_news_details_ai.sql` | Additive `*_ai` columns on `news_details` plus provenance and length constraints; AI output never overwrites the source text |
| `20261206092000_ai_usage_reservation.sql` | `ai_budget` (one counter row per budget window, RLS on) and `reserve_ai_attempt(...)`: atomic daily AI cap, revoked from `PUBLIC`, granted to `service_role` |
| `20261207090000_automation_schedules.sql` | Owner-controlled earning/news collection schedules on `owner_settings` |
| `20261207100000_remove_loksewa_add_career.sql` | Adds career eligibility columns and schedule, removes news Loksewa fields, drops the four Loksewa tables. **Not applied to hosted Supabase.** |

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

## Supabase project and migration policy

- **One shared project.** A single existing Supabase project is shared by `main` and every feature
  branch. Do not create another Supabase project for testing or for an individual branch.
- **One canonical history.** Keep a single, ordered migration history in `supabase/migrations/`.
  Feature branches may add reviewed, additive, backward-compatible migration files.
- **No independent applies.** Do not apply migrations from a feature branch to the hosted database on
  your own. Apply each migration exactly once to the shared project, after review and merge/approval.
- **Preview databases.** A preview deployment may use the shared database only when its required
  migrations have already been applied.
- **Production-only execution.** Scheduled cron jobs and Telegram delivery run only from the production
  deployment, to prevent duplicate execution.
- **Check first.** Before applying anything, verify the hosted migration status against the existing
  project; do not assume the hosted schema matches this repository.

## Still needs hosted Postgres verification

The local PGlite run proves the SQL, constraints, indexes and grant statements, but **not** Supabase's
environment. The Career/Loksewa-removal migration is deliberately unapplied; verify it against the shared
project only after approval. Before trusting the hosted schema, verify on the real project:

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
6. **Migration ordering via the Supabase CLI.** Link the CLI to the existing shared project (never a new
   or branch-specific project), apply the files in filename order, and confirm a second `db push` is a
   no-op (local idempotency is already tested).
7. **AI budget reservation.** `public.reserve_ai_attempt(timestamptz, timestamptz, integer, text, text,
   text, text, integer, text)` must be callable with the service-role key and must not be exposed to
   `anon`/`authenticated`. Run two invocations concurrently (two SQL sessions) with a limit of 1 against a
   fresh window and confirm exactly one row is returned; the local PGlite run is single-connection, so it
   proves the counter logic but not cross-connection locking. Also confirm `ai_budget` is reachable by
   `service_role` and returns nothing without it.

8. **Career columns and scheduled collection.** Confirm `career_opportunities` has `min_age`,
   `country_scope`, `payment_methods` and `eligibility_verdicts`, and `owner_settings` has
   `career_collection_enabled` / `career_collection_time`. Confirm the four Loksewa tables and the
   `news_details.loksewa_*` columns are gone only after the removal migration is approved and applied.
9. **Daily News delivery.** `news_briefs.module` allows `earning`, `career` and `news`, and the delivery
   RPC's unique key includes `slot`. A late delivery reads the same `(module, run_key)` brief that
   collection wrote, so verify one collection followed by a later `/api/cron/deliver` fire.
