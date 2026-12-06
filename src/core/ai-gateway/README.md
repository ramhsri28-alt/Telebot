# `core/ai-gateway` — provider-independent AI layer

Status: **implemented** (Stage 8.5, hardened by the Stage 8.5 review). One shared gateway; no module talks
to a provider directly. Review record: `docs/STAGE-8.5-CODE-REVIEW.md`.

## One sentence

`generate({ task, system, user, schema, fallback })` returns a **validated value always** — from a
provider if one is configured and healthy, otherwise from the caller's `fallback`, with provenance
saying which.

## Files

```
types.ts                          AiProvider, AiProviderRequest/Result, AiGeneration, error codes
gateway.ts                        resolution order, reservation, retries, one repair, usage ledger
providers/openai-compatible.ts    the only adapter built: POST {baseUrl}/chat/completions
index.ts                          public surface
*.test.ts                         gateway, adapter and factory tests (no network, no real key)
```

## Resolution order

```
AI_ENABLED=false ─────────────────────────────────────→ fallback (ai_disabled)
no complete provider ─────────────────────────────────→ fallback (ai_not_configured)
reserve a slot ──┬─ allowance spent ───────────────────→ fallback (ai_budget_exhausted)
                 └─ ledger unreachable ────────────────→ fallback (ai_budget_unavailable)
call → parse JSON → validate against the caller's Zod schema
      └─ invalid output → one repair (field paths only) → still invalid → next provider
retryable provider failure (429 / 5xx / timeout / throw) → up to AI_MAX_RETRIES retries
permanent failure or retries exhausted → single-hop fallback provider, then fallback
```

`generate` never rejects. A provider that throws, a ledger write that fails, and even an unexpected
internal error all end in the caller's `fallback` — `ai_unavailable`, `ai_budget_unavailable` or
`ai_internal_error` respectively. Only `fallback` is required from the caller, and it receives the reason,
so a feature can render nothing (`null`) rather than a deterministic substitute when that is more honest.

## Configuration (server-side only)

| Variable | Meaning |
|---|---|
| `AI_ENABLED` | Master switch. `false` is a complete, supported mode |
| `AI_PROVIDER` | `openai-compatible` \| `anthropic` (reserved) \| `none` |
| `AI_BASE_URL` | e.g. `https://api.openai.com/v1` — any OpenAI-compatible gateway |
| `AI_API_KEY` | Server-only credential |
| `AI_MODEL` | Model id |
| `AI_TIMEOUT_MS` | Per-call deadline, default 20000 |
| `AI_MAX_CALLS_PER_DAY` | Nepal-day **attempt** cap, default 50 |
| `AI_MAX_RETRIES` | Transport retries per provider turn on a recoverable failure, 0–3, default 1 |
| `AI_JSON_MODE` | Send `response_format: { type: "json_object" }`, default `true` |
| `AI_FALLBACK_BASE_URL` / `_API_KEY` / `_MODEL` | Optional second endpoint, one hop only |

A provider is constructed only when every value it needs is present, so a half-filled environment means
"no provider", never a call with an empty key. The fallback key defaults to `AI_API_KEY` when only the
endpoint and model differ.

`AI_JSON_MODE=false` is for gateways that reject `response_format` (older vLLM, some proxies). The
gateway validates JSON itself either way, so this changes what is requested, not what is accepted.

Swapping vendors (OpenAI ↔ OpenRouter ↔ Groq ↔ Together ↔ a self-hosted endpoint) is a configuration
change: `AI_BASE_URL` and `AI_MODEL`. A dedicated adapter is a new file behind `AiProvider`, never a
change to a module.

## Output validation

1. Extract JSON, tolerating one fenced code block.
2. The caller's Zod schema parses it; nothing invalid is ever returned.
3. On failure, exactly one repair request: the field paths, never the rejected completion (no model output
   is fed back as instructions).
4. Still failing → next provider, then `fallback` with `ai_invalid_output`.

## Budget and provenance

- The cap counts **attempts**, not successes, over an explicit Nepal-day window (`nepalDayWindow`).
- The cap is **reserved atomically**, never checked and then written. `reserve_ai_attempt()` increments a
  per-window `ai_budget` counter (`on conflict do update … where used < limit`) and writes the `ai_usage`
  row (`ok: false`) in the same database transaction, so two concurrent invocations cannot both take the
  last slot and a failed ledger insert rolls back the counter increment. An attempt that is actually
  reserved (including a crash after the call returns) still consumes budget.
- **Fail closed.** If the ledger cannot answer, no provider call is made and the caller gets
  `ai_budget_unavailable`. A broken counter must never turn a configured cap into an unlimited one.
  `db: null` (tests, dev) is the only mode without a ledger or cap.
- Every serialised field a module stores from AI output carries `ai_enriched`, `ai_provider`, `ai_model`
  and the prompt version.

## Retries and the repair attempt

Transport retries and the single repair are counted separately:

- A **transport retry** repeats the same turn after 429 / 5xx / timeout / a throwing adapter, up to
  `AI_MAX_RETRIES` times.
- A **repair** is a new turn with a corrected instruction after invalid output. It happens at most once
  per provider and does **not** consume a transport retry; the repair turn gets its own retry allowance.

The bound is therefore explicit: at most `(maxRetries + 1) + (maxRetries + 1)` provider calls per
configured provider, and `attempts` in the result is the true number of calls made.

## Safety

- No SDK, no `eval`; `fetch` + `AbortSignal.timeout` + Zod only.
- Errors carry a code, an HTTP status and safe text — never a response body or a credential; the API key
  appears only in the outgoing `Authorization` header.
- Diagnostics are one JSON line per event (`fallback`, `reservation_failed`, `ledger_write_failed`,
  `internal_error`): task, provider, model, code, attempt count. No prompt, completion or key.
- A ledger write failure is a warning. It is never allowed to fail a generation that already succeeded.
- Yet another layer of defence sits in the caller: the news prompt's response schema has no field for a
  URL, publisher or date, so invented metadata has nowhere to be stored, and untrusted feed text is
  XML-escaped before it reaches the prompt.

## Review checklist

- [x] Call sites supply `fallback`; no `if (aiEnabled)` branching in modules
- [x] Schema validates; invalid output → one repair → fallback
- [x] Provenance recorded (`ai_enriched`, provider, model, prompt version)
- [x] Budget reserved atomically before the call; usage row written even on failure
- [x] Ledger failure fails closed, not open
- [x] A throwing provider or DB client cannot reject out of `generate`
- [x] Transport retries and the repair are counted independently
- [x] Works with `AI_ENABLED=false` and with a rejected key
- [x] Tests use a stub provider and an injected `fetch` — no vendor response, no key
- [x] No key, prompt or completion in logs
