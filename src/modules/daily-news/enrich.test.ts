import { describe, expect, it } from "vitest";

import type { RawNewsItem } from "./contract";
import {
  NEWS_CLUSTER_CONTAINMENT,
  classifyNewsCategory,
  enrichNews,
  isSameStory,
  loksewaRelevance,
  scoreNews,
} from "./enrich";
import { ENRICH_NOW, newsItem } from "./testing/enrich-fixtures";

/**
 * Enrichment tests. They pin the behaviour the digest relies on: six categories,
 * one record per canonical story, a conservative cluster boundary, a
 * deterministic representative headline, honest dates and headlines, and a
 * Loksewa note only when a syllabus keyword is genuinely present.
 */

const SAME_STORY = [
  newsItem({
    title: "Nepal and India sign power trade agreement",
    url: "https://a.example.com/world/power-deal",
    sourceKey: "outlet-a",
    sourceName: "Outlet A",
    trust: 60,
    publishedAt: "2026-12-04T06:00:00.000Z",
    summary: "The two governments signed the deal on Friday.",
    categoryHint: "nepal",
  }),
  newsItem({
    title: "Nepal, India sign power trade agreement in Kathmandu",
    url: "https://b.example.com/story/power",
    sourceKey: "outlet-b",
    sourceName: "Outlet B",
    trust: 85,
    publishedAt: "2026-12-04T08:00:00.000Z",
    categoryHint: "world",
  }),
  newsItem({
    title: "Nepal and India sign power trade agreement",
    url: "https://c.example.com/news/power-trade",
    sourceKey: "outlet-c",
    sourceName: "Outlet C",
    trust: 70,
    publishedAt: "2026-12-04T05:00:00.000Z",
  }),
];

describe("classifyNewsCategory", () => {
  it("classifies each of the six categories", () => {
    expect(
      classifyNewsCategory({ title: "काठमाडौंमा नयाँ मेट्रो रेल परियोजना सुरु भएको छ" }),
    ).toBe("nepal");
    expect(
      classifyNewsCategory({ title: "United Nations Security Council meets on Gaza ceasefire" }),
    ).toBe("world");
    expect(
      classifyNewsCategory({ title: "Apple unveils a new iPhone with a faster chip" }),
    ).toBe("technology");
    expect(classifyNewsCategory({ title: "OpenAI releases a new large language model" })).toBe(
      "ai",
    );
    expect(classifyNewsCategory({ title: "NASA telescope discovers a new exoplanet" })).toBe(
      "science",
    );
    expect(classifyNewsCategory({ title: "Stock market slides as inflation climbs" })).toBe(
      "business",
    );
  });

  it("prefers an AI signal over a generic technology one", () => {
    expect(
      classifyNewsCategory({ title: "Google's new AI chip promises faster machine learning" }),
    ).toBe("ai");
  });

  it("uses the source section as a tie-break and as the no-signal fallback", () => {
    // No keyword signal at all: the outlet's own section decides, then `world`.
    expect(
      classifyNewsCategory({
        title: "Parliament debates the annual bill",
        categoryHint: "nepal",
      }),
    ).toBe("nepal");
    expect(classifyNewsCategory({ title: "A quiet morning in the valley" })).toBe("world");
    expect(
      classifyNewsCategory({ title: "A quiet morning in the valley", categoryHint: "science" }),
    ).toBe("science");
  });

  it("does not match a Latin keyword inside a longer word", () => {
    // "ai" must not be found inside "said" or "chair".
    expect(
      classifyNewsCategory({
        title: "Minister said the chair would decide",
        categoryHint: "business",
      }),
    ).toBe("business");
  });
});

describe("duplicate detection", () => {
  it("collapses one canonical URL published with different tracking parameters", () => {
    const outcome = enrichNews({
      items: [
        newsItem({
          title: "Parliament passes the annual budget",
          url: "https://news.example.com/politics/budget?utm_source=rss",
          publishedAt: "2026-12-04T06:00:00.000Z",
        }),
        newsItem({
          title: "Parliament passes the annual budget",
          url: "https://news.example.com/politics/budget?fbclid=abc123",
          publishedAt: "2026-12-04T06:05:00.000Z",
        }),
      ],
      now: ENRICH_NOW,
    });

    expect(outcome.records).toHaveLength(1);
    expect(outcome.clusters).toHaveLength(1);
    expect(outcome.stats).toMatchObject({ input: 2, duplicates: 1, records: 1, clusters: 1 });
    // The winning copy keeps one of the outlet's own links; identity is the
    // canonical URL, which drops the tracking parameters.
    expect(outcome.records[0]?.sourceUrl).toMatch(
      /^https:\/\/news\.example\.com\/politics\/budget\?/,
    );
    expect(outcome.records[0]?.canonicalUrl).toBe(
      "https://news.example.com/politics/budget",
    );
  });

  it("keeps the better copy of an exact duplicate", () => {
    const outcome = enrichNews({
      items: [
        newsItem({
          title: "Parliament passes the annual budget",
          url: "https://news.example.com/politics/budget",
          sourceName: "Small Blog",
          trust: 40,
        }),
        newsItem({
          title: "Parliament passes the annual budget",
          url: "https://news.example.com/politics/budget?utm_medium=social",
          sourceName: "Large Outlet",
          trust: 90,
        }),
      ],
      now: ENRICH_NOW,
    });

    expect(outcome.records).toHaveLength(1);
    expect(outcome.records[0]?.publisher).toBe("Large Outlet");
    expect(outcome.records[0]?.trust).toBe(90);
  });
});

describe("clustering safeguards", () => {
  it("clusters the same story across outlets and counts the near-duplicates", () => {
    const outcome = enrichNews({ items: SAME_STORY, now: ENRICH_NOW });

    expect(outcome.clusters).toHaveLength(1);
    expect(outcome.records).toHaveLength(3);
    expect(outcome.stats.titleDuplicates).toBe(2);
    expect(outcome.clusters[0]?.publishers).toEqual(["Outlet A", "Outlet B", "Outlet C"]);
  });

  it("does not merge unrelated headlines that share most of their words", () => {
    const items = [
      newsItem({
        title: "Nepal beat India in the final",
        url: "https://a.example.com/sport/india",
        publishedAt: "2026-12-04T06:00:00.000Z",
      }),
      newsItem({
        title: "Nepal beat Sri Lanka in the final",
        url: "https://b.example.com/sport/sri-lanka",
        publishedAt: "2026-12-04T06:30:00.000Z",
      }),
      newsItem({
        title: "Nepal signs power trade deal with India",
        url: "https://a.example.com/power",
        publishedAt: "2026-12-04T07:00:00.000Z",
      }),
      newsItem({
        title: "Nepal signs tourism deal with India",
        url: "https://b.example.com/tourism",
        publishedAt: "2026-12-04T07:30:00.000Z",
      }),
    ];

    const outcome = enrichNews({ items, now: ENRICH_NOW });

    expect(outcome.clusters).toHaveLength(4);
    expect(outcome.stats.titleDuplicates).toBe(0);
    // The threshold itself is high on purpose; the extra checks sit above it.
    expect(NEWS_CLUSTER_CONTAINMENT).toBeGreaterThan(0.8);
  });

  it("requires a date agreement, so a later republication is its own story", () => {
    const outcome = enrichNews({
      items: [
        newsItem({
          title: "Nepal and India sign power trade agreement",
          url: "https://a.example.com/power",
          publishedAt: "2026-12-04T06:00:00.000Z",
        }),
        newsItem({
          title: "Nepal and India sign power trade agreement",
          url: "https://b.example.com/power",
          publishedAt: "2026-11-28T06:00:00.000Z",
        }),
      ],
      now: ENRICH_NOW,
    });

    expect(outcome.clusters).toHaveLength(2);
    expect(outcome.stats.titleDuplicates).toBe(0);
  });

  it("keeps each item's own date and reports the cluster's earliest", () => {
    const outcome = enrichNews({ items: SAME_STORY, now: ENRICH_NOW });

    expect(outcome.clusters[0]?.publishedAt).toBe("2026-12-04T05:00:00.000Z");
    const records = outcome.records;
    expect(records.map((record) => record.publishedAt).sort()).toEqual([
      "2026-12-04T05:00:00.000Z",
      "2026-12-04T06:00:00.000Z",
      "2026-12-04T08:00:00.000Z",
    ]);
    for (const record of records) {
      expect(record.clusterPublishedAt).toBe("2026-12-04T05:00:00.000Z");
    }
  });

  it("never invents a date for an undated item", () => {
    const outcome = enrichNews({
      items: [
        newsItem({
          title: "City opens a new pedestrian bridge",
          url: "https://a.example.com/bridge",
          publishedAt: null,
        }),
      ],
      now: ENRICH_NOW,
    });

    expect(outcome.records[0]?.publishedAt).toBeNull();
    expect(outcome.clusters[0]?.publishedAt).toBeNull();
    // The recency prior still scores an undated item, but it never looks fresh.
    expect(outcome.records[0]?.scoreBreakdown.recency).toBe(0.3);
    expect(outcome.records[0]?.score).toBeGreaterThan(0);
  });

  it("does not compare headlines across scripts", () => {
    const english = newsItem({
      title: "Kathmandu metro rail project begins",
      url: "https://a.example.com/metro",
      publishedAt: "2026-12-04T06:00:00.000Z",
    });
    const nepali = newsItem({
      title: "काठमाडौं मेट्रो रेल परियोजना सुरु भएको छ",
      url: "https://b.example.com/metro",
      publishedAt: "2026-12-04T06:00:00.000Z",
    });

    expect(isSameStory(english, nepali)).toBe(false);
    expect(enrichNews({ items: [english, nepali], now: ENRICH_NOW }).clusters).toHaveLength(2);
  });

  it("clusters two Devanagari headlines about the same story", () => {
    const outcome = enrichNews({
      items: [
        newsItem({
          title: "काठमाडौंमा नयाँ मेट्रो रेल परियोजना सुरु भएको छ",
          url: "https://ne.example.com/metro-a",
          language: "ne",
          sourceName: "उदाहरण नेपाली",
          publishedAt: "2026-12-04T06:00:00.000Z",
        }),
        newsItem({
          title: "काठमाडौंमा मेट्रो रेल परियोजना सुरु भएको छ",
          url: "https://ne2.example.com/metro-b",
          language: "ne",
          sourceName: "अर्को नेपाली",
          publishedAt: "2026-12-04T07:00:00.000Z",
        }),
      ],
      now: ENRICH_NOW,
    });

    expect(outcome.clusters).toHaveLength(1);
    expect(outcome.clusters[0]?.headline).toContain("मेट्रो रेल परियोजना");
    expect(outcome.clusters[0]?.headlineLanguage).toBe("ne");
  });
});

describe("cluster representative", () => {
  it("leads with the highest-trust outlet and keeps its headline verbatim", () => {
    const outcome = enrichNews({ items: SAME_STORY, now: ENRICH_NOW });
    const lead = outcome.records[0];

    expect(lead?.isClusterLead).toBe(true);
    expect(lead?.publisher).toBe("Outlet B");
    expect(lead?.headlineEn).toBe("Nepal, India sign power trade agreement in Kathmandu");
    expect(lead?.headlineNe).toBeNull();
    expect(outcome.clusters[0]?.leadItemKey).toBe(lead?.itemKey);
    expect(outcome.records.filter((record) => record.isClusterLead)).toHaveLength(1);
  });

  it("breaks a trust tie by the earliest publication", () => {
    const outcome = enrichNews({
      items: [
        newsItem({
          title: "Nepal and India sign power trade agreement",
          url: "https://later.example.com/power",
          sourceName: "Later",
          trust: 80,
          publishedAt: "2026-12-04T09:00:00.000Z",
        }),
        newsItem({
          title: "Nepal and India sign power trade agreement",
          url: "https://earlier.example.com/power",
          sourceName: "Earlier",
          trust: 80,
          publishedAt: "2026-12-04T04:00:00.000Z",
        }),
      ],
      now: ENRICH_NOW,
    });

    expect(outcome.records).toHaveLength(2);
    expect(outcome.clusters).toHaveLength(1);
    expect(outcome.clusters[0]?.headline).toBe("Nepal and India sign power trade agreement");
    expect(outcome.records[0]?.publisher).toBe("Earlier");
  });
});

describe("bilingual headlines", () => {
  it("preserves an English headline and a Nepali headline in their own fields", () => {
    const english = newsItem({
      title: "Nepal and India sign power trade agreement",
      url: "https://en.example.com/power",
      summary: "The two governments signed the deal.",
      publishedAt: "2026-12-04T06:00:00.000Z",
    });
    const nepali = newsItem({
      title: "नेपाल र भारतबीच विद्युत् व्यापार सम्झौता",
      url: "https://ne.example.com/power",
      language: "ne",
      summary: "दुई सरकारबीच शुक्रबार सम्झौता भएको छ।",
      publishedAt: "2026-12-04T06:30:00.000Z",
    });

    const outcome = enrichNews({ items: [english, nepali], now: ENRICH_NOW });
    const englishRecord = outcome.records.find((record) => record.language === "en");
    const nepaliRecord = outcome.records.find((record) => record.language === "ne");

    expect(englishRecord?.headlineEn).toBe("Nepal and India sign power trade agreement");
    expect(englishRecord?.headlineNe).toBeNull();
    expect(englishRecord?.summaryEn).toBe("The two governments signed the deal.");

    expect(nepaliRecord?.headlineNe).toBe("नेपाल र भारतबीच विद्युत् व्यापार सम्झौता");
    expect(nepaliRecord?.headlineEn).toBeNull();
    expect(nepaliRecord?.summaryNe).toBe("दुई सरकारबीच शुक्रबार सम्झौता भएको छ।");
    expect(nepaliRecord?.summaryEn).toBeNull();
  });
});

describe("loksewaRelevance", () => {
  it("flags a Nepali budget headline as economics", () => {
    const note = loksewaRelevance({
      title: "नेपाल सरकारले नयाँ बजेट ल्याउने तयारी सुरु गरेको छ",
      category: "nepal",
    });

    expect(note).toContain("Economics and development");
    expect(note).toContain("बजेट");
  });

  it("flags a constitutional story as constitution and law", () => {
    const note = loksewaRelevance({
      title: "नेपालको संविधान संशोधन गर्न सर्वोच्च अदालतको आदेश",
      category: "nepal",
    });

    expect(note).toContain("Constitution and law");
    expect(note).toContain("संविधान");
  });

  it("uses the Nepal section when the headline names no place", () => {
    const note = loksewaRelevance({
      title: "Civil service vacancies published for the new fiscal year",
      category: "nepal",
    });

    expect(note).toContain("Public administration");
  });

  it("returns null for a world economy story with no Nepal context", () => {
    expect(
      loksewaRelevance({
        title: "Global markets rally as inflation slows",
        summary: "Central banks held rates steady.",
        category: "business",
      }),
    ).toBeNull();
  });

  it("returns null for an AI headline with no syllabus keyword", () => {
    expect(
      loksewaRelevance({
        title: "OpenAI releases a new large language model",
        category: "ai",
      }),
    ).toBeNull();
  });

  it("does not treat a Nepal place name as syllabus relevance", () => {
    expect(
      loksewaRelevance({
        title: "Apple opens a new store in Kathmandu",
        category: "nepal",
      }),
    ).toBeNull();
  });

  it("requires the keyword in the headline, not only the summary", () => {
    expect(
      loksewaRelevance({
        title: "Nepal prepares for the next fiscal year",
        summary: "Officials said the budget would be announced soon.",
        category: "nepal",
      }),
    ).toBeNull();
  });
});

describe("scoring", () => {
  it("ranks a fresh, trusted, summarised item above an old, weak one", () => {
    const fresh = scoreNews(
      {
        trust: 90,
        summary: "A short factual summary.",
        title: "Nepal and India sign a power trade agreement",
        publishedAt: "2026-12-04T11:00:00.000Z",
      },
      { category: "nepal", clusterSources: 3, now: ENRICH_NOW },
    );
    const stale = scoreNews(
      {
        trust: 40,
        summary: null,
        title: "Old story",
        publishedAt: "2026-11-20T11:00:00.000Z",
      },
      { category: "business", clusterSources: 1, now: ENRICH_NOW },
    );

    expect(fresh.score).toBeGreaterThan(stale.score);
    expect(fresh.score).toBeLessThanOrEqual(100);
    expect(fresh.breakdown.corroboration).toBeGreaterThan(0);
    expect(stale.breakdown.corroboration).toBe(0);
  });

  it("orders records by rank and gives every cluster a scored draft", () => {
    const outcome = enrichNews({ items: SAME_STORY, now: ENRICH_NOW });

    expect(outcome.clusters[0]?.rank).toBe(1);
    expect(outcome.clusters[0]?.score).toBeGreaterThan(0);
    for (const record of outcome.records) {
      expect(record.rank).toBe(1);
      expect(record.scoreBreakdown.trust).toBeGreaterThan(0);
    }
  });
});

describe("determinism and bad input", () => {
  it("produces identical output whatever order the items arrive in", () => {
    const forward = enrichNews({ items: SAME_STORY, now: ENRICH_NOW });
    const reversed = enrichNews({ items: [...SAME_STORY].reverse(), now: ENRICH_NOW });

    expect(reversed).toEqual(forward);
    expect(enrichNews({ items: SAME_STORY, now: ENRICH_NOW })).toEqual(forward);
  });

  it("handles an empty feed set", () => {
    const outcome = enrichNews({ items: [], now: ENRICH_NOW });

    expect(outcome.records).toEqual([]);
    expect(outcome.clusters).toEqual([]);
    expect(outcome.stats).toEqual({
      input: 0,
      invalid: 0,
      duplicates: 0,
      titleDuplicates: 0,
      clusters: 0,
      records: 0,
    });
  });

  it("drops malformed items instead of throwing or repairing them", () => {
    const good = newsItem({ title: "A complete and valid story entry" });
    const items = [
      good,
      { ...good, title: "" },
      { ...good, urlHash: "not-a-hash" },
      { ...good, language: "np" },
      { ...good, canonicalUrl: "file:///etc/passwd" },
    ] as unknown as RawNewsItem[];

    const outcome = enrichNews({ items, now: ENRICH_NOW });

    expect(outcome.stats.input).toBe(5);
    expect(outcome.stats.invalid).toBe(4);
    expect(outcome.records).toHaveLength(1);
    expect(outcome.records[0]?.headlineEn).toBe("A complete and valid story entry");
  });
});
