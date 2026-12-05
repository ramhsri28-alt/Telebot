import { describe, expect, it } from "vitest";

import type { HttpClient, HttpResponse } from "@/core/research";
import { createRunContext } from "@/core/scheduling/run-context";
import { TEST_NOW } from "@/core/telegram/testing";
import { err, fail, type Result } from "@/shared/types/result";

import { collectEarning } from "./collect";
import type { EarningSource } from "./contract";

const RUN_KEY = "2026-12-05";

const SOURCE: EarningSource = {
  key: "test-rss",
  name: "Test RSS",
  url: "https://example.com/feed",
  kind: "rss",
  parserKey: null,
  language: "en",
  trust: 70,
  fetchOrder: 10,
  isEnabled: true,
  platformMinAge: null,
  platformRequiresAdult: null,
  notes: "test fixture",
};

const SECOND: EarningSource = {
  ...SOURCE,
  key: "test-json",
  name: "Test JSON",
  url: "https://second.example/feed.json",
  kind: "json",
  fetchOrder: 20,
};

const ROBOTS_ALLOW = "User-agent: *\nAllow: /\n";

const RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Test jobs</title>
    <item>
      <title>Repair a React form bug</title>
      <link>https://example.com/jobs/1?utm_source=feed</link>
      <description>Remote worldwide. Pays Rs 5,000 per project by bank transfer.</description>
      <pubDate>Fri, 04 Dec 2026 06:00:00 +0000</pubDate>
    </item>
    <item>
      <title>Build a small landing page</title>
      <link>https://example.com/jobs/2</link>
      <description>Remote worldwide. Pays Rs 15,000 per project by bank transfer.</description>
    </item>
    <item>
      <title>Fix</title>
      <link>https://example.com/jobs/3</link>
    </item>
    <item>
      <title>Redirect to a private address for a task</title>
      <link>http://127.0.0.1/private</link>
    </item>
  </channel>
</rss>`;

const JSON_FEED = JSON.stringify({
  jobs: [
    {
      title: "Patch a Flask endpoint bug",
      url: "https://second.example/jobs/1",
      description: "Remote worldwide. USD 40 per hour by bank transfer.",
      publication_date: "2026-12-04T06:00:00Z",
    },
  ],
});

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
  const http: HttpClient = {
    async get(url) {
      calls.push(url);
      const route = routes[url];
      if (!route) {
        return err(fail("http_status", `unexpected request ${url}`, { stage: "fetch", status: 404 }));
      }
      return route;
    },
  };
  return { http, calls };
}

function context(maxDurationMs = 55_000) {
  return createRunContext({
    module: "earning",
    runKey: RUN_KEY,
    now: TEST_NOW,
    maxDurationMs,
  });
}

function routes(extra: Record<string, Result<HttpResponse>> = {}) {
  return {
    "https://example.com/robots.txt": { ok: true as const, data: response({ contentType: "text/plain", body: ROBOTS_ALLOW }) },
    "https://second.example/robots.txt": { ok: true as const, data: response({ contentType: "text/plain", body: ROBOTS_ALLOW }) },
    ...extra,
  };
}

describe("collectEarning", () => {
  it("parses a feed, canonicalises links and records the source outcome", async () => {
    const { http } = stubHttp(
      routes({ "https://example.com/feed": { ok: true, data: response({ body: RSS }) } }),
    );

    const outcome = await collectEarning({
      sources: [SOURCE],
      http,
      context: context(),
      now: TEST_NOW,
    });

    expect(outcome.items).toHaveLength(2);
    expect(outcome.items[0]?.url).toContain("https://example.com/jobs/1");
    expect(outcome.items[0]?.publishedAt).toBe("2026-12-04T06:00:00.000Z");
    expect(outcome.items[0]?.sourceName).toBe("Test RSS");

    // A one-word title and a private-address link are dropped, not repaired.
    expect(outcome.skipped).toBe(2);

    expect(outcome.sources).toHaveLength(1);
    expect(outcome.sources[0]).toMatchObject({ key: "test-rss", status: "ok", items: 2 });
  });

  it("parses a JSON source", async () => {
    const { http } = stubHttp(
      routes({
        "https://second.example/feed.json": {
          ok: true,
          data: response({ body: JSON_FEED, contentType: "application/json" }),
        },
      }),
    );

    const outcome = await collectEarning({
      sources: [SECOND],
      http,
      context: context(),
      now: TEST_NOW,
    });

    expect(outcome.items).toHaveLength(1);
    expect(outcome.items[0]?.title).toBe("Patch a Flask endpoint bug");
    expect(outcome.sources[0]?.status).toBe("ok");
  });

  it("isolates a failing source instead of failing the run", async () => {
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
        "https://second.example/feed.json": {
          ok: true,
          data: response({ body: JSON_FEED, contentType: "application/json" }),
        },
      }),
    );

    const outcome = await collectEarning({
      sources: [SOURCE, SECOND],
      http,
      context: context(),
      now: TEST_NOW,
    });

    expect(outcome.sources[0]).toMatchObject({ status: "failed", error: "http_status", httpStatus: 503 });
    expect(outcome.sources[1]?.status).toBe("ok");
    expect(outcome.items).toHaveLength(1);
  });

  it("honours robots.txt and does not fetch a disallowed page", async () => {
    const { http, calls } = stubHttp(
      routes({
        "https://example.com/robots.txt": {
          ok: true,
          data: response({ contentType: "text/plain", body: "User-agent: *\nDisallow: /feed\n" }),
        },
      }),
    );

    const outcome = await collectEarning({
      sources: [SOURCE],
      http,
      context: context(),
      now: TEST_NOW,
    });

    expect(outcome.sources[0]).toMatchObject({
      status: "failed",
      error: "disallowed_by_robots_txt",
    });
    expect(calls).not.toContain("https://example.com/feed");
  });

  it("fails closed when robots.txt cannot be read", async () => {
    const { http } = stubHttp({
      "https://example.com/robots.txt": {
        ok: false,
        error: fail("http_status", "Source responded with HTTP 500", { stage: "fetch", status: 500 }),
      },
    });

    const outcome = await collectEarning({
      sources: [SOURCE],
      http,
      context: context(),
      now: TEST_NOW,
    });

    expect(outcome.sources[0]?.status).toBe("failed");
    expect(outcome.sources[0]?.error).toContain("robots_unavailable");
  });

  it("records a body that is not a feed as a source failure", async () => {
    const { http } = stubHttp(
      routes({
        "https://example.com/feed": {
          ok: true,
          data: response({ body: "<html><body>Not a feed</body></html>", contentType: "text/html" }),
        },
      }),
    );

    const outcome = await collectEarning({
      sources: [SOURCE],
      http,
      context: context(),
      now: TEST_NOW,
    });

    expect(outcome.sources[0]).toMatchObject({ status: "failed", error: "feed_not_recognised" });
    expect(outcome.items).toHaveLength(0);
  });

  it("skips a source that no longer fits the run budget", async () => {
    const { http, calls } = stubHttp(routes());

    const outcome = await collectEarning({
      sources: [SOURCE, SECOND],
      http,
      context: context(1_000),
      now: TEST_NOW,
    });

    expect(outcome.sources.map((report) => report.status)).toEqual(["skipped", "skipped"]);
    expect(outcome.sources[0]?.error).toBe("run_deadline_reached");
    expect(calls).toHaveLength(0);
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

    const outcome = await collectEarning({
      sources: [SOURCE],
      http,
      context: context(),
      now: TEST_NOW,
    });

    expect(outcome.sources[0]?.status).toBe("not_modified");
    expect(outcome.items).toHaveLength(0);
  });
});
