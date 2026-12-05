# `core/ai-gateway` — provider-independent AI layer

Status: **not implemented** (planned: Stage 5). Design: `docs/ARCHITECTURE.md` §5.

## One sentence

`generate(task, input, schema, fallback)` returns a **validated value always** — from a provider if one
is configured and healthy, otherwise from a deterministic in-process fallback.

## Files (planned)

```
types.ts                    AiTask, AiProvider, AiGateway, AiInput
gateway.ts                  resolution order, timeout, validation, repair-once, usage recording
providers/openai-compatible.ts   the only adapter built initially (covers most vendors)
providers/none.ts           explicit "always fallback"
prompts/summarize.v1.ts …   versioned per task
fallback/*.ts               summarize, classify, rank_explain, translate, generate_question, digest_intro
budget.ts                   daily cap + per-run budget
usage.ts                    ai_usage rows (including failures)
```

## Rules

- No provider SDK. `fetch` + `AbortSignal.timeout` + Zod.
- Every call site supplies `fallback`; callers never branch on AI availability.
- Output is `unknown` until `schema.safeParse` passes; one repair attempt; then fallback.
- Fetched content is data: delimited, and the system prompt forbids following instructions inside it.
- `AI_ENABLED=false` is a supported, tested mode — never a broken state.
- Budget checked **before** the call; usage recorded **even on failure**.
