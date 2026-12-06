import { describe, expect, it } from "vitest";

import type { HttpClient, HttpResponse } from "@/core/research";
import { createRunContext } from "@/core/scheduling/run-context";
import { TEST_NOW } from "@/core/telegram/testing";
import { err, fail, type Result } from "@/shared/types/result";

import { collectNews } from "./collect";
import type { NewsSource } from "./contract";
import {
  ATOM_ENGLISH,
  HTML_PAGE,
  ROBOTS_ALLOW,
  RSS_DUPLICATES,
  RSS_ENGLISH,
  RSS_INVALID_METADATA,
  RSS_MISSING_DATES,
  RSS_NEPALI,
  RSS_TRUNCATED,
  RSS_UNSAFE_LINKS,
} from "./testing/fixtures";

const RUN_KEY = "2026-12-04";

const WORLD: NewsSource = {
  key: "test-world",
  name: "Example World",
  url: "https://example.com/feed",
  kind: "rss",
  parserKey: null,
  language: "en",
  trust: 80,
  fetchOrder: 10,
  isEnabled: true,
  categoryHint: "world",
  notes: "test fixture",
};

const TECH: NewsSource = {
  ...WORLD,
  key: "test-tech",
  name: "Example Tech",
  url: "https://second.example/feed",
  trust: 70,
  fetchOrder: 20,
  categoryHint: "technology",
};

const NEPALI: NewsSource = {
  ...WORLD,
  key: "test-nepali",
  name: "उदाहरण नेपाली",
  url: "https://ne.example.com/feed",
  language: "ne",
  trust: 85,
  fetchOrder: 5,
  categoryHint: "nepal",
};

function response(overrides: Partial<HttpResponse> = {}): HttpResponse {
  return {
    status: 200,
    finalUrl: "https://example.com/feed",
    contentType: "text/xml",
    charset: null,
    body: "",
    bytes: 1,
    etag: null,
    lastModified: null,
    notModified: false,
    redirects: [],
    ...overrides,
  };
}

function stubHttp(routes: Record<string, Result<HttpResponse>>) {
  const calls: string[] = [];
  const timeouts: number[] = [];
  const http: HttpClient = {
    async get(url, options) {
      calls.push(url);
      if (typeof options?.timeoutMs === "number") timeouts.push(options.timeoutMs);
      const route = routes[url];
      if (!route) {
        return err(fail("http_status", `unexpected request ${url}`, { stage: "fetch", status: 404 }));
      }
      return route;
    },
  };
  return { http, calls, timeouts };
}

function context(maxDurationMs = 55_000) {
  return createRunContext({
    module: "news",
    runKey: RUN_KEY,
    now: TEST_NOW,
    maxDurationMs,
  });
}

function routes(extra: Record<string, Result<HttpResponse>> = {}) {
  const robots = (origin: string) => ({
    [`${origin}/robots.txt`]: {
      ok: true as const,
      data: response({ contentType: "text/plain", body: ROBOTS_ALLOW }),
    },
  });
  return {
    ...robots("https://example.com"),
    ...robots("https://second.example"),
    ...robots("https://ne.example.com"),
    ...extra,
  };
}

function feed(body: string): Result<HttpResponse> {
  return { ok: true, data: response({ body }) };
}

describe("collectNews", () => {
  it("normalises an RSS feed and preserves the published link", async () => {
    const { http } = stubHttp(routes({ "https://example.com/feed": feed(RSS_ENGLISH) }));

    const outcome = await collectNews({
      sources: [WORLD],
      http,
      context: context(),
      now: TEST_NOW,
    });

    expect(outcome.items).toHaveLength(2);

    const [first, second] = outcome.items;
    expect(first?.title).toBe("Nepal and India sign a new power trade agreement");
    // The reader gets the outlet's own link; identity is canonicalised separately.
    expect(first?.url).toBe(
      "https://news.example.com/world/power-deal?utm_source=rss&utm_medium=feed#top",
    );
    expect(first?.canonicalUrl).toBe("https://news.example.com/world/power-deal");
    expect(first?.urlHash).toMatch(/^[a-f0-9]{64}$/);
    expect(first?.publisher).toBe("Example World");
    expect(first?.sourceFeedUrl).toBe(WORLD.url);
    expect(first?.publishedAt).toBe("2026-12-04T06:00:00.000Z");
    expect(first?.summary).toBe(
      "The two governments signed the deal on Friday. It covers 10,000 megawatts over ten years.",
    );
    expect(first?.language).toBe("en");
    expect(first?.categoryHint).toBe("world");
    expect(first?.tags).toEqual(["World"]);

    // No date in the feed → null. It is never replaced with the fetch time.
    expect(second?.publishedAt).toBeNull();
    expect(second?.summary).toBeNull();

    expect(outcome.sources[0]).toMatchObject({ key: "test-world", status: "ok", items: 2 });
    expect(outcome.health).toMatchObject({ status: "ok", sourcesOk: 1, items: 2 });
  });

  it("parses an Atom feed using its alternate link", async () => {
    const { http } = stubHttp(routes({ "https://example.com/feed": feed(ATOM_ENGLISH) }));

    const outcome = await collectNews({
      sources: [WORLD],
      http,
      context: context(),
      now: TEST_NOW,
    });

    expect(outcome.items).toHaveLength(1);
    expect(outcome.items[0]?.url).toBe("https://tech.example.org/ai/open-model");
    expect(outcome.items[0]?.publishedAt).toBe("2026-12-04T09:30:00.000Z");
    expect(outcome.items[0]?.summary).toBe(
      "A research lab published the weights and a short technical report.",
    );
  });

  it("keeps Nepali headlines verbatim and labels them by script", async () => {
    const { http } = stubHttp(routes({ "https://ne.example.com/feed": feed(RSS_NEPALI) }));

    const outcome = await collectNews({
      sources: [NEPALI],
      http,
      context: context(),
      now: TEST_NOW,
    });

    expect(outcome.items).toHaveLength(2);
    expect(outcome.items[0]?.title).toBe("सरकारले नयाँ बजेट ल्याउने तयारी सुरु गरेको छ");
    expect(outcome.items[0]?.language).toBe("ne");
    expect(outcome.items[0]?.publisher).toBe("उदाहरण नेपाली");
    // 07:15 +05:45 stored as UTC; the instant is unchanged, not guessed.
    expect(outcome.items[0]?.publishedAt).toBe("2026-12-04T01:30:00.000Z");
    expect(outcome.items[0]?.summary).toBe(
      "अर्थ मन्त्रालयले आगामी आर्थिक वर्षको बजेट तयारी सुरु गरेको छ। यसले पूर्वाधारमा जोड दिनेछ।",
    );
    expect(outcome.items[1]?.publishedAt).toBeNull();
  });

  it("keeps an entry with no publication date and invents none", async () => {
    const { http } = stubHttp(routes({ "https://example.com/feed": feed(RSS_MISSING_DATES) }));

    const outcome = await collectNews({
      sources: [WORLD],
      http,
      context: context(),
      now: TEST_NOW,
    });

    expect(outcome.items).toHaveLength(1);
    expect(outcome.items[0]?.publishedAt).toBeNull();
    expect(outcome.items[0]?.title).toBe("City opens a new pedestrian bridge");
  });

  it("isolates a malformed feed and reports the run as partial", async () => {
    const { http } = stubHttp(
      routes({
        "https://example.com/feed": feed(HTML_PAGE),
        "https://second.example/feed": feed(ATOM_ENGLISH),
      }),
    );

    const outcome = await collectNews({
      sources: [WORLD, TECH],
      http,
      context: context(),
      now: TEST_NOW,
    });

    expect(outcome.sources[0]).toMatchObject({
      key: "test-world",
      status: "failed",
      error: "feed_not_recognised",
    });
    expect(outcome.sources[1]?.status).toBe("ok");
    expect(outcome.items).toHaveLength(1);
    expect(outcome.health).toMatchObject({ status: "partial", sourcesFailed: 1, sourcesOk: 1 });
  });

  it("survives a truncated feed and keeps the complete entry", async () => {
    const { http } = stubHttp(routes({ "https://example.com/feed": feed(RSS_TRUNCATED) }));

    const outcome = await collectNews({
      sources: [WORLD],
      http,
      context: context(),
      now: TEST_NOW,
    });

    expect(outcome.sources[0]?.status).toBe("ok");
    expect(outcome.items).toHaveLength(1);
    expect(outcome.items[0]?.title).toBe("A complete story that stays");
  });

  it("collapses duplicate entries by canonical URL", async () => {
    const { http } = stubHttp(routes({ "https://example.com/feed": feed(RSS_DUPLICATES) }));

    const outcome = await collectNews({
      sources: [WORLD],
      http,
      context: context(),
      now: TEST_NOW,
    });

    expect(outcome.items).toHaveLength(1);
    expect(outcome.items[0]?.canonicalUrl).toBe("https://news.example.com/politics/budget");
    expect(outcome.sources[0]).toMatchObject({ items: 1, duplicates: 1 });
    expect(outcome.health.duplicates).toBe(1);
  });

  it("does not collect an article a second time from another source", async () => {
    const { http } = stubHttp(
      routes({
        "https://example.com/feed": feed(RSS_DUPLICATES),
        "https://second.example/feed": feed(RSS_DUPLICATES),
      }),
    );

    const outcome = await collectNews({
      sources: [WORLD, TECH],
      http,
      context: context(),
      now: TEST_NOW,
    });

    expect(outcome.items).toHaveLength(1);
    // Both entries in the second feed resolve to the story already collected.
    expect(outcome.sources[1]).toMatchObject({ items: 0, duplicates: 2 });
    expect(outcome.health).toMatchObject({ status: "ok", duplicates: 3 });
  });

  it("drops unsafe article links instead of fetching them", async () => {
    const { http, calls } = stubHttp(
      routes({ "https://example.com/feed": feed(RSS_UNSAFE_LINKS) }),
    );

    const outcome = await collectNews({
      sources: [WORLD],
      http,
      context: context(),
      now: TEST_NOW,
    });

    expect(outcome.items).toHaveLength(1);
    expect(outcome.items[0]?.canonicalUrl).toBe("https://news.example.com/safe/story");
    expect(outcome.sources[0]?.skipped).toBe(4);
    expect(outcome.health.skipped).toBe(4);
    // Only robots.txt and the feed were requested; no private address was touched.
    expect(calls).toEqual(["https://example.com/robots.txt", "https://example.com/feed"]);
  });

  it("drops entries with invalid or missing metadata", async () => {
    const { http } = stubHttp(
      routes({ "https://example.com/feed": feed(RSS_INVALID_METADATA) }),
    );

    const outcome = await collectNews({
      sources: [WORLD],
      http,
      context: context(),
      now: TEST_NOW,
    });

    expect(outcome.items).toHaveLength(2);
    expect(outcome.sources[0]?.skipped).toBe(2);

    const badDate = outcome.items.find(
      (item) => item.url === "https://news.example.com/bad-date",
    );
    expect(badDate?.publishedAt).toBeNull();
    expect(outcome.sources[0]?.warnings).toContain("item_date_unparseable");
    expect(outcome.sources[0]?.warnings).toContain("item_skipped_missing_title");
  });

  it("records a failing source and keeps the healthy one", async () => {
    const { http } = stubHttp(
      routes({
        "https://example.com/feed": {
          ok: false,
          error: fail("http_status", "Source responded with HTTP 503", {
            stage: "fetch",
            retryable: true,
            status: 503,
          }),
        },
        "https://second.example/feed": feed(ATOM_ENGLISH),
      }),
    );

    const outcome = await collectNews({
      sources: [WORLD, TECH],
      http,
      context: context(),
      now: TEST_NOW,
    });

    expect(outcome.sources[0]).toMatchObject({
      status: "failed",
      error: "http_status",
      httpStatus: 503,
    });
    expect(outcome.sources[1]?.status).toBe("ok");
    expect(outcome.items).toHaveLength(1);
    expect(outcome.health.status).toBe("partial");
  });

  it("honours robots.txt and never requests a disallowed feed", async () => {
    const { http, calls } = stubHttp(
      routes({
        "https://example.com/robots.txt": {
          ok: true,
          data: response({
            contentType: "text/plain",
            body: "User-agent: *\nDisallow: /feed\n",
          }),
        },
      }),
    );

    const outcome = await collectNews({
      sources: [WORLD],
      http,
      context: context(),
      now: TEST_NOW,
    });

    expect(outcome.sources[0]).toMatchObject({
      status: "failed",
      error: "disallowed_by_robots_txt",
    });
    expect(calls).not.toContain("https://example.com/feed");
    expect(outcome.health.status).toBe("failed");
  });

  it("refuses a source URL that resolves to a private address", async () => {
    const local: NewsSource = { ...WORLD, url: "http://127.0.0.1:8080/feed" };
    const { http, calls } = stubHttp({});

    const outcome = await collectNews({
      sources: [local],
      http,
      context: context(),
      now: TEST_NOW,
    });

    expect(outcome.sources[0]).toMatchObject({ status: "failed", error: "blocked_address" });
    expect(calls).toHaveLength(0);
  });

  it("skips sources that no longer fit the run budget", async () => {
    const { http, calls } = stubHttp(routes());

    const outcome = await collectNews({
      sources: [WORLD, TECH],
      http,
      context: context(1_000),
      now: TEST_NOW,
    });

    expect(outcome.sources.map((report) => report.status)).toEqual(["skipped", "skipped"]);
    expect(outcome.sources[0]?.error).toBe("run_deadline_reached");
    expect(calls).toHaveLength(0);
    expect(outcome.health.status).toBe("failed");
  });

  it("treats a 304 response as no change rather than a failure", async () => {
    const { http } = stubHttp(
      routes({
        "https://example.com/feed": {
          ok: true,
          data: response({ status: 304, notModified: true, body: "" }),
        },
      }),
    );

    const outcome = await collectNews({
      sources: [WORLD],
      http,
      context: context(),
      now: TEST_NOW,
    });

    expect(outcome.sources[0]?.status).toBe("not_modified");
    expect(outcome.items).toHaveLength(0);
    expect(outcome.health).toMatchObject({ status: "ok", sourcesNotModified: 1 });
  });

  it("gives every feed request a bounded timeout", async () => {
    const { http, timeouts } = stubHttp(routes({ "https://example.com/feed": feed(RSS_ENGLISH) }));

    await collectNews({
      sources: [WORLD],
      http,
      context: context(),
      now: TEST_NOW,
    });

    expect(timeouts.length).toBeGreaterThan(0);
    for (const timeout of timeouts) {
      expect(timeout).toBeGreaterThan(0);
      expect(timeout).toBeLessThanOrEqual(8_000);
    }
  });
});
