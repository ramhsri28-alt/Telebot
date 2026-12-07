# Career opportunities

Implemented pipeline: `sources → collect → enrich → persist → deliver`, plus `/api/cron/career`.

| File | Responsibility |
|---|---|
| `contract.ts` | Source, raw item, enriched item, run outcome and `career_opportunities` detail schema |
| `sources.ts` | Declarative real sources: Opportunities for Youth, Opportunities Corners, Scholarship Positions, ReliefWeb jobs, NGO Jobs Nepal, Remotive and Remote OK internship APIs, and the Public Service Commission vacancy page |
| `collect.ts` | One guarded fetch per source, robots where required, conditional requests, shared RSS/JSON/HTML parsers |
| `enrich.ts` | Type classification, deadline extraction, cost classification, age/country/payment evidence, dedupe, rejection rules and ranking |
| `persist.ts` | Idempotent upserts into `items`, `career_opportunities` and `item_modules` |
| `deliver.ts` | Shared Telegram delivery state machine with `module: "career"` |
| `index.ts` | `runCareerModule` — stale-run recovery, catch-up, run row, source health and optional delivery |

## Eligibility

The same three hard gates are used: age, country and payment.

- An explicit **18+** or higher age rule excludes the 17-year-old owner. A guardian-permitted listing is
  accepted only when the posting says guardians are allowed.
- Country exclusions (US-only, EU-only, and so on) exclude the listing. Worldwide, Nepal and globally
  remote scopes pass; an unstated scope is **needs confirmation**.
- A **free** scholarship, volunteer role or training has no payout, so `paymentNotApplicable` passes the
  payment gate. A paid or stipend listing without a stated payout route remains **needs confirmation**.
- Career briefings may include `needs_confirmation` items, labelled "Needs confirmation" with the reason.
  They are never presented as confirmed eligibility, and `ineligible` items are not delivered.

## Rejections

Listings are stored for audit but excluded from delivery when they are expired, require an application or
registration fee, or show MLM/pyramid/guaranteed-return/crypto-yield/fake-job language. Paid internships
remain in Career; they are not moved to Earnings.

## Boundaries and honesty

This module imports only `src/core/*` and `src/shared/*`; it never imports another module. Every item keeps
the original source URL, and no deadline, organisation or eligibility rule is invented. An unstated rule
is stored as unknown. Nothing here has been run against the live sources from this workspace.
