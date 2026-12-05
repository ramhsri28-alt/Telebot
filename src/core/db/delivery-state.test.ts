import { describe, expect, it } from "vitest";
import {
  DELIVERY_LEASE_MS,
  canDeliverNow,
  isDeliveryConfirmed,
  isLeaseExpired,
  requiresManualReview,
  runReadiness,
} from "./delivery-state";
import type { DeliveryStatus } from "./schema";

const NOW = new Date("2026-12-04T01:15:00.000Z");

function delivery(status: DeliveryStatus, leaseExpiresAt: string | null = null) {
  return { status, lease_expires_at: leaseExpiresAt };
}

describe("runReadiness", () => {
  it("is not ready without a run row", () => {
    expect(runReadiness(null)).toEqual({ ready: false, reason: "run_missing" });
  });

  it("is not ready while running or after a failure", () => {
    expect(runReadiness({ status: "running", degradation_notice: null })).toEqual({
      ready: false,
      reason: "run_running",
    });
    expect(runReadiness({ status: "failed", degradation_notice: null })).toEqual({
      ready: false,
      reason: "run_failed",
    });
  });

  it("treats a complete run as ready and not degraded", () => {
    expect(runReadiness({ status: "ok", degradation_notice: null })).toEqual({
      ready: true,
      degraded: false,
      degradationNotice: null,
    });
  });

  it("requires a degradation notice before a partial run is deliverable", () => {
    expect(runReadiness({ status: "partial", degradation_notice: null })).toEqual({
      ready: false,
      reason: "notice_missing",
    });
    expect(runReadiness({ status: "partial", degradation_notice: "   " })).toEqual({
      ready: false,
      reason: "notice_missing",
    });
    expect(
      runReadiness({ status: "partial", degradation_notice: "2 of 7 sources failed" }),
    ).toEqual({
      ready: true,
      degraded: true,
      degradationNotice: "2 of 7 sources failed",
    });
  });
});

describe("lease expiry", () => {
  it("only expires a lease while sending", () => {
    expect(isLeaseExpired(delivery("sent"), NOW)).toBe(false);
    expect(isLeaseExpired(delivery("sending", null), NOW)).toBe(true);
  });

  it("expires exactly at the timestamp, not before", () => {
    const at = new Date(NOW.getTime() + 1000).toISOString();
    expect(isLeaseExpired(delivery("sending", at), NOW)).toBe(false);
    expect(isLeaseExpired(delivery("sending", NOW.toISOString()), NOW)).toBe(true);
  });
});

describe("canDeliverNow", () => {
  const readyRun = { status: "ok" as const, degradation_notice: null };

  it("allows a first attempt when the run is ready and nothing was sent", () => {
    expect(canDeliverNow({ run: readyRun, delivery: null }, NOW)).toEqual({
      allowed: true,
      mode: "first_attempt",
      degradationNotice: null,
    });
  });

  it("blocks when the run is missing or failed", () => {
    expect(canDeliverNow({ run: null, delivery: null }, NOW)).toEqual({
      allowed: false,
      reason: "run_missing",
    });
    expect(
      canDeliverNow(
        { run: { status: "failed", degradation_notice: null }, delivery: null },
        NOW,
      ),
    ).toEqual({ allowed: false, reason: "run_failed" });
  });

  it("passes the degradation notice through for a partial run", () => {
    const decision = canDeliverNow(
      {
        run: { status: "partial", degradation_notice: "1 source unavailable" },
        delivery: null,
      },
      NOW,
    );
    expect(decision).toEqual({
      allowed: true,
      mode: "first_attempt",
      degradationNotice: "1 source unavailable",
    });
  });

  it("never re-sends a confirmed delivery", () => {
    expect(canDeliverNow({ run: readyRun, delivery: delivery("sent") }, NOW)).toEqual({
      allowed: false,
      reason: "already_sent",
    });
    expect(isDeliveryConfirmed("sent")).toBe(true);
    expect(isDeliveryConfirmed("sending")).toBe(false);
  });

  it("blocks a live lease and routes an expired one through recovery", () => {
    const live = new Date(NOW.getTime() + DELIVERY_LEASE_MS).toISOString();
    expect(canDeliverNow({ run: readyRun, delivery: delivery("sending", live) }, NOW)).toEqual({
      allowed: false,
      reason: "send_in_flight",
    });
    expect(
      canDeliverNow({ run: readyRun, delivery: delivery("sending", NOW.toISOString()) }, NOW),
    ).toEqual({ allowed: false, reason: "expired_lease_requires_recovery" });
  });

  it("never retries an unknown outcome automatically", () => {
    expect(canDeliverNow({ run: readyRun, delivery: delivery("unknown") }, NOW)).toEqual({
      allowed: false,
      reason: "unknown_requires_manual_review",
    });
    expect(requiresManualReview("unknown")).toBe(true);
    expect(requiresManualReview("failed")).toBe(false);
  });

  it("allows retrying a failed send", () => {
    expect(canDeliverNow({ run: readyRun, delivery: delivery("failed") }, NOW)).toEqual({
      allowed: true,
      mode: "retry",
      degradationNotice: null,
    });
  });

  it("allows a pending claim row with no lease", () => {
    expect(canDeliverNow({ run: readyRun, delivery: delivery("pending") }, NOW)).toEqual({
      allowed: true,
      mode: "retry",
      degradationNotice: null,
    });
  });
});
