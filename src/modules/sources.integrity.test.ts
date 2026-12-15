import { describe, expect, it } from "vitest";

import { CAREER_SOURCES } from "@/modules/career-opportunities/sources";
import { NEWS_SOURCES } from "@/modules/daily-news/sources";
import { EARNING_SOURCES } from "@/modules/earning-opportunities/sources";

/**
 * Source configuration invariants.
 *
 * The 2026-12-08 review found documented-broken feeds still enabled. These tests
 * pin the outcome: a feed that cannot be read is disabled and says why in its own
 * notes, while sources that merely rate-limited or timed out stay enabled so their
 * real result is recorded by the next run.
 */

type Listable = {
  module: string;
  sources: readonly { key: string; name: string; url: string; isEnabled: boolean; notes: string }[];
};

const GROUPS: readonly Listable[] = [
  { module: "earning", sources: EARNING_SOURCES },
  { module: "career", sources: CAREER_SOURCES },
  { module: "news", sources: NEWS_SOURCES },
];

function find(module: string, key: string) {
  const group = GROUPS.find((entry) => entry.module === module);
  return group?.sources.find((source) => source.key === key);
}

describe("source lists", () => {
  it("has a unique key and an https URL per source", () => {
    for (const group of GROUPS) {
      const keys = group.sources.map((source) => source.key);
      expect(new Set(keys).size).toBe(keys.length);
      for (const source of group.sources) {
        expect(source.url.startsWith("https://")).toBe(true);
      }
    }
  });

  it("never leaves a definitively broken source enabled", () => {
    expect(find("career", "ngojobsnepal")?.isEnabled).toBe(false);
    expect(find("career", "psc-vacancies")?.isEnabled).toBe(false);
    expect(find("news", "kantipur")?.isEnabled).toBe(false);
    expect(find("news", "himalayan-times")?.isEnabled).toBe(false);
  });

  it("says why each disabled source is disabled", () => {
    for (const group of GROUPS) {
      for (const source of group.sources.filter((entry) => !entry.isEnabled)) {
        expect(source.notes.length).toBeGreaterThan(40);
        expect(source.notes).toMatch(/20\d\d-\d\d-\d\d/);
      }
    }
  });

  it("keeps sources that may work from the deployment network, with the observed failure recorded", () => {
    // Bot walls, rate limits and timeouts are not proof the publisher retired the
    // feed, so they stay enabled and the run records the real outcome.
    expect(find("earning", "devpost-hackathons")?.isEnabled).toBe(true);
    expect(find("earning", "devpost-hackathons")?.notes).toContain("403");
    expect(find("career", "reliefweb-jobs")?.isEnabled).toBe(true);
    expect(find("career", "reliefweb-jobs")?.notes).toContain("444");
    expect(find("career", "scholarshippositions")?.isEnabled).toBe(true);
    expect(find("news", "venturebeat-ai")?.isEnabled).toBe(true);
  });

  it("keeps the added earning sources enabled and on https", () => {
    for (const key of [
      "freelancer-hourly-projects",
      "freelancer-contests",
      "workingnomads-jobs",
      "weworkremotely-design",
    ]) {
      const source = find("earning", key);
      expect(source?.isEnabled).toBe(true);
      expect(source?.url.startsWith("https://")).toBe(true);
    }
  });

  it("replaces the unreadable Nepali feed with one that answers", () => {
    const setopati = find("news", "setopati");
    expect(setopati).toBeDefined();
    expect(setopati?.isEnabled).toBe(true);
    expect(setopati?.url).toBe("https://www.setopati.com/feed");
  });
});
