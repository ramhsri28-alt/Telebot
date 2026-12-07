import { describe, expect, it } from "vitest";

import { createFakeQueryClient } from "@/core/db/testing/fake-query-client";
import type { HttpClient, HttpResponse } from "@/core/research";
import { createRunContext } from "@/core/scheduling/run-context";
import { scriptedTelegram, TEST_NOW } from "@/core/telegram/testing";
import { fail, type Result } from "@/shared/types/result";

import type { CareerSource } from "./contract";
import { runCareerModule } from "./index";

const RUN_KEY = "2026-12-05";
const OWNER = { age: 17, country: "NP" };

const SOURCE: CareerSource = {
  key: "test-career",
  name: "Test Career Feed",
  url: "https://example.com/career/feed",
  kind: "rss",
  parserKey: null,
  language: "en",
  trust: 75,
  fetchOrder: 10,
  isEnabled: true,
  platformMinAge: null,
  platformRequiresAdult: null,
  notes: "test fixture",
};

const FAILING: CareerSource = {
  ...SOURCE,
  key: "test-career-failing",
  name: "Failing career source",
  url: "https://bad.example/career/feed",
  fetchOrder: 20,
};

const RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>Test career</title>
  <item>
    <title>Fully funded scholarship for Nepali students</title>
    <link>https://example.com/career/1</link>
    <description>Worldwide. Fully funded scholarship. Deadline 20 Dec 2026. Apply online.</description>
    <pubDate>Fri, 04 Dec 2026 06:00:00 +0000</pubDate>
  </item>
  <item>
    <title>Paid marketing internship in Kathmandu</title>
    <link>https://example.com/career/2</link>
    <description>Nepal. Stipend. Must be 18 or older. Apply by 15 Jan 2027.</description>
    <pubDate>Fri, 04 Dec 2026 05:00:00 +0000</pubDate>
  </item>
  <item>
    <title>Volunteer teaching programme</title>
    <link>https://example.com/career/3</link>
    <description>Nepal. Free to join. Guardian consent required for minors.</description>
    <pubDate>Fri, 04 Dec 2026 04:00:00 +0000</pubDate>
  </item>
</channel></rss>`;

function response(body: string): HttpResponse {
  return {
    status: 200,
    finalUrl: "https://example.com/career/feed",
    contentType: "text/xml",
    charset: null,
    body,
    bytes: body.length,
    etag: null,
    lastModified: null,
    notModified: false,
    redirects: [],
  };
}

function stubHttp(overrides: Record<string, Result<HttpResponse>> = {}): HttpClient {
  const routes: Record<string, Result<HttpResponse>> = {
    "https://example.com/career/feed": { ok: true, data: response(RSS) },
    "https://bad.example/career/feed": {
      ok: false,
      error: fail("http_status", "Source responded with HTTP 503", {
        stage: "fetch",
        retryable: true,
        status: 503,
      }),
    },
    ...overrides,
  };
  return {
    async get(url) {
      return routes[url] ?? { ok: false, error: fail("http_status", `unexpected ${url}`, { stage: "fetch" }) };
    },
  };
}

async function run(options: {
  sources?: readonly CareerSource[];
  http?: HttpClient;
  deliver?: boolean;
  seedRuns?: Record<string, unknown>[];
} = {}) {
  const fake = createFakeQueryClient({
    runs: options.seedRuns ?? [],
    items: [],
    item_modules: [],
    deliveries: [],
    subscriptions: [],
  });
  const context = createRunContext({ module: "career", runKey: RUN_KEY, now: TEST_NOW, maxDurationMs: 55_000 });
  const telegram = scriptedTelegram();

  const outcome = await runCareerModule({
    db: fake.client,
    context,
    owner: OWNER,
    now: TEST_NOW,
    http: options.http ?? stubHttp(),
    telegram: telegram.client,
    recipients: [42],
    sources: options.sources ?? [SOURCE],
    checkRobots: false,
    ...(options.deliver === undefined ? {} : { deliver: options.deliver }),
  });
  context.dispose();
  return { outcome, fake, telegram };
}

describe("career module run", () => {
  it("collects, classifies, stores and delivers career opportunities", async () => {
    const { outcome, fake, telegram } = await run();

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;

    expect(outcome.data.status).toBe("ok");
    expect(outcome.data.counts.collected).toBe(3);
    expect(outcome.data.counts.expired).toBe(0);
    expect(outcome.data.persist).toMatchObject({ created: 3, details: 3, memberships: 3 });
    expect(telegram.sent).toHaveLength(1);

    const text = telegram.sent[0]?.text ?? "";
    expect(text).toContain("Career");
    expect(text).toContain("Fully funded scholarship for Nepali students");
    expect(text).toContain("https://example.com/career/1");
    expect(text).toContain("Needs confirmation");
    // An explicit 18+ rule excludes the 17-year-old owner.
    expect(text).not.toContain("Paid marketing internship in Kathmandu");
    expect(fake.rows("items")).toHaveLength(3);
    expect(fake.rows("career_opportunities")).toHaveLength(3);
  });

  it("does not re-collect or re-send on a second fire", async () => {
    const first = await run();
    expect(first.outcome.ok && first.outcome.data.alreadyCompleted).toBe(false);

    const context = createRunContext({ module: "career", runKey: RUN_KEY, now: TEST_NOW });
    const second = await runCareerModule({
      db: first.fake.client,
      context,
      owner: OWNER,
      now: TEST_NOW,
      http: stubHttp(),
      telegram: first.telegram.client,
      recipients: [42],
      sources: [SOURCE],
      checkRobots: false,
    });
    context.dispose();

    expect(second.ok && second.data.alreadyCompleted).toBe(true);
    expect(first.telegram.sent).toHaveLength(1);
    expect(first.fake.rows("deliveries")).toHaveLength(1);
  });

  it("fails honestly when no source completes", async () => {
    const { outcome, fake, telegram } = await run({ sources: [FAILING] });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.data.status).toBe("failed");
    expect(outcome.data.delivery.attempted).toBe(false);
    expect(telegram.sent).toHaveLength(0);
    expect(fake.rows("runs")[0]).toMatchObject({ status: "failed", error: "no_source_completed" });
  });

  it("stores without sending when delivery is disabled", async () => {
    const { outcome, telegram } = await run({ deliver: false });
    expect(outcome.ok && outcome.data.delivery.reason).toBe("delivery_disabled");
    expect(telegram.sent).toHaveLength(0);
  });
});
