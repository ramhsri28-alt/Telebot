import { describe, expect, it } from "vitest";

import type { OwnerProfile } from "@/core/eligibility";
import { TEST_NOW } from "@/core/telegram/testing";

import type { RawEarningItem } from "./contract";
import {
  classifyPriority,
  eligibilityFactsFor,
  enrichCollected,
  parseCompensation,
  parseDeadline,
  parsePeriod,
  rejectionOf,
} from "./enrich";

const OWNER: OwnerProfile = { age: 17, country: "NP" };
const TODAY = "2026-12-05";

let sequence = 0;

function raw(overrides: Partial<RawEarningItem> = {}): RawEarningItem {
  sequence += 1;
  return {
    sourceKey: "test-source",
    sourceName: "Test source",
    sourceUrl: "https://example.com/feed",
    trust: 70,
    url: `https://example.com/jobs/${sequence}`,
    title: `Small React bug fix needed (${sequence})`,
    summary:
      "Fix a bug in our React app. Remote and worldwide. Pays Rs 5,000 per project by bank transfer.",
    publishedAt: "2026-12-04T00:00:00.000Z",
    externalId: null,
    tags: [],
    language: "en",
    platformMinAge: 16,
    platformRequiresAdult: null,
    ...overrides,
  };
}

describe("parseCompensation", () => {
  it("reads a stated range with currency and period", () => {
    expect(
      parseCompensation("Pays Rs 5,000–10,000 per project via bank transfer."),
    ).toEqual({ min: 5_000, max: 10_000, currency: "NPR", period: "project" });
  });

  it("reads an hourly rate and a trailing currency code", () => {
    expect(parseCompensation("Rate: $40/hr for small fixes")).toEqual({
      min: 40,
      max: 40,
      currency: "USD",
      period: "hour",
    });
    expect(parseCompensation("Salary: 60,000 NPR per month")).toMatchObject({
      min: 60_000,
      max: 60_000,
      currency: "NPR",
      period: "month",
    });
  });

  it("understands shorthand amounts", () => {
    expect(parseCompensation("Budget: USD 2k for the whole project")).toMatchObject({
      min: 2_000,
      max: 2_000,
      currency: "USD",
    });
  });

  it("never invents an amount when the source states none", () => {
    expect(parseCompensation("Competitive salary, 3 years of experience required")).toEqual({
      min: null,
      max: null,
      currency: null,
      period: null,
    });
    expect(parseCompensation("Remote React developer")).toEqual({
      min: null,
      max: null,
      currency: null,
      period: null,
    });
  });

  it("does not treat a year as money", () => {
    expect(parseCompensation("Founded 2019, hiring now. USD")).toMatchObject({ min: null, max: null });
  });
});

describe("parsePeriod", () => {
  it("distinguishes the supported periods", () => {
    expect(parsePeriod("paid hourly")).toBe("hour");
    expect(parsePeriod("per month")).toBe("month");
    expect(parsePeriod("annual salary")).toBe("year");
    expect(parsePeriod("fixed price for the project")).toBe("project");
    expect(parsePeriod("paid")).toBeNull();
  });
});

describe("parseDeadline", () => {
  it("reads a date only when the text marks it as a deadline", () => {
    expect(parseDeadline("Deadline: 2026-01-15")).toBe("2026-01-15");
    expect(parseDeadline("Applications close 31 December 2026")).toBe("2026-12-31");
    expect(parseDeadline("Apply by 15 Jan 2026 — remote work")).toBe("2026-01-15");
  });

  it("ignores dates that are not deadlines", () => {
    expect(parseDeadline("Posted 2026-12-01. Remote worldwide.")).toBeNull();
    expect(parseDeadline("No date here at all")).toBeNull();
  });

  it("rejects a calendar date that does not exist", () => {
    expect(parseDeadline("Deadline: 2026-02-31")).toBeNull();
  });
});

describe("classifyPriority", () => {
  it("follows the requirements' priority order", () => {
    expect(classifyPriority("Quick bug fix in a small script")).toBe("coding_micro");
    expect(classifyPriority("Build a landing page for our shop")).toBe("website_build");
    expect(classifyPriority("Set up an AI chatbot automation")).toBe("ai_automation");
    expect(classifyPriority("Need a scraper for a product list")).toBe("scraping");
    expect(classifyPriority("Manual QA testing for a mobile app")).toBe("testing_qa");
    expect(classifyPriority("Join our hackathon and win a prize")).toBe("competition");
    expect(classifyPriority("Data entry work, 20 hours")).toBe("other_paid");
  });

  it("prefers the coding class when two classes match", () => {
    expect(classifyPriority("Fix a bug on our AI chatbot")).toBe("coding_micro");
  });
});

describe("rejectionOf", () => {
  const base = { text: "Paid remote work", pay: { min: 100, max: 100, currency: "USD", period: "hour" as const }, deadline: null, todayKey: TODAY };

  it("rejects schemes, fees and unpaid listings", () => {
    expect(
      rejectionOf({ ...base, text: "Guaranteed returns with our crypto yield plan" }),
    ).toBe("prohibited_scheme");
    expect(
      rejectionOf({ ...base, text: "A small registration fee is required to start" }),
    ).toBe("application_fee_required");
    expect(
      rejectionOf({
        ...base,
        text: "This is an unpaid internship",
        pay: { min: null, max: null, currency: null, period: null },
      }),
    ).toBe("uncompensated");
  });

  it("rejects an expired deadline but keeps paid work with no deadline", () => {
    expect(rejectionOf({ ...base, deadline: "2026-12-01" })).toBe("expired_deadline");
    expect(rejectionOf({ ...base, deadline: "2026-12-20" })).toBeNull();
    expect(rejectionOf(base)).toBeNull();
  });

  it("does not reject a paid listing that merely mentions volunteering", () => {
    expect(
      rejectionOf({
        ...base,
        text: "Paid contract work; we do not use volunteers. Pays $30/hour.",
      }),
    ).toBeNull();
  });

  it("rejects adult industries, degrees, 5+ years, clearance, work authorization and on-site roles", () => {
    expect(rejectionOf({ ...base, text: "Online casino support agent, paid hourly" })).toBe(
      "prohibited_industry",
    );
    expect(rejectionOf({ ...base, text: "Adult content moderator, paid hourly" })).toBe(
      "prohibited_industry",
    );
    expect(rejectionOf({ ...base, text: "Bachelor's degree required. Pays $30/hour." })).toBe(
      "degree_required",
    );
    expect(
      rejectionOf({ ...base, text: "Requires 5+ years of professional experience. Pays $30/hour." }),
    ).toBe("experience_required");
    expect(
      rejectionOf({ ...base, text: "Active security clearance required. Pays $30/hour." }),
    ).toBe("clearance_required");
    expect(
      rejectionOf({ ...base, text: "Must have work authorization required. Pays $30/hour." }),
    ).toBe("work_authorization_required");
    expect(rejectionOf({ ...base, text: "On-site office job in Kathmandu. Pays $30/hour." })).toBe(
      "onsite_only",
    );
    expect(
      rejectionOf({ ...base, text: "Remote or on-site role. Pays $30/hour." }),
    ).toBeNull();
  });

  it("rejects scam requests, fees, messaging-only contact and stale listings", () => {
    expect(
      rejectionOf({ ...base, text: "Share your bank details to start. Pays $30/hour." }),
    ).toBe("scam_request");
    expect(
      rejectionOf({ ...base, text: "Contact us on Telegram only. Pays $30/hour." }),
    ).toBe("scam_request");
    expect(
      rejectionOf({ ...base, text: "Processing fee required to release payment. Pays $30/hour." }),
    ).toBe("application_fee_required");
    expect(rejectionOf({ ...base, text: "Pay in bitcoin to get started. Pays $30/hour." })).toBe(
      "scam_request",
    );
    expect(
      rejectionOf({ ...base, text: "Share your seed phrase or recovery phrase to verify. Pays $30/hour." }),
    ).toBe("scam_request");
    expect(
      rejectionOf({ ...base, text: "The training kit is required before you start. Pays $30/hour." }),
    ).toBe("application_fee_required");
    expect(rejectionOf({ ...base, publishedAt: "2026-11-15T00:00:00.000Z" })).toBe("stale_listing");
    expect(
      rejectionOf({ ...base, publishedAt: "2026-11-25T00:00:00.000Z" }),
    ).toBeNull();
  });
});

describe("eligibilityFactsFor", () => {
  it("reads stated country scope, payout routes and age", () => {
    const facts = eligibilityFactsFor({
      text: "Remote worldwide. Must be 18. Pay via eSewa or bank transfer in Nepal.",
      platformMinAge: null,
      platformRequiresAdult: null,
    });

    expect(facts.countryScope).toBe("worldwide");
    expect(facts.minAge).toBe(18);
    expect(facts.requiresAge18).toBe(true);
    expect(facts.paymentMethods).toContain("esewa");
    expect(facts.paymentMethods).toContain("bank_np");
  });

  it("maps a single-country posting to a stated restriction", () => {
    const facts = eligibilityFactsFor({
      text: "This role is open to United States candidates.",
      platformMinAge: null,
      platformRequiresAdult: null,
    });
    expect(facts.countryScope).toBe("United States only");
  });

  it("leaves silence as silence", () => {
    const facts = eligibilityFactsFor({
      text: "Senior engineer needed.",
      platformMinAge: null,
      platformRequiresAdult: null,
    });
    expect(facts.minAge).toBeNull();
    expect(facts.countryScope).toBeNull();
    expect(facts.paymentMethods).toEqual([]);
    expect(facts.guardianAllowed).toBeNull();
  });

  it("records guardian permission only when the text states it", () => {
    const facts = eligibilityFactsFor({
      text: "Applicants under 18 may apply with parental consent and a guardian-held account.",
      platformMinAge: 16,
      platformRequiresAdult: null,
    });
    expect(facts.guardianAllowed).toBe(true);
    expect(facts.guardianRequired).toBe(true);
  });

  it("takes the platform's own 18+ rule from the source definition", () => {
    const facts = eligibilityFactsFor({
      text: "Small tasks available.",
      platformMinAge: null,
      platformRequiresAdult: true,
    });
    expect(facts.requiresAge18).toBe(true);
  });
});

describe("enrichCollected", () => {
  it("collapses duplicates and keeps one item per canonical URL", () => {
    const first = raw({ url: "https://example.com/jobs/1?utm_source=feed" });
    const second = raw({
      url: "https://example.com/jobs/1",
      title: "A completely different headline about the same posting",
    });

    const result = enrichCollected({ items: [first, second], owner: OWNER, now: TEST_NOW });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.data.items).toHaveLength(1);
    expect(result.data.counts.duplicates).toBe(1);
    expect(result.data.items[0]?.canonicalUrl).toBe("https://example.com/jobs/1");
  });

  it("drops a listing whose URL cannot be canonicalised", () => {
    const result = enrichCollected({
      items: [raw({ url: "ftp://example.com/job" })],
      owner: OWNER,
      now: TEST_NOW,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.items).toHaveLength(0);
    expect(result.data.counts.invalid).toBe(1);
  });

  it("marks an 18+ restriction ineligible and never qualifies it", () => {
    const result = enrichCollected({
      items: [
        raw({
          platformMinAge: null,
          summary:
            "Must be 18 or older. Remote worldwide. Pays USD 50 per hour by bank transfer.",
        }),
      ],
      owner: OWNER,
      now: TEST_NOW,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const item = result.data.items[0];
    expect(item?.eligibilityStatus).toBe("ineligible");
    expect(item?.verdicts.find((verdict) => verdict.gate === "age")?.verdict).toBe("fail");
    expect(result.data.counts.qualified).toBe(0);
    expect(result.data.counts.ineligible).toBe(1);
  });

  it("fails the payment gate when the only payout route is unusable from Nepal", () => {
    const result = enrichCollected({
      items: [
        raw({
          summary: "Remote worldwide. $25/hour. Payment by PayPal only.",
        }),
      ],
      owner: OWNER,
      now: TEST_NOW,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const item = result.data.items[0];
    expect(item?.verdicts.find((verdict) => verdict.gate === "payment")?.verdict).toBe("fail");
    expect(result.data.counts.qualified).toBe(0);
  });

  it("treats an unstated country scope as needs_confirmation, not a pass", () => {
    const result = enrichCollected({
      items: [
        raw({
          summary: "Junior developer wanted. Rs 8,000 per project by bank transfer.",
        }),
      ],
      owner: OWNER,
      now: TEST_NOW,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const item = result.data.items[0];
    expect(item?.eligibilityStatus).toBe("needs_confirmation");
    expect(item?.verdicts.find((verdict) => verdict.gate === "country")?.verdict).toBe("unknown");
    expect(result.data.counts.qualified).toBe(1);
  });

  it("keeps a listing with no stated pay but still records the nulls", () => {
    const result = enrichCollected({
      items: [
        raw({
          summary: "Fix a small bug. Remote, worldwide. Payment by bank transfer.",
        }),
      ],
      owner: OWNER,
      now: TEST_NOW,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const item = result.data.items[0];
    expect(item?.pay).toEqual({ min: null, max: null, currency: null, period: null });
    expect(item?.eligibilityStatus).toBe("directly_eligible");
    expect(result.data.counts.qualified).toBe(1);
  });

  it("marks an expired deadline without deleting the item", () => {
    const result = enrichCollected({
      items: [
        raw({
          summary:
            "Fix a bug. Remote worldwide. Pays Rs 5,000 per project by bank transfer. Deadline: 2026-12-01",
        }),
      ],
      owner: OWNER,
      now: TEST_NOW,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const item = result.data.items[0];
    expect(item?.deadline).toBe("2026-12-01");
    expect(item?.status).toBe("expired");
    expect(item?.rejectionReason).toBe("expired_deadline");
    expect(result.data.counts.expired).toBe(1);
    expect(result.data.counts.qualified).toBe(0);
  });

  it("ranks the priority class before anything else", () => {
    const coding = raw({
      title: "Small bug fix in a React form",
      summary: "Fix a bug. Remote worldwide. Rs 3,000 per project by bank transfer.",
      publishedAt: "2026-12-02T00:00:00.000Z",
    });
    const other = raw({
      title: "Data entry assistant for product catalogue",
      summary: "Enter data. Remote worldwide. Rs 30,000 per month by bank transfer.",
      publishedAt: "2026-12-04T23:00:00.000Z",
    });

    const result = enrichCollected({ items: [other, coding], owner: OWNER, now: TEST_NOW });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.data.counts.qualified).toBe(2);
    expect(result.data.items[0]?.priorityClass).toBe("coding_micro");
    expect(result.data.items[0]?.score).toBeGreaterThan(result.data.items[1]?.score ?? 0);
  });

  it("respects the daily limit without padding", () => {
    // Deliberately distinct headlines: identical wording would (correctly) be
    // de-duplicated as the same posting, which is not what this test measures.
    const headlines = [
      "Repair a React form bug",
      "Fix Vue router issue",
      "Patch Svelte store bug",
      "Correct Angular pipe error",
      "Resolve Django view bug",
      "Repair Laravel route bug",
      "Fix Flask endpoint bug",
      "Patch Rails background job",
      "Correct Symfony console bug",
      "Design a logo",
      "Write product descriptions",
      "Translate a menu",
      "Edit a video",
      "Test a mobile app",
      "Scrape a price list",
    ];

    const many = headlines.map((title, index) =>
      raw({
        title,
        summary: `Small paid task. Remote worldwide. Rs ${4_000 + index * 500} per project by bank transfer.`,
      }),
    );

    const result = enrichCollected({ items: many, owner: OWNER, now: TEST_NOW });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.data.items).toHaveLength(15);
    expect(result.data.counts.qualified).toBe(12);
    expect(result.data.counts.actionable).toBe(15);
  });

  it("excludes every 18+ wording for an owner under 18", () => {
    const phrases = [
      "Must be 18 or older. Remote worldwide. Pays $20/hour by bank transfer.",
      "Applicants must be 18 years of age. Remote worldwide. Pays $20/hour by bank transfer.",
      "18+ only. Remote worldwide. Pays $20/hour by bank transfer.",
      "Open to adults only. Remote worldwide. Pays $20/hour by bank transfer.",
      "Candidates should be 18 years old. Remote worldwide. Pays $20/hour by bank transfer.",
      "Must be eighteen or older. Remote worldwide. Pays $20/hour by bank transfer.",
    ];

    for (const summary of phrases) {
      const result = enrichCollected({
        items: [raw({ platformMinAge: null, summary })],
        owner: OWNER,
        now: TEST_NOW,
      });

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.data.items[0]?.eligibilityStatus).toBe("ineligible");
      expect(result.data.items[0]?.verdicts.find((verdict) => verdict.gate === "age")?.verdict).toBe("fail");
      expect(result.data.counts.qualified).toBe(0);
    }
  });

  it("uses the structured pay from the source before text parsing", () => {
    const result = enrichCollected({
      items: [
        raw({
          summary: "Small design task. Remote worldwide. Bank transfer.",
          payHint: { min: 250, max: 750, currency: "USD", period: "project" },
        }),
      ],
      owner: OWNER,
      now: TEST_NOW,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.items[0]?.pay).toEqual({
      min: 250,
      max: 750,
      currency: "USD",
      period: "project",
    });
  });

  it("drops a stale listing and keeps a fresh one", () => {
    const stale = raw({
      publishedAt: "2026-11-15T00:00:00.000Z",
      title: "Small React bug fix from last month",
      summary: "Fix a bug. Remote worldwide. Pays Rs 5,000 per project by bank transfer.",
    });
    const fresh = raw({
      publishedAt: "2026-12-04T00:00:00.000Z",
      title: "Small React bug fix from this week",
      summary: "Fix a bug. Remote worldwide. Pays Rs 5,000 per project by bank transfer.",
    });

    const result = enrichCollected({ items: [stale, fresh], owner: OWNER, now: TEST_NOW });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const staleItem = result.data.items.find((item) => item.title.includes("last month"));
    expect(staleItem?.rejectionReason).toBe("stale_listing");
    expect(staleItem?.status).toBe("expired");
    expect(result.data.counts.expired).toBe(1);
    expect(result.data.counts.qualified).toBe(1);
  });

  it("fails the country gate for more country-only and work-authorization wordings", () => {
    for (const text of [
      "Open to Singapore citizens only. Pays $20/hour by bank transfer.",
      "Applicants must be authorized to work in Canada. Pays $20/hour by bank transfer.",
      "Citizens of Japan only. Pays $20/hour by bank transfer.",
    ]) {
      const result = enrichCollected({
        items: [raw({ summary: text })],
        owner: OWNER,
        now: TEST_NOW,
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.data.items[0]?.eligibilityStatus).toBe("ineligible");
      expect(
        result.data.items[0]?.verdicts.find((verdict) => verdict.gate === "country")?.verdict,
      ).toBe("fail");
    }
  });

  it("rejects a senior-level role by its title", () => {
    const result = enrichCollected({
      items: [raw({ title: "Senior React developer needed" })],
      owner: OWNER,
      now: TEST_NOW,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.items[0]?.rejectionReason).toBe("seniority_mismatch");
    expect(result.data.counts.qualified).toBe(0);
  });

  it("keeps a bare country mention from becoming a restriction", () => {
    const facts = eligibilityFactsFor({
      text: "Our team is based in the US and we hire worldwide. Remote role.",
      platformMinAge: null,
      platformRequiresAdult: null,
    });
    expect(facts.countryScope).toBe("worldwide");
  });

  it("rejects a scheme before it can be scored", () => {
    const result = enrichCollected({
      items: [
        raw({
          title: "Guaranteed passive income crypto plan",
          summary: "Guaranteed returns. Remote worldwide. USD 500 per month by bank transfer.",
        }),
      ],
      owner: OWNER,
      now: TEST_NOW,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.items[0]?.status).toBe("rejected");
    expect(result.data.items[0]?.rejectionReason).toBe("prohibited_scheme");
    expect(result.data.counts.qualified).toBe(0);
  });
});
