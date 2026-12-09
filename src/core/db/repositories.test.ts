import { describe, expect, it } from "vitest";
import type { EligibilityVerdict } from "./schema";
import { createFakeQueryClient } from "./testing/fake-query-client";
import {
  aiUsageRepo,
  canDeliverNow,
  deliveriesRepo,
  itemModulesRepo,
  itemsRepo,
  runsRepo,
  subscriptionsRepo,
} from "./index";

/**
 * Repository behaviour against the port double. These tests cover the wiring the
 * SQL cannot: that upserts use the natural keys, that a partial run cannot be
 * delivered silently, that a claim is never re-granted while in flight, and that
 * a crashed send becomes `unknown` instead of being retried.
 */

const RUN_KEY = "2026-12-04";
const NOW = new Date("2026-12-04T00:20:00.000Z");

const PASS_VERDICTS: EligibilityVerdict[] = [
  { gate: "age", verdict: "pass", reason: "no minimum stated" },
  { gate: "country", verdict: "pass", reason: "worldwide remote" },
  { gate: "payment", verdict: "pass", reason: "eSewa payout" },
];

function setup() {
  return createFakeQueryClient({}, { now: () => NOW });
}

const baseItem = {
  url: "https://example.com/gig",
  canonicalUrl: "https://example.com/gig",
  urlHash: "f".repeat(64),
  identityKey: "f".repeat(64),
  title: "Fix a small React bug",
  titleNorm: "fix a small react bug",
};

describe("itemsRepo", () => {
  it("upserts by url_hash so the same URL never duplicates", async () => {
    const db = setup();

    const first = await itemsRepo.upsertMany(db.client, [baseItem]);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.data).toHaveLength(1);

    const second = await itemsRepo.upsertMany(db.client, [
      { ...baseItem, title: "Fix a small React bug (updated)" },
    ]);
    expect(second.ok).toBe(true);

    expect(db.rows("items")).toHaveLength(1);
    expect(db.rows("items")[0]?.title).toBe("Fix a small React bug (updated)");
  });

  it("looks items up by hash and by id without inventing rows", async () => {
    const db = setup();
    await itemsRepo.upsertMany(db.client, [baseItem]);

    const byHash = await itemsRepo.findByUrlHashes(db.client, [baseItem.urlHash]);
    expect(byHash.ok && byHash.data.length).toBe(1);

    const missing = await itemsRepo.findByUrlHashes(db.client, ["0".repeat(64)]);
    expect(missing.ok && missing.data.length).toBe(0);
  });

  it("looks up more than 100 URL hashes in bounded batches", async () => {
    const db = setup();
    const records = Array.from({ length: 205 }, (_, index) => {
      const hash = index.toString(16).padStart(64, "0");
      return {
        ...baseItem,
        url: `https://example.com/gig-${index}`,
        canonicalUrl: `https://example.com/gig-${index}`,
        urlHash: hash,
        identityKey: hash,
      };
    });

    const inserted = await itemsRepo.upsertMany(db.client, records);
    expect(inserted.ok).toBe(true);
    if (!inserted.ok) return;

    const hashes = records.map((record) => record.urlHash);
    const found = await itemsRepo.findByUrlHashes(db.client, hashes);

    expect(found.ok).toBe(true);
    if (!found.ok) return;

    expect(found.data).toHaveLength(205);
    expect(new Set(found.data.map((row) => row.url_hash)).size).toBe(205);
  });
  it("returns an empty result for an empty batch instead of querying", async () => {
    const db = setup();
    const result = await itemsRepo.upsertMany(db.client, []);
    expect(result).toEqual({ ok: true, data: [] });
  });
});

describe("itemModulesRepo", () => {
  it("keeps one item in two modules and lists it per module", async () => {
    const db = setup();
    const items = await itemsRepo.upsertMany(db.client, [baseItem]);
    const itemId = items.ok ? items.data[0]?.id : undefined;
    expect(itemId).toBeTruthy();
    if (!itemId) return;

    const memberships = await itemModulesRepo.upsertMany(db.client, [
      { itemId, module: "earning", eligibilityStatus: "directly_eligible", eligibilityVerdicts: PASS_VERDICTS, score: 80 },
      { itemId, module: "career", eligibilityStatus: "directly_eligible", eligibilityVerdicts: PASS_VERDICTS, score: 60 },
    ]);
    expect(memberships.ok && memberships.data).toHaveLength(2);

    const earning = await itemModulesRepo.listModuleItems(db.client, { module: "earning" });
    expect(earning.ok).toBe(true);
    if (!earning.ok) return;
    expect(earning.data).toHaveLength(1);
    expect(earning.data[0]?.item.title).toBe(baseItem.title);
    expect(earning.data[0]?.membership.module).toBe("earning");
  });

  it("stores a manual-review membership alongside needs_confirmation", async () => {
    const db = setup();
    const items = await itemsRepo.upsertMany(db.client, [baseItem]);
    const itemId = items.ok ? items.data[0]?.id : undefined;
    if (!itemId) throw new Error("missing item");

    const stored = await itemModulesRepo.upsertMany(db.client, [
      {
        itemId,
        module: "earning",
        eligibilityStatus: "needs_confirmation",
        eligibilityVerdicts: [
          { gate: "age", verdict: "unknown", reason: "silent source" },
          { gate: "country", verdict: "pass", reason: "Nepal listed" },
          { gate: "payment", verdict: "unknown", reason: "payout unclear" },
        ],
        manualReviewStatus: "pending",
        manualReviewNote: "check ToS for age",
      },
    ]);
    expect(stored.ok).toBe(true);
    if (!stored.ok) return;
    expect(stored.data[0]?.eligibility_status).toBe("needs_confirmation");
    expect(stored.data[0]?.manual_review_status).toBe("pending");
  });
});

describe("runsRepo + readiness", () => {
  it("tracks a run from running to ok and reports it ready", async () => {
    const db = setup();

    const started = await runsRepo.start(db.client, { module: "news", runKey: RUN_KEY, now: NOW });
    expect(started.ok && started.data.status).toBe("running");

    const finished = await runsRepo.finish(db.client, {
      module: "news",
      runKey: RUN_KEY,
      status: "ok",
      sourcesOk: 6,
      sourcesFailed: 0,
      itemsNew: 12,
      now: NOW,
    });
    expect(finished.ok).toBe(true);
    if (!finished.ok) return;
    expect(finished.data.status).toBe("ok");
    expect(finished.data.finished_at).toBe(NOW.toISOString());

    const readiness = canDeliverNow({ run: finished.data, delivery: null }, NOW);
    expect(readiness).toEqual({ allowed: true, mode: "first_attempt", degradationNotice: null });
  });

  it("refuses to finish a run as partial without a degradation notice", async () => {
    const db = setup();
    await runsRepo.start(db.client, { module: "news", runKey: RUN_KEY, now: NOW });

    const refused = await runsRepo.finish(db.client, {
      module: "news",
      runKey: RUN_KEY,
      status: "partial",
      sourcesFailed: 2,
    });
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.error.message).toBe("degradation_notice_required");

    const accepted = await runsRepo.finish(db.client, {
      module: "news",
      runKey: RUN_KEY,
      status: "partial",
      sourcesFailed: 2,
      degradationNotice: "2 of 7 sources failed — digest may be incomplete",
      now: NOW,
    });
    expect(accepted.ok && accepted.data.status).toBe("partial");

    const run = await runsRepo.get(db.client, "news", RUN_KEY);
    if (!run.ok || !run.data) throw new Error("run missing");
    expect(canDeliverNow({ run: run.data, delivery: null }, NOW)).toEqual({
      allowed: true,
      mode: "first_attempt",
      degradationNotice: "2 of 7 sources failed — digest may be incomplete",
    });
  });

  it("finds the last successful day for catch-up and ignores failures", async () => {
    const db = setup();
    await runsRepo.start(db.client, { module: "news", runKey: "2026-12-01", now: NOW });
    await runsRepo.finish(db.client, {
      module: "news",
      runKey: "2026-12-01",
      status: "ok",
      now: NOW,
    });
    await runsRepo.start(db.client, { module: "news", runKey: "2026-12-02", now: NOW });
    await runsRepo.finish(db.client, {
      module: "news",
      runKey: "2026-12-02",
      status: "failed",
      error: "fetch failed",
      now: NOW,
    });

    const last = await runsRepo.lastSuccessfulRunKey(db.client, "news");
    expect(last).toEqual({ ok: true, data: "2026-12-01" });
  });

  it("marks a stale running row as failed for recovery", async () => {
    const db = setup();
    await runsRepo.start(db.client, {
      module: "career",
      runKey: RUN_KEY,
      now: new Date("2026-12-04T00:00:00.000Z"),
    });

    const marked = await runsRepo.markStale(db.client, {
      module: "career",
      runKey: RUN_KEY,
      staleAfterMs: 10 * 60_000,
      now: NOW,
    });
    expect(marked.ok && marked.data[0]?.status).toBe("failed");

    const again = await runsRepo.markStale(db.client, {
      module: "career",
      runKey: RUN_KEY,
      staleAfterMs: 10 * 60_000,
      now: NOW,
    });
    expect(again.ok && again.data).toHaveLength(0);
  });
});

describe("deliveriesRepo", () => {
  it("claims once, requires confirmation ids, then blocks a second send", async () => {
    const db = setup();

    const claim = await deliveriesRepo.claim(db.client, {
      chatId: 42,
      module: "news",
      runKey: RUN_KEY,
      leaseOwner: "worker-1",
    });
    expect(claim.ok).toBe(true);
    if (!claim.ok || !claim.data) throw new Error("claim failed");
    expect(claim.data.status).toBe("sending");
    expect(claim.data.attempt).toBe(1);

    const second = await deliveriesRepo.claim(db.client, {
      chatId: 42,
      module: "news",
      runKey: RUN_KEY,
      leaseOwner: "worker-2",
    });
    expect(second).toEqual({ ok: true, data: null });

    const noIds = await deliveriesRepo.markSent(db.client, { id: claim.data.id, messageIds: [] });
    expect(noIds.ok).toBe(false);

    const sent = await deliveriesRepo.markSent(db.client, {
      id: claim.data.id,
      messageIds: [101],
      itemIds: [],
      now: NOW,
    });
    expect(sent.ok && sent.data?.status).toBe("sent");
    expect(sent.ok && sent.data?.message_ids).toEqual([101]);

    const third = await deliveriesRepo.claim(db.client, {
      chatId: 42,
      module: "news",
      runKey: RUN_KEY,
      leaseOwner: "worker-3",
    });
    expect(third).toEqual({ ok: true, data: null });
  });

  it("allows one retry after a recorded failure, never an endless loop", async () => {
    const db = setup();
    const claim = await deliveriesRepo.claim(db.client, {
      chatId: 43,
      module: "earning",
      runKey: RUN_KEY,
      leaseOwner: "worker-1",
    });
    if (!claim.ok || !claim.data) throw new Error("claim failed");

    const failed = await deliveriesRepo.markFailed(db.client, {
      id: claim.data.id,
      error: "telegram_500",
      now: NOW,
    });
    expect(failed.ok && failed.data?.status).toBe("failed");

    const retry = await deliveriesRepo.claim(db.client, {
      chatId: 43,
      module: "earning",
      runKey: RUN_KEY,
      leaseOwner: "worker-2",
    });
    expect(retry.ok && retry.data?.status).toBe("sending");
    expect(retry.ok && retry.data?.attempt).toBe(2);
  });

  it("escalates a crashed send to unknown and never reclaims it", async () => {
    const db = setup();
    const claim = await deliveriesRepo.claim(db.client, {
      chatId: 44,
      module: "career",
      runKey: RUN_KEY,
      leaseOwner: "worker-1",
    });
    if (!claim.ok) throw new Error("claim failed");

    // Simulate the process dying mid-send: the lease is now in the past.
    const stored = db.rows("deliveries")[0];
    if (!stored) throw new Error("delivery missing");
    stored.lease_expires_at = new Date(NOW.getTime() - 1000).toISOString();

    const released = await deliveriesRepo.releaseExpiredLeases(db.client, NOW);
    expect(released).toEqual({ ok: true, data: 1 });

    const afterCrash = await deliveriesRepo.get(db.client, {
      chatId: 44,
      module: "career",
      runKey: RUN_KEY,
    });
    expect(afterCrash.ok && afterCrash.data?.status).toBe("unknown");

    const reclaim = await deliveriesRepo.claim(db.client, {
      chatId: 44,
      module: "career",
      runKey: RUN_KEY,
      leaseOwner: "worker-2",
    });
    expect(reclaim).toEqual({ ok: true, data: null });
  });
});

describe("aiUsageRepo", () => {
  it("records the attempt before the call and counts failures against the budget", async () => {
    const db = setup();

    const attempt = await aiUsageRepo.recordAttempt(db.client, {
      module: "news",
      task: "summarize",
      provider: "openai-compatible",
      model: "test-model",
    });
    expect(attempt.ok).toBe(true);
    if (!attempt.ok) return;
    expect(attempt.data.ok).toBe(false);
    expect(attempt.data.error_code).toBe("attempt");

    await aiUsageRepo.finishAttempt(db.client, attempt.data.id, {
      ok: false,
      errorCode: "timeout",
      latencyMs: 20_000,
    });

    const window = {
      from: new Date(NOW.getTime() - 60 * 60_000),
      to: new Date(NOW.getTime() + 60 * 60_000),
    };
    const counted = await aiUsageRepo.countAttemptsBetween(db.client, window);
    expect(counted).toEqual({ ok: true, data: 1 });

    const exhausted = await aiUsageRepo.isBudgetExhausted(db.client, window, 1);
    expect(exhausted).toEqual({ ok: true, data: true });

    const room = await aiUsageRepo.isBudgetExhausted(db.client, window, 5);
    expect(room).toEqual({ ok: true, data: false });
  });

  it("treats a zero budget as exhausted without querying", async () => {
    const db = setup();
    const result = await aiUsageRepo.isBudgetExhausted(
      db.client,
      { from: NOW, to: NOW },
      0,
    );
    expect(result).toEqual({ ok: true, data: true });
  });
});

describe("subscriptionsRepo", () => {
  it("upserts one subscription per chat and module", async () => {
    const db = setup();

    await subscriptionsRepo.upsert(db.client, {
      chatId: 7,
      module: "news",
      isEnabled: true,
    });
    await subscriptionsRepo.upsert(db.client, {
      chatId: 7,
      module: "news",
      isEnabled: false,
      deliveryMode: "off",
    });

    expect(db.rows("subscriptions")).toHaveLength(1);

    const enabled = await subscriptionsRepo.listEnabledForModule(db.client, "news");
    expect(enabled.ok && enabled.data).toHaveLength(0);

    await subscriptionsRepo.upsert(db.client, { chatId: 7, module: "news", isEnabled: true });
    const reenabled = await subscriptionsRepo.listEnabledForModule(db.client, "news");
    expect(reenabled.ok && reenabled.data[0]?.chat_id).toBe(7);
  });
});
