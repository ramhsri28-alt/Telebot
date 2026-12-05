# `src/app` — Next.js App Router

Status: **empty stubs only** (planned: Stage 1 for scaffold, later stages for routes).

Thin request/response layer. **No business logic here** — validate, authorise, call one module or
repository function, return.

| Path | Purpose | Auth |
|---|---|---|
| `api/cron/[module]/route.ts` | Daily collection per module (`news`, `earning`, `career`, `loksewa`) and `deliver` | `Authorization: Bearer ${CRON_SECRET}`, timing-safe, fail closed |
| `api/telegram/webhook/route.ts` | Telegram updates → command router | `X-Telegram-Bot-Api-Secret-Token` |
| `api/items/route.ts` | Read JSON API for the dashboard | private access per Stage 8 decision |
| `api/health/route.ts` | Capability flags + last run per module | public, secrets-free |
| `(dashboard)/` | Server-rendered read-only views | private access per Stage 8 decision |

## Rules

- Every handler exports `runtime = "nodejs"` where it touches Supabase/parsing, and `force-dynamic` on
  cron routes.
- Auth before parsing or logging request content.
- Input validated with Zod; unknown module → `404`.
- Tiny JSON responses with counts/status; no full rows, no secrets.
- Errors return a short code, never a stack trace.
