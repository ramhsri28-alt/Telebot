# Architecture — Personal Opportunity Finder

**Version:** 0.2 (corrections applied — ordering, eligibility, global dedupe, recovery, AI budget,
skill discovery, dashboard/Telegram authorisation, syllabus provenance)
**Stack:** Next.js (App Router) + TypeScript · Vercel Cron · Supabase PostgreSQL · Telegram Bot API
**Companion docs:** [REQUIREMENTS.md](REQUIREMENTS.md) · [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md) · [../AGENTS.md](../AGENTS.md)

---

## 1. Design principles

1. **Four independent modules, one shared kernel.** Modules never import each other. Adding a fifth
   module means adding a directory, a cron route and a `sources` list — not editing the other four.
2. **Deterministic core, AI as a layer.** Every output exists without an LLM. The gateway upgrades
   quality; it never gates function.
3. **Declarative sources.** A source is data (URL, kind, parser, cadence), not code, wherever possible.
4. **Idempotent by construction.** Cron may fire late, twice, or not at all; the system converges on the
   next run.
5. **Fail isolated.** A source, a provider, or a module may fail without taking the system down.
6. **Untrusted by default.** Fetched content, AI output and Telegram input are hostile.

---

## 2. System context

```
                 ┌────────────────────────────────────────────────────────┐
                 │                   Vercel (serverless)                  │
                 │                                                        │
  Vercel Cron ──▶│  /api/cron/[module]   ── collect → enrich → persist    │
  (daily, UTC)   │        │                      │                        │
                 │        │                      ├──▶ core/ai-gateway ────┼──▶ LLM provider (optional)
                 │        │                      │      └─ fallback (in-process, no network)
                 │        │                      ▼                        │
                 │        └── deliver ◀── core/telegram ──────────────────┼──▶ Telegram Bot API
                 │                                                        │
  Telegram ─────▶│  /api/telegram/webhook ── commands → module queries    │
  (webhook)      │                                                        │
                 │  /api/items, /(dashboard)  ── read-only views          │
                 │                                                        │
                 └───────────────┬────────────────────────────────────────┘
                                 │  service-role key (server only)
                                 ▼
                        Supabase PostgreSQL
                   sources · items · module tables ·
                   subscriptions · deliveries · runs · ai_usage
                                 ▲
                                 │  outbound internet (fetch)
                        Public web sources (RSS / pages)
```

No queue, no worker, no cache service, no cron daemon of our own. Everything is an HTTP invocation.

---

## 3. Layer map

```
src/
  app/                         Next.js App Router — thin request/response layer
    api/cron/{earning,career,news}/ One collection route per module (auth: CRON_SECRET)
    api/telegram/webhook/      Telegram update entry point (auth: secret token header)
    api/items/                 Read JSON API for the dashboard
    api/health/                Liveness + configuration report (no secrets)
    (dashboard)/               Server-rendered read-only views
  modules/                     Feature modules (independent)
    earning-opportunities/  career-opportunities/
    daily-news/
  core/                        Shared kernel (no feature knowledge)
    ai-gateway/                Provider abstraction + deterministic fallback
    db/                        Supabase client, typed repositories, query helpers
    telegram/                  API client, message rendering, command router
    research/                  Fetching, robots, retry/backoff, RSS/HTML parsing, dedupe
    scheduling/                Run keys, Nepal-time helpers, run bookkeeping, readiness, cron auth
    eligibility/               Owner profile + three hard gates (age, country, payment)
    config/                    Zod-validated env access, feature flags, owner profile
    auth/                      Dashboard session cookie (sign/verify) and owner-chat check
  shared/                      Types and pure utilities (no I/O)
    types/                     Cross-module contracts
    utils/                     string/normalise/date/html-escape helpers (pure)
```

Project skills live in **`.agents/skills/<name>/SKILL.md`** — the directory Codebuff actually discovers
(alongside the Claude-compatible `.claude/skills`). `.freebuff/` is not a skill-discovery path and must
not be used for skills.

**Dependency rule:** `app → modules → core → shared`. Never upward, never module→module.
`shared` is pure: no `fetch`, no env, no `Date.now()` unless passed in.

---

## 4. Module contract

Every module implements the same interface. This is the whole coupling surface.

```ts
// src/modules/<module>/contract.ts
export interface Module<TRaw, TItem extends BaseItem> {
  id: ModuleId;                     // "earning" | "career" | "news"
  label: string;                    // human label, both languages
  collect(ctx: RunContext): Promise<CollectOutcome<TRaw>>;
  enrich(raw: TRaw[], ctx: RunContext): Promise<TItem[]>;
  persist(items: TItem[], ctx: RunContext): Promise<PersistOutcome>;
  deliver(items: TItem[], chat: ChatTarget, ctx: RunContext): Promise<DeliveryOutcome>;
  render(items: TItem[], opts: RenderOptions): RenderBlock[];  // pure: text/HTML blocks
}
```

`RunContext` = `{ runKey, nowUtc, nepalDate, moduleId, budget, logger, signal }`.
`budget` carries the AI call/token allowance and the fetch allowance for this run.
Aborts propagate through `ctx.signal` (single `AbortController` per run with a hard deadline).

### 4.1 Stage flow (per module, per day)

| Stage | Deterministic baseline | AI upgrade (optional) |
|---|---|---|
| `collect` | Fetch each enabled source; parse RSS/JSON/HTML-list into `RawItem` | — (AI must never be used to fetch) |
| `enrich` | Canonicalise URL, hash, title-similarity dedupe, keyword classify, rule score, deadline extraction | Better summary, category, "why this matters", translation |
| `persist` | Upsert by natural key; record source health | — |
| `deliver` | Template render, deterministic split at 4096 chars, per-chat dedupe | Personalised intro/ordering |

**Ordering matters:** `enrich` is pure-ish and testable; it must be runnable on stored raw items for
re-processing without re-fetching.

### 4.2 Scoring model (shared, per-module weights)

```
score = 100 × weightedMean(
  recency      ,   // exp decay, per-module half-life (news 12h, jobs 72h, quiz 0)
  deadline     ,   // peak when 3–14 days out; 0 when expired
  relevance    ,   // keyword/topic match against the owner's profile keywords
  sourceTrust  ,   // per-source prior, adjusted by historical failure/dedupe rate
  qualitySignal    // compensation present, official domain, completeness of fields
)
```
Weights live per module in `sources.ts`/`config.ts`, never hard-coded in shared code. Pure function,
unit-tested with fixtures.

### 4.3 Eligibility gates — evaluated before scoring, never after (all opportunity modules)

The owner is **17** and **resident in Nepal** (`OWNER_AGE`, `OWNER_COUNTRY` in config). Age, country and
payment eligibility are **three independent checks**, each producing
`{ gate: "age"|"country"|"payment", verdict: "pass"|"fail"|"unknown", reason: string }`.

```ts
// src/core/eligibility/index.ts
export type GateVerdict = { gate: GateName; verdict: "pass" | "fail" | "unknown"; reason: string };
export function evaluateEligibility(item: EligibilityFacts, owner: OwnerProfile): GateVerdict[];
export function isActionable(verdicts: GateVerdict[]): boolean; // every gate === "pass"
```

| Gate | Rule |
|---|---|
| `age` | `min_age` from the source/platform (ToS or stated requirement). `min_age > owner.age` → `fail`. Missing and not inferable → `unknown`. A platform whose ToS requires 18 fails even if the posting is silent. |
| `country` | Nepal explicitly allowed: worldwide-remote, Nepal-listed, or a region containing NP. "Remote" alone → `unknown`. US/EU-only, or a payout/work-authorisation country list without NP → `fail`. |
| `payment` | A payout route the owner can legally hold in Nepal at 17 (Nepali bank, eSewa/Khalti, documented international payout, gift-card credit). Requires 18, requires a foreign bank account, or unavailable in NP → `fail`. |

Hard rules, enforced in code and in review:

1. Only `pass` on **all three** gates makes an item actionable. `unknown` is treated as not actionable.
2. `fail`/`unknown` items are stored (so the reason is auditable) but excluded from the actionable list;
   at most they appear in a separate "not eligible" note with the failing gate and its reason.
3. **No restriction is ever bypassed**: no false age, no borrowed identity, no VPN-to-qualify, no adult
   account used to receive payment, no KYC/country-limit circumvention, no "apply anyway" links for
   failed items.
4. **Guardian involvement only where the platform's own rules explicitly allow a minor to operate a
   guardian-held or guardian-consented account.** Where 18 is required, the item is unavailable until
   the owner is 18 — a guardian is not a workaround.
5. Minor-inappropriate or hazardous work is rejected regardless of pay.
6. The gates are pure functions over `EligibilityFacts`, unit-tested with fixtures (including the
   "silent source" and "remote-only" cases).

### 4.4 Module specifics

**earning-opportunities** — detail table `earning_opportunities`: `pay_min, pay_max, currency,
pay_period(project|month|year|hour), is_remote, location, eligibility, deadline, min_age,
country_scope, payment_methods text[], priority_class, eligibility_verdicts jsonb`. Reject rules:
missing application URL, `unpaid` keyword without compensation, known scam patterns, application fee
required, any failed/unknown eligibility gate.

**Priority classes** (ordering used by the ranker, highest first): `coding_micro` (small coding jobs,
bug fixes) → `website_build` → `ai_automation` → `scraping` → `testing_qa` → `competition` →
`other_paid`. The class is a keyword/type classification, not a source attribute.

**Daily volume:** target **5–6 actionable items when that many genuinely qualify**. The ranker returns
what passes the gates and a minimum quality bar, sorted; it never pads, duplicates or invents entries
to reach a count. The rendered message states the qualified count and, when low, the binding reason
(e.g. "4 qualified — 11 rejected on age, 6 on payout availability").

**career-opportunities** — detail table `career_opportunities`: `opportunity_type
(internship|scholarship|fellowship|conference|workshop|volunteer|vacancy|programme), organisation,
eligibility, deadline, cost_type(free|paid|stipend), is_remote, location`. Must separate *free* from
*paid programme* — a paid "opportunity" is flagged, never silently ranked high.

**daily-news** — cluster table `news_clusters`: story cluster with N sources; `news_briefs` holds the
generated digest per date. Deterministic digest = top-ranked cluster headlines + first 1–2 sentences of
the lead article, with a "N sources" note. Clustering: title token Jaccard ≥ 0.6 plus same-day window,
or shared canonical URL after tracking-parameter stripping.


---

## 5. AI gateway (provider-independent)

### 5.1 Why a gateway

The product must not be coupled to one vendor, must survive a missing/expired/rate-limited key, and must
be auditable. All model calls pass through one module.

### 5.2 Interface

```ts
export type AiTask =
  | "summarize" | "classify" | "rank_explain" | "translate"
  | "generate_question" | "digest_intro";

export interface AiProvider {
  id: string;                                   // "openai-compatible" | "anthropic" | "none"
  model: string;
  isConfigured(): boolean;                      // env present and valid
  complete(req: AiRequest, signal: AbortSignal): Promise<AiRawResponse>;
}

export interface AiGateway {
  generate<T>(req: {
    task: AiTask;
    schema: ZodType<T>;
    input: AiInput;                             // structured, already trimmed
    fallback: () => T;                          // ALWAYS supplied by the caller
    maxTokens?: number;
    moduleId: ModuleId;
  }): Promise<{ value: T; source: "ai" | "fallback"; provider?: string; model?: string }>;
}
```

Every call site supplies `fallback`. The gateway returns a value **always**. Callers see provenance
metadata and set `ai_enriched` accordingly; they never branch on whether AI exists.

### 5.3 Resolution order

```
1. If AI_ENABLED !== "true"            → fallback()
2. If provider not configured          → fallback()
3. If daily attempt budget exhausted   → fallback()   (attempts used today ≥ AI_MAX_CALLS_PER_DAY)
4. Record attempt BEFORE the call      → ai_usage row {ok:false, error_code:"attempt"} (a crash still counts)
5. Build prompt (system + delimited data) → provider.complete() with timeout AI_TIMEOUT_MS
6. Parse JSON → validate with schema   → on any failure → one repair attempt (also counted), then fallback()
7. Update the ai_usage row (tokens, latency, ok, error_code)
```

**The budget counts attempts, not successes.** Timeouts, HTTP errors, invalid JSON, schema failures and
the repair attempt each consume budget. This prevents a broken key or a looping prompt from spending the
whole day's allowance and guarantees `AI_ENABLED=true` cannot exceed the configured cap.

**Budget day = Nepal day.** `AI_MAX_CALLS_PER_DAY` is counted over
`[nepalMidnightUtc(day), nepalMidnightUtc(day) + 24h)` where the day is `Asia/Kathmandu` (UTC+05:45),
never the server's UTC date. The window bounds are computed once per run and passed as explicit
`>= from and < to` parameters (index-friendly, no `created_at::date` casts).

Failures never throw to the module. The only exception raised is a programming error (missing
`fallback`), which is a bug and must be caught in tests.

### 5.4 Providers

| Provider id | Transport | Notes |
|---|---|---|
| `openai-compatible` | `POST {AI_BASE_URL}/chat/completions` | Single adapter covering OpenAI, OpenRouter, Groq, Together, local endpoints. **Build this one first** — it is the whole vendor-independence story with one code path. |
| `anthropic` | `POST /v1/messages` | Optional; add only if the owner chooses Anthropic. |
| `none` | — | Explicit selection meaning "always fallback". |

No vendor SDK dependency: `fetch` + Zod only. Prompt templates are per-`task`, versioned
(`summarize.v1`), stored in `core/ai-gateway/prompts/`.

### 5.5 Deterministic fallback catalogue (must exist before any AI code)

| Task | Fallback implementation |
|---|---|
| `summarize` | Sentence extraction: first N sentences passing a length filter, then keyword-scored top sentences in original order; strip boilerplate/nav text; hard cap by character budget |
| `classify` | Keyword→category lexicon (bilingual), longest-match wins, tie broken by source's default category |
| `rank_explain` | Template from the dominant scoring component: "High compensation: Rs …", "Deadline in 4 days", "Matches keyword: remote" |
| `translate` | No translation. Return the source text, `language` preserved, and a note "source: ne". Never present machine translation as authoritative |
| `generate_question` | Curated fact bank → template MCQ with 4 options from a per-topic distractor pool, answer + explanation from the fact record |
| `digest_intro` | Static template with counts and Nepal date |

These are pure functions with fixtures and tests; they are what makes `AI_ENABLED=false` a supported
mode rather than a degraded one.

### 5.6 Cost and safety controls

- Hard daily **attempt** cap (`AI_MAX_CALLS_PER_DAY`, default low) checked before every call, from
  `ai_usage`, over the **Nepal-time** day window. Failures count; the repair retry counts again.
- Per-run cap in `RunContext.budget` so one module cannot starve the others.
- Input trimming: max characters per item, max items per call, batch where the task allows.
- Never send secrets, chat ids, or full page bodies. Pages are reduced to extracted text first.
- Provider text is data: delimited, and the system prompt states it must not be followed as instruction.
- Kill switch: `AI_ENABLED=false` (no deploy needed).

---

## 6. Data model (Supabase PostgreSQL)

All tables: `id uuid default gen_random_uuid() primary key`, `created_at timestamptz default now()`.
**RLS enabled on every table with no permissive policy** — access is server-side via service role.

### 6.1 Core tables

**`sources`** — declarative source list.
```
id, module text not null, name text, url text, kind text check (rss|json|html_list|manual),
parser_key text, language text, trust smallint default 50,
is_enabled bool default true, fetch_order int,
last_fetched_at, last_status int, last_error text, failure_count int default 0, etag text,
unique (module, url)
```

**`items`** — one row per canonical URL, **module-agnostic**. (Correction: the previous design had
`unique (url_hash)` *and* a `module` column, which made it impossible for one opportunity to belong to
two modules. Identity and membership are now separate.)
```
id, source_id → sources, external_id text,
url text, canonical_url text, url_hash text,          -- sha256 of canonical URL, GLOBAL identity
identity_key text,                                     -- url_hash, or content hash for URL-less feeds
title text, title_norm text,                           -- lowercased, punctuation-stripped, for similarity
summary text, body_excerpt text, language text check (ne|en|other),
category text, tags text[] default '{}',
published_at timestamptz, fetched_at timestamptz default now(),
deadline date,
ai_enriched bool default false, ai_provider text, ai_model text,
raw jsonb,
unique (url_hash), index (published_at desc), index (title_norm)
```

**`item_modules`** — many-to-many membership; this is what makes an item appear in a module.
```
id, item_id → items on delete cascade, module text not null,
score real default 0, score_breakdown jsonb, priority_class text,
eligibility_verdicts jsonb default '[]',   -- [{gate,verdict,reason}] from core/eligibility
status text check (candidate|active|expired|rejected) default 'active',
first_seen_run date, last_scored_at timestamptz,
unique (item_id, module), index (module, status, score desc)
```
One URL may therefore be `earning` **and** `career` (a paid internship, a bounty that is also a
portfolio piece). Deduplication removes duplicate *items*, never a legitimate second module membership.
Module queries join `items` ↔ `item_modules` and filter by `module`.

**Detail tables** (1:1 with `items`, so an item shared by two modules has both detail rows):
`earning_opportunities`, `career_opportunities` as described in §4.4. `news_clusters` (`id, story_key, first_seen_at, item_count, lead_item_id`) +
`items.cluster_id`. `news_briefs` (`digest_date, module, payload jsonb, item_ids uuid[], created_at`,
unique `(digest_date, module)`).



### 6.2 Operations tables

**`telegram_users`** `chat_id bigint unique, username, first_name, role text check
(owner|subscriber) default 'subscriber', language ne|en default 'en', is_active bool,
quiet_hours_start time, quiet_hours_end time, last_seen_at`. Exactly one row is `owner` and it must
match `TELEGRAM_OWNER_CHAT_ID`; the flag is set from env on boot, never from a message.

**`subscriptions`** `chat_id, module, is_enabled bool, delivery_mode (push|digest|off)`,
unique `(chat_id, module)`. This is where the dashboard's module preferences are stored — one row per
`(chat, module)`, never a duplicate settings field.

**`owner_settings`** (Stage 6B) — one row, `id = 'owner'`:
```
age, country, payout_methods text[], notifications_enabled bool,
deliveries_per_day smallint check (1|2), delivery_times text[] (HH:MM, ascending),
timezone text check = 'Asia/Kathmandu'
```
Constraints encode the rules: age 13–120, `array_length(delivery_times) = deliveries_per_day`, a time
format check, and a singleton check. The environment values `OWNER_AGE`/`OWNER_COUNTRY` are only the
fallback used before the first save; a stored row always wins.

**`deliveries`** `id, chat_id, module, run_key date, slot smallint default 0, item_ids uuid[],
message_ids bigint[], status (pending|sending|sent|failed|unknown), attempt int default 0, claimed_at,
sent_at, error`, unique `(chat_id, module, run_key, slot)` ← **claim + idempotency key.**
`slot` is 0 for the first configured delivery time of the Nepal day and 1 for the second, so
twice-daily delivery is two independent claims instead of a relaxed uniqueness rule.
Delivery algorithm: `insert ... on conflict do nothing`; if no row was inserted the message was already
claimed by another invocation (treat as done, send nothing); otherwise send, then update the row to
`sent`. A `failed` row may be retried on a later invocation (`attempt` incremented) **only** while the
claim's `run_key` is still the current Nepal date and the send never returned success — a `sent` row is
terminal. This is what makes the order of cron jobs irrelevant and makes a double fire harmless.

**`runs`** `id, module, run_key date, started_at, finished_at, status
(running|ok|partial|failed), sources_ok int, sources_failed int, items_new int, items_updated int,
items_skipped int, catchup_days int, ai_calls int, ai_fallbacks int, error text, stats jsonb`,
unique `(module, run_key)` — a re-fire of the same day updates rather than duplicates, and the row's
presence with `ok`/`partial` **is the readiness signal** read by delivery.

**`ai_usage`** `id, module, task, provider, model, prompt_chars int, output_chars int,
tokens_in int, tokens_out int, latency_ms int, ok bool, error_code text, created_at`.
**Every attempt is recorded**, including failures, timeouts, invalid output and the single repair retry
(`ok=false` with `error_code`). Budget query, per Nepal-day window `[from, to)`:
```sql
select count(*) from ai_usage where created_at >= $1 and created_at < $2;
```
(no `ok` filter — a failed attempt still spent the allowance — and no `created_at::date`, which is both
index-hostile and wrong across the UTC/Nepal boundary).

### 6.3 Retention and indices

- Prune `deliveries`/`runs`/`ai_usage` older than 90 days with a maintenance function called from the
  daily news cron (cheap, bounded, no separate job).
- `items` and study tables are kept indefinitely (they are the product).
- Free-tier awareness: cap `raw` payload size, avoid storing full article bodies (store
  `body_excerpt` ≤ 1–2 KB), and store `raw` only for items under a configurable size.

### 6.4 Migrations

Plain SQL in `supabase/migrations/YYYYMMDDHHMMSS_<name>.sql`, applied in order, forward-only, each
idempotent (`create table if not exists`, `create index if not exists`). No ORM, no generated types
beyond an optional `supabase gen types` output checked into `src/shared/types/supabase.ts` at Stage 2.

---

## 7. Scheduling (Vercel Cron)

Facts that shape the design (verified against Vercel docs, Oct–Dec 2026):
UTC only · Hobby: **max once per day per expression**, fires anywhere inside the scheduled hour
(±59 min), **no retries**, cron invokes **production** only; function limit 300 s on Hobby.

Nepal is **UTC+05:45**. A useful local morning window is 05:00–07:00 NPT = **23:15–01:15 UTC (previous
day)**. Because the fire time can drift up to 59 minutes later, each job is scheduled with at least a
45-minute buffer before the delivery hour and its content is written to be "latest available", not
"exactly this hour".

### 7.1 Ordering is never assumed (correction)

Vercel makes **no ordering guarantee** between separate cron expressions, and a job may fire anywhere
inside its hour, be skipped, or (via a manual call) run twice. The schedule below is therefore a
*convenience*, not a dependency graph. Two mechanisms replace ordering:

1. **Idempotent, self-sufficient module routes.** Each module route does
   `collect → enrich → persist`, writes its `runs` row, then attempts delivery for **its own module
   only**. It never calls another module and never requires another module to have run.
2. **State-based readiness.** Delivery for a module is allowed when
   `runs(module, runKey)` exists with status `ok`/`partial`. Every route re-reads that state, so it does
   not matter which route ran first, or whether `/api/cron/deliver` ran at all.

The `/api/cron/deliver` route is a **sweeper**, not a sequencer: it sends whatever is ready-and-unclaimed
for the current Nepal date and records the rest as pending. If it fires before a collection job, the
late collection job delivers its own module when it finishes; if it fires after, it delivers everything.
Either way each chat receives exactly one message per module per date.

**Late collection is still delivered.** Because the sweep may legitimately run before the day's
collection exists (owner-scheduled collection after the delivery hour, a slow source, a cron that fired
late), the sweeper resolves the newest *deliverable* day within the same three-day catch-up window
before claiming: today first, then yesterday, then up to two more days back. The `deliveries` claim is
keyed by `(chat, module, run_key, slot)`, so an already-sent day is skipped and a looked-back day is
still sent exactly once. `collectionOrderWarnings` (settings) surfaces the configuration that relies on
this — a collection time at or after the first delivery time.

### 7.2 Schedule (convenience order only)

| Cron expression (UTC) | NPT | Route | Purpose |
|---|---|---|---|
| `15 23 * * *` | 05:00 | `/api/cron/earning` | Earning opportunities |
| `20 23 * * *` | 05:05 | `/api/cron/career` | Career opportunities |
| `30 23 * * *` | 05:15 | `/api/cron/news` | News collect + digest + prune |
| `15 0 * * *` | 06:00 | `/api/cron/deliver` | Sweep: send every ready, unclaimed module message |

The static crons are a first-deployment fallback and a safety net, not the schedule. The saved
`owner_settings` times are synced to Vercel Schedules on every save and reconciled on every deliver
fire: `telebot-*-collection` (queue `telebot-automation`) and `telebot-delivery-slot-1/2` (queue
`telebot-delivery`, whose consumer calls the deliver sweep). A changed time updates the same schedule
name in place, so no duplicate job is created and no old expression stays active; reducing the slots
deletes the extra one, and notifications off deletes all of them.

Both paths call the same idempotent route: a second fire for the same Nepal day returns
`alreadyCompleted` and sends nothing, so a static cron and a dynamic schedule firing on the same day is
a no-op rather than a duplicate. The static expressions define the guarantee — collection at
05:00/05:05/05:15 NPT finishes before the 06:00 delivery — and the dynamic schedules carry the owner's
own times. `owner_settings` column defaults match the static window (05:00 / 05:05 / 05:15), and the
settings schema warns (`collection_not_before_delivery:<module>`) when an owner saves a collection time
at or after their first delivery time instead of silently adjusting it.

Separation rationale: collection is fetch-bound and failure-prone; delivery is message-bound and must
succeed even if one module's collection failed (it sends whatever is stored for today, and says so).
A single combined cron would couple three failure domains.

### 7.3 Readiness, recovery and duplicate prevention

Let `runKey = nepalDate(now)` (`Asia/Kathmandu`), computed once per invocation and passed down. It is
the **only** date used for `runs` and `deliveries` keys, so a 23:40 UTC invocation and a 00:20 UTC
invocation on the same Nepali morning target the same day.

- **Readiness:** `ready(module, runKey) = run.status ∈ {ok, partial}`. `partial` is ready (some sources
  failed, content is still real); the message carries a one-line degradation note. `failed`/absent is
  not ready — the sweeper skips that module rather than sending an empty or yesterday-headed digest.
- **Missed run (no cron fire at all):** at the start of every route, read the module's last successful
  `run_key`. If it is older than today, set `catchup_days = min(today − last, 3)` and collect the whole
  missed window (sources are fetched with `since = last_success_at`). The output is **one** digest for
  today that includes the missed items in their normal sections; no separate "yesterday" message is
  sent. Gaps beyond 3 days are truncated (with a note) to protect the function deadline, and the gap is
  visible in `runs.stats` and `/api/health`.
- **Partial run (function died mid-way):** the `runs` row is `running` before work and updated to its
  final status in a `finally`. A stale `running` row older than the run deadline is treated as `failed`
  on the next invocation, which then re-collects idempotently (upserts by identity key).
- **Duplicate delivery:** the `deliveries` claim insert (unique `(chat_id, module, run_key)`) happens
  **before** the Telegram call. Concurrent or repeated invocations lose the insert and send nothing.
  Telegram's own retry on `429` re-sends the same message id set, and `message_ids` records what went
  out so a later repair can dedupe per item as well as per message.
- **Late items:** items first seen after the daily message was sent are **not** pushed as a second
  digest; they appear in the next day's message (the stored `items` are date-independent). Only a
  manual, owner-triggered `send` can bypass this, and it still cannot reuse an existing claim.

**Auth.** `Authorization: Bearer ${CRON_SECRET}`, timing-safe compare, `401` otherwise, and refuse to
run when the variable is missing (fail closed).

### 7.4 Owner-configured delivery times (Stage 6B)

The cron expression is no longer the schedule: `/api/cron/deliver` asks `core/scheduling/delivery-plan`
what the owner's saved settings mean *now*.

- `planDelivery(now, {notificationsEnabled, deliveriesPerDay, deliveryTimes})` returns one of:
  send (with the due `slot` and how late it is), wait (with the next time), or disabled.
- A slot becomes due at its `Asia/Kathmandu` wall-clock time and stays due for the rest of the Nepali
day, so a scheduler that runs late still delivers — late is better than missing.
- The slot is part of the claim key, so a repeat fire inside a slot sends nothing and the second slot
  of the day is a genuinely separate message.
- Times that are malformed, duplicated or beyond `deliveriesPerDay` are ignored, never trusted.

**Scheduling honesty.** Legacy Vercel Cron on Hobby runs each expression at most once a day (±59 min,
no retry), which cannot express arbitrary times or two deliveries. Vercel Schedules (beta) is used
instead: a saved time becomes a dynamic schedule targeting a queue topic, so a save moves production
delivery without a redeployment. On Hobby its limits are a 15-minute minimum interval, a fixed
15-minute jitter window, 1,000 schedules per team, and 500 creations / 5,000 runs per billing period;
a fire can therefore arrive up to 15 minutes late, which `planDelivery` absorbs because a slot stays
due for the rest of the Nepal day. The static `/api/cron/deliver` entry remains a bootstrap/safety
net: the route re-reads the saved time and answers `before_delivery_time` when a later slot is saved.
An external scheduler calling `/api/cron/deliver` every 10–15 minutes still works unchanged.

---

## 8. Telegram surface

**Inbound.** `POST /api/telegram/webhook` → verify `X-Telegram-Bot-Api-Secret-Token` →
`core/telegram/router` → command handler → respond via `sendMessage`. Must answer within Telegram's
timeout, so collection is never triggered synchronously by a command (commands read stored data; a
`/refresh` command, if added, enqueues nothing and simply reports the last run).

**Outbound.** `core/telegram/client`: single `fetch` wrapper with token from env, `parse_mode: "HTML"`,
4096-char splitting on item boundaries (never mid-tag or mid-link), retry on `429` honouring
`retry_after` (max 3 attempts), backoff on `5xx`, immediate abort on `403` (user blocked the bot → set
`telegram_users.is_active = false`).

**Command router.** Declarative map `command → {handler, modules[], requiresOwnership}`; unknown
commands get a short help reply. All handlers validate input, are rate-limited per chat
(in-memory token bucket per invocation is insufficient across cold starts — use a `last_command_at`
column check for abuse protection), and never echo untrusted HTML unescaped.

**Owner authorisation (correction).** The chat id must equal `TELEGRAM_OWNER_CHAT_ID` for every command
that mutates state or reveals private data: `/settings`, `/pause`, `/resume`, `/progress`, `/refresh`,
any run trigger, any subscription change for another chat, and any debug output. The comparison is
against configuration (string-normalised integer), never against a value supplied in the update body.
Non-owner chats get: `/start` (opt in, default subscriptions), `/help`, `/stop`, and read-only module
commands for **their own** subscriptions. `telegram_users.role` records the resolved role for auditing,
but authorisation is always re-derived from env, so a tampered database row cannot grant ownership.
Owner-only rejections reply with a generic "not available" — no information about other chats, counts
or configuration.

**Rendering.** `render()` returns `RenderBlock[]` (`{kind: "heading"|"item"|"divider"|"footer",
text, url?}`); the Telegram renderer converts blocks to HTML, the web renderer converts to React. One
content model, two presenters — this is why modules do not contain Telegram-specific strings.

**Bilingual rendering.** Exam items always show Nepali and English together; digests show the preferred
language with the source headline verbatim.

---

## 9. Research and fetching layer

`core/research` provides:

- `fetchDocument(url, {signal, maxBytes, timeoutMs, userAgent})` — SSRF guards, redirect cap, content-type
  and size checks, conditional GET (`If-None-Match`/`If-Modified-Since`) using `sources.etag`.
- `parseFeed(xml)` / `parseHtmlList(html, selectorSpec)` / `parseJson(json, pathSpec)` — parsers driven by
  `sources.kind` + `parser_key`, so new sources are rows, not code.
- `withRetry(fn, {attempts: 2, backoffMs: 500, respectRetryAfter: true})` — bounded; never retried inside
  a request that is already near its deadline.
- `canonicalizeUrl(url)` — strip `utm_*`, `fbclid`, fragments, tracking redirects; sort query keys.
- `dedupe(items)` — exact `identity_key`, then `title_norm` similarity (Jaccard ≥ 0.6 within 7 days)
  **within the same module only**. A shared title is not proof of a shared opportunity; cross-module
  membership comes from a shared canonical identity, and every folded identity key stays registered so a
  repeat can never start a second group.
- `robotsAllows(url)` — cached per host per run; obey `Disallow`.
- `extractReadableText(html)` — bounded, dependency-free text extraction (boilerplate stripping).

Rate discipline: sequential or 2-concurrent fetches per source host, ≥ 1 s spacing per host, per-run cap
on sources processed (chunked across the day if a module has more sources than fit the budget).

---

## 10. Security architecture

| Threat | Control |
|---|---|
| Leaked secrets | Env-only, `.env*` ignored, `server-only` imports, no `NEXT_PUBLIC_` secrets, redaction in logs |
| Unauthenticated cron abuse | `CRON_SECRET` bearer + timing-safe compare + fail-closed |
| Forged Telegram updates | Secret token header check; unknown chat requires `/start` opt-in |
| Prompt injection from scraped content | Content delimited as data, system prompt forbids following it, AI output schema-validated, no side effects from AI output |
| HTML/script injection into Telegram | Escape all text; only `http(s)` links; no raw content passthrough |
| SSRF via source URL | Scheme allow-list, private/link-local IP block, per-hop redirect validation, **connection pinned to the validated address** (no second DNS answer can be substituted), size/time caps |
| SQL injection | Parameterised queries only via `@supabase/supabase-js`; no string-built SQL |
| Cross-user data exposure | RLS on; every query scoped by `chat_id`; no client-supplied identity trusted |
| Denial by cost | AI daily cap, per-run budget, fetch caps, function deadline |
| Legal/ToS | robots.txt + terms respected; official RSS preferred; no paywall/login scraping |
| Unauthenticated dashboard | Single-owner password login → signed `HttpOnly` session cookie; fail closed when unconfigured |
| Owner impersonation in Telegram | Owner chat id from env only; state-changing commands require it; role re-derived per request |
| Minor doing ineligible work | Three independent eligibility gates, `unknown` treated as ineligible, no bypass paths |

### 10.1 Dashboard authentication (correction)

- **Login:** `GET /login` renders a password form; `POST /login` compares the submitted value to
  `DASHBOARD_PASSWORD` with `crypto.timingSafeEqual` over SHA-256 digests (constant-time, no plaintext
  compare), then issues a session cookie.
- **Session:** `oc_session = <expiry>.<hmacSHA256(expiry, DASHBOARD_SESSION_SECRET)>`, `HttpOnly`,
  `Secure` in production, `SameSite=Lax`, `Path=/`, 7-day expiry. No server-side session table and no
  JWT library — `node:crypto` only. Verification is signature-first, then expiry.
- **Enforcement (Stage 6B correction):** there is no `src/middleware.ts`. The HMAC is verified with
  `node:crypto`, and edge middleware cannot import it, so `core/dashboard.guardDashboardToken` is called
  by the server component that renders `/dashboard` and by every `/api/dashboard/*` route. The page
  redirects to `/login`; the JSON API returns `401`. Cron and Telegram routes never accept the cookie.
- **Fail closed:** if `DASHBOARD_PASSWORD` or `DASHBOARD_SESSION_SECRET` is unset, the dashboard
  returns `503 dashboard_not_configured` rather than becoming public. `/api/health` reports
  `capabilities.dashboard: false`.
- **Abuse control:** fixed-window attempt counter keyed by a salted SHA-256 of the client address in
  `dashboard_login_attempts` (5 attempts / 15 min, then `429`), and a constant response delay on
  failure. No password, hash or secret is ever logged or returned.
- **Writes (Stage 6B):** the settings page is the one owner-facing write surface in the app —
  `PATCH /api/dashboard/settings` upserts `owner_settings` and the owner's `subscriptions` rows. Every
  value is validated server-side with Zod; the form is never the validator. The digest pages planned
  for Stage 8 stay read-only.

### 10.2 Telegram owner authorisation (correction)

See §8 "Owner authorisation". Summary: `TELEGRAM_OWNER_CHAT_ID` is the only source of ownership;
`role` in the DB is derived, not authoritative; owner-only commands are rejected for every other chat;
the webhook secret header is mandatory and checked before parsing; unknown chats must `/start` before
receiving anything.

---

## 11. Configuration (names only — values never committed)

| Variable | Required | Purpose |
|---|---|---|
| `NEXT_PUBLIC_APP_URL` | yes (deploy) | Canonical origin for links in messages |
| `SUPABASE_URL` | yes | Project URL (server-side) |
| `SUPABASE_SERVICE_ROLE_KEY` | yes (server only) | DB access; never exposed |
| `CRON_SECRET` | yes | Bearer for `/api/cron/*` |
| `TELEGRAM_BOT_TOKEN` | yes (for bot) | Bot API auth |
| `TELEGRAM_WEBHOOK_SECRET` | yes (for bot) | Webhook secret token verification |
| `TELEGRAM_OWNER_CHAT_ID` | yes | Owner's chat; the only source of owner authorisation |
| `DASHBOARD_PASSWORD` | yes (for dashboard) | Single-owner login password; absent ⇒ dashboard disabled |
| `DASHBOARD_SESSION_SECRET` | yes (for dashboard) | HMAC key for the session cookie |
| `OWNER_AGE` | no (default `17`) | **First-run fallback only** for the age gate; a saved `owner_settings` row wins |
| `OWNER_COUNTRY` | no (default `NP`) | **First-run fallback only** for the country gate |
| `AI_ENABLED` | no (default `false`) | Master switch |
| `AI_PROVIDER` | no | `openai-compatible` \| `anthropic` \| `none` |
| `AI_BASE_URL` | no | Provider base URL |
| `AI_API_KEY` | no | Provider key (server only) |
| `AI_MODEL` | no | Model id |
| `AI_TIMEOUT_MS` | no (default 20000) | Per-call timeout |
| `AI_MAX_CALLS_PER_DAY` | no (default 50) | Hard budget |
| `CRON_MAX_DURATION_MS` | no (default 55000) | Run deadline per route |
| `LOG_LEVEL` | no | `debug`\|`info`\|`warn`\|`error` |

`core/config` validates all of the above with Zod at first access, and exposes
`config.isAiConfigured`, `config.isTelegramConfigured`, `config.isDbConfigured`. `/api/health` reports
capability booleans only — never values.

---

## 12. Observability

- `runs` table is the primary record; `/api/health` returns the last run per module (status, counts, age)
  and capability flags.
- Structured single-line JSON logs, with `runKey` and `moduleId` on every line so one invocation can be
  traced in Vercel logs.
- Failure surfaces: `/api/health` non-200 when the last successful run for any enabled module is older
  than 36 h; the daily delivery message includes a one-line warning when a module's collection failed.

---

## 13. Known architectural risks

| Risk | Impact | Mitigation |
|---|---|---|
| Hobby cron: once/day, ±59 min, no retry | Late or missed daily digest | Buffer schedule, idempotent runs, "latest available" digests, health surface |
| Nepali source instability (layout changes, no RSS) | Collector breaks silently | Parser keys per source, failure counters, `partial` run status, source-level disable |
| Free-tier DB growth from `raw` payloads | Quota exhaustion | Bounded `body_excerpt`, size-capped `raw`, 90-day log pruning |
| LLM output quality/hallucination on exam content | Wrong study material | Generated questions labelled, schema-validated, cite topic + source, curated bank first |
| Devanagari encoding issues | Garbled Nepali | UTF-8 everywhere, `language` column, fixtures with Devanagari in tests |
| Single-point Telegram dependency | No delivery | Web view + JSON API as fallback surface |
| Scraping legality | Source blocks/legal risk | RSS/official APIs first, robots respected, manual-review option per source |
| Cron jobs run out of order / one is skipped | Digest missing a module or duplicated | State-based readiness + `deliveries` claim + self-delivering module routes (§7) |
| Owner is a minor | Ineligible work recommended, or a platform restriction bypassed | Three hard gates, `unknown` = ineligible, no bypass paths, guardian only where ToS permits (§4.3) |
| Global URL uniqueness hiding an item from a second module | Missed career/earning overlap | `items` identity + `item_modules` membership (many-to-many) (§6.1) |
| AI spend from failed/retried calls | Budget overrun | Attempt-counted budget over the Nepal-time day window (§5.3) |
