# `supabase` — database migrations

Status: **19 ordered migrations written and verified on the shared hosted Supabase project on
2026-12-17.** All 19 local versions are recorded in `supabase_migrations.schema_migrations`, including
`20261207100000_remove_loksewa_add_career.sql`, `20261207110000_schedule_consistency.sql` and
`20261207120000_harden_rls_auto_enable.sql`. The history reconciliation described below was already
completed, so no repair command remains to run. The hosted schema has all 16 public tables, including
`news_details`, `ai_budget`, and the career columns. The full set is executed twice against an
in-process Postgres (PGlite) by `src/core/db/migrations.test.ts`, including the grant checks, the
settings/slot constraints, the news tables, the schedule reconciliation and the
`rls_auto_enable` revocation. New migrations are still reviewed and applied once, in order.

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
| `20261207100000_remove_loksewa_add_career.sql` | Adds career eligibility columns and schedule, deletes retired rows, removes news Loksewa fields, narrows every module allow-list, drops the four Loksewa tables. |
| `20261207110000_schedule_consistency.sql` | Collection defaults (05:00/05:15) and a guarded reconciliation of the singleton row, so collection precedes the 06:00 delivery. |
| `20261207120000_harden_rls_auto_enable.sql` | Revokes `EXECUTE` on `public.rls_auto_enable()` from `PUBLIC`, `anon` and `authenticated`. |

All three are **not applied to hosted Supabase** yet.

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
   or branch-specific project), reconcile the recorded history first (see “Hosted migration history”),
   apply the files in filename order, and confirm a second `db push` is a no-op (local idempotency is
   already tested).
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

## Hosted migration history

The hosted project (`erslwtzhdvvtpwjivqny`) records **sixteen** migrations whose `version` values are the
*timestamps at which the SQL Editor ran them* (`20261205110146`, …), not the timestamps in the local
filenames (`20261204090000_helpers`, …). The SQL of each is present in the hosted schema; the CLI simply
cannot match the version. `supabase db push` compares timestamps only, so today it reports all sixteen
as unapplied and refuses with a history mismatch. **Do not work around it by re-running the SQL** — do
not paste the files into the SQL Editor again, and do not hand-edit `schema_migrations`.

Recording the local timestamps is only half the repair. The CLI compares `version` strings, so the
sixteen legacy rows still match no file and `db push` keeps refusing with "remote versions not found
locally". A clean history needs **two** repairs, and the order is deliberate:

| # | Command | Effect |
|---|---|---|
| A | `supabase migration repair --status applied <local-version> --remote` | inserts one history row |
| B | `supabase migration repair --status reverted <hosted-version> --remote` | deletes one history row |

**A before B.** `--status reverted` deletes a row, so reverting first would open a window where a
migration whose SQL is already in the hosted schema has no history row; if the sequence were interrupted
there, an unaware `db push` would run that SQL a second time. Inserting first keeps the history a
superset of the truth at every step — the worst intermediate state is the harmless "remote versions not
found locally" error. Neither command runs migration SQL.

The evidence lives in `supabase/migration-history.json` (local version → recorded hosted version for
each of the sixteen, plus the three pending files). Two helpers read it:

```bash
# Offline: verifies every local file is classified exactly once, that applied
# filenames still match, and that pending files sort after the applied set.
node scripts/check-migration-history.mjs --commands
```

```sql
-- Read-only, in the Supabase SQL Editor: prints the apply command for each of
-- the sixteen local timestamps, the revert command for each of the sixteen
-- legacy timestamps, any unexplained history row, and a final verdict.
-- See supabase/history-reconciliation.sql
```

### Approved reconciliation procedure

1. Run `supabase/history-reconciliation.sql` in the SQL Editor. Result 1 must show all sixteen rows as
   `MISSING — apply required` with an apply command; result 2 must show all sixteen legacy rows as
   `PRESENT — revert required` with a revert command; result 3 must be **empty**. If any of that
   differs, stop: the mapping is stale or the history contains something this repository cannot explain.
2. Confirm the schema really is present before touching the history at all: run `supabase/verify.sql`
   (and optionally `node --env-file=.env.local scripts/verify-supabase.mjs`). If a table, function or
   constraint from an "applied" migration is missing, do not repair — investigate first.
3. Link the CLI to the existing project (never a new one): `supabase link --project-ref erslwtzhdvvtpwjivqny`,
   then take the baseline `supabase migration list --remote` (CLI v2: `--linked`). Expect sixteen
   local-only rows, sixteen remote-only legacy rows and the three pending files.
4. **A — record the local timestamps.** History rows only; **no migration SQL runs**:
   `supabase migration repair --status applied <local-version> --remote` for each of the sixteen
   (`node scripts/check-migration-history.mjs --commands` prints the full list in order). Re-run
   `history-reconciliation.sql`: all sixteen must now say `OK`, the legacy rows still `PRESENT`.
5. **B — delete the legacy apply-timestamp rows.** History rows only; **no migration SQL runs**:
   `supabase migration repair --status reverted <legacy-version> --remote` for each of the sixteen.
   This does not drop any object: the schema those migrations created stays exactly as it is; only the
   mismatched history entries go away.
6. Verify: `supabase migration list --remote` shows sixteen matched pairs, the three pending
   (`20261207100000`, `20261207110000`, `20261207120000`) as local-only, and **no remote-only rows**.
   `history-reconciliation.sql` must report `RECONCILED`.
7. Review, then apply only the pending files: `supabase db push --dry-run` (it must list exactly those
   three), then `supabase db push`, then `node --env-file=.env.local scripts/verify-supabase.mjs` and
   `supabase/verify.sql` again.

Steps 3–7 are database writes and are **explicitly authorised acts** (AGENTS.md §3.12); they have not
been performed. Step 5 intentionally removes history rows — it is a deletion in
`supabase_migrations.schema_migrations` only, the table is not data-bearing, and it is safe precisely
because step 2 verified that every object those migrations create already exists in the hosted schema
and because the SQL is preserved in this repository.

## Scheduling invariant: collection before delivery

Owner settings hold three collection times and one or two delivery times, all wall-clock Nepal time.
The guarantee is that collection finishes first:

- Schema defaults are `05:00` (earning), `05:05` (career) and `05:15` (news), before the default `06:00`
  delivery — the same window as the static crons in `vercel.json`.
- `20261207090000` had set `07:00`/`07:15`, after the delivery hour. `20261207110000` fixes the defaults
  and moves the singleton row **only where it still holds those old defaults** (the value a migration
  wrote, not an owner edit). A saved value such as `07:30` is preserved; it is the owner's choice.
- The settings API returns `collection_not_before_delivery:<module>` warnings when an enabled module
  collects at or after the first delivery time. It never rewrites the saved times.
- `/api/cron/deliver` resolves the newest deliverable run within the three-day catch-up window, so a
  module collected after the sweep is still delivered (exactly once, by the `deliveries` claim).

**Decision still needed from the owner:** the hosted singleton currently collects at 07:00/07:15 and
delivers at 06:00 — that shape is what `20261207110000` moves to 05:00/05:15. If those times were a
deliberate choice rather than the old default, revert them in the dashboard *after* the migration; the
migration will not touch them again.

## Security advisor hardening

`20261207120000_harden_rls_auto_enable.sql` revokes `EXECUTE` on `public.rls_auto_enable()` from `PUBLIC`,
`anon` and `authenticated`. The function is Supabase platform code attached to the `ensure_rls` event
trigger and runs as its owner (`postgres`, `SECURITY DEFINER`), so the trigger keeps working: the owner
always retains `EXECUTE`, and the CLI migrates as `postgres`. The migration is guarded with
`to_regprocedure`, so it is a no-op on a plain Postgres (the PGlite test database). No other function or
policy is changed.
