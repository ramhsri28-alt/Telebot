# `core/telegram` — Telegram surface

Status: **not implemented** (planned: Stage 7). Skill: `.agents/skills/telegram-bot-engineering`.

## Files (planned)

```
client.ts        sendMessage/editMessage/answerCallbackQuery; 4096-splitting; 429/5xx/403 handling
verify.ts        timing-safe X-Telegram-Bot-Api-Secret-Token check; update Zod schema
router.ts        declarative command → handler map, per-chat rate limiting
render.ts        RenderBlock[] → Telegram HTML (escaping) and → React nodes for the dashboard
handlers/        one file per command
```

## Rules

- Only this directory calls the Telegram API. Modules return `RenderBlock[]`.
- Escape all interpolated text; only `http(s)` links; `parse_mode: "HTML"`.
- Split on item boundaries, never mid-tag; long digests get a web link.
- Commands read stored data and reply fast; they never trigger collection.
- Unknown chat → `/start` only; no rows written for strangers.
- Delivery idempotency lives in the `deliveries` table, not in memory.
- Never log the bot token; redact it from provider error strings.
