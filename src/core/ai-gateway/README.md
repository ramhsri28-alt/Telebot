# `core/ai-gateway` — provider-independent AI layer

Status: **implemented** (Stage 8.5). One shared gateway; no module talks to a
provider directly.

## One sentence

`generate({ task, system, user, schema, fallback })` returns a **validated value
always** — from a provider if one is configured and healthy, otherwise from the
caller's `fallback`, with provenance saying which.

## Files

```
types.ts                          AiProvider, AiProviderRequest/Result, AiGeneration, error codes
gateway.ts                        resolution order, budget, retries, one repair, usage ledger
providers/openai-compatible.ts    the only adapter built: POST {baseUrl}/chat/completions
index.ts                          public surface
*.test.ts                         gateway, adapter and factory tests (no network, no real key)
```

## Resolution order

```
AI_ENABLED=false ─────────────────────────────────────→ fallback (ai_disabled)
no complete provider ─────────────────────────────────→ fallback (ai_not_configured)
daily allowance spent ────────────────────────────────→ fallback (ai_budget_exhausted)
call → parse JSON → validate against the caller's Zod schema
      └─ invalid output → one repair (field paths only) → still invalid → next provider
retryable provider failure (429 / 5xx / timeout) → up to AI_MAX_RETRIES retries
permanent failure or retries exhausted → single-hop fallback provider, then fallback
```

`generate` never rejects. Only `fallback` is required from the caller — and it
receives the reason, so a feature can render nothing (`null`) rather than a
deterministic substitute when that is more honest.

## Configuration (server-side only)

| Variable | Meaning |
|---|---|
| `AI_ENABLED` | Master switch. `false` is a complete, supported mode |
| `AI_PROVIDER` | `openai-compatible` \| `anthropic` (reserved) \| `none` |
| `AI_BASE_URL` | e.g. `https://api.openai.com/v1` — any OpenAI-compatible gateway |
| `AI_API_KEY` | Server-only credential |
| `AI_MODEL` | Model id |
| `AI_TIMEOUT_MS` | Per-call deadline, default 20000 |
| `AI_MAX_CALLS_PER_DAY` | Nepal-day attempt cap, default 50 |
| `AI_MAX_RETRIES` | Retries per provider on a recoverable failure, 0–3, default 1 |
| `AI_FALLBACK_BASE_URL` / `_API_KEY` / `_MODEL` | Optional second endpoint, one hop only |

A provider is constructed only when every value it needs is present, so a
half-filled environment means "no provider", never a call with an empty key. The
fallback key defaults to `AI_API_KEY` when only the endpoint and model differ.

Swapping vendors (OpenAI ↔ OpenRouter ↔ Groq ↔ Together ↔ a self-hosted endpoint)
is a configuration change: `AI_BASE_URL` and `AI_MODEL`. A dedicated adapter is a
new file behind `AiProvider`, never a change to a module.

## Output validation

1. Extract JSON, tolerating one fenced code block.
2. The caller's Zod schema parses it; nothing invalid is ever returned.
3. On failure, exactly one repair request: the field paths, never the rejected
   completion (no model output is fed back as instructions).
4. Still failing → next provider, then `fallback` with `ai_invalid_output`.

## Budget and provenance

- The daily cap counts **attempts**, not successes, over an explicit Nepal-day
  window (`nepalDayWindow`), through `aiUsageRepo`.
- An `ai_usage` row is written **before** each call (`ok: false`) and finished
  afterwards, so a crash still consumes budget and a failure is never silent.
- Every serialised field a module stores from AI output carries `ai_enriched`,
  `ai_provider`, `ai_model` and the prompt version.

## Safety

- No SDK, no `eval`; `fetch` + `AbortSignal.timeout` + Zod only.
- Errors carry a code, an HTTP status and safe text — never a response body or a
  credential; the API key appears only in the outgoing `Authorization` header.
- Diagnostics are one JSON line per failure: task, provider, model, code, attempt
  count. No prompt, completion or key.
- Yet another layer of defence sits in the caller: the news prompt's response
  schema has no field for a URL, publisher or date, so invented metadata has
  nowhere to be stored.

## Review checklist

- [x] Call sites supply `fallback`; no `if (aiEnabled)` branching in modules
- [x] Schema validates; invalid output → one repair → fallback
- [x] Provenance recorded (`ai_enriched`, provider, model, prompt version)
- [x] Budget checked before the call; usage row written even on failure
- [x] Works with `AI_ENABLED=false` and with a rejected key
- [x] Tests use a stub provider and an injected `fetch` — no vendor response, no key
- [x] No key, prompt or completion in logs
