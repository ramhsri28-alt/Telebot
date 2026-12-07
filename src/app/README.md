# `src/app` — Next.js App Router

Status: status page, health, cron routes, Telegram webhook, and the private settings pages
(`/login`, `/dashboard`) with their `/api/dashboard/*` endpoints.

Thin request/response layer. **No business logic here** — validate, authorise, call one module or
repository function, return.

| Path | Purpose | Auth |
|---|---|---|
| `api/cron/earning/route.ts` | Earning collect → enrich → persist → deliver, using the saved owner profile and delivery slot | same bearer token |
| `api/cron/career/route.ts` | Career collect → enrich → persist → deliver | same bearer token |
| `api/cron/news/route.ts` | News collect → enrich → persist → deliver | same bearer token |
| `api/cron/deliver/route.ts` | Multi-module delivery sweeper: sends every ready, unclaimed module when a saved Nepal-time slot is due; reconciles collection schedules | same bearer token; safe and cheap to poll |
| `api/telegram/webhook/route.ts` | Telegram updates → command router | `X-Telegram-Bot-Api-Secret-Token` |
| `api/dashboard/login/route.ts` | Password form → signed session cookie | public by design, throttled per address |
| `api/dashboard/logout/route.ts` | Clears the session cookie | none needed |
| `api/dashboard/settings/route.ts` | `GET` current settings, `PATCH` validated save | `oc_session` cookie (owner only) |
| `api/news/route.ts` | Latest stored news brief | `oc_session` cookie (owner only) |
| `api/health/route.ts` | Capability flags + module implementation status | public, secrets-free |
| `login/page.tsx` | Password form | public by design |
| `dashboard/page.tsx` + `settings-form.tsx` | Private settings page (server component + one client form) | `oc_session` cookie; redirects to `/login` |

## Rules

- Every handler exports `runtime = "nodejs"` where it touches Supabase/parsing, and `force-dynamic` on
  cron and dashboard routes.
- Auth before parsing or logging request content.
- Input validated with Zod; unknown module → `404`.
- Tiny JSON responses with counts/status; no full rows, no secrets.
- Errors return a short code, never a stack trace.
- Dashboard responses are `cache-control: no-store`.
