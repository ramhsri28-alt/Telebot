# Module — Daily news (`news`)

**Question it answers:** *What happened today that matters to me?*

Status: **partially implemented** — database, collection, enrichment and persistence are built and
unit-tested (Stages 8.1–8.4). Rendering, Telegram delivery, the pipeline entry point, the cron route and
the read-only dashboard are **not** implemented yet. Nothing has been run against a hosted database or a
live feed.

Approved plan: `docs/DAILY-NEWS-PLAN.md`.

## Implemented stages

| Stage | Files | What it does |
|---|---|---|
| 8.1 — Schema | `supabase/migrations/20261206090000_news_details.sql`, `src/core/db/repositories/news.ts` (+ `news.test.ts`), `src/core/db/schema.ts`, `src/core/db/index.ts` | Additive `news_details` table (1:1 with `items`, RLS on, service-role grant) plus repository helpers for details, clusters and briefs. Migration tests prove RLS/grants/category/URL constraints and PGlite idempotency. |
| 8.2 — Contract + collect | `contract.ts` (+ `contract.test.ts`), `sources.ts`, `collect.ts` (+ `collect.test.ts`), `testing/fixtures.ts` | Zod schemas and invariants for a raw news item, 21 declarative RSS/Atom feeds, and collection that reuses the shared `http`/`robots`/feed parser. |
| 8.3 — Enrich | `enrich.ts` (+ `enrich.test.ts`), `testing/enrich-fixtures.ts` | URL-hash dedupe, story clustering, category classification, language detection, deterministic summaries, Lok Sewa relevance and a deterministic score. No AI. |
| 8.4 — Persist | `persist.ts` (+ `persist.test.ts`) | Validates every record, dedupes by `url_hash`, writes `items` → `news_details` → `item_modules` → `news_clusters` → `items.cluster_id` links → `news_briefs`. Idempotent; partial database failures are reported, not thrown. |

## Remaining work (plan §12, steps 8–15)

1. `render.ts` — clusters → render blocks (4096-character split).
2. `deliver.ts` — send through `core/telegram`; one delivery per `(chat_id, module)`.
3. `index.ts` — `runNewsModule()` with stale-run recovery, catch-up and self-delivery.
4. `/api/cron/news` — authenticated cron route.
5. `/api/news` + read-only `/dashboard/news`.
6. One `vercel.json` cron entry (existing entries untouched).
7. Seed `module='news'` sources.
8. Quality gates and, only when authorised and deployed, a live smoke test.

## Scope

Curated daily digest: Nepal / World / Technology & Opportunity.

## Pipeline specifics

- Feed-first sources (RSS/Atom), declarative in `sources.ts`.
- **Clustering:** same story across outlets → one cluster (`news_clusters`), lead item = earliest or
  highest-trust; digest says "N sources".
- Deterministic digest: top-ranked cluster headlines + the lead item's first 1–2 sentences.
- Language: preferred language for the summary; source headline kept verbatim with its language tag.
  A missing translation stays `null` — it is never machine-filled.
- One `news_briefs` row per `(digest_date, module)` — the digest is a stable artefact for the day.
- Writes are upserts on natural keys (`url_hash`, `story_key`, `(digest_date, module)`), so running a
  day twice produces no duplicates.

## Boundary

This module imports only `src/core/*` and `src/shared/*`; it never imports another module, and the
earning, career and Lok Sewa modules are untouched by it.

## Output

A digest of fixed maximum length, sections in order, each item ≤ 2 sentences and linked.

## Excluded

Opinion/editorial presented as news, entertainment gossip, unverified social posts, and anything whose
only source is an aggregator.
