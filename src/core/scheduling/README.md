# `core/scheduling` — time, runs, context, logging

Status: **implemented (Stage 3).** Cron design: `docs/ARCHITECTURE.md` §7.

## Files

```
cron-auth.ts     timing-safe bearer verification (Stage 1)
errors.ts        AppError construction/classification, no raw messages forwarded
logger.ts        one JSON object per line, with secret redaction and chat-id masking
run-context.ts   deadline, AbortSignal, per-day AI allowance, counters
runs.ts          beginRun / completeRun / recoverStaleRun / loadRunPlan, catch-up sizing
index.ts         public surface for modules and routes
```

Nepal-day helpers live in `src/shared/utils/nepal-time.ts` (pure, clock injected).

## Constraints that shape this layer

- Cron is **UTC**; the owner's "today" is **Nepal time**. `runKey` is always the Nepal date.
- Hobby cron runs **once per day**, fires anywhere inside the scheduled hour, and **never
  retries**. Every job is idempotent and reconciles missed days instead of assuming a clean
  sequence: `planCatchUp` caps the recovery window at three days and reports truncation.
- Each run gets one `AbortController` bounded by `CRON_MAX_DURATION_MS`; fetches receive the
  signal and stop cleanly near the deadline.
- A run that lost sources is recorded as `partial` **even if the caller said `ok`**, and it
  always carries a degradation notice — a partial digest may never look complete.
- AI budget is per Nepal day (counted in `ai_usage` by the gateway) and per run via
  `RunContext.canUseAi()`.
- Never compute a date with `new Date().toISOString().slice(0,10)` in local time — go through
  the Nepal-time helpers.
