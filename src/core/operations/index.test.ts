import { describe, expect, it } from "vitest";

import { dbFail, type QueryClient } from "@/core/db";
import { createFakeQueryClient } from "@/core/db/testing/fake-query-client";

import {
  COLLECTION_STATE_LABELS,
  describeCollection,
  describeDelivery,
  formatNepalTime,
  loadOperationalStatus,
  publicModuleStatuses,
  type DeclaredSource,
} from "./index";

/**
 * The status reader is the only place allowed to turn database rows into a claim
 * about a module. These tests pin the honest cases: never run, in progress, ok,
 * partial, failed, ambiguous delivery, unchecked sources — and the rule that a
 * missing run history degrades to `unknown` instead of looking healthy.
 */

const NOW = new Date("2026-12-08T00:30:00Z");

let sequence = 0;
function uuid(): string {
  sequence += 1;
  return `00000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`;
}

function minutesAgo(minutes: number): string {
  return new Date(NOW.getTime() - minutes * 60_000).toISOString();
}

function run(overrides: Record<string, unknown> = {}) {
  return {
    id: uuid(),
    module: "earning",
    run_key: "2026-12-08",
    status: "ok",
    started_at: minutesAgo(20),
    heartbeat_at: minutesAgo(20),
    finished_at: minutesAgo(18),
    sources_ok: 4,
    sources_failed: 0,
    items_new: 5,
    items_updated: 1,
    items_skipped: 0,
    catchup_days: 0,
    ai_calls: 0,
    ai_fallbacks: 0,
    degradation_notice: null,
    error: null,
    stats: {},
    created_at: minutesAgo(20),
    updated_at: minutesAgo(18),
    ...overrides,
  };
}

function delivery(overrides: Record<string, unknown> = {}) {
  return {
    id: uuid(),
    chat_id: 4242,
    module: "earning",
    run_key: "2026-12-08",
    slot: 0,
    status: "sent",
    item_ids: [],
    message_ids: [11],
    attempt: 1,
    lease_owner: null,
    lease_expires_at: null,
    claimed_at: minutesAgo(30),
    sent_at: minutesAgo(29),
    failed_at: null,
    unknown_at: null,
    resolved_at: minutesAgo(29),
    error: null,
    degradation_notice: null,
    created_at: minutesAgo(30),
    updated_at: minutesAgo(29),
    ...overrides,
  };
}

function source(overrides: Record<string, unknown> = {}) {
  return {
    id: uuid(),
    module: "earning",
    name: "Example",
    url: "https://example.com/feed",
    kind: "rss",
    parser_key: null,
    language: "en",
    trust: 50,
    is_enabled: true,
    fetch_order: 10,
    last_fetched_at: minutesAgo(20),
    last_status: 200,
    last_error: null,
    failure_count: 0,
    etag: null,
    last_modified: null,
    created_at: minutesAgo(20),
    updated_at: minutesAgo(20),
    ...overrides,
  };
}

const DECLARED: DeclaredSource[] = [
  { module: "earning", name: "Example", url: "https://example.com/feed" },
  { module: "career", name: "Never fetched", url: "https://career.example/feed" },
  { module: "news", name: "News", url: "https://news.example/rss" },
];

async function read(seed: Record<string, Record<string, unknown>[]> = {}) {
  const fake = createFakeQueryClient(seed, { now: () => NOW });
  const status = await loadOperationalStatus(fake.client, {
    now: NOW,
    declaredSources: DECLARED,
    telegramConfigured: true,
  });
  expect(status.ok).toBe(true);
  if (!status.ok) throw new Error("unreachable");
  return status.data;
}

describe("collection status", () => {
  it("reports every module as never run when there is no history", async () => {
    const status = await read();

    expect(status.collection.map((entry) => entry.state)).toEqual([
      "never_run",
      "never_run",
      "never_run",
    ]);
    expect(status.collection[0]?.runKey).toBeNull();
    expect(describeCollection(status.collection[0]!)).toContain("No collection run");
  });

  it("reports a successful run with its item and source counts", async () => {
    const status = await read({ runs: [run(), run({ id: uuid(), module: "career" })] });

    expect(status.collection[0]).toMatchObject({
      module: "earning",
      state: "ok",
      itemsNew: 5,
      sourcesOk: 4,
      sourcesFailed: 0,
    });
    expect(status.collection[1]?.state).toBe("ok");
    expect(status.collection[2]?.state).toBe("never_run");
    expect(describeCollection(status.collection[0]!)).toContain("5 new items");
  });

  it("reports a partial run as partially successful and keeps the degradation notice", async () => {
    const status = await read({
      runs: [
        run({
          status: "partial",
          sources_ok: 2,
          sources_failed: 3,
          degradation_notice: "3 sources failed: devpost, reliefweb, ngojobsnepal",
        }),
      ],
    });

    const earning = status.collection[0]!;
    expect(earning.state).toBe("partial");
    expect(earning.degradationNotice).toContain("devpost");
    expect(describeCollection(earning)).toContain("2 sources succeeded and 3 failed");
  });

  it("reports a failed run with its error", async () => {
    const status = await read({
      runs: [run({ status: "failed", error: "no_source_completed", items_new: 0 })],
    });

    expect(status.collection[0]?.state).toBe("failed");
    expect(describeCollection(status.collection[0]!)).toContain("no_source_completed");
  });

  it("only calls a run running while its heartbeat is fresh", async () => {
    const fresh = await read({
      runs: [run({ status: "running", finished_at: null, heartbeat_at: minutesAgo(2) })],
    });
    expect(fresh.collection[0]?.state).toBe("running");

    const stale = await read({
      runs: [run({ status: "running", finished_at: null, heartbeat_at: minutesAgo(60) })],
    });
    expect(stale.collection[0]?.state).toBe("unknown");
    expect(describeCollection(stale.collection[0]!)).toContain("stopped reporting");
  });

  it("keeps the last success time even when the newest run failed", async () => {
    const status = await read({
      runs: [
        run({ id: uuid(), status: "failed", run_key: "2026-12-08", error: "timeout" }),
        run({
          id: uuid(),
          status: "ok",
          run_key: "2026-12-07",
          started_at: minutesAgo(1500),
          heartbeat_at: minutesAgo(1500),
          finished_at: minutesAgo(1498),
        }),
      ],
    });

    expect(status.collection[0]?.state).toBe("failed");
    expect(status.collection[0]?.lastSuccessAt).toBe(minutesAgo(1498));
  });
});

describe("delivery status", () => {
  it("reports never delivered when there is no row", async () => {
    const status = await read();
    expect(status.delivery.map((entry) => entry.state)).toEqual([
      "never_delivered",
      "never_delivered",
      "never_delivered",
    ]);
  });

  it("treats only a sent row as delivered, with its timestamp", async () => {
    const status = await read({ deliveries: [delivery()] });

    expect(status.delivery[0]).toMatchObject({
      state: "sent",
      lastSentAt: minutesAgo(29),
    });
  });

  it("reports a pending row as pending, not as delivered", async () => {
    const status = await read({
      deliveries: [delivery({ status: "pending", sent_at: null, message_ids: [] })],
    });

    expect(status.delivery[0]?.state).toBe("pending");
    expect(status.delivery[0]?.lastSentAt).toBeNull();
    expect(describeDelivery(status.delivery[0]!)).toContain("not been attempted");
  });

  it("reports a failed row with its error", async () => {
    const status = await read({
      deliveries: [
        delivery({
          status: "failed",
          sent_at: null,
          failed_at: minutesAgo(5),
          error: "telegram_400",
        }),
      ],
    });

    expect(status.delivery[0]).toMatchObject({
      state: "failed",
      lastFailedAt: minutesAgo(5),
      lastError: "telegram_400",
    });
  });

  it("never calls an ambiguous outcome delivered", async () => {
    const status = await read({
      deliveries: [
        delivery({
          status: "unknown",
          sent_at: null,
          unknown_at: minutesAgo(3),
          error: "lease expired before Telegram confirmation",
        }),
      ],
    });

    expect(status.delivery[0]?.state).toBe("unknown");
    expect(describeDelivery(status.delivery[0]!)).toContain("not retried automatically");
  });
});

describe("source health", () => {
  it("shows a declared source with no row as not checked yet", async () => {
    const status = await read();

    expect(status.sources).toHaveLength(3);
    expect(status.sources.every((entry) => entry.state === "not_checked")).toBe(true);
  });

  it("classifies recorded fetches from the stored status and error", async () => {
    const status = await read({
      sources: [
        source(),
        source({ id: uuid(), module: "career", url: "https://career.example/feed", last_error: "timeout" }),
        source({ id: uuid(), module: "news", url: "https://news.example/rss", is_enabled: false }),
      ],
    });

    const byModule = new Map(status.sources.map((entry) => [entry.module, entry]));
    expect(byModule.get("earning")?.state).toBe("working");
    expect(byModule.get("career")?.state).toBe("failing");
    expect(byModule.get("career")?.lastError).toBe("timeout");
    expect(byModule.get("news")?.state).toBe("unusable");
    expect(byModule.get("news")?.enabled).toBe(false);
  });

  it("treats a fetched source with no recorded status as unknown", async () => {
    const status = await read({
      sources: [source({ last_status: null, last_fetched_at: minutesAgo(20) })],
    });
    expect(status.sources.find((entry) => entry.module === "earning")?.state).toBe("unknown");
  });
});

describe("degraded reads", () => {
  function unreadable(name: string): QueryClient {
    const fake = createFakeQueryClient({}, { now: () => NOW });
    const failing = {
      select: async () => dbFail({ message: "boom", code: "db_error" }),
      count: async () => dbFail({ message: "boom", code: "db_error" }),
      insert: async () => dbFail({ message: "boom", code: "db_error" }),
      upsert: async () => dbFail({ message: "boom", code: "db_error" }),
      update: async () => dbFail({ message: "boom", code: "db_error" }),
    };
    return {
      ...fake.client,
      table: (tableName: string) =>
        tableName === name ? failing : fake.client.table(tableName),
    } as unknown as QueryClient;
  }

  it("reports collection as unknown when the run history cannot be read", async () => {
    const status = await loadOperationalStatus(unreadable("runs"), {
      now: NOW,
      declaredSources: DECLARED,
    });

    expect(status.ok).toBe(true);
    if (!status.ok) return;
    expect(status.data.degraded.collection).toBe(true);
    expect(status.data.collection.every((entry) => entry.state === "unknown")).toBe(true);
    expect(describeCollection(status.data.collection[0]!)).toContain("could not be read");
  });

  it("does not claim sources working when the source table cannot be read", async () => {
    const status = await loadOperationalStatus(unreadable("sources"), {
      now: NOW,
      declaredSources: DECLARED,
    });

    expect(status.ok).toBe(true);
    if (!status.ok) return;
    expect(status.data.degraded.sources).toBe(true);
    expect(status.data.sources.every((entry) => entry.state === "unknown")).toBe(true);
  });
});

describe("public projection", () => {
  it("exposes states and times only, never error text", async () => {
    const status = await read({
      runs: [run({ status: "failed", error: "secret-internal-detail" })],
      deliveries: [delivery({ status: "failed", error: "chat 4242 blocked the bot" })],
    });

    const publicView = publicModuleStatuses(status);
    const serialised = JSON.stringify(publicView);

    expect(publicView).toHaveLength(3);
    expect(publicView[0]).toMatchObject({ id: "earning", collection: "failed", delivery: "failed" });
    expect(serialised).not.toContain("secret-internal-detail");
    expect(serialised).not.toContain("4242");
    expect(serialised).not.toContain("chat");
  });

  it("has a label for every state so the UI can never fall back to a claim", () => {
    expect(Object.values(COLLECTION_STATE_LABELS)).toEqual([
      "never run",
      "running",
      "successful",
      "partially successful",
      "failed",
      "unknown",
    ]);
  });

  it("renders Nepal time for a stored UTC timestamp", () => {
    // 00:15 UTC is 06:00 in Asia/Kathmandu (UTC+05:45).
    expect(formatNepalTime("2026-12-08T00:15:00.000Z")).toContain("06:00");
    expect(formatNepalTime("2026-12-07T18:30:00.000Z")).toContain("00:15");
    expect(formatNepalTime(null)).toBeNull();
  });
});
