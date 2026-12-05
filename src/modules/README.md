# `src/modules` — feature modules

Four **independent** modules. Each can be disabled, fixed or rewritten without touching the others.

| Directory | Module id | Produces |
|---|---|---|
| `earning-opportunities/` | `earning` | Paid work: remote jobs, gigs, grants, bounties, prizes |
| `career-opportunities/` | `career` | Internships, scholarships, fellowships, conferences, volunteering, vacancies |
| `daily-news/` | `news` | Daily de-duplicated, clustered digest |
| `loksewa-nayab-subba/` | `loksewa` | Bilingual (नेपाली/English) Nayab Subba exam practice |

## Rules

1. Every module implements the same contract (`collect → enrich → persist → deliver → render`) as
   described in `docs/ARCHITECTURE.md` §4.
2. Modules may import from `src/core/*` and `src/shared/*`. **Never** from another module.
3. Modules contain no Telegram API calls, no SQL, no env reads and no provider SDK. They return data
   and render blocks; the kernel does the I/O.
4. `enrich` must be pure enough to re-run over stored items without re-fetching.
5. Each module owns its source list (`sources.ts`) and its scoring weights.

## Adding a module

Create the directory, implement the contract, add its row in the module registry, add one cron route,
add one `subscriptions` value and one render branch. No existing module file changes.
