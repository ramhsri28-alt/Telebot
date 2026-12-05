# `src/core` — shared kernel

Infrastructure every module needs, with **no feature knowledge**. If code here mentions "jobs",
"news" or "quiz", it belongs in a module instead.

| Directory | Owns | Must never |
|---|---|---|
| `config/` | Zod-validated env, capability flags, feature switches | Expose secret values; read `process.env` elsewhere |
| `db/` | Supabase client (service role, `server-only`) + typed repositories | Contain business rules or scoring |
| `ai-gateway/` | Provider abstraction, prompts, schema validation, budget, deterministic fallbacks | Be required for any output to exist |
| `telegram/` | Bot API client, update verification, command router, block renderer | Be called from a module directly |
| `research/` | Fetch (SSRF-guarded), robots, retry, feed/HTML/JSON parsers, canonicalise, dedupe, text extraction | Contain a site-specific branch |
| `scheduling/` | Nepal-time helpers, run keys, run bookkeeping, run deadlines, budgets | Assume cron ran on time |

## Dependency rule

`app → modules → core → shared`. Core may import `shared`; nothing in core imports a module.
