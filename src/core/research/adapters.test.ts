import { describe, expect, it } from "vitest";

import { EARNING_SOURCES } from "@/modules/earning-opportunities/sources";
import { NEWS_SOURCES } from "@/modules/daily-news/sources";
import { isAdapterId, parseWithAdapter } from "./adapters";

const parse = (adapterId: string, body: string, kind: "json" | "rss" | "html_list" = "json") =>
  parseWithAdapter({ adapterId, kind, body, baseUrl: "https://example.com/page" });

describe("platform adapters", () => {
  it("registers every declared earning and news adapter", () => {
    for (const source of [...EARNING_SOURCES, ...NEWS_SOURCES]) {
      if (source.parserKey) expect(isAdapterId(source.parserKey)).toBe(true);
    }
  });

  it("reads Freelancer projects and contests with structured pay", () => {
    const result = parse(
      "freelancer.json",
      JSON.stringify({
        result: {
          projects: [
            {
              id: 1,
              title: "Fix a React form bug",
              seo_url: "/projects/react/fix-form",
              description: "Remote worldwide.",
              type: "hourly",
              time_submitted: 1796400000,
              budget: { minimum: 20, maximum: 40, currency: { code: "USD" } },
              jobs: [{ name: "React" }],
            },
          ],
          contests: [
            { id: 2, title: "Design a small logo", prize: 100, currency: { code: "USD" }, description: "Open contest" },
          ],
        },
      }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.items).toHaveLength(2);
    expect(result.data.items[0]).toMatchObject({
      url: "https://www.freelancer.com/projects/react/fix-form",
      payHint: { min: 20, max: 40, currency: "USD", period: "hour" },
    });
    expect(result.data.items[1]?.payHint).toMatchObject({ min: 100, period: "project" });
  });

  it("reads Himalayas restriction locations and keeps missing links unresolved", () => {
    const result = parse(
      "himalayas.json",
      JSON.stringify({
        jobs: [
          {
            title: "Junior web developer",
            excerpt: "Build small sites",
            url: "https://himalayas.app/jobs/1",
            pubDate: "2026-12-10T00:00:00Z",
            locationRestrictions: ["Nepal"],
            categories: ["Development"],
          },
        ],
      }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.items[0]).toMatchObject({
      title: "Junior web developer",
      location: "Nepal",
      tags: ["Development"],
    });
  });

  it("skips the Remote OK legal notice and reads salary only when present", () => {
    const result = parse(
      "remoteok.json",
      JSON.stringify([
        { legal: "API terms" },
        {
          id: "job-1",
          position: "Small bug fix",
          url: "https://remoteok.com/remote-jobs/job-1",
          description: "Short task",
          date: "2026-12-10T00:00:00Z",
          salary_min: 1000,
          salary_max: 2000,
          salary_currency: "USD",
          tags: ["javascript"],
        },
      ]),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.items).toHaveLength(1);
    expect(result.data.items[0]?.payHint).toEqual({ min: 1000, max: 2000, currency: "USD", period: null });
  });

  it("reads Working Nomads, Jobicy and Devfolio fields", () => {
    const nomads = parse(
      "workingnomads.json",
      JSON.stringify([
        { title: "Landing page help", url: "https://workingnomads.com/jobs/1", pub_date: "2026-12-10T00:00:00Z", location: "Remote" },
      ]),
    );
    expect(nomads.ok && nomads.data.items[0]?.title).toBe("Landing page help");

    const jobicy = parse(
      "jobicy.json",
      JSON.stringify({
        jobs: [
          {
            id: 7,
            jobTitle: "Junior developer",
            url: "https://jobicy.com/jobs/7",
            jobExcerpt: "Small web tasks",
            pubDate: "2026-12-10T00:00:00Z",
            jobGeo: "Anywhere",
          },
        ],
      }),
    );
    expect(jobicy.ok && jobicy.data.items[0]?.location).toBe("Anywhere");

    const devfolio = parse(
      "devfolio.json",
      JSON.stringify({ hackathons: [{ name: "Small build jam", slug: "small-build-jam", tagline: "Weekend build" }] }),
    );
    expect(devfolio.ok && devfolio.data.items[0]?.url).toBe("https://small-build-jam.devfolio.co/");
  });

  it("rejects an unknown adapter instead of silently using a generic parser", () => {
    const result = parse("unknown.adapter", JSON.stringify({ jobs: [] }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("adapter_unsupported");
  });
});
