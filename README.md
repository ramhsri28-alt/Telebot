# Personal Opportunity Finder

A personal, Telegram-first agent that surfaces **earning opportunities**, **career-building
opportunities**, **daily news**, and **bilingual Nayab Subba Lok Sewa preparation** — on a daily
schedule, with zero manual searching.

| | |
|---|---|
| **Status** | 🟡 Stages 1–3 (foundation, database layer, shared kernel), the **Telegram delivery surface** and the **earning-opportunity module (Stage 6A)** are implemented and unit-tested. Not live-verified and not deployed: no source has been fetched against a hosted database and no bot is registered. |
| **Stack** | Next.js (App Router) + TypeScript · Vercel Cron · Supabase PostgreSQL · Telegram Bot API |
| **AI** | Provider-independent gateway; optional LLM, **functional non-AI fallback required** |
| **Deployment** | Not deployed. Nothing is published. |

## What exists in this repository right now

```
AGENTS.md                       Agent + contributor rules: architecture, standards, security
docs/                           Requirements, architecture, staged plan
.agents/skills/                 Five project skills (SKILL.md each)
src/app/                        Next.js App Router: status page, /api/health, cron, Telegram webhook
src/core/config/                Zod-validated environment, capability flags
src/core/db/                    Supabase port, typed repositories, delivery state machine
src/core/research/              Fetch guard, parsers, de-duplication, robots
src/core/eligibility/           The three hard gates (age, country, payment)
src/core/selection/             Eligibility-aware briefing selection
src/core/scheduling/            Cron auth, run context, Nepal-time run bookkeeping
src/core/telegram/              Bot client, rendering, commands, idempotent delivery
src/modules/earning-opportunities/  Earning sources, collect → enrich → persist → deliver
src/shared/                     Cross-module types and pure utilities
supabase/migrations/            SQL migrations (written and tested locally; never applied to a hosted DB)
```

What is **not** built: the career, news and Lok Sewa modules (contract notes only) and the dashboard.
`/api/cron/career`, `/api/cron/news` and `/api/cron/loksewa` still answer `501` through
`/api/cron/[module]`.

The earning module is complete end-to-end in code: `/api/cron/earning` collects from six documented
sources, applies the three eligibility gates, stores the results and delivers the briefing through the
existing Telegram surface. It has **not been run against a live source from this workspace** — that
needs a deployed URL and a hosted database — so treat the first real run as unverified.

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

**Stage 6B — the career-opportunity module**, reusing the earning module's pipeline (collect → enrich →
persist → deliver), plus its own `/api/cron/career` route. Stage 5 (the AI gateway) is still unbuilt and
remains optional: every module works with `AI_ENABLED=false`.

Before any of that, the earning module needs its first live run: apply the migrations to a Supabase
project, deploy, and call `/api/cron/earning` once with the cron secret.
