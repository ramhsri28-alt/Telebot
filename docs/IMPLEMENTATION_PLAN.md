# Implementation Plan — Personal Opportunity Finder

**Version:** 0.2 · **Status:** Stages 1–2 implemented · no hosted database touched yet.

Rule for every stage: build only that stage, meet its **done when** list, run the quality gates from
`AGENTS.md` §2, and report the result honestly. Do not start a stage whose dependencies are unmet.

---

## 0. Where we are

| Item | State |
|---|---|
| Requirement capture | ✅ `docs/REQUIREMENTS.md` (assumptions flagged) |
| Architecture | ✅ `docs/ARCHITECTURE.md` |
| Repository skeleton | ✅ directories + per-directory responsibility notes |
| Project skills (5) | ✅ `.agents/skills/` |
| `AGENTS.md` | ✅ |
| Application code | ✅ Stages 1–3 + the Telegram delivery surface + the earning module (Stage 6A) + the private settings dashboard and owner scheduler (Stage 6B); career, news, Lok Sewa and the read-only digest dashboard are not built |
| `package.json` / dependencies | ✅ baseline + `@supabase/supabase-js`; `@electric-sql/pglite` (dev, migration tests) |
| Supabase project, migrations | 🟡 migrations written and tested locally; ⛔ not yet applied to the shared hosted project — verify hosted migration status first |
| Telegram bot / webhook | 🟡 implemented and unit-tested (`src/core/telegram`, `/api/telegram/webhook`, `/api/cron/deliver`); no live bot registered, no webhook set, nothing deployed |
| Settings dashboard | 🟡 `/login` + `/dashboard` and `PATCH /api/dashboard/settings` implemented and unit-tested against the database port double; not yet saved to the shared hosted database |
| Deployment | ⛔ none |

---

## Stage 1 — Next.js + TypeScript foundation

**Goal:** a buildable, typechecked, empty application with validated configuration.

Deliverables
- `package.json` with baseline deps only: `next`, `react`, `react-dom`, `typescript`, `@types/react`,
  `@types/node`, `eslint`, `eslint-config-next`, `zod`, plus `vitest` (the tests below are part of this
  stage). `@supabase/supabase-js` is deferred to Stage 2, the first stage that opens a connection.
- `tsconfig.json` (`strict`, `noUncheckedIndexedAccess`, `@/*` → `src/*`), `next.config.ts`,
  `eslint.config.mjs`, `vitest.config.ts`, `.gitignore`, `.env.example`.
- `src/core/config/env.ts` — Zod-validated env, capability booleans, no import-time throw; reports
  variable **names** only.
- `src/shared/types/modules.ts` — module ids/labels; `src/shared/utils/nepal-time.ts` — Nepal day key,
  run key and day window (pure, clock injected).
- `src/core/scheduling/cron-auth.ts` — timing-safe bearer verification, fail closed.
- `src/app/layout.tsx`, `src/app/page.tsx` (a status page naming the four modules and their state),
  `src/app/api/health/route.ts` returning `{ ok, modules, capabilities }` with **no secret values**.
- `src/app/api/cron/[module]/route.ts` — auth + `501 not_implemented` body; wiring only, no logic.
- Unit tests: env validation/capabilities, cron auth, Nepal-time boundaries.

Done when
- `npx tsc --noEmit`, `npm run lint`, `npx vitest run`, `npx next build` pass; `next dev` serves `/`
  and `/api/health`.
- `/api/health` with no env set reports all capabilities `false` and does not crash.
- `/api/cron/earning` without a bearer token returns `401`; with the token returns `501`.
- No secret appears in any client bundle (grep the build output for the key names).

Risks: none significant. Do **not** add a UI kit, state manager or ORM in this stage. Vitest is the only
addition beyond the framework, and it exists because tests are a Stage 1 requirement.

---

## Stage 2 — Database schema and data access

**Goal:** the schema from `ARCHITECTURE.md` §6 exists and is reachable through typed repositories.

Deliverables
- `supabase/migrations/0001_init.sql` … split into reviewable files: core (`sources`, `items`),
  module details, loksewa, operations. RLS enabled, no permissive policies.
- Indexes and unique constraints exactly as specified (they *are* the idempotency guarantee).
- `src/core/db/client.ts` (`server-only`, service role), `src/core/db/repositories/*.ts`
  (`itemsRepo`, `sourcesRepo`, `runsRepo`, `deliveriesRepo`, `subscriptionsRepo`, `loksewaRepo`,
  `aiUsageRepo`) — parameterised, typed, no raw SQL strings.
- `scripts/seed-sources.ts` — seeds the source list (RSS-first) as data.
- `scripts/check-db.ts` — prints table counts and constraint presence.

Done when
- Migrations apply cleanly to a **local** Postgres instance (PGlite) or to the shared Supabase project,
  in order, twice (idempotency).
- Repository smoke checks insert + upsert the same item twice and produce one row.
- `runs` and `deliveries` unique keys reject duplicates (proven by a failing second insert, caught).

Status: **done locally.** Migrations were executed twice against an in-process Postgres (PGlite) in
`src/core/db/migrations.test.ts`; constraints, uniqueness and the delivery lease were proven there.
`scripts/seed-sources.ts` is deferred to Stage 4, where the real RSS source list is defined.

Still open: applying the migrations to the shared hosted Supabase project (needs **Q1** — project/region and
the service-role key in the environment; no new project is to be created). Nothing has been applied anywhere yet.

---

## Stage 3 — Shared kernel: research, scheduling, scoring

**Goal:** the reusable machinery every module needs, fully unit-tested, with no features attached.

Status: **done.** File names differ from the original sketch: fetching lives in
`src/core/research/http/client.ts` + `guard.ts` (not `fetch-document.ts`), there is no separate
`retry.ts` (retryability is an `AppError` flag; retrying is a Stage 4 module decision), and
`extract-text.ts` is the smaller `src/shared/utils/text.ts`. Scoring is
`src/shared/utils/scoring.ts`; eligibility (`src/core/eligibility`) and briefing selection
(`src/core/selection`) were added because Stage 3 owns deterministic, eligibility-aware ranking.
No new dependencies were added: fetching uses the platform `fetch`, parsing is dependency-free,
and the HTTP integration tests run against `node:http`.

Deliverables
- `src/core/research/`: `fetch-document.ts` (SSRF guards, size/time caps, conditional GET),
  `parsers/` (rss, html-list, json), `canonicalize-url.ts`, `dedupe.ts`, `robots.ts`,
  `extract-text.ts`, `retry.ts`.
- `src/core/scheduling/`: `nepal-time.ts` (UTC+05:45 conversion, `runKey`, quiet hours),
  `run-context.ts` (deadline + `AbortController` + budget), `runs.ts` (start/finish bookkeeping).
- `src/shared/utils/scoring.ts` — the shared weighted score with per-module weight injection.
- Unit tests (vitest) with fixtures including **Devanagari** text and real feed snippets saved as
  fixtures (no live network in tests).

Done when
- Tests cover: URL canonicalisation (utm/tracking stripped), dedupe (exact + fuzzy), score ordering,
  Nepal-time boundary (UTC 18:15 → next NPT day), SSRF rejection of `127.0.0.1` / `169.254.169.254`,
  RSS parse of a malformed feed returns partial results instead of throwing.
- Fetch never exceeds its caps in tests (mock server).

Risks: RSS variety is wide; keep the parser tolerant (missing dates, CDATA, namespaced fields).
Known limits recorded in `src/core/research/README.md`: DNS-rebinding TOCTOU, per-invocation
rate limiting, and JavaScript-rendered list pages.

---

## Stage 4 — Module: daily news (first vertical slice)

**Goal:** prove the whole pipeline end-to-end with the lowest-risk module before repeating it.

Deliverables
- `src/modules/daily-news/` complete per the contract (`contract|collect|enrich|persist|deliver|
  sources|render|index`).
- Seeded sources: Nepali outlets with RSS, international wires, tech/opportunity feeds.
- Clustering + digest assembly (deterministic), `news_briefs` row per date.
- `/api/cron/daily-news` implemented; `/api/items?module=news` returns today's digest.

Done when
- A single manual run (locally, against the real network, capped to 3 sources) stores items, records a
  `runs` row, and produces a digest of the configured length.
- Running it twice on the same day creates no duplicates and no second brief.
- One deliberately broken source yields `status: "partial"`, not a failure.

---

## Stage 5 — AI gateway

**Goal:** the provider-independent gateway with the full deterministic fallback catalogue.

Deliverables
- `src/core/ai-gateway/`: `types.ts`, `gateway.ts`, `providers/openai-compatible.ts`,
  `providers/none.ts`, `prompts/*.ts` (versioned), `fallback/*.ts` (all six tasks),
  `budget.ts`, `usage.ts`.
- Wire the **news** module to use it for `summarize`/`classify` only, behind `AI_ENABLED`.
- Prompt-injection guard: content wrapped in explicit data delimiters, system prompt states content
  must never be followed as instructions.

Done when
- With `AI_ENABLED=false` (and with a deliberately invalid key), the news digest is produced identically
  in structure and the run reports `ai_fallbacks > 0`.
- With a **stub provider** (a local mock server, not a real vendor), a valid response passes schema
  validation, an invalid one triggers exactly one repair attempt then the fallback.
- The daily budget is enforced (call N+1 returns fallback without an outbound request).
- No test asserts a real vendor response. **No API key is required to complete this stage.**

Blocked by: **Q2** for the *live* provider choice; not blocked for the interface, fallback and stub tests.

---

## Stage 6 — Modules: earning + career (+ shared opportunity pipeline)

**Goal:** both opportunity modules on the proven pipeline.

Status (Stage 6A — earning): **implemented and unit-tested; not live-verified.**
`src/modules/earning-opportunities` now implements `contract`, `sources`, `collect`, `enrich`, `persist`,
`deliver` and `index`, with `POST`-free `GET /api/cron/earning` (auth → Nepal run key → catch-up →
collect → enrich → persist → run row → delivery) and 52 unit tests. Six documented sources (four JSON
APIs, one RSS feed, one HTML list) are declarative. Rejection, eligibility and ranking rules are in the
module README. Kernel fixes that this stage required: global dedupe no longer merges unrelated
opportunities across modules, every identity key of a group is registered, the title-similarity window
is the approved 7 days, and outbound connections are **pinned to the validated address** so DNS
rebinding cannot redirect a fetch.

Still open in this stage: the **career** module (`/api/cron/career` still answers `501`) and the first
live run (needs a hosted database and a deployment). Both opportunity modules remain subject to the
privacy/UI checks in the plan.

Deliverables
- `src/modules/earning-opportunities/` and `src/modules/career-opportunities/` per contract.
- Rejection rules (unpaid, application fee, scam patterns, missing URL); deadline extraction;
  compensation parsing (Rs/USD/USD-equivalent, ranges, per-hour/month).
- Source seeds: PSC vacancy notices, NGO/INGO job feeds, scholarship boards, remote-job feeds,
  freelance/grants feeds.
- `/api/cron/earning` and `/api/cron/career`.

Done when
- Each produces 5–10 ranked items from live sources with visible score breakdown.
- Expired and rejected items are marked `expired`/`rejected`, not deleted, and never delivered.
- A paid "opportunity" is flagged `cost_type: "paid"` and explained, not silently ranked.

Risks: source fragility and ToS. Prefer feeds; a source needing HTML scraping must be reviewed one at
a time. Some Nepali portals have no feed — mark them `manual` rather than building a fragile scraper.

---

## Stage 6B — Owner settings dashboard and delivery scheduler

**Status: implemented and unit-tested; not live-verified.**

Delivered
- `supabase/migrations/20261205090000_owner_settings.sql` — single-row `owner_settings`
  (age 13–120, ISO country, payout routes, notifications, 1–2 deliveries, ascending `HH:MM` Nepal
  times, timezone pinned to `Asia/Kathmandu`), RLS on, service-role only.
- `supabase/migrations/20261205090100_delivery_slots.sql` — `deliveries.slot` and the unique key
  `(chat_id, module, run_key, slot)`, plus the six-argument `claim_delivery`, so one Nepal day can be
  delivered twice without weakening the duplicate-send guarantee.
- `src/core/settings` — Zod-validated settings input, load/save with the env values as first-run
  fallback only, module preferences in `subscriptions`, and `recomputeEarningEligibility` (an age or
  country change re-checks stored earning memberships immediately).
- `src/core/scheduling/delivery-plan.ts` — pure Nepal-time scheduler: due slot, next slot, or
  disabled, from the saved settings.
- `src/core/dashboard` — timing-safe password check, HMAC session cookie, request guard, hashed-address
  throttle. `src/app/login`, `src/app/dashboard`, `/api/dashboard/{login,logout,settings}`.
- `/api/cron/earning` and `/api/cron/deliver` now read the owner profile and schedule from settings,
  pass the slot to the claim, and refuse to send when notifications are off or the slot is not due.
- 49 new tests (380 total): settings persistence and validation, the 17 → 18 eligibility re-check,
  06:00 → 05:00 and twice-daily scheduling, Nepal-time boundaries, unauthorised dashboard access,
  login throttling, and the new SQL constraints.

Open
- Nothing has been saved to the shared hosted database yet, and no external scheduler
  has been configured. Production setup for custom/multiple times is documented in `README.md`
  ("Production scheduling"); Vercel Hobby alone cannot do it.

---

## Stage 7 — Module: Nayab Subba Lok Sewa + Telegram bot

**Goal:** the study module and the delivery surface.

Deliverables
- Syllabus seed (`loksewa_topics`) transcribed from the **official** PSC curriculum, with the source URL
  recorded; bilingual topic names.
- Question bank: curated entries (with `provenance: curated|official_paper` + `source_url`) and a
  deterministic template generator (`generated_from_syllabus`).
- Spaced repetition (1/3/7/21), daily set selection (due first, then weak topics).
- `src/core/telegram/`: `client.ts` (split at 4096, retry/429/403 handling), `router.ts`,
  `render.ts` (blocks → HTML), command handlers.
- `/api/telegram/webhook` (secret-token verified) and `/api/cron/loksewa` + `/api/cron/deliver`.
- `scripts/set-telegram-webhook.ts` (owner-run, prints the exact command; performs nothing automatically).

Status of the delivery half: **done ahead of the modules** — `src/core/telegram` (client, verification,
rendering, splitting, `/start /help /status /latest /stop /resume`, idempotent delivery),
`/api/telegram/webhook`, `/api/cron/deliver` and the `vercel.json` cron entries exist and are covered by
75 unit tests (the suite is 263 in total). The webhook-registration script is replaced by a documented `setWebhook` call in
`src/core/telegram/README.md`. Delivery cannot run until Stage 6 writes a `runs` row: with no run the
route answers `409 run_missing` rather than sending an empty briefing.

Done when
- `/start`, `/today`, `/quiz`, `/progress`, `/settings` work against a **test bot** chat.
- Answering a question persists an attempt and schedules the review; `/progress` reflects it.
- A second `/api/cron/deliver` fire on the same day sends nothing (proven by `deliveries` row).
- Bilingual text renders correctly in Telegram (Devanagari intact, no broken entities).
- Generated questions are labelled as such in the message.

Blocked by: **Q3** (bot token), **Q4** (message shape). Webhook registration requires a deployed URL —
it is not done locally.

---

## Stage 8 — Dashboard and read APIs

**Goal:** a small read-only web view plus the JSON API used by clients.

Deliverables
- `/api/items` with `module`, `limit`, `date` params, Zod-validated.
- `(dashboard)` pages: today's four sections, item detail with source link and score breakdown,
  study progress.
- Access control per the chosen private mechanism (**Q5**).

Done when
- Pages render from real stored data; no client-side DB access; no secret in the bundle.

---

## Stage 9 — Hardening and handover

- Idempotency audit (run every cron twice), failure-injection audit (each source, each provider).
- Budget audit (`ai_usage` vs configured cap).
- Log redaction check; `git grep` for key-like strings.
- `README` runbook: how to add a source (row), disable a module, rotate keys, re-register the webhook.
- Deployment is a **separate, explicitly authorised** action.

---

## Dependency introduction schedule

| Stage | New dependency | Justification |
|---|---|---|
| 1 | `next react react-dom typescript @types/* eslint eslint-config-next zod @supabase/supabase-js` | framework, types, lint, boundary validation, DB driver |
| 3 | `vitest` (dev only) | tests for pure pipeline logic |
| 3 (conditional) | `fast-xml-parser` | only if the hand-written RSS parser proves insufficient; evaluate first |
| — | *nothing else* | no AI SDK, ORM, scraper framework, queue, UI kit, state manager |

---

## Technical blockers and risks to resolve before/during implementation

| # | Blocker | Affects | Resolution needed |
|---|---|---|---|
| B1 | Shared Supabase project credentials not yet configured in this workspace | Stage 2+ | Use the existing shared project (do not create another); keys go to Vercel env / local `.env`, **never** into chat or git |
| B2 | No Telegram bot token; no public URL for a webhook | Stage 7 | Owner creates the bot with @BotFather; webhook is registered only after a deploy exists |
| B3 | Vercel Hobby cron is once/day, ±59 min, no retry | Stages 4–7 | Accept daily cadence; custom or twice-daily delivery (Stage 6B) needs Vercel Pro or an external scheduler calling `/api/cron/deliver` — documented in `README.md` |
| B4 | Nepali sources: many lack RSS, some restrict scraping | Stage 4, 6 | Source-by-source review; feeds first; `manual` kind where unreliable |
| B5 | Official Nayab Subba syllabus + past papers must be obtained, not assumed | Stage 7 | Fetch the PSC curriculum in Stage 7 and record its URL; do not reconstruct from memory |
| B6 | LLM provider undecided (may stay unconfigured) | Stage 5 | Interface + fallback ship regardless; only the live adapter waits on the decision |
| B7 | No requirement document was supplied; scope rests on this chat's brief | Everything | Confirm `REQUIREMENTS.md` §8 assumptions and answer Q1–Q6 |
| B8 | Free-tier DB quota | Stage 2, 9 | Bounded payloads, 90-day log pruning (designed in), monitoring in `/api/health` |

---

## Approval gates

1. **Approve this plan + `REQUIREMENTS.md` assumptions** → Stage 1 may begin.
2. **After Stage 1** review the scaffold and config surface.
3. **Before Stage 2** on a hosted DB: Q1 answered.
4. **Before Stage 7:** Q3/Q4 answered, bot created.
5. **Deployment:** separate, explicit authorisation only.
