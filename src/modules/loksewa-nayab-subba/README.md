# Module — Nayab Subba Lok Sewa preparation (`loksewa`)

**Question it answers:** *What should I study today?*

Status: **not implemented** (planned: Stage 7). Bilingual: नेपाली + English.

## Target

**Nayab Subba (नायब सुब्बा)** — Non-Gazetted First Class, general competition, Public Service
Commission (Lok Sewa Aayog).

## Honesty rules (non-negotiable)

- The syllabus must be **fetched from the official PSC curriculum** and stored with its URL/version.
  Until then the topic tree is `PENDING_SYLLABUS`. Never reconstruct it from memory.
- `provenance` is mandatory on every question:
  `official_paper` (real public text retrieved, with `source_url`) · `curated` (hand-written from a cited
  source) · `generated_from_syllabus` (template/AI, **labelled in the message**).
- Generated questions are never presented as past papers.
- One defensible answer only. Ambiguous items are rejected.
- Nepali = Devanagari, in its own fields (`stem_ne`, `explanation_ne`); never romanised, never mixed.

## Daily set

1. Due reviews first (spaced repetition: 1 / 3 / 7 / 21 days).
2. Then new questions weighted toward weak topics (`loksewa_attempts` accuracy per topic).
3. 5–10 items, each with 4 options, answer and a short bilingual explanation.

## Tables

`loksewa_topics`, `loksewa_questions`, `loksewa_attempts`, `loksewa_reviews`
(see `docs/ARCHITECTURE.md` §6.1).

## Telegram interaction

`/quiz` serves an inline-keyboard question; a tap records the attempt once (unique per chat+question),
reveals the answer and explanation, and schedules the next review. `/progress` shows accuracy per topic.
