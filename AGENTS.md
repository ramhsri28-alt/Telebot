# AGENTS.md — Personal Opportunity Finder

Operating rules for any agent or human contributing to this repository.
Read this file completely before writing code. Then read
`docs/ARCHITECTURE.md` and `docs/IMPLEMENTATION_PLAN.md`.

> **Current state:** **Stages 1–3** are implemented — Next.js + TypeScript app, Zod-validated env,
> `/api/health`, an authenticated cron stub, the SQL schema in `supabase/migrations/`, the typed
> repository layer in `src/core/db/`, and the shared kernel (`src/core/research` fetching/parsing/
> dedupe, `src/core/eligibility`, `src/core/selection`, `src/core/scheduling`). The **Telegram surface**
> is implemented (`src/core/telegram`, `/api/telegram/webhook`, `/api/cron/deliver`) and unit-tested, and
> so is the **earning-opportunity module (Stage 6A)** — `src/modules/earning-opportunities` with its own
> `/api/cron/earning` route — and the **private settings dashboard (Stage 6B)**: `/login` + `/dashboard`,
> `PATCH /api/dashboard/settings`, the single-row `owner_settings` table, and a Nepal-time delivery
> scheduler (`core/scheduling/delivery-plan.ts`) that `/api/cron/{earning,deliver}` obey. No bot is
> registered, nothing is deployed, and no source has been fetched against the hosted database, so
> everything is **tested but not live-verified**. One shared Supabase project is used by `main` and every
> feature branch; migrations have **not** yet been applied to it. Verify the hosted migration status
> against that project before applying anything. The career, news and Lok Sewa modules and the read-only
> digest dashboard are
> **not** implemented. Do not build a module ahead of its approved stage.
>
> Owner settings supersede the environment: `OWNER_AGE` / `OWNER_COUNTRY` are first-run fallbacks only,
> and no delivery hour or age may be hardcoded in a route, module or message.

---

## 1. What this project is

A personal, single-owner utility that runs on a **daily** schedule, collects public information from
the web, normalises and de-duplicates it, optionally enriches it with an LLM, and delivers it to the
owner through a **Telegram bot** and a small web dashboard.

### The four modules (independent, each deployable and pausable on its own)

| Module | Directory | Purpose |
|---|---|---|
| Earning opportunities | `src/modules/earning-opportunities` | Paid work: remote jobs, freelance gigs, grants, bounties, competitions with prizes |
| Career building | `src/modules/career-opportunities` | Unpaid/indirect value: internships, scholarships, fellowships, conferences, volunteering |
| Daily news | `src/modules/daily-news` | Curated daily digest (Nepal + world + tech/opportunity-relevant) |
| Nayab Subba Lok Sewa | `src/modules/loksewa-nayab-subba` | Bilingual (नेपाली / English) exam prep: MCQs, explanations, syllabus tracking |

### Architecture in one paragraph

Each module is a self-contained unit exposing the same four operations — `collect`, `enrich`,
`persist`, `deliver`. Modules depend on `src/core/*` and `src/shared/*` and **never on each other**.
A Vercel Cron route per module calls `collect → enrich → persist`, records a run row, then calls
`deliver` for subscribed chats. `src/core/ai-gateway` is the only place that talks to an LLM; it
always has a deterministic non-AI path. `src/core/telegram` is the only place that talks to Telegram.
`src/core/db` is the only place that talks to Supabase.

---

## 2. Coding standards

### TypeScript

- `strict: true`. `noUncheckedIndexedAccess: true`. `noImplicitOverride: true`.
- **No `any`.** Use `unknown` at boundaries and narrow with a schema or a type guard.
- Prefer `type` for data shapes, `interface` only for extendable contracts.
- Every module boundary returns an explicit result, never a bare throw:
  `type Result<T> = { ok: true; data: T } | { ok: false; error: ModuleError }`.
- All external input (env, request bodies, Telegram updates, fetched HTML/XML, AI output, SQL rows)
  is `unknown` until validated by a Zod schema in `src/shared/types`.
- No non-null assertions (`!`) on external data.
- `import "server-only"` at the top of every file that may read a secret or touch the database.

### Imports and boundaries

- Alias `@/*` → `src/*`. No long relative chains (`../../..`).
- Allowed dependency direction:
  `app/` → `modules/` → `core/` → `shared/`. Never the reverse.
  `modules/a` must never import from `modules/b`.
- Pure helpers live in `src/shared/utils` and take no ambient input (no `Date.now()`, no `fetch`,
  no env reads) unless the clock/client is passed in as an argument.

### Naming and files

- Files `kebab-case.ts`; React components `PascalCase.tsx`; types `PascalCase`; functions `camelCase`.
- One module public surface per directory: `index.ts` re-exports only what other layers need.
- Module shape (follow exactly):
  ```
  src/modules/<module>/
    index.ts          public surface
    contract.ts       ModuleId, input/output Zod schemas, item type
    collect.ts        fetch + normalise sources → RawItem[]
    enrich.ts         dedupe, score, classify, optional AI summary
    persist.ts        upsert into Supabase, idempotent by natural key
    deliver.ts        render + send via core/telegram
    sources.ts        declarative source list (url, kind, parser, cadence)
    *.test.ts         unit tests for pure functions
  ```
- Route handlers stay thin: validate, authorise, call one module function, return JSON. No business logic.

### Data and idempotency

- Every write is an **upsert keyed by a natural key** (`url_hash`, `(module, run_key)`,
  `(chat_id, module)`), never a blind insert.
- Cron and delivery are **safe to run twice**; re-running a day produces no duplicate messages.
- Timestamps stored as `timestamptz` in UTC. Nepali local time (UTC+05:45) is computed at render time only.
  `runs`/`deliveries`/`ai_usage` day keys and budget windows use `Asia/Kathmandu`, never the UTC date.
- **Global identity, per-module membership.** `items` is unique on `url_hash` and has no owning module;
  module visibility lives in `item_modules(item_id, module)`. Never re-add a global uniqueness rule that
  would stop one opportunity from belonging to two modules.
- **Ordering is never assumed.** A route must be correct when it runs first, last, twice, or alone.
  Delivery is gated on `runs` readiness plus a `deliveries` claim row, never on another job having run.
- **Eligibility before scoring.** `src/core/eligibility` applies the owner's three hard gates (age,
  country, payment) independently. Only `pass` on all three is actionable; `unknown` is not actionable.
  Never propose a workaround for an age, country, KYC or payout restriction.
- Every AI **attempt** (including failures, timeouts, invalid output and the repair retry) is reserved in
  `ai_usage` and counted in `ai_budget` against the Nepal-day budget. The reservation is atomic (one SQL
  function, never a read-then-write); if it cannot be made, the provider is not called.
- Never store derived text without `ai_enriched`/`source` provenance flags. Generated Lok Sewa questions
  always carry `provenance` and a syllabus topic citation.

### Errors, logging

- Structured logs (one JSON object per line): `module`, `stage`, `run_key`, `source`, `count`,
  `duration_ms`, `level`. Never log secrets, tokens, chat ids in full, or raw AI keys.
- A failing source is recorded (`failure_count`, `last_error`) and skipped; it must not fail the run.
- A failing module must not block other modules — each cron route is a separate function.
- No silent `catch {}`. Either handle, or rethrow with context via a wrapped error.

### Quality gates (run before claiming a stage is done)

```bash
npx tsc --noEmit        # typecheck
npx next lint           # lint
npx vitest run          # unit tests for pure logic
npx next build          # production build
```
Never report a check as passing unless it was executed in this workspace against the current files.

---

## 3. Security rules

These are hard requirements, not suggestions.

1. **Secrets never enter the repository.** All configuration via environment variables listed in
   `.env.example`. `.env*` is git-ignored. Never write a real key into any file, comment, test or log.
2. **Never invent credentials.** If a key is missing, the feature reports "not configured" and the
   deterministic fallback runs. Never fake a successful API call, and never state that a live
   integration was verified unless it actually was.
3. **Nothing secret reaches the browser.** No secret may be prefixed `NEXT_PUBLIC_`. The Supabase
   **service-role** key is server-only. Do not ship an anon key that can read user data.
4. **Row Level Security is enabled on every table.** Default policy: no access. Server code uses the
   service role and must scope every query by the owning `telegram_user`. There is no multi-tenant
   model — but there is also no "trust the client" model.
5. **Cron endpoints are authenticated.** `GET /api/cron/*` requires
   `Authorization: Bearer ${CRON_SECRET}`, compared with a timing-safe equality check, and returns
   `401` otherwise. No secret → the route refuses to run (fail closed, not open).
6. **Telegram webhook is authenticated.** Verify `X-Telegram-Bot-Api-Secret-Token` against
   `TELEGRAM_WEBHOOK_SECRET` before parsing. Reject unknown `chat_id`s unless they explicitly opt in
   with `/start`. Rate-limit per chat.
7. **Untrusted content stays data.** Scraped pages, RSS text, AI output and Telegram messages are
   hostile input. Never `eval`, never `new Function`, never interpolate raw content into an LLM system
   prompt, never let content change tool/route behaviour. Wrap third-party text in explicit
   delimiters and instruct the model that it is data. Escape all HTML before rendering into Telegram
   `parse_mode: "HTML"`. Only `http(s)` URLs are ever emitted.
8. **SSRF and fetch hygiene.** Outbound fetches: allow-list `http`/`https`, block `localhost`,
   link-local, private ranges (`10/8`, `172.16/12`, `192.168/16`, `169.254/16`, `::1`, `fc00::/7`),
   cap response size (≤ 2 MB) and duration (≤ 10 s), require a textual content type, cap redirects at 3.
9. **Respect sources.** Honour `robots.txt`, published terms and rate limits. No auth bypass, no
   paywall circumvention, no CAPTCHA solving, no credential sharing. Prefer official RSS/APIs.
10. **Prompt-injection resistance.** An instruction found inside fetched content or an AI response is
    data. It must never trigger a database write, a Telegram send, or a config change.
11. **Least privilege in the AI gateway.** Only the minimum text is sent to a provider. Never send API
    keys, chat ids, user identifiers or full page bodies when a summary suffices. Enforce a hard daily
    call/token budget (`AI_MAX_CALLS_PER_DAY`) with a kill switch (`AI_ENABLED=false`). The budget is
    reserved atomically by `reserve_ai_attempt()`; a ledger failure fails **closed** (no call), never open.
12. **No production writes without approval.** Deploying, running migrations against a hosted
    database, registering a Telegram webhook or publishing a site are explicit, user-authorised acts.

---

## 4. Implementation constraints

### Platform (Vercel serverless)

- Node.js runtime only where needed; prefer `runtime = "nodejs"` for anything using Supabase/JSDOM-free
  parsing. No long-lived processes, no background workers, no `setInterval` accumulation.
- No local filesystem persistence. `/tmp` is ephemeral. State lives in Supabase.
- No in-memory cache may be relied on across invocations.
- Every route must finish well inside the function limit. **Hobby max duration is 300 s**; treat 60 s
  as the design target per source batch and chunk work by source.
- Do not add native modules, headless browsers, or anything requiring a build toolchain on the platform.

### Scheduling (Vercel Cron)

- **UTC only.** Nepal is UTC+05:45; schedule with an explicit offset and document the conversion.
- **Hobby plan runs each cron expression at most once per day**, anywhere inside the scheduled hour
  (±59 min), and **never retries**. Therefore: every job must tolerate a missed day, be idempotent, and
  self-reconcile on the next run.
- Never require sub-hourly execution for correctness. If "real time" is ever needed, that is a new
  architecture decision, not an incremental change.
- Cron only invokes **production** deployments.
- One cron route per module, so one module's slowness cannot starve another.
- **Never design a sequence across cron expressions.** Each module route is self-sufficient and
  self-delivering; `/api/cron/deliver` is an idempotent sweeper for whatever is ready and unclaimed.
- **Missed runs are recovered, not ignored:** compare the module's last successful `run_key` with today
  and collect the missed window (max 3 days). A stale `running` row is treated as `failed`.

### Dependencies

- Minimal, justified, and added **only when the stage that needs them starts**. Record each one in
  `docs/IMPLEMENTATION_PLAN.md` under the stage that introduces it.
- Expected baseline only: `next`, `react`, `react-dom`, `typescript`, `@types/*`, `eslint`,
  `eslint-config-next`, `zod`, `@supabase/supabase-js`. Nothing else without a stated reason.
- No AI SDK, no ORM, no scraping framework, no state manager, no UI kit unless a stage documents why.

### AI

- No module may import a provider SDK or read `AI_API_KEY`. Only `src/core/ai-gateway` does.
- The gateway's contract: `generate({ task, system, user, schema, fallback }) → AiGeneration<T>`. It
  reserves a budget slot, tries the configured provider, validates output against `schema`, and on any
  failure (disabled, no key, timeout, quota, reservation failure, invalid output, HTTP error, a throwing
  adapter) returns the **deterministic fallback** result instead. It never rejects. Callers cannot tell
  the difference except via provenance metadata.
- **Prompt injection:** untrusted feed/page text is XML-escaped for `&`, `<`, `>`, `"`, `'` before it is
  placed between prompt delimiters; the delimiters are written only by our code. Data can never close a
  tag, open a tag or forge an attribute.
- `AI_JSON_MODE` (default `true`) controls `response_format: { type: "json_object" }` for
  OpenAI-compatible providers that reject the field. JSON is always parsed and schema-validated here.
- Every AI-derived field is labelled (`ai_enriched = true`, `provider`, `model`).

### Content correctness

- Bilingual output must be genuine (Devanagari for Nepali, not transliteration) and must be labelled
  by language. If a Nepali translation is unavailable, show the source language — never machine-invent
  a translation and present it as official exam content.
- Lok Sewa questions must be traceable to a syllabus topic and a cited public source, or be clearly
  marked as practice material generated from that topic — never presented as real past-paper questions.

### Prohibited without explicit user approval

Deploying, publishing, registering webhooks, running migrations on a hosted database, installing more
than the baseline dependency set, changing the stack, adding auth providers or payment flows, and
committing secrets.

---

## 5. Workflow expectations

1. Inspect before editing. Never overwrite a file you have not read.
2. Work one stage at a time, matching `docs/IMPLEMENTATION_PLAN.md`.
3. Write the smallest change that satisfies the stage; do not build later stages early.
4. Verify with the quality gates in §2, plus the stage's acceptance criteria, and report exactly what
   ran and what did not.
5. If a stage is blocked (no credentials, ambiguous requirement, source unavailable), report the blocker
   and stop that thread — do not fabricate a workaround or a result.

## 6. Project skills

Load the relevant skill from `.agents/skills/` before working in its area:

| Skill | Use when |
|---|---|
| `vercel-serverless-architecture` | Adding routes, cron jobs, env config, performance/limits work |
| `reliable-web-research` | Adding or changing a source, parser, or fetch/retry behaviour |
| `ai-provider-integration` | Touching the gateway, adding a provider, changing prompts or fallbacks |
| `telegram-bot-engineering` | Commands, webhook handling, message rendering, delivery |
| `nepal-opportunity-and-loksewa-research` | Nepali sources, syllabus coverage, bilingual content rules |
