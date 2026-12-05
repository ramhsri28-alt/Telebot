# `core/research` — fetching, parsing, identity, dedupe

Status: **implemented (Stage 3).** Skill: `.agents/skills/reliable-web-research`.

## Files

```
http/guard.ts        SSRF decisions: scheme, credentials, host, port, IP ranges
http/client.ts       the only outbound HTTP client: DNS check, per-hop redirect
                     validation, a connection pinned to the validated address,
                     timeout, streaming size cap, content-type gate
http/rate-limit.ts   per-domain fixed-window budget per invocation
robots.ts            robots.txt parser + fetch helper (fails closed)
url.ts               canonical URL, url_hash, content identity, summary extraction
dedupe.ts            identity + near-duplicate grouping, module membership union
parsers/rss.ts       tolerant RSS 2.0 / RDF / Atom
parsers/json.ts      JSON Feed 1.x and common array wrappers
parsers/html-list.ts anchors only; no guessing at dates or summaries
parsers/xml.ts       dependency-free feed XML helpers
index.ts             public surface for modules
```

## Rules

- Parsers are **pure**: input `string`, output `RawItem[]`, no network, no clock.
- Partial success is success; a missing field drops that entry and records a warning code.
- Never invent a field. No article bodies are stored here.
- Lawful access only: robots.txt is honoured, no logins, paywalls, CAPTCHA solving or
  rate-limit evasion.
- New sources are rows, not code. A site needing custom logic gets a named `parser_key`.

## Known limits (honest)

- **DNS rebinding is closed at connection time.** The hostname is resolved once, every
  address is validated, and the connection is opened with a `lookup` that only ever returns
  those validated addresses (`createPinnedLookup`), so a resolver cannot substitute a private
  answer after the check. TLS still validates the certificate against the hostname
  (`servername`), so pinning does not weaken certificate checks. A redirect is re-validated and
  re-pinned like any other hop.
- Title-similarity de-duplication is **module-scoped** and uses the approved 7-day window, with
  a 0.6 Jaccard threshold. Cross-module membership requires a shared canonical identity; a
  shared title alone is not proof that two postings are the same opportunity.
- **`allowLoopback`** exists only so tests can reach a local server. Production code must
  never pass it.
- Rate limiting is per invocation, not global: cross-run politeness comes from the daily
  cron cadence and conditional requests.
- HTML lists are extracted from anchors only. Pages that render links with JavaScript are
  out of scope — they need an official API or feed instead.
