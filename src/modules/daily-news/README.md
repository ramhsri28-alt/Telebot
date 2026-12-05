# Module — Daily news (`news`)

**Question it answers:** *What happened today that matters to me?*

Status: **not implemented** — planned as the **first vertical slice** (Stage 4) because it exercises the
whole pipeline with the lowest legal/commercial risk.

## Scope

Curated daily digest: Nepal / World / Technology & Opportunity.

## Pipeline specifics

- Feed-first sources (RSS/Atom), declarative in `sources.ts`.
- **Clustering:** same story across outlets → one cluster (`news_clusters`), lead item = earliest or
  highest-trust; digest says "N sources".
- Deterministic digest: top-ranked cluster headlines + the lead item's first 1–2 sentences.
- Language: preferred language for the summary; source headline kept verbatim with its language tag.
- One `news_briefs` row per `(digest_date, module)` — the digest is a stable artefact for the day.

## Output

A digest of fixed maximum length, sections in order, each item ≤ 2 sentences and linked.

## Excluded

Opinion/editorial presented as news, entertainment gossip, unverified social posts, and anything whose
only source is an aggregator.
