# Personal Opportunity Finder

A personal, Telegram-first agent that surfaces **earning opportunities**, **career-building
opportunities** and **daily news** on a daily schedule, with zero manual searching.

| | |
|---|---|
| **Status** | 🟡 All three modules (earning, career, daily news), the multi-module delivery sweeper, the Telegram surface and the private settings dashboard are implemented and unit-tested. Not live-verified and not deployed: no source has been fetched against the hosted database, no bot is registered, and the new migration has not been applied to the shared Supabase project. |
| **Stack** | Next.js (App Router) + TypeScript · Vercel Cron · Supabase PostgreSQL · Telegram Bot API |
| **AI** | Provider-independent gateway; optional LLM, **functional non-AI fallback required** |
| **Deployment** | Not deployed. Nothing is published. |

## What exists in this repository right now

```
AGENTS.md                       Agent + contributor rules: architecture, standards, security
docs/                           Requirements, architecture, staged plan
.agents/skills/                 Four project skills (SKILL.md each)
src/app/                        Next.js App Router: status page, /api/health, cron, Telegram webhook
src/core/config/                Zod-validated environment, capability flags
src/core/db/                    Supabase port, typed repositories, delivery state machine
src/core/research/              Fetch guard, parsers, de-duplication, robots
src/core/eligibility/           The three hard gates (age, country, payment)
src/core/selection/             Eligibility-aware briefing selection
src/core/scheduling/            Cron auth, run context, Nepal-time run bookkeeping, delivery slots
src/core/settings/              Owner settings: profile, delivery schedule, eligibility re-check
src/core/dashboard/             Owner-only login, signed session cookie, request guard
src/core/telegram/              Bot client, rendering, commands, idempotent delivery
src/app/dashboard/              Private settings page (server-rendered + one small form)
src/app/login/                  Password form for the single owner
src/modules/earning-opportunities/  Earning sources, collect → enrich → persist → deliver
src/modules/career-opportunities/   Internships, scholarships, fellowships, conferences, volunteering, vacancies
src/modules/daily-news/             Bilingual source-preserving news digest
src/shared/                     Cross-module types and pure utilities
supabase/migrations/            SQL migrations (written and tested locally; never applied to a hosted DB)
```

The dashboard is the private **settings** page (`/dashboard`) plus the read-only news view
(`/dashboard/news`). There is no admin panel and no fabricated activity feed.

All three modules are complete end-to-end in code and each has its own cron route:

- `/api/cron/earning` — six documented earning sources, age/country/payment gates.
- `/api/cron/career` — internships, scholarships, fellowships, conferences, workshops, volunteering and
  public-service vacancies; uncertain eligibility is stored and labelled, never presented as confirmed.
- `/api/cron/news` — bilingual, source-preserving digest.

`/api/cron/deliver` sweeps every enabled module independently, so a late news digest is still delivered
after its collection finished, and one module's failure never suppresses another's message. None of the
modules has been run against a live source from this workspace — that needs a deployed URL and a hosted
database — so treat the first real run as unverified.

Every directory carries a `README.md` stating its single responsibility and what it must **not** do.
Read `AGENTS.md` before writing any code.

## Owner settings and the delivery schedule

`/dashboard` (behind `/login`) is the single place the owner changes:

| Setting | Effect |
|---|---|
| Age | The eligibility **age gate**, now and for every future collection. Saving also re-checks stored earning memberships. |
| Country (ISO alpha-2) | The **country gate**. |
| Payout routes | Narrows the **payment gate**. Empty = every Nepal-usable route. |
| Notifications on/off | The delivery route sends nothing while off. |
| 1 or 2 deliveries a day, custom times | The Nepal-time schedule the delivery route obeys, registered with Vercel Schedules when you save. |
| Module preferences | Stored in `subscriptions` for the owner chat (earning, career, news). |

These are stored in the single-row `owner_settings` table. `OWNER_AGE` and `OWNER_COUNTRY` are only
the fallback used before the first save — no age or delivery hour is compiled into the code.

**Authentication.** One password (`DASHBOARD_PASSWORD`) compared in constant time, then a signed
`HttpOnly` cookie (`oc_session`, 7 days, HMAC with `DASHBOARD_SESSION_SECRET`). Five failed attempts
per address per 15 minutes are throttled through `dashboard_login_attempts`. If either variable is
missing the dashboard answers `503` rather than becoming public; every page and API route re-checks
the cookie server-side (there is deliberately no edge middleware, so the HMAC lives in one runtime).

**Times are Asia/Kathmandu.** Nepal is UTC+05:45 with no daylight saving, so the offset is exact. A
slot becomes due at its configured time and stays due for the rest of the Nepali day — a late
scheduler still delivers. Each delivery is claimed per `(chat, module, Nepal day, slot)`, so a second
delivery the same day is a separate message and a repeat fire in the same slot sends nothing.

### Production scheduling (Vercel Schedules)

The delivery and collection times are **not** cron expressions in `vercel.json`. `/dashboard` saves them
to `owner_settings`, and `saveOwnerSettings()` registers them with **Vercel Schedules** at save time:

| Saved setting | Schedule name | Target |
|---|---|---|
| delivery times | `telebot-delivery-slot-1`, `telebot-delivery-slot-2` | queue `telebot-delivery` → `GET /api/cron/deliver` |
| earning / career / news collection times | `telebot-*-collection` | queue `telebot-automation` → the module route |

Saving 06:00 → 08:00 **updates the existing schedule in place** (no duplicate job), reducing two
deliveries to one deletes the second slot, and turning notifications off deletes both. A save made while
the Schedules API is unreachable keeps the settings authoritative and returns a
`delivery_schedule_sync_failed` / `automation_schedule_sync_failed` warning instead of pretending the
scheduler moved.

**Hobby limits that shaped this.** Legacy Vercel Cron on Hobby runs each expression **at most once a
day**, anywhere inside the scheduled hour (±59 min), UTC only, with no retries — it cannot express an
arbitrary time or two deliveries a day. [Vercel Schedules](https://vercel.com/docs/schedules/limits)
(beta, available on Hobby) allows cron expressions down to every 15 minutes inside a fixed 15-minute
jitter window, up to 1,000 schedules per team, 500 dynamic schedule creations and 5,000 runs per
billing period. Two delivery runs a day fits comfortably; a schedule may fire up to 15 minutes after
the saved minute, and `planDelivery` treats a slot as due for the rest of the Nepal day, so a late fire
still delivers.

**The static crons remain a trigger, not the schedule.** `vercel.json` still declares
`/api/cron/deliver` at `15 0 * * *` (06:00 NPT) and the three collection times. The route re-reads the
saved time, so the 06:00 fire answers `before_delivery_time` when a later slot was saved and can never
send early. They exist to boot the first deployment (before the first save syncs anything) and to
deliver a due slot if a dynamic schedule could not be created.

An external scheduler still works unchanged: the route is cheap and idempotent outside a due slot.

```bash
curl -sS -H "Authorization: Bearer $CRON_SECRET" \
  "https://<your-app>/api/cron/deliver"
```

## Documents

1. [`docs/REQUIREMENTS.md`](docs/REQUIREMENTS.md) — what the product must do, and explicitly what it must not.
2. [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — how the four modules, the AI gateway, the scheduler,
   the database and the Telegram surface fit together.
3. [`docs/IMPLEMENTATION_PLAN.md`](docs/IMPLEMENTATION_PLAN.md) — stages 0–8, each with deliverables,
   acceptance criteria and its dependencies.

## Supabase setup (first time, beginner)

This repository uses **one shared Supabase project** for `main` and every feature branch. Do not
create another project for testing or for a branch; obtain the existing project's URL and
service-role key from the project owner instead.

Nothing here has been applied to that project yet. Follow these steps, in order, to wire the
existing project up locally. None of them deploys anything or touches production data beyond
creating the schema in the shared project.

1. **Use the existing shared project.** Do not create a new Supabase project. Get the project ref,
   URL and service-role key from the project owner.
2. **Find the project URL and service-role key.** In the project dashboard:
   **Project Settings → API**. Copy the **Project URL** and the **`service_role`
   secret key** (not the `anon` key). Never share the service-role key or commit
   it.
3. **Configure local environment variables.** Copy `.env.example` to
   `.env.local` and fill in:

   ```bash
   SUPABASE_URL=https://<your-project-ref>.supabase.co
   SUPABASE_SERVICE_ROLE_KEY=<your-service-role-key>
   ```

   Also set `CRON_SECRET`, `TELEGRAM_*`, `DASHBOARD_PASSWORD` and
   `DASHBOARD_SESSION_SECRET` if you want those capabilities. Leave `AI_*` as-is
   unless you have a provider.
4. **Reconcile the hosted migration history, then apply the pending migrations.**
   Sixteen migrations are already present in the shared project, but they were
   applied through the SQL Editor, so `supabase_migrations.schema_migrations`
   records apply timestamps instead of the local filename timestamps and
   `supabase db push` sees every file as unapplied. Never re-run those files:

   ```bash
   # 0. Evidence check, offline (no database access):
   node scripts/check-migration-history.mjs --commands

   # 1. Run supabase/history-reconciliation.sql in the SQL Editor (read-only).
   #    Each of the sixteen rows must report MISSING + a repair command.

   # 2. Confirm the schema is already there (read-only): supabase/verify.sql

   # 3. Record the local timestamps. History rows only; no migration SQL runs.
   supabase link --project-ref <your-project-ref>
   supabase migration repair --status applied 20261204090000 --remote
   #    … one command per local version, printed by the script above

   # 4. Delete the legacy apply-timestamp rows. History rows only; no SQL runs.
   #    Do this AFTER step 3: reverting first would briefly leave a migration
   #    with no history row, and an interrupted run plus a push could re-run it.
   supabase migration repair --status reverted 20261205110146 --remote
   #    … one command per legacy version, printed by the script above

   # 5. Confirm sixteen matched pairs, three pending, no remote-only rows.
   supabase migration list --remote

   # 6. Apply only the pending migrations.
   supabase db push --dry-run
   supabase db push
   ```

   Do not paste the pending files into the SQL Editor instead: that applies the
   SQL but leaves the history unmatchable again. `supabase/README.md` documents
   the full procedure and the expected output.
5. **Verify the required objects exist.** Run the read-only SQL in
   `supabase/verify.sql` in the SQL Editor, and/or the Node check:

   ```bash
   node --env-file=.env.local scripts/verify-supabase.mjs
   ```

   Both only read; neither modifies or deletes data. The script never prints
   secret values.
6. **Configure the same variables in Vercel later** (when you deploy): add
   `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `CRON_SECRET`, `TELEGRAM_*`,
   `DASHBOARD_PASSWORD`, `DASHBOARD_SESSION_SECRET` (and optionally `AI_*`) under
   Project Settings → Environment Variables. No value may be prefixed
   `NEXT_PUBLIC_`.

Required tables (16): `sources`, `items`, `item_modules`, `earning_opportunities`,
`career_opportunities`, `news_details`, `news_clusters`, `news_briefs`, `telegram_users`,
`subscriptions`, `runs`, `deliveries`, `ai_usage`, `ai_budget`, `dashboard_login_attempts`,
`owner_settings`.

Required RPCs: `claim_delivery`, `expire_stale_delivery_leases`, `prune_operations`,
`reserve_ai_attempt` (plus the `set_updated_at` trigger function).

Three migrations have **not** been applied: `20261207100000_remove_loksewa_add_career.sql`
(career columns, Loksewa rows/tables/columns and every module allow-list), `20261207110000_schedule_consistency.sql`
(collection defaults 05:00/05:15 and a guarded singleton reconciliation) and
`20261207120000_harden_rls_auto_enable.sql` (revoke `EXECUTE` from `PUBLIC`/`anon`/`authenticated`).
Apply them only after the history reconciliation above and a review of the schedule decision in
`supabase/README.md`.

See `supabase/README.md` for the hosted-Postgres verification items that only a
real project can confirm (service-role BYPASSRLS, default privileges, PostgREST
bigint handling, statement timeouts).

## Non-negotiable product rules

- **Three independent modules.** A failure or disable of one module must never stop the other two.
- **No AI dependency for core function.** With `AI_ENABLED=false` the product still produces ranked
  earning and career opportunities and a news digest from deterministic rules.
- **No fabricated data.** Every stored item links to a real source URL. No invented jobs, no invented
  questions, no invented statistics, no invented credentials, no invented test results.
- **Daily cadence, not real time.** Vercel Cron on the Hobby plan runs each job once per day.

## Next step

The implementation is complete in code. What remains needs approval and real services:

1. Reconcile the hosted migration history, apply the three pending migrations to the shared Supabase
   project, then deploy (see step 4 above and `supabase/README.md`).
2. Save the settings page once and call `/api/cron/earning`, `/api/cron/career` and `/api/cron/news`
   with the cron secret — those are the first live collections.
3. Create the Telegram bot and register the webhook — that is the first real delivery.

Until then, the dashboard, scheduler and modules are **tested, not live-verified**: they are exercised
against the repository's database port double and a fake clock, never against Supabase or Telegram.
