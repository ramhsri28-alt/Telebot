import { describe, expect, it } from "vitest";
import type { EligibilityFacts } from "@/core/eligibility";
import { selectBriefing, type SelectionCandidate } from "./index";

const NOW = new Date("2026-12-04T06:00:00.000Z");

const PASSING: EligibilityFacts = {
  minAge: 16,
  countryScope: "Worldwide remote",
  paymentMethods: ["esewa"],
};

const UNKNOWN: EligibilityFacts = { countryScope: "Remote", paymentMethods: [] };

function candidate(
  key: string,
  overrides: Partial<SelectionCandidate> & { facts?: EligibilityFacts } = {},
): SelectionCandidate {
  return {
    key,
    module: "earning",
    title: `Opportunity ${key}`,
    facts: PASSING,
    scoreInput: {
      priorityClass: "coding_micro",
      publishedAt: "2026-12-03T06:00:00.000Z",
      deadline: "2026-12-08",
      payMax: 5_000,
      trust: 70,
      keywordMatches: 2,
      isRemote: true,
    },
    ...overrides,
  };
}

describe("selectBriefing", () => {
  it("selects only fully eligible candidates, best score first", () => {
    const result = selectBriefing({
      owner: { age: 17, country: "NP" },
      now: NOW,
      candidates: [
        candidate("low", { scoreInput: { ...candidate("x").scoreInput, priorityClass: "other_paid" } }),
        candidate("high"),
      ],
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.selected.map((item) => item.key)).toEqual(["high", "low"]);
    expect(result.data.counts.qualified).toBe(2);
    expect(result.data.counts.ineligible).toBe(0);
  });

  it("excludes an ineligible item and says why, without padding", () => {
    const result = selectBriefing({
      owner: { age: 17, country: "NP" },
      now: NOW,
      candidates: [
        candidate("good"),
        candidate("adult-only", { facts: { ...PASSING, minAge: 18 } }),
        candidate("guardian-ok", { facts: { ...PASSING, minAge: 18, guardianAllowed: true } }),
      ],
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.data.selected).toHaveLength(1);
    expect(result.data.counts.ineligible).toBe(2);
    expect(result.data.rejected.every((item) => item.reason === "eligibility")).toBe(true);
    expect(result.data.notes[0]).toContain("1 qualified");
    expect(result.data.notes[0]).toContain("2 ineligible");
    expect(result.data.notes[0]).toContain("age");
    expect(result.data.notes[0]).toContain("Nothing was added");
  });

  it("keeps unknown eligibility out of the briefing and counts it separately", () => {
    const result = selectBriefing({
      owner: { age: 17, country: "NP" },
      now: NOW,
      candidates: [candidate("ok"), candidate("unclear", { facts: UNKNOWN })],
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.selected.map((item) => item.key)).toEqual(["ok"]);
    expect(result.data.counts.needsConfirmation).toBe(1);
    expect(result.data.counts.ineligible).toBe(0);
  });

  it("caps the briefing at twenty regardless of a larger requested limit", () => {
    const candidates = Array.from({ length: 25 }, (_, index) => candidate(`c${index}`));
    const result = selectBriefing({
      owner: { age: 17, country: "NP" },
      now: NOW,
      limit: 25,
      candidates,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.selected).toHaveLength(20);
    expect(result.data.counts.overLimit).toBe(5);
  });

  it("rejects candidates below the quality bar", () => {
    const result = selectBriefing({
      owner: { age: 17, country: "NP" },
      now: NOW,
      minScore: 100,
      candidates: [candidate("mediocre")],
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.selected).toHaveLength(0);
    expect(result.data.counts.belowQualityBar).toBe(1);
  });

  it("routes a flagged item to manual review rather than selecting it", () => {
    const result = selectBriefing({
      owner: { age: 17, country: "NP" },
      now: NOW,
      candidates: [candidate("flagged", { facts: { ...PASSING, manualReview: true } })],
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.selected).toHaveLength(0);
    expect(result.data.counts.manualReview).toBe(1);
  });

  it("returns no notes when the target count is met honestly", () => {
    const candidates = Array.from({ length: 5 }, (_, index) => candidate(`c${index}`));
    const result = selectBriefing({ owner: { age: 17, country: "NP" }, now: NOW, candidates });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.counts.qualified).toBe(5);
    expect(result.data.notes).toEqual([]);
  });

  it("refuses to select anything for an invalid owner profile", () => {
    const result = selectBriefing({
      owner: { age: Number.NaN, country: "NP" },
      now: NOW,
      candidates: [candidate("a")],
    });
    expect(result.ok).toBe(false);
  });
});
