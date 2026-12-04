# Personal Opportunity Finder

A personal, Telegram-first agent that surfaces **earning opportunities**, **career-building
opportunities**, **daily news**, and **bilingual Nayab Subba Lok Sewa preparation** — on a daily
schedule, with zero manual searching.

| | |
|---|---|
| **Status** | 🟡 Stage 1 (foundation) implemented: build, typecheck, lint, tests, `/api/health`, authenticated cron stub. **No module is implemented yet.** |
| **Stack** | Next.js (App Router) + TypeScript · Vercel Cron · Supabase PostgreSQL · Telegram Bot API |
| **AI** | Provider-independent gateway; optional LLM, **functional non-AI fallback required** |
| **Deployment** | Not deployed. Nothing is published. |

## What exists in this repository right now

This repository contains **documents, folder structure and agent skills only**. There is no
`package.json`, no dependencies, no credentials and no running server.

```
AGENTS.md                       Agent + contributor rules: architecture, standards, security
README.md                       This file
docs/
  REQUIREMENTS.md               Scope, users, module requirements, non-goals, assumptions
  ARCHITECTURE.md               System design, data model, AI gateway, cron, security
  IMPLEMENTATION_PLAN.md        Staged build plan, exit criteria, risks, blockers
.agents/skills/               Five project skills (SKILL.md each)
src/app/                        Next.js App Router (route groups, API routes) — empty stubs
src/modules/                    The four independent feature modules
src/core/                       Shared kernel: ai-gateway, db, telegram, research, config, scheduling
src/shared/                     Cross-module types and pure utilities
supabase/migrations/            SQL migrations (empty — schema designed, not written)
scripts/                        One-off operator scripts (seed, backfill, webhook setup)
```

Every directory carries a `README.md` stating its single responsibility and what it must **not** do.
Read `AGENTS.md` before writing any code.

## Documents

1. [`docs/REQUIREMENTS.md`](docs/REQUIREMENTS.md) — what the product must do, and explicitly what it must not.
2. [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — how the four modules, the AI gateway, the scheduler,
   the database and the Telegram surface fit together.
3. [`docs/IMPLEMENTATION_PLAN.md`](docs/IMPLEMENTATION_PLAN.md) — stages 0–8, each with deliverables,
   acceptance criteria and its dependencies.

## Non-negotiable product rules

- **Four independent modules.** A failure or disable of one module must never stop the other three.
- **No AI dependency for core function.** With `AI_ENABLED=false` the product still produces ranked
  opportunities, a news digest and Lok Sewa question sets from deterministic rules.
- **No fabricated data.** Every stored item links to a real source URL. No invented jobs, no invented
  questions, no invented statistics, no invented credentials, no invented test results.
- **Daily cadence, not real time.** Vercel Cron on the Hobby plan runs each job once per day.

## Next step

Approval of `docs/IMPLEMENTATION_PLAN.md` Stage 1 (Next.js scaffold + config + Supabase client +
`/api/health`) before any application code is written.
