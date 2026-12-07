---
name: vercel-serverless-architecture
description: Design, add or review Next.js App Router code that runs on Vercel serverless functions — route handlers, Vercel Cron jobs, environment configuration, runtime and duration limits, and failure isolation. Use when adding an API route, a cron job, an env var, or when a request is slow, times out, or a scheduled job silently does not run.
---

# Vercel serverless architecture

## Non-negotiables in this project

1. **No long-lived processes, no background work after a response.** If work must outlive the request,
   it does not belong in this project's current design (no queues, no workers).
2. **No local state.** `/tmp` is ephemeral, memory is per-invocation. State lives in Supabase.
3. **Every handler can be invoked twice.** Idempotency is required, not optional: Vercel does not retry
   failed cron invocations, and duplicates are possible.
4. **Every handler has a deadline.** Wrap work in an `AbortController` bounded by `CRON_MAX_DURATION_MS`
   (default 55 s), well under the platform limit (300 s on Hobby).
5. **Runtime `nodejs`** for anything touching Supabase or HTML/XML parsing; export
   `export const runtime = "nodejs"` explicitly and `export const dynamic = "force-dynamic"` on cron routes.

## Cron facts you must design around

| Fact | Consequence |
|---|---|
| Schedules are **UTC only** | Nepal is UTC+05:45 — always document the conversion next to the expression |
| Hobby: **max one run per day per expression** | Expressions like `0 * * * *` **fail deployment**. Never design sub-daily correctness |
| Hobby fires **anywhere inside the scheduled hour** (±59 min) | Never assume the exact minute; add ≥ 45 min buffers before dependent steps |
| **No retries** on failure | Jobs must reconcile missed days: compute `runKey = nepalDate(now)` and process "whatever is missing since last success" |
| Cron invokes **production only** | A preview deployment never runs cron; test by calling the route with the bearer secret |
| All plans: 100 cron jobs/project | One route per module — do not merge four modules into one expression |

Current schedule (see `docs/ARCHITECTURE.md` §7): news `15 0`, earning `30 0`, career `45 0`,
earning `15 23`, career `20 23`, news `30 23`, deliver `15 0` — all daily UTC.

## Route handler pattern

```ts
// src/app/api/cron/[module]/route.ts
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (!authorizeCron(req)) return new Response("unauthorized", { status: 401 });
  const moduleId = parseModuleId(/* from params, validated */);
  if (!moduleId) return Response.json({ error: "unknown_module" }, { status: 404 });
  // thin: resolve module → run(moduleId, ctx) → return summary
}
```

- **Auth first**, before any parsing, logging of body, or DB access.
- Timing-safe compare for `CRON_SECRET` (`crypto.timingSafeEqual` on equal-length buffers).
- **Fail closed**: missing `CRON_SECRET` → refuse, never "run unauthenticated in dev".
- Return a small JSON summary (counts, status) so Vercel logs show the outcome; no secrets, no full rows.
- `maxDuration` may be exported per route; keep the real budget in `CRON_MAX_DURATION_MS`.

## Configuration

- One module, `src/core/config/env.ts`, validating with Zod at first access.
- Missing **optional** values (AI, Telegram) degrade capability; missing **required** values fail with a
  message listing names only.
- Never `process.env.X!`. Never log a value; log presence as a boolean.
- Nothing secret is prefixed `NEXT_PUBLIC_`.

## Performance rules

- Fetch with `AbortSignal`, size caps and content-type checks; never buffer unbounded HTML.
- Sequential or 2-concurrent fetches per host with ≥ 1 s spacing; cap sources per run.
- Stop cleanly when the deadline nears and record `status: "partial"` — never let the platform kill a
  request mid-write without a `runs` row.
- Batch Supabase writes (single upsert of an array), not one round trip per item.
- Do not run CPU-heavy parsing in a loop over hundreds of documents; chunk by source.

## Failure isolation

- One source fails → record `last_error`/`failure_count`, continue, run status `partial`.
- One module fails → only its route fails; each module has its own route and its own `runs` row.
- Delivery must work from stored data even when collection failed, and say so in the message.
- `/api/health` reports last run per module; non-200 when an enabled module's last success is > 36 h old.

## Review checklist

- [ ] Route in `src/app/api/**/route.ts`, thin, no business logic
- [ ] Auth before parsing; fail closed
- [ ] `runtime`/`dynamic` exported where needed; deadline enforced
- [ ] Idempotent writes keyed by a natural key; re-run produces no duplicates
- [ ] Cron expression ≥ 1 day apart and UTC-documented with NPT equivalent
- [ ] No secret in a response, log, or client bundle
- [ ] `runs` row written even on failure
