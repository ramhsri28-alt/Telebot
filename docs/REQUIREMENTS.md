# Requirements — Personal Opportunity Finder

**Version:** 0.2 (corrections applied; Stage 1 implementation in progress)
**Owner:** single personal user (the account owner): **17 years old, resident in Nepal**. No multi-tenant requirements.
**Status:** approved for Stage 1 (foundation only). Modules are not yet implemented.

> **Provenance note.** No requirements document was supplied with the project brief — the workspace was
> empty apart from git metadata. This document is derived from the requesting message and from the
> constraints it implies. Sections marked **[ASSUMPTION]** are inferences, not stated requirements, and
> must be confirmed or corrected before the affected stage is built.

---

## 1. Problem

Finding paid work and career-building programmes requires checking many sites every day, most of which are noisy, inconsistently formatted, partly in Nepali, and frequently
updated without any notification. The result is missed deadlines and wasted hours.

## 2. Goal

One private system that, every day, answers three questions:

1. *What can I earn from today?*
2. *What can move my career forward?*
3. *What happened today that matters to me?*

Delivery is push-first (Telegram), with a small read-only web view. The system must run unattended on
free/cheap serverless infrastructure.

## 3. Users and access

- **Exactly one primary user** (the owner), reached through one private Telegram chat that is bound to
  `TELEGRAM_OWNER_CHAT_ID`.
- A small number of additional subscribers (friends) is plausible later, but **not in scope**: v1
  supports one owner plus optional opt-in chats with per-chat module subscriptions, with no admin UI.
- The web dashboard is **read-only** for the owner, protected by a single-owner password login that
  issues a signed `HttpOnly` session cookie. No sign-up, no OAuth, no third-party auth provider.
- **Owner authorisation in Telegram is explicit.** Owner-only commands are accepted only from the chat
  id in `TELEGRAM_OWNER_CHAT_ID`; every other chat may only `/start` and read its own subscriptions.
  A chat id is never trusted because a message claims to be the owner.
- No public sign-up, no billing, no organisations, no roles beyond `owner` / `subscriber`.

### 3.1 Owner eligibility profile (hard filters, all opportunity modules)

The owner is **17 years old** and **lives in Nepal**. Age, country and payment eligibility are three
**separate** gates, each evaluated independently and recorded per item; failing any one of them makes an
item **not actionable** for the owner.

| Gate | What it checks | Failure behaviour |
|---|---|---|
| `age` | Source's stated minimum age, or the platform's ToS minimum, against the owner's age. Typical paid-work and payout platforms require 18. | Item is excluded from the daily actionable list. It may appear only in a clearly separated "not yet eligible" note with the reason, never as a recommendation. |
| `country` | Whether Nepal is explicitly allowed (worldwide-remote, Nepal-listed, or region-open). Silence is **not** eligibility. | Excluded. "Remote" alone does not imply "available in Nepal". |
| `payment` | Whether a payout method the owner can legally hold is supported for Nepal at the owner's age (bank transfer, eSewa/Khalti, international payout, gift-card credit). | Excluded from earning results, or shown as career (unpaid) if it is genuinely non-monetary. |

Rules that must never be violated:

1. **Never bypass a restriction.** No false date of birth, no borrowed identity, no VPN-to-qualify, no
   adult's account used to receive money, no circumvention of KYC or country blocks.
2. **Guardian involvement only where the platform's own rules explicitly permit it** (for example a
   parent-held account that the ToS allows a minor to operate with consent). Where a platform requires
   the account holder to be 18, the item is simply out of scope until the owner turns 18 — guardian help
   is not a workaround.
3. **Age-appropriate work only.** Hazardous work and anything restricted for minors under Nepali labour
   law is excluded outright; the system surfaces only desk/remote/creative/study-compatible work.
4. **Unknown is not a pass.** If minimum age, country availability or payout availability cannot be
   established from the source, the item is marked `unknown` and kept out of the actionable list
   (it may still be stored, with the reason, for review).
5. The owner profile lives in configuration (`OWNER_AGE`, `OWNER_COUNTRY`), not in code branches, so it
   stays correct when the owner turns 18.

## 4. Functional requirements

### 4.1 Shared behaviour (applies to all four modules)

| ID | Requirement |
|---|---|
| S-1 | Each module runs independently on a daily schedule and can be disabled without affecting others. |
| S-2 | Every stored item carries a real source URL, source name, and fetch timestamp. |
| S-3 | **Global identity, per-module membership.** One canonical URL = one `items` row. The same item may belong to several modules through `item_modules` rows (for example a paid internship is both earning and career) and is scored/ranked per module. De-duplication is global on the canonical URL plus title-similarity within a 7-day window; module membership is many-to-many and never blocks a second module from listing the item. |
| S-4 | Items are scored/ranked so the daily message shows the most valuable few first, not everything. |
| S-5 | Delivery is idempotent and claim-based: a unique `(chat_id, module, run_key)` claim row is inserted **before** sending, so a re-run, a concurrent invocation, or a retried cron never sends the same daily module message twice. A failed send may retry; a successful one never re-sends. |
| S-6 | A run records its outcome (counts, failures, duration) so a missed or partial run is visible. |
| S-7 | Every module works with AI disabled, producing a lower-polish but complete output. |
| S-8 | Every module supports Telegram delivery and a JSON read API for the dashboard. |
| S-9 | **No execution order is assumed.** Every route is independently runnable at any time and decides from database state whether its inputs are ready, so a late, early, skipped or duplicated cron invocation cannot corrupt a day's output. |
| S-10 | **Readiness, not sequencing.** A module's daily output is "ready" when its run row exists for the current Nepal date with status `ok`/`partial`. Delivery is gated on that readiness plus the `deliveries` claim, never on another job having run first. |
| S-11 | **Missed-run recovery.** If a day's run did not happen, the next invocation detects the gap from `runs` (last successful run per module) and collects the missed window (capped at 3 days) into the current digest instead of silently losing it. |
| S-12 | **Duplicate delivery prevention.** A day's module message is sent at most once per chat and per Nepal date; items already sent in a previous daily message are not repeated, and a late catch-up never produces a second digest for the same date. |

### 4.2 Module A — Earning opportunities

- Collect: remote job postings, freelance/contract gigs, paid bounties, grants and funded competitions
  with a monetary value.
- Extract: title, organisation, category, compensation (amount/range + currency), remote/onsite,
  location, eligibility, deadline, source URL.
- **Priority order** (highest first) for what the daily list should surface:
  1. small coding jobs and bug fixes that a 17-year-old can legally take and be paid for,
  2. website/small-build work,
  3. AI automation work,
  4. scraping/data-extraction tasks,
  5. testing / QA / bug-bounty style microtasks,
  6. competitions and hackathons with prizes the owner is eligible to enter,
  7. other legitimate microtasks and freelance gigs.
- Rank by: eligibility (hard gates in §3.1 pass), priority class above, compensation signal, recency,
  deadline proximity, source trust, effort-to-pay ratio.
- **Target 5–6 suitable opportunities per day when that many genuinely qualify.** Fewer is the correct
  output when fewer qualify. Results are **never invented, padded, duplicated or back-filled** with
  weak matches to reach a number; the message states how many qualified and why the count is low.
- Output: a short daily list with "why it matched", the pay basis, and the deadline in both calendars
  where relevant.
- Every item carries its three eligibility verdicts (`age`, `country`, `payment`) with a reason string.
- Explicitly excluded: unpaid "opportunities", MLM/referral schemes, crypto-yield offers, anything
  requiring payment to apply, anything requiring age/country misrepresentation, and anything a minor
  may not legally do.

### 4.3 Module B — Career-building opportunities

- Collect: internships, scholarships, fellowships, grants for study, conferences/CFPs, workshops,
  volunteering, open-source programmes, and (Nepal) public-service vacancy notices.
- Extract: type, organisation, eligibility, deadline, location/remote, cost (must distinguish *free*
  from *paid programme*), application URL.
- Rank by: career relevance, prestige/credibility signal, deadline urgency, eligibility fit.
- Output: a daily list with a one-line "why this matters" per item.

### 4.4 Module C — Daily news

- Collect: Nepali national news, world news, and technology/opportunity-relevant items from a curated
  source list (RSS preferred).
- Process: de-duplicate the same story across outlets, cluster, rank by importance and personal
  relevance, and produce a digest of a fixed maximum length.
- Output: sections (Nepal / World / Tech & Opportunity), each item ≤ 2 sentences, each linked.
- Language: Nepali sources may be summarised in English; the source language must be preserved on the
  item and the original headline kept verbatim. **[ASSUMPTION: English-first digest with Nepali
  headlines retained.]**
- Explicitly excluded: opinion/editorial as "news", entertainment gossip, unverified social posts.

### 4.5 Delivery surface

**Telegram bot (primary)**

| Command | Behaviour |
|---|---|
| `/start` | Register the owner chat and enable earning, career and news |
| `/help` | Command list |
| `/status` | Run, delivery and notification state per module |
| `/latest [earning\|career\|news]` | The latest stored briefing |
| `/stop`, `/resume` | Pause or restore daily pushes for all three modules |

- Daily push: one scheduled message per module (or one combined message), respecting per-chat
  subscription and a quiet-hours window (Nepal time).
- Message limits: 4096 characters per message — long digests must be split deterministically, with a
  link to the web view for the full list.

**Web dashboard (secondary)** — read-only list/detail views per module plus a manual "run now" trigger for
the owner. **[ASSUMPTION: manual trigger is dev-only and gated by the cron secret.]**

**JSON API** — `GET /api/items?module=…&limit=…` for the dashboard and future clients.

### 4.7 AI behaviour

- Optional, provider-independent: an LLM may improve summaries, classification, "why this matters",
  translations and question generation.
- Must be replaceable without touching module code, and must be switchable off at runtime.
- Must never be required for correctness or for any deliverable to exist.

## 5. Non-functional requirements

| ID | Requirement |
|---|---|
| N-1 | Total cost near zero: Vercel Hobby + Supabase free tier + Telegram (free) + optional LLM calls within a hard daily cap. |
| N-2 | Each daily run completes well inside the serverless limit; per-source work is chunked. |
| N-3 | Runs are unattended, idempotent, and self-healing after a missed day. |
| N-4 | All secrets live in environment variables; none in the repository, logs, or browser. |
| N-5 | Content is treated as untrusted (prompt injection, XSS-in-Telegram, SSRF). |
| N-6 | Sources are never abused: robots.txt and terms respected, fetch rate limited, backoff on errors. |
| N-7 | Failure isolation: one broken source degrades, one broken module stops only itself. |
| N-8 | The owner can see why an item was selected (source, score, matched reason). |
| N-9 | Devanagari text must round-trip correctly through DB, JSON, Telegram and the web view. |
| N-10 | The schema and module contracts allow adding a module without editing the other three. |

## 6. Data requirements (summary — full design in ARCHITECTURE.md §6)

Items are stored **once per canonical URL** (global identity) and linked to modules through
`item_modules`, so cross-module overlap is a membership, not a duplicate row (see correction in
ARCHITECTURE §6.1). Operation records (`runs`, `deliveries`, `ai_usage`) are keyed by the **Nepal date**
(`Asia/Kathmandu`, UTC+05:45) so a UTC-late cron invocation still belongs to the intended local day.

Sources must be **declarative and editable without code changes** (add a row, not a redeploy) wherever
the fetch method is generic (RSS/JSON/HTML-list). Items, module details, subscriptions, deliveries,
delivery attempts, AI usage and run records are persisted. Retention: kept indefinitely for items and study
progress; delivery and run logs pruned after 90 days **[ASSUMPTION]**.

## 7. Non-goals (explicitly out of scope for v1)

- Real-time or intra-day notifications; sub-hourly polling.
- Auto-applying to jobs, auto-submitting forms, or messaging recruiters.
- Scraping logged-in, paywalled, or CAPTCHA-protected content.
- Multi-user accounts, teams, billing, public directories, mobile apps.
- Chat-style free-form assistant over the whole corpus.
- Content authors' images, audio, or video processing.
- Guaranteed Nepali→English translation quality; translation is best-effort and labelled.
- Any claim of official affiliation with an employer or opportunity provider.

## 8. Assumptions to confirm

1. Single owner + at most a handful of opt-in chats; no auth system beyond a private access mechanism.
2. Free-tier deployment: Vercel **Hobby** (daily cron, once per day) and Supabase **free** (≈500 MB DB).
   If hourly freshness is required, the plan must change (Pro cron or an external scheduler).
3. English-first UI text; source headlines keep their original language.
4. Nepal time (UTC+05:45) is the calendar basis for "today"; storage and cron are UTC.
5. The LLM is optional and may remain unconfigured indefinitely.
6. Sources are public web pages and feeds; no licensed or paid data feeds.

## 9. Open questions (blocking only their own stage)

| # | Question | Blocks |
|---|---|---|
| Q1 | Which existing Supabase project/region is to be used? (No new project is to be created.) | Stage 2 (schema apply) |
| Q2 | ~~Which LLM provider/model?~~ **Not a blocker and not to be asked of the owner.** Decided: AI stays optional and provider-independent; `AI_ENABLED=false` is a supported production mode. A provider is configured later through env vars only, and any provider must pass the gateway contract without code changes. | — |
| Q3 | Telegram bot: create a new bot with @BotFather, or reuse one? | Stage 7 (webhook) |
| Q4 | Should the daily push be one combined message or four separate ones? | Stage 7 (delivery shape) |
| Q5 | Is the web dashboard in v1 scope, or Telegram-only first? | Stage 8 |
| Q6 | Preferred distribution of the news digest (headline count, with/without summary)? | Stage 4 |
