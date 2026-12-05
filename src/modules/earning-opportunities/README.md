# Module — Earning opportunities (`earning`)

**Question it answers:** *What can I earn from today?*

Status: **not implemented** (planned: Stage 6).

## Scope

Remote/onsite jobs with stated pay, freelance and contract gigs, paid bounties, grants with a monetary
value, and funded competitions with a prize.

## Rejected by rule

- "Unpaid" listings with no stated benefit
- Anything requiring an application fee
- MLM / referral / investment-yield offers
- Posts with no working application URL or no deadline

## Output

5–10 ranked items per day: title (linked), organisation, compensation with currency and period,
remote/location, deadline, and a one-line *why it scored*.

## Fields (detail table `earning_opportunities`)

`pay_min, pay_max, currency, pay_period (project|month|year|hour), is_remote, location, eligibility,
deadline`

## Notes

- Compensation parsing must distinguish "Rs 60,000/month" from "Rs 60,000 total" and from "USD 40/hour".
- Never convert currencies silently; store the stated currency and label any conversion.
