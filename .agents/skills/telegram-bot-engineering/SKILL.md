---
name: telegram-bot-engineering
description: Build and debug the project's Telegram surface — webhook verification, command routing, message rendering and splitting, outbound rate limits and retries, per-chat subscriptions and idempotent daily delivery. Use when adding or changing a command, when messages fail to send or arrive twice, or when working on delivery, formatting, inline keyboards or HTML escaping.
---

# Telegram bot engineering

## Architecture in this project

- **Inbound:** `POST /api/telegram/webhook` → verify secret → `core/telegram/router` → handler → reply.
- **Outbound:** `core/telegram/client` only. Modules never call the Telegram API directly; they return
  `RenderBlock[]` from `render()` and the presenter converts them.
- Commands **read stored data**. They never trigger collection, because Telegram expects a fast reply.

## Webhook security

1. Set a `secret_token` when registering: `setWebhook(url, { secret_token: TELEGRAM_WEBHOOK_SECRET })`.
2. On every request verify `X-Telegram-Bot-Api-Secret-Token` with a timing-safe compare; `401` otherwise.
3. Validate the update shape with Zod; ignore unknown update types silently.
4. Require opt-in: an unknown `chat_id` gets only the `/start` flow. Never write rows for strangers.
5. Rate-limit per chat: check `telegram_users.last_command_at` (persisted, so it survives cold starts).
6. Respond `200` quickly even on internal errors (after logging), so Telegram does not retry-storm.
   Never return a 500 with a stack trace.

## Command surface

`/start /help /settings /today /earn /career /news /quiz /progress /lang /pause /resume`

- Router is a declarative map `command → { handler, modules[], requiresOwnership }`; unknown input →
  short help text.
- Commands accept no unvalidated free text except `/quiz` answers, which arrive as callback data.
- Idempotent: repeating a command must not create duplicate subscriptions, attempts or messages.

## Rendering rules

- **Escape everything.** `parse_mode: "HTML"` and `escapeHtml()` on every interpolated value; the only
  allowed tags are the small set the renderer emits (`b`, `i`, `code`, `a`, `br`).
- **Links:** only `http(s)`; build the `href` from the URL, never from the title.
- **Length:** 4096 characters per message. Split on **item boundaries**, never mid-tag or mid-entity;
  append `(1/3)` parts and a web link for the full list.
- **Devanagari:** send UTF-8 JSON (`Content-Type: application/json`); never `encodeURIComponent` the body.
  Test with real Nepali text — a broken entity shows up as `&amp;#2325;`-style output.
- Structure: heading → up to N items (title link, one-line why, deadline) → footer with counts and
  "source: <name>".

## Outbound client

```
sendMessage({ chat_id, text, parse_mode: "HTML", disable_web_page_preview: true })
```

- Token from env, never logged; redact `bot<token>` from any error string before logging.
- `429` → honour `retry_after` (max 3 attempts, then give up and record failure).
- `5xx`/network → 2 retries with backoff.
- `403` (bot blocked / chat not found) → set `telegram_users.is_active = false`, do not retry.
- `400` with `can't parse entities` → a rendering bug; log the message id and fix the renderer, do not
  retry blindly.
- Respect global pacing (~30 msg/s platform-wide, keep well under) and per-chat spacing (~1 msg/s).
- **Never** put shortcuts for testing (e.g. a hardcoded chat id) in committed code.

## Delivery and idempotency

- Push job: `/api/cron/deliver` reads today's stored digest per module, then for each subscribed chat.
- Duplicate prevention is the DB, not memory: `deliveries` unique `(chat_id, module, run_key)`.
  Insert the row **before** sending (status `pending`), update to `sent` with `message_ids` after.
  A second run finds the row and sends nothing.
- Honor `subscriptions.is_enabled`, `delivery_mode`, and quiet hours in **Nepal time** (UTC+05:45).
- If a module's collection failed, the message says so rather than appearing empty.

## Inline keyboards (quiz)

- `callback_data` ≤ 64 bytes: use short opaque ids (`q:<uuid>:a:<index>`), never the answer text.
- Always `answerCallbackQuery` (even on error) so the spinner stops.
- Record the attempt once: unique `(chat_id, question_id)` in `loksewa_attempts`; a second tap on the same
  question edits the message to show the existing result instead of re-scoring.

## Testing without a live bot

- Unit-test the renderer (blocks → HTML → expected string), the splitter (length, no broken tags),
  the router (command → handler), and the delivery planner (skip already-sent).
- Test against a **real test bot** only when the owner supplies a token; never commit it.
- Do not claim a bot works because code compiles. Observed behaviour only.

## Review checklist

- [ ] Webhook secret verified, timing-safe, fail closed
- [ ] Every interpolated value escaped; links `http(s)` only
- [ ] Splitting respects 4096 and item boundaries
- [ ] Delivery row inserted before send; re-run sends nothing
- [ ] 403/429/400 handled differently and logged without the token
- [ ] Devanagari round-trips intact
