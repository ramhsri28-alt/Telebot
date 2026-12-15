# Module — Earning opportunities (`earning`)

**Question it answers:** *What can I earn from today?*

Status: **implemented and unit-tested (Stage 6A).** Not live-verified: no source has been fetched from
this workspace (no deployment, no hosted database), so the first real run is still an owner action.

## Files

| File | Role |
|---|---|
| `contract.ts` | Types and the Zod schema for a detail row. Nothing here does I/O. |
| `sources.ts` | The declarative source list, the DB merge, and the seeds for `sources` health rows. |
| `collect.ts` | Fetch + parse each source into `RawEarningItem[]`; robots, budget, per-source isolation. |
| `enrich.ts` | Pure extraction, classification, eligibility gates, rejection rules, scoring and ranking. |
| `persist.ts` | Natural-key upserts of `items`, `earning_opportunities` and `item_modules`. |
| `deliver.ts` | Thin adapter to `core/telegram`'s claim → send → confirm state machine. |
| `index.ts` | `runEarningModule`: run bookkeeping, catch-up, crash recovery, delivery. |
| `*.test.ts` | 52 tests across collect, enrich, persist and pipeline. |

## Sources (all documented feeds/APIs)

| Source | Kind | Why it is legitimate |
|---|---|---|
| We Work Remotely — All jobs | RSS | Official feed for every remote category; employer-submitted roles. |
| Freelancer — Fixed-price projects | JSON | Public API for active fixed-price projects; links resolve to the site's /projects/ pages. |
| Himalayas — Remote jobs | JSON | Public API; its locationRestrictions field is read as an eligibility restriction. |
| Devfolio — Hackathons | JSON | Public API; the event link is built from Devfolio's own `{slug}.devfolio.co` pattern. |
| We Work Remotely — Programming | RSS | Feed published for readers; employer-submitted remote roles. |
| Remote OK | JSON | Public API documented for developers (attribution + link back). |
| Remotive — Software Development | JSON | Documented public API for the software-dev category. |
| Jobicy | JSON | Published v2 API used by the site's own board. |
| Arbeitnow | JSON | Public job-board API. |
| Devpost — Hackathons | HTML list | No feed exists; anchors are extracted only, never guessed fields. |

Rules that apply to every source: `robots.txt` is fetched per origin and honoured (an unreadable
`robots.txt` fails closed); one request per source per day; conditional GET when an `etag` is stored;
a failing source is recorded (`sources.last_status`, `last_error`) and skipped, which makes the run
`partial` rather than failing it.

## What is rejected

`prohibited_scheme` (MLM, pyramid, guaranteed-yield/crypto-yield, investment plans) ·
`application_fee_required` (registration, training, deposit, "fee to apply") ·
`uncompensated` (unpaid, equity-only, revenue-share-only, commission-only with no stated pay) ·
`expired_deadline` (kept as `status: expired`, never deleted and never delivered) ·
listings without a usable public `http(s)` URL or a real title (dropped at collection).

A missing deadline is **not** a rejection: many legitimate postings state none, and the ranker simply
scores the deadline component neutrally. Only an *expired* deadline excludes an item.

## Eligibility

The three gates from `core/eligibility` are evaluated per item, before scoring, from evidence read out
of the posting:

| Gate | Evidence used |
|---|---|
| `age` | Stated minimum age ("must be 18", "16+"), or the platform's own minimum declared in `sources.ts`. Silence → `unknown`. |
| `country` | Stated scope: worldwide / anywhere / Nepal → pass; "United States only", "EU only", "India only", … → fail; "remote" alone or nothing → `unknown`. |
| `payment` | Named payout routes: eSewa, Khalti, IME Pay, ConnectIPS, Nepali bank transfer, Payoneer, Wise, gift card → pass; PayPal-only or crypto-only → fail; nothing stated → `unknown`. |

`unknown` is never a pass. `directly_eligible` and `guardian_permitted` items are shown as confirmed.
An item with an `unknown` gate is also listed, but only with the visible `Needs confirmation` label and
the reason. A `fail` is always excluded. `guardian_permitted` requires the posting to state that a minor
may apply with parental consent — it is never inferred, and it never substitutes for an 18+ requirement.

## Ranking

`core/selection` + `shared/utils/scoring`, deterministic and AI-free:

```
priority class (coding_micro → website_build → ai_automation → scraping →
                testing_qa → competition → other_paid)
recency · deadline proximity · stated pay · source trust · keyword matches · remote
```

The daily limit is 12 and the target is 5–6 **when that many qualify**. The ranker never pads: it returns
what passes the gates and the quality bar, and the briefing states the shortfall and why.

## Persistence

| Table | Natural key | Written |
|---|---|---|
| `items` | `url_hash` (global identity) | title, summary, tags, deadline, source, category |
| `earning_opportunities` | `item_id` | pay min/max + currency + period (as stated), remote, location, min age, country scope, payout methods, priority class, verdicts |
| `item_modules` | `(item_id, 'earning')` | score + breakdown, priority class, eligibility status + verdicts, `active` / `expired` / `rejected`, `first_seen_run` |

Re-running a day updates those rows instead of duplicating them. Compensation is stored exactly as
stated: `null` when the source did not state it, never `0`, and never converted between currencies.

## Running it

```
GET /api/cron/earning          Authorization: Bearer $CRON_SECRET
```

`200` — the day's run finished `ok`/`partial` (body carries per-source results, counts and the delivery
outcome; a day that already finished reports `alreadyCompleted: true` and only retries delivery).
`500` — the run failed (no source completed, or persistence failed); the `runs` row says why, the
briefing is held, and the next fire retries. `401`/`503` — auth/configuration.

## Known limits (honest)

- An unstated payout or country scope means most real postings land in `needs_confirmation`. They are
  now listed with that label, so the daily list is no longer empty just because a feed omits details.
  A posting that clearly fails a gate is still excluded.
- Compensation parsing is conservative: no currency marker → no amount. Mixed formats ("Rs 40k–50k a
  month + equity") record the numeric range only.
- Devpost is the only HTML source; if its markup changes the source fails visibly and the run reports
  `partial`.
- No source has been fetched live from this workspace, and nothing is deployed.
