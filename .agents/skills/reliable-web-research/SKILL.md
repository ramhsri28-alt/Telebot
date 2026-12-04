---
name: reliable-web-research
description: Fetch, parse, normalise and de-duplicate public web content safely and repeatably — RSS/Atom feeds, JSON APIs and HTML lists — with SSRF guards, robots.txt compliance, conditional GET, retry/backoff, source health tracking and provenance. Use when adding or fixing a source, when a collector returns nothing, or when the same story appears more than once.
---

# Reliable web research

Goal: **every item is traceable, parseable twice with the same result, and never breaks the run.**

## Contract

A source is **data, not code** — a row in `sources`:

```
{ module, name, url, kind: rss | json | html_list | manual,
  parser_key, language, trust, is_enabled, fetch_order }
```
Adding a source must not require touching a module file. If a site truly needs bespoke logic, add a
`parser_key` and one small pure function with fixtures — never a site-specific branch inside `collect`.

## Fetching rules

1. **HTTPS preferred, `http(s)` only.** Reject other schemes before any socket work.
2. **SSRF guard:** block `localhost`, `127.0.0.0/8`, `10/8`, `172.16/12`, `192.168/16`, `169.254/16`,
   `::1`, `fc00::/7`, IPv4-mapped equivalents, and non-default ports. Re-validate after each redirect.
3. **Caps:** ≤ 2 MB body, ≤ 10 s per request, ≤ 3 redirects, textual content type only.
4. **Conditional GET:** send `If-None-Match`/`If-Modified-Since` from `sources.etag`; treat `304` as
   success with zero items (do not count as failure, do not clear items).
5. **Politeness:** ≤ 2 concurrent requests per host, ≥ 1 s spacing, honour `Retry-After`.
6. **robots.txt:** fetch and cache per host per run; skip disallowed paths and record why.
7. **Retry:** at most 2 attempts, 500 ms backoff with jitter, only for network errors/`5xx`/`429`.
   Never retry inside a run that is near its deadline.
8. **User agent:** identify the project honestly with a contact URL. Never spoof a browser.

## Parsing rules

- Parsers are **pure**: `(payload: string, spec) => RawItem[]`, no network, no clock, no env.
- Tolerate reality: missing `pubDate`, CDATA, namespaced tags, HTML entities, mixed encodings, single-item
  feeds, relative links (resolve against the feed URL), duplicate GUIDs.
- Partial success is success: if 3 of 20 entries lack a date, keep the 17.
- **Never invent a field.** Missing title/URL → drop the entry and count it as `skipped`.
- Strip boilerplate: nav, cookie banners, "read more", share counts, ad labels.
- Keep `body_excerpt` ≤ 1–2 KB, not the whole article.

## Normalisation

Every item, at minimum:

```
{ sourceId, url, canonicalUrl, urlHash, title, titleNorm, summary?, publishedAt?, language,
  raw: { fetchedAt, status, parserVersion } }
```

- `canonicalizeUrl`: strip fragments, `utm_*`, `fbclid`, `gclid`, known tracking params, tracking
  redirect wrappers; lowercase host; drop default ports; sort query keys; keep meaningful query params.
- `urlHash` = sha256 of `canonicalUrl` → the DB uniqueness key.
- `titleNorm`: lowercase, strip punctuation, collapse whitespace, strip outlet suffixes
  (" - Kantipur", " | Setopati").
- **Language detection:** only mark `ne` when Devanagari is present and dominant; otherwise `en`/`other`.
  Never translate here.

## De-duplication

1. Exact `urlHash`.
2. `titleNorm` Jaccard token similarity ≥ 0.75 within 7 days (news: ≥ 0.6 within 48 h).
3. Cross-source clustering for news: same cluster id, `lead_item_id` = earliest/highest-trust item.
4. Re-runs: upsert, never insert. An item seen again keeps its `id`, updates `fetched_at` and score.

## Provenance and trust

- Always store the source row id and the fetch timestamp.
- `sources.trust` (0–100) feeds the scoring model; adjust from observed dedupe rate and failure rate.
- Never present aggregated content as original. Item links always point to the source.

## Health and debugging

Record per source on every run: `last_fetched_at`, `last_status`, `last_error`, `failure_count`,
`items_last_run`. Reset `failure_count` on success. Auto-disable after N consecutive failures is a
**logged flag**, not a silent deletion.

When a collector returns zero items, check in this order: status code → content type → robots →
byte size (truncated?) → feed validity (parse as XML at the root) → parser key mismatch → selector drift.

## Boundaries

- No login-walled, paywalled, CAPTCHA-protected or rate-limit-evading access.
- No headless browser in production.
- No scraping of pages whose terms prohibit it — record such a source as `manual` and handle it by hand.

## Test requirements

Fixtures (real, saved) for: a normal RSS feed, a feed with missing dates, a malformed XML body, an HTML
list page, Devanagari content, a tracking-heavy URL. Tests must run offline and assert stable output.
