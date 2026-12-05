---
name: nepal-opportunity-and-loksewa-research
description: Source, verify and present Nepal-specific content — Public Service Commission (Lok Sewa Aayog) vacancies and the Nayab Subba syllabus, Nepali job and scholarship boards, national news feeds, Nepali/English bilingual rendering, and the Bikram Sambat calendar. Use when adding a Nepali source, writing exam content, or deciding whether a claim is verified enough to publish.
---

# Nepal opportunity and Lok Sewa research

## Authority hierarchy (highest first)

1. **Official government / exam body** — Public Service Commission (Lok Sewa Aayog, `psc.gov.np`),
   Nepal Gazette, ministry sites, official university/scholarship notices.
2. **Established national media with feeds** — for news only, never for exam facts.
3. **Recognised job/scholarship portals** — for listings, where their terms permit feed access.
4. **Aggregators/social posts** — *leads only*, never published as facts.

If a claim is not verifiable at level 1–3, it is not published. Mark it `unverified` and drop it.

## Nayab Subba (नायब सुब्बा) — scope and honesty rules

- Target: **Nayab Subba, Non-Gazetted First Class**, general competition, PSC.
- **Never invent the syllabus.** In Stage 7, fetch the current official curriculum, store its URL and
  version, and transcribe topics from it. Until fetched, the topic tree is `PENDING_SYLLABUS`.
- Expected subject areas (verify, do not assume): General Knowledge & Contemporary Affairs, General
  Reasoning & IQ, Governance/Public Administration, Constitution & Law, Accounting & Budget,
  Office Management, Nepali language & grammar, English.
- **Never present generated text as a past paper.** `provenance` is mandatory:
  `official_paper` (only when the actual public text was retrieved, with `source_url`),
  `curated` (hand-written from a cited source), `generated_from_syllabus` (template/AI, labelled).
- Every question needs: subject, topic, 4 options, one correct index, and a short explanation.
- Ambiguous or contested answers are rejected, not hedged. One defensible answer only.
- Exam content is studied by the owner: an error is costly. Prefer fewer, verified questions over volume.

## Bilingual content rules

- Nepali means **Devanagari** (`नायब सुब्बा`), never romanised ("nayab subba") in the Nepali field.
- Keep separate fields: `stem_ne`, `stem_en`, `explanation_ne`, `explanation_en`. Never mix scripts in
  one field.
- If an English rendering does not exist, leave it `null` and render the Nepali only — **never**
  machine-translate and label it official.
- Exam items show both languages; news digests show the preferred language and keep the **source headline
  verbatim**.
- Numbers, currency and dates: `रु.`/`Rs.` consistently; a Nepali date is not a substitute for the
  Gregorian date in structured fields.

## Dates and calendars

- Store everything as UTC `timestamptz`; `date` columns are Gregorian (ISO).
- Nepal time is **UTC+05:45**. "Today" for the owner is computed in Nepal time; cron is UTC.
- Bikram Sambat (BS) is **display-only** (e.g. `2082-08-19 (२०८२ असार १९)`). Converting BS↔AD is
  table-driven and error-prone — use an explicit conversion table for the supported year range and
  label it approximate if it cannot be sourced. Never compute BS arithmetic by adding days.
- Deadlines: store the deadline as stated by the source; if only BS is given, store BS text in the
  display field and the converted AD date flagged `deadline_source: "converted"`.
- Nepali fiscal year runs Shrawan–Asar; budget/accounting questions may reference it. Do not restate it
  incorrectly.

## Nepali source notes

- Prefer RSS/Atom where offered; national outlets commonly publish feeds and change layout often.
- Government sites are frequently slow, occasionally down, and sometimes TLS-misconfigured — fail soft,
  retry next day, never cache a stale vacancy as current.
- Many job portals forbid scraping in their terms: record such sources as `kind: "manual"` and review by
  hand instead of building a fragile scraper.
- Vacancy notices are often PDFs. If PDF text extraction is unavailable, store the notice link and the
  deadline — do not guess fields from a filename.
- Verify eligibility terms (age, qualification, fee, deadline) against the notice itself; summarise,
  never infer.

## Opportunity quality rules (both opportunity modules)

- Reject: unpaid "opportunities" without stated benefit, application fees for a job, MLM/referral
  schemes, crypto-yield offers, "training" that is really a paid course, anything requiring payment to
  apply.
- Flag: paid programmes in the career module (`cost_type: "paid"`) so they never rank as free
  opportunities.
- Require a working application URL and a stated deadline; if either is missing, `status: "rejected"`.
- Prefer listings with a named organisation and a verifiable domain over anonymous posts.

## Verification checklist before an item is stored

- [ ] Source URL resolves and is the real notice (not a search page)
- [ ] Organisation named; domain matches the organisation
- [ ] Deadline present and not already past
- [ ] Compensation/cost stated or explicitly unknown (never guessed)
- [ ] Language field correct; Devanagari intact
- [ ] Exam content: provenance set and explanation written in both languages
- [ ] No claim that has no source behind it
