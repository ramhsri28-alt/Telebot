# `core/research` — fetching, parsing, identity, dedupe

Status: **implemented (Stage 3).** Skill: `.agents/skills/reliable-web-research`.

## Files

```
http/guard.ts        SSRF decisions: scheme, credentials, host, port, IP ranges
http/client.ts       the only outbound HTTP client: DNS check, per-hop redirect
                     validation, timeout, streaming size cap, content-type gate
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

- **DNS rebinding:** the hostname is resolved and every address checked before `fetch`
  connects, but a resolver that changes its answer between the check and the connection is
  not excluded without connect-time address pinning. Revisit if a source ever proves hostile.
- **`allowLoopback`** exists only so tests can reach a local server. Production code must
  never pass it.
- Rate limiting is per invocation, not global: cross-run politeness comes from the daily
  cron cadence and conditional requests.
- HTML lists are extracted from anchors only. Pages that render links with JavaScript are
  out of scope — they need an official API or feed instead.
