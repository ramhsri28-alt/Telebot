# Module — Career-building opportunities (`career`)

**Question it answers:** *What can move my career forward?*

Status: **not implemented** (planned: Stage 6).

## Scope

Internships, scholarships, fellowships, conferences and CFPs, workshops, volunteering, open-source
programmes, and public-service vacancy notices (Nepal).

## Distinctions that matter

- `cost_type`: `free` | `paid` | `stipend` — a paid programme is **flagged**, never ranked as if free.
- `opportunity_type` is explicit; a "conference" is not silently treated as a "job".
- Official/government notices rank above portal re-posts of the same notice.

## Output

5–10 ranked items per day with type, organisation, eligibility summary, deadline, cost type, and a
one-line *why this matters*.

## Fields (detail table `career_opportunities`)

`opportunity_type, organisation, eligibility, deadline, cost_type, is_remote, location`

## Notes

- Eligibility is summarised from the notice, never inferred.
- Deadlines stated in Bikram Sambat keep both the BS text and the converted AD date, flagged
  `deadline_source: "converted"`.
