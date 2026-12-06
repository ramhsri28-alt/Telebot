# Daily News Module — Implementation Plan (Stage 8 preparation)

Repository: `ramhsri28-alt/Telebot` · Branch: `feat/daily-news` (created from `feat/telegram-earning-bot` @ `e48a8d6`)
Status: **Plan only. Nothing implemented. No schema changed. No deploy.**

---

## 1. Baseline and integration strategy

The existing kernel already provides the full pipeline contract (`collect → enrich → persist → deliver`), the
research layer (RSS/JSON/HTML parsers, robots, SSRF guards, canonicalisation, dedupe), the scheduling layer
(run keys, stale-run recovery, catch-up), Supabase repositories, Telegram delivery and the cron auth guard.

The news module will be a **new sibling directory** `src/modules/daily-news/` that imports only `core/*` and
`shared/*` — never `modules/earning-opportunities`. The earning module is not touched.

**Database rule:** no existing table is altered. The only schema addition is one new 1:1 detail table,
`news_details`, created by a new forward-only migration. `items`, `item_modules`, `sources`,
`news_clusters` and `news_briefs` are reused as-is.

---

## 2. What already exists and can be reused

| Capability | Existing asset | Reuse |
|---|---|---|
| Fetch with SSRF guards, size/time caps, conditional GET | `src/core/research/http/{client,guard}.ts` | Yes, unchanged |
| robots.txt honouring | `src/core/research/robots.ts` | Yes, unchanged |
| RSS / Atom / JSON / HTML-list parsing | `src/core/research/parsers/*` | Yes, unchanged |
| URL canonicalisation + hashing | `src/core/research/url.ts`, `shared/utils/hash.ts` | Yes, unchanged |
| Title-similarity dedupe (Jaccard ≥ 0.6, 7-day window) | `src/core/research/dedupe.ts` | Yes — same `dedupeCandidates`, module `"news"` |
| Run bookkeeping, stale recovery, catch-up, Nepal run key | `src/core/scheduling/*` | Yes, unchanged |
| Cron bearer auth | `src/core/scheduling/cron-auth.ts` | Yes, unchanged |
| Supabase query client + repositories | `src/core/db/*` | Yes; add `news` repository |
| Idempotent delivery claim + lease | `src/core/db/repositories/deliveries.ts`, `delivery-state.ts` | Yes, module `"news"`, own `slot` |
| Telegram client, HTML rendering, 4096-char splitting | `src/core/telegram/{client,render,split}.ts` | Yes; add a news renderer |
| Source health table | `sources` (`module = 'news'`) | Yes |
| Story cluster + digest tables | `news_clusters`, `news_briefs` | Yes |
| Category / language / published date columns | `items.category`, `items.language`, `items.published_at` | Yes |
| Owner settings + delivery schedule | `core/settings`, `core/scheduling/delivery-plan` | Yes, unchanged |

**Not reusable as-is (must be new):**
- `core/telegram/queries.ts` filters on `eligibility_status` (earning-only); news needs its own query.
- `core/telegram/briefing.ts` is earning-shaped (pay/age/country/payout lines); news needs a news renderer.
- `/api/cron/deliver` hardcodes `module: "earning"`; news will **self-deliver** from `/api/cron/news`, so the
  sweeper is left untouched.
- No news repository, no news detail table, no `/api/news`, no dashboard news view.

---

## 3. New files

```
src/modules/daily-news/
  contract.ts        Module id "news", zod schemas, RawNewsItem, EnrichedNews, NewsCluster, NewsBrief
  sources.ts         declarative RSS-first source list (Nepal, world, tech, AI, science, business)
  collect.ts         fetch + parse + normalise → RawNewsItem[]
  enrich.ts          canonicalise, dedupe, cluster, classify, summarise, loksewa relevance, score
  persist.ts         upsert items / item_modules / news_details / news_clusters / news_briefs
  deliver.ts         render + send via core/telegram (own query, own renderer)
  render.ts          pure: clusters → RenderBlock[] (bilingual headline + summary + source + date)
  index.ts           public surface: runNewsModule(), types, exports
  contract.test.ts   schema + category + language validation
  enrich.test.ts     dedupe, clustering, classification, summary trimming, loksewa relevance rules
  persist.test.ts    idempotent upserts against the DB port double
  pipeline.test.ts   collect→enrich→persist→deliver with fixtures

src/app/api/cron/news/route.ts            authenticated daily run (auth → run key → catch-up → pipeline → self-deliver)
src/app/api/news/route.ts                 read-only today's digest (session-guarded, no-store)
src/app/dashboard/news/page.tsx           read-only digest view behind the existing login
src/core/db/repositories/news.ts          news_details, news_clusters, news_briefs repositories
src/core/db/repositories/news.test.ts     repository tests against the fake client

supabase/migrations/2026..._news_details.sql   additive detail table only
```

---

## 4. Database changes (additive only)

**New table `news_details`** (1:1 with `items`, mirrors the existing detail-table pattern):

```
item_id        uuid primary key references items(id) on delete cascade
category       text not null check (category in ('nepal','world','technology','ai','science','business'))
headline_en    text            -- verbatim English headline when the source published one
headline_ne    text            -- verbatim Nepali headline when the source published one
summary_en     text            -- ≤ 2 sentences, from the source
summary_ne     text
publisher      text            -- outlet name (also derivable from sources.name)
source_url     text not null   -- original article URL (http/https only)
published_at   timestamptz
loksewa_relevance text         -- nullable; short note only when genuinely relevant
created_at, updated_at
```

Constraints: `category` allow-list; `source_url ~* '^https?://'`; `char_length(summary_*) <= 600`;
`loksewa_relevance is null or char_length(loksewa_relevance) <= 300`. RLS enabled, no permissive policy,
service-role only — the same pattern as every existing table. **No existing table is altered.**

Reused without change:
- `items` — canonical identity, `title`/`language`/`published_at`/`url`, `cluster_id`.
- `item_modules` — membership `(item_id, 'news')`; `priority_class` stays `null`, `eligibility_status`
  stays `null` (the existing constraint requires that for non-opportunity modules).
- `news_clusters` — `story_key`, `item_count`, `lead_item_id`.
- `news_briefs` — `(digest_date, 'news')` unique, `payload jsonb` holds the digest snapshot, `item_ids`.
- `sources` — seeded with `module = 'news'`.

---

## 5. Content model

Each digest entry carries exactly the requested fields:

| Field | Source |
|---|---|
| English headline | `news_details.headline_en`, else `items.title` when `language = 'en'` |
| Nepali headline | `news_details.headline_ne`, else `items.title` when `language = 'ne'` |
| Short summary | `news_details.summary_en/ne` (first 1–2 sentences, ≤ 400 chars) |
| Publisher | `news_details.publisher` / `sources.name` |
| Original source URL | `news_details.source_url` / `items.canonical_url` |
| Publication date | `news_details.published_at` / `items.published_at` |
| Category | `news_details.category` (Nepal, World, Technology, AI, Science, Business) |
| Loksewa relevance | `news_details.loksewa_relevance` — only when a real keyword/topic match (constitution, public
  administration, economics, science & technology, current affairs) exists; otherwise `null`, never padded |

**Bilingual honesty:** a headline is shown in the language the source published it. A translation is shown
only when the source itself publishes both versions (e.g. a bilingual outlet's separate feeds). No machine
translation is presented as an original headline.

---

## 6. Collection sources (RSS-first, declarative)

Every source is a documented public feed; no login, paywall or CAPTCHA. `robots.txt` is checked before each
fetch. Sources are rows in `sources` seeded from `sources.ts`, so the owner can disable one without a deploy.

Recommended first set (all RSS/Atom):

- **Nepal:** Kantipur, Onlinekhabar, Setopati, Ratopati, Himalayan Times, Kathmandu Post (English/Nepali
  feeds as published).
- **World:** BBC World, Reuters world, Al Jazeera, AP.
- **Technology:** The Verge, Ars Technica, TechCrunch.
- **AI:** MIT Technology Review AI, VentureBeat AI, Google/OpenAI research blogs.
- **Science:** Nature news, Science News, NASA.
- **Business:** Reuters business, Kathmandu Post business, Nikkei Asia.

Each entry: `key, name, url, kind: "rss", parserKey: "rss", language, trust, fetchOrder, isEnabled`.
Sources that publish no feed are left out rather than scraped fragilely (`kind: "manual"` if ever added).

---

## 7. Pipeline behaviour

**collect** — sequential/2-concurrent fetch per host, ≥ 1 s spacing, per-source timeout, run-deadline aware.
A failing source is recorded in `sources.last_error`/`failure_count` and skipped; the run becomes `partial`,
never `failed`, while at least one source succeeds.

**enrich**
1. Validate URL (http/https, public host), canonicalise, compute `url_hash`.
2. Global dedupe with `dedupeCandidates` (`module: "news"`): exact identity, then title Jaccard ≥ 0.6 within
   7 days. Folding registers every identity key so a repeat cannot start a second group.
3. Cluster: same-story items → one `news_clusters` row; lead = highest `trust`, then earliest `published_at`.
4. Classify category with a deterministic bilingual keyword lexicon; tie broken by the source's default
   category. No AI required.
5. Summary: take the source's description, strip boilerplate/HTML, keep the first 1–2 sentences (≤ 400 chars).
6. Loksewa relevance: only when the item's tokens overlap a fixed syllabus topic lexicon; produce a short,
   cited note; otherwise `null`.
7. Score: recency half-life 12 h × source trust × category weight (shared `shared/utils/scoring.ts`).

**persist** — upsert `items` by `url_hash`, `item_modules` by `(item_id, 'news')`, `news_details` by `item_id`,
`news_clusters` by `story_key`, and one `news_briefs` row per `(digest_date, 'news')`. Re-running the day
produces identical rows and no second brief.

**deliver** — build the digest from the day's clusters (fixed maximum length), claim
`deliveries(chat, 'news', run_key, slot)` before sending, render via `core/telegram` and send. The claim makes
a second fire a no-op. `readiness` is `ok`/`partial` from the `runs` row, exactly like earning.

**Recovery** — a missed day is collected into today with `catchup_days = min(gap, 3)`; a stale `running` row is
recovered as `failed` then retried; a `sent` delivery is terminal.

---

## 8. Automation and routing

- **Cron:** add `/api/cron/news` to `vercel.json` at `15 0 * * *` UTC (06:00 Nepal, ±59 min on Hobby). This is
  a config addition only; the earning and deliver schedules stay untouched.
- **Route:** `src/app/api/cron/news/route.ts` — `runtime = "nodejs"`, `dynamic = "force-dynamic"`,
  `maxDuration = 60`; auth via `verifyCronAuth`; fail closed with 503 when `CRON_SECRET`/DB is unset.
- **Module id:** `"news"` (already in `MODULE_IDS`). Route path is `/api/cron/news`; the architecture's older
  `/api/cron/daily-news` sketch is avoided because the dynamic `[module]` route validates against `MODULE_IDS`.
- **Hobby limitation:** one fire per day. Twice-daily or custom times require the documented external
  scheduler or Vercel Pro — the same constraint already documented for earning.

---

## 9. API and dashboard integration

- `GET /api/news` — read-only, `no-store`, guarded by the existing dashboard session (`guardDashboardRequest`).
  Returns today's `news_briefs.payload` (or the latest stored brief) — clusters, bilingual headlines,
  summaries, publisher, source URL, date, category, loksewa note.
- `src/app/dashboard/news/page.tsx` — server-rendered read-only digest behind `/login`; no writes. The
  settings page remains the only write surface.
- Telegram `/latest` for news: extend `core/telegram/router` with a `news` command that reads the stored
  brief — no new fetch in the webhook path.

---

## 10. Files that must **not** change

`src/modules/earning-opportunities/**`, `src/app/api/cron/earning/route.ts`,
`src/app/api/cron/deliver/route.ts`, `src/core/telegram/queries.ts`, `src/core/telegram/briefing.ts`,
existing migrations, `supabase/migrations/*` already applied, RLS policies, `owner_settings`,
`deliveries`/`runs` schemas. The news module self-delivers so the earning sweeper is not modified.

---

## 11. Technical risks and limitations

| Risk | Impact | Mitigation |
|---|---|---|
| Nepali outlets change or drop RSS | Missing Nepal section | Per-source health, `partial` status, disable/enable via `sources`, RSS-first only |
| No genuine bilingual counterpart | Cannot show both headlines | Show the source language verbatim; never machine-invent a translation |
| Title-similarity clustering merges distinct stories | Wrong lead story | Threshold 0.6 + 7-day window, module-scoped, lead by trust/recency; manual review note |
| Duplicate syndicated copies | Repeated entries | Canonical URL + identity key + title dedupe; cluster notes "N sources" |
| Loksewa relevance over-claimed | Misleading study signal | Strict lexicon match; `null` when not genuinely relevant; note is short and cited |
| Hobby once-per-day cron | Late/missed digest | ±59 min buffer, idempotent run, catch-up ≤ 3 days, "latest available" content |
| Free-tier storage growth | Quota | `items.body_excerpt` ≤ 4 KB, no full article bodies, `raw` size-capped, 90-day log pruning |
| Devanagari encoding | Garbled Nepali | UTF-8 everywhere, `language` column, Devanagari fixtures in tests |
| Source ToS / robots | Legal risk | RSS/API first, robots honoured, no paywall/login scraping, per-source disable |
| Cluster/brief write races | Duplicate briefs | Unique `(digest_date, module)` and `story_key`; upserts only |

---

## 12. Exact implementation sequence (awaiting approval)

1. **Branch check** — stay on `feat/daily-news`; confirm clean tree.
2. **Migration** — add `supabase/migrations/<ts>_news_details.sql` (additive table, RLS on, grants); run the
   PGlite migration test twice to prove idempotency.
3. **Repository** — `src/core/db/repositories/news.ts` + schema row in `schema.ts` + export; unit-test against
   the fake client (upsert twice → one row).
4. **Contract + sources** — `contract.ts`, `sources.ts`; tests for schema, category and language validation.
5. **Collect** — `collect.ts` reusing `http`, `robots`, `parseSourceBody`; tests with RSS/Atom fixtures
   (including Devanagari and malformed feeds).
6. **Enrich** — `enrich.ts` (dedupe, clustering, classification, summary, loksewa relevance, score); unit tests.
7. **Persist** — `persist.ts` (items → memberships → details → clusters → brief); idempotency tests.
8. **Render + deliver** — `render.ts`, `deliver.ts`, news query; tests for split-at-4096 and no duplicate send.
9. **Pipeline** — `index.ts` `runNewsModule()` with stale recovery, catch-up and self-delivery; tests.
10. **Route** — `/api/cron/news` (auth, 401/503, 200/500 contract); route tests.
11. **Read API + dashboard** — `/api/news` (session guard, `no-store`) and read-only `/dashboard/news`.
12. **Cron config** — add one `vercel.json` entry; do not touch existing entries.
13. **Seed** — `scripts/seed-news-sources.ts` (or reuse `sourcesRepo.upsertMany`) to populate `module='news'`.
14. **Quality gates** — `npx tsc --noEmit`, `npm run lint`, `npx vitest run`, `npx next build`.
15. **Live smoke (only when authorized + deployed)** — call `/api/cron/news` with the cron secret, confirm a
    `runs` row, `news_briefs` row and one Telegram delivery; run twice to prove idempotency.

No commit, push, deploy or Supabase change happens before approval.
