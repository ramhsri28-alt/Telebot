import { describe, expect, it } from "vitest";
import { DEFAULT_WEIGHTS, compareRanked, scoreItem, type ScoreInput } from "./scoring";

const NOW = new Date("2026-12-04T06:00:00.000Z");

function base(overrides: Partial<ScoreInput> = {}): ScoreInput {
  return {
    priorityClass: "coding_micro",
    publishedAt: "2026-12-03T06:00:00.000Z",
    deadline: "2026-12-08",
    payMax: 5_000,
    trust: 70,
    keywordMatches: 2,
    isRemote: true,
    now: NOW,
    ...overrides,
  };
}

describe("scoreItem", () => {
  it("is deterministic for identical inputs", () => {
    expect(scoreItem(base())).toEqual(scoreItem(base()));
  });

  it("ranks the owner's preferred work above generic paid work", () => {
    const coding = scoreItem(base({ priorityClass: "coding_micro" })).score;
    const other = scoreItem(base({ priorityClass: "other_paid" })).score;
    expect(coding).toBeGreaterThan(other);
  });

  it("prefers a deadline that is close but not immediate", () => {
    const soon = scoreItem(base({ deadline: "2026-12-08" })).score;
    const distant = scoreItem(base({ deadline: "2027-02-01" })).score;
    const past = scoreItem(base({ deadline: "2026-12-01" })).score;
    expect(soon).toBeGreaterThan(distant);
    expect(distant).toBeGreaterThan(past);
  });

  it("rewards freshness and never penalises a future date into a negative", () => {
    const fresh = scoreItem(base({ publishedAt: "2026-12-04T05:00:00.000Z" })).score;
    const old = scoreItem(base({ publishedAt: "2026-11-01T05:00:00.000Z" })).score;
    expect(fresh).toBeGreaterThan(old);

    const future = scoreItem(base({ publishedAt: "2026-12-20T05:00:00.000Z" }));
    expect(future.breakdown.recency).toBe(1);
    expect(future.score).toBeGreaterThan(0);
  });

  it("increases monotonically with stated pay", () => {
    const low = scoreItem(base({ payMax: 500 })).score;
    const mid = scoreItem(base({ payMax: 5_000 })).score;
    const high = scoreItem(base({ payMax: 200_000 })).score;
    expect(mid).toBeGreaterThan(low);
    expect(high).toBeGreaterThan(mid);
  });

  it("falls back to neutral components when facts are missing", () => {
    const bare = scoreItem({ now: NOW });
    expect(bare.score).toBeGreaterThan(0);
    expect(bare.score).toBeLessThanOrEqual(100);
    expect(bare.breakdown.priority).toBe(0.4);
  });

  it("returns zero when every weight is zero instead of dividing by zero", () => {
    const zero = {
      priority: 0,
      recency: 0,
      deadline: 0,
      compensation: 0,
      trust: 0,
      keywords: 0,
      remote: 0,
    };
    expect(scoreItem(base(), zero)).toEqual({
      score: 0,
      breakdown: scoreItem(base()).breakdown,
    });
  });

  it("keeps the documented default weights balanced", () => {
    const total = Object.values(DEFAULT_WEIGHTS).reduce((sum, value) => sum + value, 0);
    expect(total).toBeCloseTo(1, 5);
  });
});

describe("compareRanked", () => {
  it("orders by score, then soonest deadline, then newest, then key", () => {
    const items = [
      { key: "b", score: 80, deadline: "2026-12-10", publishedAt: "2026-12-03T00:00:00Z" },
      { key: "a", score: 80, deadline: "2026-12-08", publishedAt: "2026-12-03T00:00:00Z" },
      { key: "c", score: 90, deadline: null, publishedAt: null },
      { key: "d", score: 80, deadline: "2026-12-08", publishedAt: "2026-12-04T00:00:00Z" },
    ];

    expect([...items].sort(compareRanked).map((item) => item.key)).toEqual(["c", "d", "a", "b"]);
  });

  it("is stable for fully equal items", () => {
    const a = { key: "a", score: 50 };
    const b = { key: "b", score: 50 };
    expect(compareRanked(a, b)).toBeLessThan(0);
    expect(compareRanked(a, a)).toBe(0);
  });
});
