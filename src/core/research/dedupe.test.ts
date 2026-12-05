import { describe, expect, it } from "vitest";
import { dedupeCandidates, mergedCandidateCount, type DedupeCandidate } from "./dedupe";

const DAY = "2026-12-04T06:00:00.000Z";

function candidate(overrides: Partial<DedupeCandidate> & { identityKey: string }): DedupeCandidate {
  return {
    module: "earning",
    title: "Fix a small React bug",
    publishedAt: DAY,
    ...overrides,
  };
}

describe("dedupeCandidates", () => {
  it("folds the same identity key and keeps every module membership", () => {
    const groups = dedupeCandidates([
      candidate({ identityKey: "hash-a", module: "earning" }),
      candidate({ identityKey: "hash-a", module: "career" }),
    ]);

    expect(groups).toHaveLength(1);
    expect(groups[0]?.modules).toEqual(["earning", "career"]);
    expect(groups[0]?.members).toHaveLength(2);
    expect(groups[0]?.matchedBy).toBe("identity");
  });

  it("merges near-identical titles inside the same module", () => {
    const groups = dedupeCandidates([
      candidate({ identityKey: "hash-a", title: "Remote junior React developer needed", module: "earning" }),
      candidate({ identityKey: "hash-b", title: "Remote junior React developer needed!", module: "earning" }),
    ]);

    expect(groups).toHaveLength(1);
    expect(groups[0]?.matchedBy).toBe("similar_title");
    expect(groups[0]?.modules).toEqual(["earning"]);
  });

  it("never merges the same title across modules without a shared identity", () => {
    // A title is not proof of identity: two different openings can be worded
    // identically. Cross-module membership must come from a shared canonical URL.
    const groups = dedupeCandidates([
      candidate({ identityKey: "hash-a", title: "Remote junior React developer needed", module: "earning" }),
      candidate({ identityKey: "hash-b", title: "Remote junior React developer needed!", module: "career" }),
    ]);

    expect(groups).toHaveLength(2);
    expect(groups[0]?.modules).toEqual(["earning"]);
    expect(groups[1]?.modules).toEqual(["career"]);
    expect(mergedCandidateCount(groups)).toBe(0);
  });

  it("registers every folded identity key so a repeat cannot start a new group", () => {
    const groups = dedupeCandidates([
      candidate({ identityKey: "hash-a", title: "Remote junior React developer needed" }),
      candidate({ identityKey: "hash-b", title: "Remote junior React developer needed!" }),
      // The folded key appears again: it must resolve to the existing group.
      candidate({ identityKey: "hash-b", title: "Completely unrelated headline about grants" }),
    ]);

    expect(groups).toHaveLength(1);
    expect(groups[0]?.members).toHaveLength(3);
    expect(mergedCandidateCount(groups)).toBe(2);
  });

  it("merges similar titles inside the approved seven-day window", () => {
    const sixDays = dedupeCandidates([
      candidate({ identityKey: "hash-a", publishedAt: "2026-11-28T06:00:00.000Z" }),
      candidate({ identityKey: "hash-b", publishedAt: "2026-12-04T06:00:00.000Z" }),
    ]);
    expect(sixDays).toHaveLength(1);

    const eightDays = dedupeCandidates([
      candidate({ identityKey: "hash-a", publishedAt: "2026-11-26T06:00:00.000Z" }),
      candidate({ identityKey: "hash-b", publishedAt: "2026-12-04T06:00:00.000Z" }),
    ]);
    expect(eightDays).toHaveLength(2);
  });

  it("keeps every identity key of a group registered across modules", () => {
    const groups = dedupeCandidates([
      candidate({ identityKey: "hash-a", module: "earning" }),
      candidate({ identityKey: "hash-a", module: "career" }),
      candidate({ identityKey: "hash-a", module: "earning", title: "A different headline entirely" }),
    ]);

    expect(groups).toHaveLength(1);
    expect(groups[0]?.modules).toEqual(["earning", "career"]);
    expect(groups[0]?.members).toHaveLength(3);
  });

  it("keeps genuinely different stories apart", () => {
    const groups = dedupeCandidates([
      candidate({ identityKey: "hash-a", title: "Nepal budget announced for fiscal year" }),
      candidate({ identityKey: "hash-b", title: "New scholarship for computer science students" }),
    ]);

    expect(groups).toHaveLength(2);
    expect(mergedCandidateCount(groups)).toBe(0);
  });

  it("does not merge similar titles published far apart", () => {
    const groups = dedupeCandidates([
      candidate({ identityKey: "hash-a", publishedAt: "2026-11-01T06:00:00.000Z" }),
      candidate({ identityKey: "hash-b", publishedAt: "2026-12-04T06:00:00.000Z" }),
    ]);

    expect(groups).toHaveLength(2);
  });

  it("merges when one side has no date, rather than missing a real duplicate", () => {
    const groups = dedupeCandidates([
      candidate({ identityKey: "hash-a", publishedAt: null }),
      candidate({ identityKey: "hash-b", publishedAt: DAY }),
    ]);

    expect(groups).toHaveLength(1);
  });

  it("reports how many candidates were folded away", () => {
    const groups = dedupeCandidates([
      candidate({ identityKey: "hash-a", module: "earning" }),
      candidate({ identityKey: "hash-a", module: "career" }),
      candidate({ identityKey: "hash-b", title: "Completely different headline about scholarships" }),
    ]);

    expect(groups).toHaveLength(2);
    expect(mergedCandidateCount(groups)).toBe(1);
  });

  it("is order-stable for the primary member", () => {
    const first = dedupeCandidates([
      candidate({ identityKey: "hash-a", module: "earning" }),
      candidate({ identityKey: "hash-a", module: "career" }),
    ]);
    expect(first[0]?.primary.module).toBe("earning");
  });
});
