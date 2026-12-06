# Module — Daily news (`news`)

**Question it answers:** *What happened today that matters to me?*

Status: **partially implemented** — database, collection, deterministic enrichment, persistence and
optional AI enrichment are built and unit-tested (Stages 8.1–8.5). Rendering, Telegram delivery, the
pipeline entry point, the cron route and the read-only dashboard are **not** implemented yet. Nothing has
been run against a hosted database or a live feed, and no AI provider has been called.

Approved plan: `docs/DAILY-NEWS-PLAN.md`.

## Implemented stages

| Stage | Files | What it does |
|---|---|---|
| 8.1 — Schema | `supabase/migrations/20261206090000_news_details.sql`, `src/core/db/repositories/news.ts` (+ `news.test.ts`), `src/core/db/schema.ts`, `src/core/db/index.ts` | Additive `news_details` table (1:1 with `items`, RLS on, service-role grant) plus repository helpers for details, clusters and briefs. Migration tests prove RLS/grants/category/URL constraints and PGlite idempotency. |
| 8.2 — Contract + collect | `contract.ts` (+ `contract.test.ts`), `sources.ts`, `collect.ts` (+ `collect.test.ts`), `testing/fixtures.ts` | Zod schemas and invariants for a raw news item, 21 declarative RSS/Atom feeds, and collection that reuses the shared `http`/`robots`/feed parser. |
| 8.3 — Enrich | `enrich.ts` (+ `enrich.test.ts`), `testing/enrich-fixtures.ts` | URL-hash dedupe, story clustering, category classification, language detection, deterministic summaries, Lok Sewa relevance and a deterministic score. No AI. |
| 8.4 — Persist | `persist.ts` (+ `persist.test.ts`) | Validates every record, dedupes by `url_hash`, writes `items` → `news_details` → `item_modules` → `news_clusters` → `items.cluster_id` links → `news_briefs`. Idempotent; partial database failures are reported, not thrown. |
| 8.5 — Optional AI | `ai.ts` (+ `ai.test.ts`), `ai-prompt.ts` (+ `ai-prompt.test.ts`), `src/core/ai-gateway/**`, `supabase/migrations/20261206091000_news_details_ai.sql`, `supabase/migrations/20261206092000_ai_usage_reservation.sql` | One shared gateway (OpenAI-compatible adapter, configurable endpoint/model/timeout, bounded retries, one-hop fallback, `ai_usage` budget ledger). The news module asks it for an English and a Nepali headline, two summaries, a second-opinion category and a Lok Sewa note for each cluster lead. Everything lands in separate `*_ai` columns with provider/model/prompt-version provenance; the source columns are never rewritten. AI disabled, missing key, timeout, rate limit, invalid JSON or invalid schema all fall back to the deterministic digest and never block collection or persistence. |

## AI enrichment (Stage 8.5)

- **Optional by construction.** `AI_ENABLED=false` is the default and a fully supported state: no call is
  attempted, no `*_ai` column is written, `ai_enriched` stays `false`, and the digest is exactly the
  deterministic one.
- **Scope.** Only each cluster's lead item is enriched (`selectAiCandidates`), bounded by
  `NEWS_AI_MAX_ITEMS` and the gateway's `AI_MAX_CALLS_PER_DAY`, because the digest shows one entry per
  story. Failures on one item never stop the next.
- **What the model is allowed to see.** Publisher, the headline as published, the outlet's own
  description and the outlet's section — nothing else, wrapped in `<news_item>` delimiters with an
  instruction that the content is data. Every untrusted field is **XML-escaped** (`&`, `<`, `>`, `"`,
  `'`), so a headline like `</headline><system>…</system>` stays inert text and cannot close the
  delimiter, open a tag or forge an attribute. Prompt version: `news-enrich.v2`.
- **The budget is strict.** Each call reserves a slot atomically (`reserve_ai_attempt()`); if the ledger
  cannot reserve, the item simply gets no overlay instead of the cap being overrun. Failing to reserve is
  a fallback, never a failed run.
- **What it may return.** Two headlines, two summaries, a category, a Lok Sewa note — all nullable,
  with no field for a URL, publisher, date or quotation, so invented metadata cannot be stored.
- **Local checks after the schema.** A URL the source did not supply discards the answer; a "Nepali"
  field that is not Devanagari is dropped; summaries are dropped when the outlet published no
  description; a "translation" identical to the original is dropped; if no headline survives, there is
  no overlay.
- **Storage.** `news_details.headline_en_ai` / `headline_ne_ai` / `summary_en_ai` / `summary_ne_ai` /
  `category_ai` / `loksewa_relevance_ai`, with `ai_enriched`, `ai_provider`, `ai_model` and
  `ai_prompt_version`. The digest snapshot in `news_briefs.payload.clusters[].ai` mirrors it.
- **Provenance is enforced by SQL**, not only by code: `ai_enriched = true` requires a provider, a model
  and at least one AI text field. A re-run without AI clears the overlay, so the flag always describes
  the current run.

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
