# `core/telegram` — Telegram surface

Status: **implemented** (delivery surface). The earning-opportunity collector that feeds it now exists
(`src/modules/earning-opportunities`, `/api/cron/earning`); it has not been run live yet — see
"Dependency" below.

## Files

| File | Role |
|---|---|
| `client.ts` | The only code that calls the Telegram API. `sendMessage` with `parse_mode: "HTML"`, 4096-safe bodies, `429` + `retry_after`, `5xx` backoff, `403`/`400`/`401` without retry, timeout reported as **ambiguous**, token redacted from every error and log. |
| `html.ts` | `escapeHtml`, `safeHttpUrl` (http/https only, no embedded credentials), `truncateHtml` (never breaks a tag or an entity). |
| `render.ts` | `RenderBlock` union → Telegram HTML. Blocks are self-contained, which is what makes splitting safe. |
| `split.ts` | Blocks → messages under the limit, split **between blocks**, oversized blocks shrunk line by line, `(1/3)` markers. |
| `verify.ts` | Timing-safe webhook secret check (fail closed), owner-id parsing, Zod update schema. |
| `briefing.ts` | The nine-field opportunity message, the four eligibility labels, the empty and partial variants. |
| `commands.ts` | `/start /help /status /latest /stop /resume`. Read-only; never triggers collection. |
| `router.ts` | Authorisation, persisted per-chat throttling, dispatch, replies. |
| `deliver.ts` | Idempotent daily delivery against the `deliveries` state machine. |
| `queries.ts` | One read path shared by `/latest` and cron delivery. |
| `testing.ts` | Fixtures and doubles shared by the tests (`*.test.ts` files live beside the code). |

## Rules

- Only this directory calls the Telegram API. Modules return `RenderBlock[]`.
- Every interpolated value is escaped; only `http(s)` links are emitted.
- Commands read stored data and reply fast; they never trigger collection.
- Owner authorisation is `TELEGRAM_OWNER_CHAT_ID` and nothing else. A stranger may only `/start`, which
  writes no row and returns no data.
- Delivery idempotency lives in the `deliveries` table (`claim_delivery`), never in memory.
- `sent` requires confirmed message ids. A crash or timeout becomes `unknown` and is **not** retried
  automatically, because the message may already be in the chat.
- Never log the bot token; redact it from any provider error string.

## Delivery semantics

```
cron /api/cron/deliver
  ├─ expire_stale_delivery_leases  → crashed sends become `unknown`
  ├─ read runs(module, today)      → missing / running / failed ⇒ send nothing (409, reason returned)
  ├─ claim_delivery(chat, module, today) → empty ⇒ already sent or in flight ⇒ skip
  ├─ send all parts                → collect message ids
  ├─ markSent(message_ids)         → `sent` (DB refuses `sent` without ids)
  ├─ definite failure              → `failed` (retried on the next fire)
  └─ timeout / partial send        → `unknown` (manual review; never auto-retried)
```

An empty result is still delivered: "No qualified opportunities today", with the reason. A short list
says how many qualified and that nothing was padded.

## Dependency

Delivery needs a finished `runs` row for `earning` (status `ok` or `partial`). That row is written by
`/api/cron/earning` → `runEarningModule`. With no hosted database and no deployment the row never
exists, so in this workspace:

- `/api/cron/deliver` answers `409` with `readiness: "run_missing"`;
- `/latest` answers "No opportunities are stored yet";
- `/status` shows the missing run.

Once `/api/cron/earning` runs against a migrated database the same code delivers normally; nothing in
this directory needed to change for that. Nothing is faked to work around the missing row.

## Owner runbook

Environment (all server-side, never `NEXT_PUBLIC_`): `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`,
`TELEGRAM_OWNER_CHAT_ID`, `CRON_SECRET`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`.

Register the webhook once, after the deployment exists (the secret must match `TELEGRAM_WEBHOOK_SECRET`):

```bash
curl -sS "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/setWebhook" \
  -H 'content-type: application/json' \
  -d "{\"url\":\"${APP_URL}/api/telegram/webhook\",\"secret_token\":\"${TELEGRAM_WEBHOOK_SECRET}\",\"allowed_updates\":[\"message\"]}"
```

Find your chat id by messaging the bot, then read it from
`https://api.telegram.org/bot<token>/getUpdates` — run that yourself; the value is a secret.
Rotating the bot token requires re-registering the webhook.
