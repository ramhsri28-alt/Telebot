# Operational status, eligibility and the dashboard

This document describes what the dashboard and `/api/health` actually report, how
those states are computed, how to configure the owner profile, which sources are
currently unreliable, and what still needs production verification.

It replaces the earlier behaviour where the homepage and `/api/health` printed a
literal `implemented` for all three modules.

## What is implemented vs. verified

| Surface | State |
|---|---|
| Status reader (`src/core/operations`) | Implemented, unit-tested against the database port double |
| Homepage badges, `/api/health` | Implemented, read `runs` / `deliveries` on each request |
| `/dashboard`, `/dashboard/sources`, `/dashboard/feedback` | Implemented, behind the existing session guard |
| Career + earning eligibility recomputation on save | Implemented, unit-tested |
| Source repairs (disabled feeds, one replacement) | Implemented; blocked sources disabled again in hosted data on 2026-12-17 |
| Source management and feedback migrations | Applied to the hosted project on 2026-12-17 |
| Live collection / delivery | Hosted rows exist and scheduled runs delivered; post-upgrade collection, second-slot and feedback-button checks remain to be verified from production with runtime secrets |

The dashboard is deliberately allowed to look empty. An empty table is reported as
"never run" / "never delivered" / "not checked yet"; it is never rendered as success.

## Collection status

Source of truth: the newest `runs` row per module (`module`, `run_key`, `status`,
`started_at`, `heartbeat_at`, `finished_at`, `sources_ok`, `sources_failed`,
`items_new`, `degradation_notice`, `error`).

| State | Meaning |
|---|---|
| `never run` | No `runs` row exists for that module. |
| `running` | The newest row is `running` **and** its `heartbeat_at` is inside the stale window (10 minutes). |
| `successful` | The newest row is `ok`. The panel shows new items and how many sources succeeded. |
| `partially successful` | The newest row is `partial`; the degradation notice stored with the run is shown. |
| `failed` | The newest row is `failed`; its stored `error` is shown. |
| `unknown` | The run history could not be read, or a `running` row stopped heart-beating before it was marked failed. |

"Last successful collection" is the most recent `ok` or `partial` run, so a failed
day does not erase the last real success.

## Delivery status

Source of truth: the newest `deliveries` row per module, plus the most recent
`sent` and `failed` rows.

| State | Meaning |
|---|---|
| `never delivered` | No `deliveries` row exists. |
| `pending` | A row exists but no attempt has been made. |
| `sending` | A lease is held by an in-flight attempt. |
| `delivered` | The newest row is `sent`, which the schema only permits with confirmed Telegram message ids. |
| `failed` | The newest row is `failed`; its error is shown. |
| `unknown` | The outcome was ambiguous (crash or timeout mid-send). Not retried automatically. |

The panel also states whether a Telegram bot token exists. A token is a
capability, not evidence: only a `sent` row counts as a delivered message.

## Source health

Source of truth: the `sources` table. Sources are seeded by the first collection
run of each module, so before that every declared source shows `not checked yet`.

| State | Rule |
|---|---|
| `working` | Fetched, no `last_error`, `last_status` below 400. |
| `failing` | Fetched and recorded a `last_error`, or a 4xx/5xx `last_status`. |
| `unusable` | Disabled in code (`isEnabled: false`) or in the `sources` table. |
| `not checked yet` | Declared but never fetched. Never assumed healthy. |
| `unknown` | The `sources` table could not be read, or a fetch recorded no status. |

`failure_count` exists in the schema but nothing increments it yet, so the reader
does not use it to classify a source.

## Configuring age, country and payout methods

One `owner_settings` row (`id = 'owner'`) holds the profile. Edit it at
`/dashboard` → **Personal information**; the browser sends `PATCH
/api/dashboard/settings`, which validates server-side with Zod and upserts the row.

- **Age** (13–120, whole number) — the age gate. A posting stating 18+ is
  ineligible below 18; guardian consent never substitutes for it.
- **Country** (two-letter ISO code, uppercase) — the country gate. "Nepal",
  "Worldwide" pass, an exclusion such as "US only" fails, an unstated scope stays
  unknown.
- **Payout methods** — the payment gate. Unticked means every Nepal-usable route is
  accepted; ticking narrows the gate and never widens it.

Saving re-checks stored memberships for **both** Earnings and Career, using each
module's own stored facts (`earning_opportunities` and `career_opportunities`). A
free scholarship or volunteer role passes the payment gate because career stores
`cost_type = 'free'` (no payout exists), not because earning rules were copied.
Memberships a human already approved or rejected (`manual_review_status != 'none'`)
are skipped. Rejected and expired memberships are never resurrected: only the
eligibility columns change.

## Which sources are unreliable (checked 2026-12-08)

One request per URL from the development VM, with the application's own
User-Agent. Failures are recorded per source by the next run; nothing is bypassed.

**Disabled** (cannot be read, so they are not run at all):

| Module | Source | Observed | Action |
|---|---|---|---|
| Career | `ngojobsnepal` | DNS: host does not resolve | Disabled; no replacement identified |
| Career | `psc-vacancies` | HTTP 200 but a JavaScript shell with no anchors | Disabled until a server-rendered listing or feed exists |
| News | `kantipur` | HTTP 403 to every request | Disabled; Setopati added instead |
| News | `himalayan-times` | HTTP 404, feed retired | Disabled |

**Enabled but unreliable** (may work from the deployment network; the run records
the real outcome and the dashboard shows `failing`):

| Module | Source | Observed |
|---|---|---|
| Career | `scholarshippositions` | Connection timeout (20 s) |
| Career | `reliefweb-jobs` | HTTP 444 on the RSS URL; the v2 API requires a pre-approved appname |
| Earnings | `devpost-hackathons` | HTTP 403 (bot protection); no feed alternative |
| News | `venturebeat-ai` | HTTP 429 (rate limit) |

**Verified working with the application User-Agent** on the same date:
`opportunitiesforyouth`, `opportunitiescorners`, `remotive-internships`,
`remoteok-internships`, The Guardian world (45 items) and business (39 items),
plus the news feeds that already passed. The earlier Guardian 403 was an artifact
of a default `curl` User-Agent, not a Guardian block.

## Public vs. private

- `/` and `/api/health` expose module state names, last-collection timestamps and
  booleans derived from configuration. No error text, source list, chat id or
  configuration value.
- `/dashboard` and `/api/dashboard/status` expose the raw detail (stored errors,
  per-source status, delivery timestamps) and require the dashboard session
  (`oc_session`); both are `no-store`. Without `DASHBOARD_PASSWORD` and
  `DASHBOARD_SESSION_SECRET` they refuse to render rather than open up.

## Observed hosted state (2026-12-17)

- Migration history has 24 rows; the source-management, item-feedback and
  Remotive-career migrations are recorded.
- `sources`: 44 rows total, 37 enabled, 7 disabled. The rows disabled by migration
  are Remotive earning, Arbeitnow, Kantipur, The Himalayan Times, NGO Jobs Nepal,
  PSC Vacancies and Remotive career (disabled by `20261218094000`).
- Latest scheduled runs before the upgrade were all `partial`: earning 12 of 13
  sources ok (1 failed), news 18 of 21 ok (3 failed), career 4 of 5 ok (1 failed).
  The news digest sent 455 items in 56 messages, showing the old uncapped layout.
- Enabled sources observed failing: ReliefWeb (`feed_not_recognised`), Scholarship
  Positions (`robots_unavailable`), Nikkei Asia (`robots_unavailable`) and
  VentureBeat (HTTP 429). Failures are recorded and do not fail the whole run.
- Deliveries for 2026-12-17 recorded `sent` rows with confirmed message ids for
  earning, career and news; one older earning delivery is `failed`.
- No Supabase, Telegram or cron secrets are available in the development terminal,
  so the remaining checks below were not run from here.

## Still requires production verification

1. Trigger each cron route once (with `CRON_SECRET`) against the new deployment and
   watch the dashboard move from the previous run state to the new source set.
2. Confirm a post-upgrade Telegram delivery produces a `sent` row with message ids,
   includes feedback buttons, and that the second daily slot sends no repeated items.
3. Confirm dashboard source controls and feedback work after login, including a
   source test and repeated feedback presses.
4. Register the Telegram webhook (`TELEGRAM_WEBHOOK_SECRET`), which has never been
   done, before treating bot commands and feedback buttons as working in Telegram.
