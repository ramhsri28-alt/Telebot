# Stage 8.5 — code review and corrections

Stage: **8.5 — Optional AI integration** (`src/core/ai-gateway`, `src/modules/daily-news/ai*`,
`supabase/migrations/20261206091000_news_details_ai.sql`).
Reviewed against `docs/DAILY-NEWS-PLAN.md` §12 and `AGENTS.md` §3–§4.
Baseline reviewed: `d06e6f4` on `feat/daily-news`.
Status after corrections: **all findings resolved in this commit**. No migration has been applied to a
hosted database, no AI provider has been called, nothing has been deployed.

## Findings

| # | Severity | Finding | Correction |
|---|---|---|---|
| R1 | High | Untrusted feed text was placed inside `<headline>`/`<description>` with newlines collapsed but no XML escaping, so `</headline><system>…</system>` could close the delimiter and read as instructions. | `escapeXml()` escapes `&`, `<`, `>`, `"`, `'` (ampersand first) for every untrusted field and for the publisher/language attributes. Delimiters are only ever written by `buildNewsAiUserPrompt`. Prompt version bumped to `news-enrich.v2`. |
| R2 | High | The daily cap was a `count` followed by an `insert` in the gateway, i.e. check-then-act. Two concurrent invocations could both take the last slot. Worse, a failed count was treated as "budget available". | The cap is reserved by `reserve_ai_attempt()` in one SQL function: an `ai_budget` counter row is incremented with `on conflict do update … where used < limit`, then the `ai_usage` row is written. A ledger error now returns the caller's fallback with `ai_budget_unavailable`; the provider is not called. |
| R3 | High | A provider adapter (or the DB client) that threw escaped `generate()` as a rejection, and a failed `finishAttempt` could abort a generation that had already succeeded. | `provider.complete` is wrapped (a throw becomes `ai_unavailable`, retryable); `finishAttempt` wraps both a failed result and a throw and only logs a warning; `generate` has a last-resort catch returning the caller's fallback with `ai_internal_error`. |
| R4 | Medium | One `attemptIndex` counted transport retries *and* the repair, so a repair consumed an unused retry and a retry could consume the repair. | `transportRetries` and `repairUsed` are separate; a repair starts a fresh retry allowance. The bound is now explicit: at most `(maxRetries + 1) + (maxRetries + 1)` calls per provider. |
| R5 | Low | `prompt_chars` recorded only the user turn, understating the prompt actually sent. | It records `system.length + user.length` (including the repair turn's added text), i.e. the characters handed to the provider. |
| R6 | Low | JSON response mode was hardcoded on in the adapter, with no way to disable it for gateways that reject `response_format`. | `AI_JSON_MODE` (default `true`) is validated in `core/config/env` and passed to every OpenAI-compatible provider. |

## What changed

- `supabase/migrations/20261206092000_ai_usage_reservation.sql` — `ai_budget` (one row per Nepal-day
  window, RLS on, service-role grant) and `reserve_ai_attempt(...)`, revoked from `PUBLIC` and granted to
  `service_role`.
- `src/core/db/repositories/ai-usage.ts` — `reserveAttempt()`, which returns `null` for "spent" and an
  error for "unreachable" (two different outcomes, deliberately).
- `src/core/db/testing/fake-query-client.ts` — implements `reserve_ai_attempt` for tests.
- `src/core/ai-gateway/gateway.ts` — reservation, hardened provider/ledger paths, separate retry
  accounting, character accounting, `AI_JSON_MODE` wiring.
- `src/core/ai-gateway/types.ts` — `ai_budget_unavailable`, `ai_internal_error`.
- `src/core/config/env.ts`, `.env.example` — `AI_JSON_MODE`.
- `src/modules/daily-news/ai-prompt.ts` — `escapeXml()`, escaped fields, `news-enrich.v2`.
- Tests: `gateway-hardening.test.ts` (14), `ai-prompt.test.ts` (7), plus additions to
  `gateway.test.ts` consumers, `env.test.ts`, `ai.test.ts` and `migrations.test.ts`.

## Verification

| Check | Result |
|---|---|
| `npx tsc --noEmit` | pass |
| `npm run lint` (`eslint .`) | pass |
| `npx vitest run` | pass — see the commit report for the file/test count |
| `npx next build` | pass |
| Migration SQL | executed twice against in-process Postgres (PGlite) by `src/core/db/migrations.test.ts`, including a burst of 8 concurrent reservations against a cap of 3 |
| Hosted Supabase | **not** touched — no migration applied |
| Live AI call | **not** made — every test uses a stub provider or an injected `fetch` |

## Deliberate behaviour worth knowing

- **Failing closed is the point.** With `db` configured, an unreachable ledger means no AI call at all
  (`ai_budget_unavailable`). That is a fallback, not an error: the digest is still produced. `db: null`
  is the only "no ledger, no cap" mode and exists for tests and dev.
- **The reservation is transactional.** `reserve_ai_attempt()` increments the `ai_budget` counter and
  writes the `ai_usage` row in the same database transaction, so a failed ledger insert rolls back the
  counter increment; the counter and ledger do not drift on a failed insert. An attempt that is actually
  reserved (and any crash after the call returns) is counted, which is intended; under-counting does not
  happen.
- **`ai_budget` rows are one per day** and are not pruned by `prune_operations` (they are tiny and are the
  cost record for the day). If that ever matters, add pruning in a later stage rather than here.
- **Escaping is defence in depth, not the only defence.** The response schema still has no field for a
  URL, publisher, date or quotation, and the system prompt still states that the item is data.
