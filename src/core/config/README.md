# `core/config` — environment configuration

Status: **not implemented** (planned: Stage 1). Variable list: `docs/ARCHITECTURE.md` §11 and
`.env.example`.

## Rules

- One Zod schema for the whole environment; parsed once, cached per process.
- Required-but-missing → fail fast with a message listing **names only**, never values.
- Optional integrations (AI, Telegram) degrade to capability flags:
  `config.isAiConfigured`, `config.isTelegramConfigured`, `config.isDbConfigured`.
- Nothing secret is ever prefixed `NEXT_PUBLIC_` or imported into a client component.
- No other file reads `process.env` directly.
- Defaults are explicit and safe: `AI_ENABLED=false`, `AI_PROVIDER=none`, `CRON_MAX_DURATION_MS=55000`.

## `/api/health`

Reports capability booleans and last-run status per module. Never prints a key, URL credential or token.
