import { describe, expect, it } from "vitest";

import { createFakeQueryClient } from "@/core/db/testing/fake-query-client";
import type { HttpClient, HttpResponse } from "@/core/research";
import { createRunContext } from "@/core/scheduling/run-context";
import { scriptedTelegram, TEST_NOW } from "@/core/telegram/testing";
import { fail, type Result } from "@/shared/types/result";

import type { EarningSource } from "./contract";
import { runEarningModule } from "./index";

const RUN_KEY = "2026-12-05";
const OWNER = { age: 17, country: "NP" };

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
  platformMinAge: 16,
  platformRequiresAdult: null,
  notes: "test fixture",
};

const FAILING: EarningSource = {
  ...SOURCE,
  key: "test-failing",
  name: "Test failing source",
  url: "https://bad.example/feed",
  fetchOrder: 20,
};

const RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Test jobs</title>
    <item>
      <title>Small bug fix in a React form</title>
      <link>https://example.com/jobs/1</link>
      <description>Fix a bug. Remote and worldwide. Pays Rs 5,000 per project by bank transfer.</description>
      <pubDate>Fri, 04 Dec 2026 06:00:00 +0000</pubDate>
    </item>
    <item>
      <title>Build a small landing page</title>
      <link>https://example.com/jobs/2</link>
      <description>Remote worldwide. Pays Rs 15,000 per project by bank transfer.</description>
      <pubDate>Fri, 04 Dec 2026 05:00:00 +0000</pubDate>
    </item>
    <item>
      <title>Junior data entry assistant</title>
      <link>https://example.com/jobs/3</link>
      <description>Rs 8,000 per project by bank transfer.</description>
    </item>
  </channel>
</rss>`;

const EMPTY_FEED = `<?xml version="1.0"?>
<rss version="2.0"><channel><title>Test jobs</title>
  <item><title>Fix</title><link>https://example.com/jobs/9</link></item>
</channel></rss>`;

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

function stubHttp(overrides: Record<string, Result<HttpResponse>> = {}) {
  const routes: Record<string, Result<HttpResponse>> = {
    "https://example.com/feed": { ok: true, data: response({ body: RSS }) },
    "https://bad.example/feed": {
      ok: false,
      error: fail("http_status", "Source responded with HTTP 503", {
        stage: "fetch",
        retryable: true,
        status: 503,
      }),
    },
    ...overrides,
  };

  const http: HttpClient = {
    async get(url) {
      const route = routes[url];
      if (!route) {
        return { ok: false, error: fail("http_status", `unexpected ${url}`, { stage: "fetch" }) };
      }
      return route;
    },
  };

  return http;
}

function previousRun(runKey: string): Record<string, unknown> {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    module: "earning",
    run_key: runKey,
    status: "ok",
    started_at: "2026-12-03T01:15:00.000Z",
    heartbeat_at: "2026-12-03T01:20:00.000Z",
    finished_at: "2026-12-03T01:20:00.000Z",
    sources_ok: 1,
    sources_failed: 0,
    items_new: 2,
    items_updated: 0,
    items_skipped: 0,
    catchup_days: 0,
    ai_calls: 0,
    ai_fallbacks: 0,
    degradation_notice: null,
    error: null,
    stats: {},
    created_at: "2026-12-03T01:15:00.000Z",
    updated_at: "2026-12-03T01:20:00.000Z",
  };
}

type RunOptions = {
  http?: HttpClient;
  sources?: readonly EarningSource[];
  telegram?: ReturnType<typeof scriptedTelegram> | null;
  seedRuns?: Record<string, unknown>[];
  runKey?: string;
  now?: Date;
  deliver?: boolean;
};

async function run(options: RunOptions = {}) {
  const fake = createFakeQueryClient({
    runs: options.seedRuns ?? [],
    items: [],
    item_modules: [],
    deliveries: [],
    subscriptions: [],
    subscriptionRows: [],
  });

  const now = options.now ?? TEST_NOW;
  const runKey = options.runKey ?? RUN_KEY;
  const context = createRunContext({
    module: "earning",
    runKey,
    now,
    maxDurationMs: 55_000,
  });

  const telegram = options.telegram === undefined ? scriptedTelegram() : options.telegram;

  const outcome = await runEarningModule({
    db: fake.client,
    context,
    owner: OWNER,
    now,
    http: options.http ?? stubHttp(),
    telegram: telegram ? telegram.client : null,
    recipients: [42],
    sources: options.sources ?? [SOURCE],
    checkRobots: false,
    ...(options.deliver === undefined ? {} : { deliver: options.deliver }),
  });

  context.dispose();
  return { outcome, fake, telegram };
}

describe("earning module run", () => {
  it("collects, persists and delivers the daily briefing with sources and eligibility", async () => {
    const { outcome, fake, telegram } = await run();

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;

    expect(outcome.data.status).toBe("ok");
    expect(outcome.data.counts.qualified).toBe(3);
    expect(outcome.data.persist).toMatchObject({ created: 3, details: 3, memberships: 3 });
    expect(outcome.data.delivery).toMatchObject({ attempted: true, sent: 1 });
    expect(telegram?.sent).toHaveLength(1);

    const text = telegram?.sent[0]?.text ?? "";
    expect(text).toContain("Small bug fix in a React form");
    expect(text).toContain("Apply: https://example.com/jobs/1");
    expect(text).toContain("Eligibility: Directly eligible");
    expect(text).toContain("Nepal: pass — Scope is worldwide");
    expect(text).toContain("Pay: NPR 5,000 / project (as stated)");
    // The needs_confirmation listing is shown with a label, never as eligible.
    expect(text).toContain("Junior data entry assistant");
    expect(text).toContain("Eligibility: Needs confirmation");

    expect(fake.rows("items")).toHaveLength(3);
    expect(fake.rows("runs")).toHaveLength(1);
    expect(fake.rows("runs")[0]).toMatchObject({ status: "ok", sources_ok: 1, sources_failed: 0 });
  });

  it("does not re-collect or re-send when the same cron fires again", async () => {
    const first = await run();
    expect(first.outcome.ok && first.outcome.data.alreadyCompleted).toBe(false);

    // A second invocation reuses the first invocation's database.
    const context = createRunContext({ module: "earning", runKey: RUN_KEY, now: TEST_NOW });
    const second = await runEarningModule({
      db: first.fake.client,
      context,
      owner: OWNER,
      now: TEST_NOW,
      http: stubHttp(),
      telegram: first.telegram?.client ?? null,
      recipients: [42],
      sources: [SOURCE],
      checkRobots: false,
    });
    context.dispose();

    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.data.alreadyCompleted).toBe(true);
    expect(second.data.status).toBe("ok");
    // The briefing was sent exactly once for the Nepal day.
    expect(first.telegram?.sent).toHaveLength(1);
    expect(first.fake.rows("deliveries")).toHaveLength(1);
    expect(first.fake.rows("deliveries")[0]?.status).toBe("sent");
  });

  it("records a partial run when one source fails and says so in the briefing", async () => {
    const { outcome, fake, telegram } = await run({ sources: [SOURCE, FAILING] });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;

    expect(outcome.data.status).toBe("partial");
    expect(outcome.data.sources.find((report) => report.key === "test-failing")?.status).toBe("failed");
    expect(fake.rows("runs")[0]).toMatchObject({ status: "partial", sources_failed: 1 });
    expect(String(fake.rows("runs")[0]?.degradation_notice)).toContain("1 of 2 sources failed");

    const text = telegram?.sent[0]?.text ?? "";
    expect(text).toContain("Partial data —");
    expect(text).toContain("Small bug fix in a React form");
  });

  it("records a failed run and sends nothing when no source completes", async () => {
    const { outcome, fake, telegram } = await run({ sources: [FAILING] });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;

    expect(outcome.data.status).toBe("failed");
    expect(outcome.data.delivery.attempted).toBe(false);
    expect(telegram?.sent).toHaveLength(0);
    expect(fake.rows("runs")[0]).toMatchObject({
      status: "failed",
      error: "no_source_completed",
    });
    expect(fake.rows("deliveries")).toHaveLength(0);
  });

  it("sends an honest empty briefing when nothing qualifies", async () => {
    const { outcome, telegram } = await run({
      http: stubHttp({
        "https://example.com/feed": { ok: true, data: response({ body: EMPTY_FEED }) },
      }),
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.data.status).toBe("ok");
    expect(outcome.data.counts.qualified).toBe(0);
    expect(telegram?.sent[0]?.text).toContain("No qualified opportunities today.");
  });

  it("collects and stores without sending when delivery is disabled", async () => {
    const { outcome, telegram, fake } = await run({ deliver: false });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.data.delivery.attempted).toBe(false);
    expect(outcome.data.delivery.reason).toBe("delivery_disabled");
    expect(telegram?.sent).toHaveLength(0);
    expect(fake.rows("items")).toHaveLength(3);
  });

  it("recovers a missed day inside the three-day catch-up limit", async () => {
    const { outcome, fake } = await run({ seedRuns: [previousRun("2026-12-03")] });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.data.catchupDays).toBe(2);
    expect(fake.rows("runs").find((row) => row.run_key === RUN_KEY)?.catchup_days).toBe(2);
  });

  it("recovers a stale running row for today before collecting", async () => {
    const stale = {
      ...previousRun(RUN_KEY),
      id: "22222222-2222-4222-8222-222222222222",
      status: "running",
      finished_at: null,
      started_at: "2026-12-05T00:00:00.000Z",
      heartbeat_at: "2026-12-05T00:00:00.000Z",
    };

    const { outcome, fake } = await run({ seedRuns: [stale] });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.data.alreadyCompleted).toBe(false);
    expect(outcome.data.status).toBe("ok");
    expect(fake.rows("runs")).toHaveLength(1);
    expect(fake.rows("runs")[0]).toMatchObject({ run_key: RUN_KEY, status: "ok" });
  });
});
