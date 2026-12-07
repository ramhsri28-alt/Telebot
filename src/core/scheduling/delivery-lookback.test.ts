import { describe, expect, it } from "vitest";

import { createFakeQueryClient } from "@/core/db/testing/fake-query-client";

import { resolveDeliveryRunKey } from "./delivery-lookback";

/**
 * Late collection must still be delivered.
 *
 * The delivery sweep and the collection cron are independent: collection may be
 * scheduled after the first delivery time, run slow, or fire late. Because the
 * claim is keyed by `(chat, module, run_key, slot)`, delivering an older day is
 * still exactly-once; what this covers is *finding* that day.
 */

const NOW = new Date("2026-12-07T00:20:00Z"); // 06:05 NPT on 2026-12-07
const ISO = NOW.toISOString();

function runRow(module: string, runKey: string, status: string, notice: string | null = null) {
  return {
    id: `00000000-0000-4000-8000-${runKey.replace(/-/g, "").padEnd(12, "0").slice(0, 12)}`,
    module,
    run_key: runKey,
    status,
    started_at: ISO,
    heartbeat_at: ISO,
    finished_at: ISO,
    sources_ok: 1,
    sources_failed: 0,
    items_new: 1,
    items_updated: 0,
    items_skipped: 0,
    catchup_days: 0,
    ai_calls: 0,
    ai_fallbacks: 0,
    degradation_notice: notice,
    error: null,
    stats: {},
    created_at: ISO,
    updated_at: ISO,
  };
}

function dbWith(runs: Record<string, unknown>[]) {
  return createFakeQueryClient({ runs }, { now: () => NOW });
}

describe("resolveDeliveryRunKey", () => {
  it("prefers today's run when it is deliverable", async () => {
    const db = dbWith([
      runRow("news", "2026-12-07", "ok"),
      runRow("news", "2026-12-06", "ok"),
    ]);

    const resolved = await resolveDeliveryRunKey(db.client, {
      module: "news",
      todayKey: "2026-12-07",
    });
    expect(resolved).toEqual({ ok: true, data: { runKey: "2026-12-07", lookbackDays: 0 } });
  });

  it("falls back to the newest deliverable earlier day after a late or missed collection", async () => {
    const db = dbWith([
      runRow("news", "2026-12-06", "ok"),
      runRow("news", "2026-12-05", "ok"),
    ]);

    const resolved = await resolveDeliveryRunKey(db.client, {
      module: "news",
      todayKey: "2026-12-07",
    });
    expect(resolved).toEqual({ ok: true, data: { runKey: "2026-12-06", lookbackDays: 1 } });
  });

  it("skips running, failed and notice-less partial runs", async () => {
    const db = dbWith([
      runRow("news", "2026-12-07", "running"),
      runRow("news", "2026-12-06", "failed"),
      runRow("news", "2026-12-05", "partial", null),
      runRow("news", "2026-12-04", "partial", "2 of 6 sources failed"),
    ]);

    const resolved = await resolveDeliveryRunKey(db.client, {
      module: "news",
      todayKey: "2026-12-07",
    });
    expect(resolved).toEqual({ ok: true, data: { runKey: "2026-12-04", lookbackDays: 3 } });
  });

  it("does not look further back than three days", async () => {
    const db = dbWith([runRow("news", "2026-12-03", "ok")]);

    const resolved = await resolveDeliveryRunKey(db.client, {
      module: "news",
      todayKey: "2026-12-07",
    });
    expect(resolved).toEqual({ ok: true, data: { runKey: "2026-12-07", lookbackDays: 0 } });
  });

  it("keeps modules independent", async () => {
    const db = dbWith([
      runRow("news", "2026-12-07", "ok"),
      runRow("earning", "2026-12-06", "ok"),
    ]);

    const resolved = await resolveDeliveryRunKey(db.client, {
      module: "earning",
      todayKey: "2026-12-07",
    });
    expect(resolved).toEqual({ ok: true, data: { runKey: "2026-12-06", lookbackDays: 1 } });
  });
});
