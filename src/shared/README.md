# `src/shared` — types and pure utilities

The lowest layer. **Pure**: no `fetch`, no database, no env, no `process`, no `Date.now()` unless the
clock is passed in. Everything here is trivially unit-testable.

| Directory | Contents |
|---|---|
| `types/` | `BaseItem`, `ModuleId`, `Result<T>`, `ModuleError`, render blocks, Zod schemas for external input, optional generated Supabase types |
| `utils/` | `scoring.ts` (shared weighted score, weights injected), `text.ts` (normalise, truncate, escape), `date.ts` (safe parsing/formatting), `hash.ts` |

## Rules

- No `any`. External data enters as `unknown` and is narrowed by a schema.
- Result types over exceptions at module boundaries:
  `{ ok: true; data: T } | { ok: false; error: ModuleError }`.
- No feature-specific logic: if it knows what a "job" is, it belongs in a module.
- Devanagari fixtures in every text-related test.
