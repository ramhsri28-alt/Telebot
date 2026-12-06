# `core/db` — Supabase access

Status: **implemented (Stage 2).** Schema: `supabase/migrations/`, design: `docs/ARCHITECTURE.md` §6.

## Shape

| File | Role |
|---|---|
| `client.ts` | `getQueryClient()` — the only place a Supabase client is built; service role, server-only, typed failure when unconfigured. |
| `query-client.ts` / `query-types.ts` | The database **port**: column/op/value filters, no SQL text anywhere. |
| `supabase-query-client.ts` | PostgREST adapter. The only file that knows Supabase exists. |
| `schema.ts` | Zod row schemas + parsed row types (`ItemRow`, `RunRow`, `DeliveryRow`, …). Every row is `unknown` until parsed here. |
| `delivery-state.ts` | Pure readiness/lease/delivery policy (`runReadiness`, `canDeliverNow`). |
| `repositories/*.ts` | `itemsRepo`, `itemModulesRepo`, `sourcesRepo`, `runsRepo`, `deliveriesRepo`, `subscriptionsRepo`, `loksewaRepo`, `aiUsageRepo`. |
| `testing/fake-query-client.ts` | Test double for the port (table defaults + the two RPCs). |

## Rules

- Repositories take an injected `QueryClient`, so behaviour is tested without a database.
- Parameterised queries only. No string-built SQL. No unbounded read.
- All writes are **upserts keyed by the natural key** (`items.url_hash`, `(item_id, module)`,
  `runs (module, run_key)`, `deliveries (chat_id, module, run_key)`,
  `loksewa_reviews (chat_id, question_id)`).
- Every read that returns user-scoped data filters by `chat_id` explicitly; RLS is defence in depth, not
  a substitute for scoping.
- `runs.status = partial` cannot be written without a `degradation_notice`, and a delivery cannot be
  marked `sent` without Telegram's message ids.
- Never store derived text without `ai_enriched`/`source` provenance flags.

## Migrations

Plain SQL in `supabase/migrations/`, forward-only, idempotent, applied in filename order. Constraints
encode the idempotency guarantees — do not "loosen" a unique key to fix a bug; fix the write path.

`migrations.test.ts` executes the real SQL against PGlite (WASM Postgres), twice, and asserts the
constraints. It needs no hosted Supabase project or credentials and never touches a hosted database.
