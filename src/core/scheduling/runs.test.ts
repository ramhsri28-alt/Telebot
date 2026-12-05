import { describe, expect, it } from "vitest";
import { createFakeQueryClient } from "@/core/db/testing/fake-query-client";
import { silentLogger } from "./logger";
import { createRunContext } from "./run-context";
import {
  beginRun,
  buildDegradationNotice,
  completeRun,
  loadRunPlan,
  planCatchUp,
  recoverStaleRun,
} from "./runs";

const NOW = new Date("2026-12-04T00:20:00.000Z");

describe("planCatchUp", () => {
  it("treats a first-ever run as no catch-up", () => {
    const plan = planCatchUp({ todayKey: "2026-12-04", lastSuccessRunKey: null });
    expect(plan.ok && plan.data).toEqual({
      runKey: "2026-12-04",
      catchupDays: 0,
      truncated: false,
      lastSuccessRunKey: null,
    });
  });

  it("sizes the window from the last successful day", () => {
    const plan = planCatchUp({ todayKey: "2026-12-04", lastSuccessRunKey: "2026-12-02" });
    expect(plan.ok && plan.data.catchupDays).toBe(2);
    expect(plan.ok && plan.data.truncated).toBe(false);
  });

  it("caps the window at three days and reports truncation", () => {
    const plan = planCatchUp({ todayKey: "2026-12-10", lastSuccessRunKey: "2026-12-01" });
    expect(plan.ok && plan.data.catchupDays).toBe(3);
    expect(plan.ok && plan.data.truncated).toBe(true);
  });

  it("does not catch up when the last success is today or later", () => {
    expect(planCatchUp({ todayKey: "2026-12-04", lastSuccessRunKey: "2026-12-04" }).ok && true).toBe(
      true,
    );
    const plan = planCatchUp({ todayKey: "2026-12-04", lastSuccessRunKey: "2026-12-05" });
    expect(plan.ok && plan.data.catchupDays).toBe(0);
  });

  it("rejects an invalid today key", () => {
    const plan = planCatchUp({ todayKey: "2026-02-31", lastSuccessRunKey: null });
    expect(plan.ok).toBe(false);
    if (plan.ok) return;
    expect(plan.error.code).toBe("invalid_run_key");
  });

  it("falls back to no catch-up for a corrupt last-success key", () => {
    const plan = planCatchUp({ todayKey: "2026-12-04", lastSuccessRunKey: "not-a-date" });
    expect(plan.ok && plan.data.catchupDays).toBe(0);
    expect(plan.ok && plan.data.lastSuccessRunKey).toBeNull();
  });
});

describe("buildDegradationNotice", () => {
  it("names the lost sources and the empty outcome", () => {
    const notice = buildDegradationNotice({ sourcesOk: 5, sourcesFailed: 2, itemsNew: 0 });
    expect(notice).toContain("2 of 7 sources failed");
    expect(notice).toContain("no new items");
    expect(notice.length).toBeLessThanOrEqual(500);
  });

  it("always produces a non-empty notice", () => {
    expect(buildDegradationNotice({ sourcesOk: 1, sourcesFailed: 0, itemsNew: 3 }).length).toBeGreaterThan(0);
  });
});

describe("beginRun / completeRun", () => {
  it("downgrades a claimed-ok run that lost sources to partial with a notice", async () => {
    const db = createFakeQueryClient({}, { now: () => NOW });
    const context = createRunContext({
      module: "news",
      runKey: "2026-12-04",
      now: NOW,
      logger: silentLogger,
    });
    context.recordSourceResult(true);
    context.recordSourceResult(false);
    context.recordItems({ created: 3 });

    const started = await beginRun(db.client, {
      module: "news",
      runKey: "2026-12-04",
      catchupDays: 1,
      now: NOW,
      logger: silentLogger,
    });
    expect(started.ok && started.data.status).toBe("running");
    expect(started.ok && started.data.catchup_days).toBe(1);

    const finished = await completeRun(db.client, {
      module: "news",
      runKey: "2026-12-04",
      context,
      status: "ok",
      now: NOW,
    });

    expect(finished.ok).toBe(true);
    if (!finished.ok) return;
    expect(finished.data.status).toBe("partial");
    expect(finished.data.degradation_notice).toContain("1 of 2 sources failed");
    expect(finished.data.items_new).toBe(3);
    expect(finished.data.finished_at).toBe(NOW.toISOString());

    context.dispose();
  });

  it("keeps an explicit degradation notice for a partial run", async () => {
    const db = createFakeQueryClient({}, { now: () => NOW });
    const context = createRunContext({ module: "news", runKey: "2026-12-04", now: NOW });
    context.recordSourceResult(false);

    await beginRun(db.client, { module: "news", runKey: "2026-12-04", now: NOW });
    const finished = await completeRun(db.client, {
      module: "news",
      runKey: "2026-12-04",
      context,
      status: "partial",
      degradationNotice: "Kathmandu Post feed timed out",
      now: NOW,
    });

    expect(finished.ok && finished.data.degradation_notice).toBe("Kathmandu Post feed timed out");
    context.dispose();
  });

  it("records a failed run with its error", async () => {
    const db = createFakeQueryClient({}, { now: () => NOW });
    const context = createRunContext({ module: "news", runKey: "2026-12-04", now: NOW });

    await beginRun(db.client, { module: "news", runKey: "2026-12-04", now: NOW });
    const finished = await completeRun(db.client, {
      module: "news",
      runKey: "2026-12-04",
      context,
      status: "failed",
      error: "all sources failed",
      now: NOW,
    });

    expect(finished.ok && finished.data.status).toBe("failed");
    expect(finished.ok && finished.data.error).toBe("all sources failed");
    context.dispose();
  });
});

describe("recovery", () => {
  it("marks a stale running row failed so the next invocation can re-collect", async () => {
    const db = createFakeQueryClient({}, { now: () => new Date("2026-12-04T00:00:00.000Z") });
    await beginRun(db.client, {
      module: "news",
      runKey: "2026-12-04",
      now: new Date("2026-12-04T00:00:00.000Z"),
    });

    const recovered = await recoverStaleRun(db.client, {
      module: "news",
      runKey: "2026-12-04",
      now: NOW,
      staleAfterMs: 10 * 60_000,
      logger: silentLogger,
    });

    expect(recovered.ok).toBe(true);
    if (!recovered.ok) return;
    expect(recovered.data).toHaveLength(1);
    expect(recovered.data[0]?.status).toBe("failed");

    const again = await recoverStaleRun(db.client, {
      module: "news",
      runKey: "2026-12-04",
      now: NOW,
      staleAfterMs: 10 * 60_000,
    });
    expect(again.ok && again.data).toHaveLength(0);
  });

  it("leaves a fresh running row alone", async () => {
    const db = createFakeQueryClient({}, { now: () => NOW });
    await beginRun(db.client, { module: "news", runKey: "2026-12-04", now: NOW });

    const recovered = await recoverStaleRun(db.client, {
      module: "news",
      runKey: "2026-12-04",
      now: NOW,
      staleAfterMs: 10 * 60_000,
    });
    expect(recovered.ok && recovered.data).toHaveLength(0);
  });

  it("computes the catch-up window from the last successful run", async () => {
    const db = createFakeQueryClient({}, { now: () => NOW });
    const context = createRunContext({ module: "news", runKey: "2026-12-02", now: NOW });

    await beginRun(db.client, { module: "news", runKey: "2026-12-02", now: NOW });
    await completeRun(db.client, {
      module: "news",
      runKey: "2026-12-02",
      context,
      status: "ok",
      now: NOW,
    });
    context.dispose();

    const plan = await loadRunPlan(db.client, { module: "news", todayKey: "2026-12-04" });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.data.lastSuccessRunKey).toBe("2026-12-02");
    expect(plan.data.catchupDays).toBe(2);
    expect(plan.data.truncated).toBe(false);
  });

  it("returns a first-run plan when the module never succeeded", async () => {
    const db = createFakeQueryClient();
    const plan = await loadRunPlan(db.client, { module: "news", todayKey: "2026-12-04" });
    expect(plan.ok && plan.data.lastSuccessRunKey).toBeNull();
    expect(plan.ok && plan.data.catchupDays).toBe(0);
  });
});
