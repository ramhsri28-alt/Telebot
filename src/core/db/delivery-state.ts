import type { DeliveryRow, DeliveryStatus, RunRow, RunStatus } from "./schema";

/**
 * Pure delivery/readiness policy. No clock, no I/O: every function takes the
 * values it needs, so all of this is unit-tested directly.
 *
 * Two accepted decisions live here:
 *   1. a `partial` run is deliverable **only** with a degradation notice;
 *   2. a send has an outcome, and an ambiguous outcome is never retried blindly.
 */

/** How long a send may hold its lease before it is treated as crashed. */
export const DELIVERY_LEASE_MS = 120_000;
/** A `running` row with no heartbeat for this long is dead (Vercel max duration is 300 s). */
export const RUN_STALE_AFTER_MS = 10 * 60_000;

export const DELIVERY_STATES: readonly DeliveryStatus[] = [
  "pending",
  "sending",
  "sent",
  "failed",
  "unknown",
];

export type RunReadiness =
  | { ready: true; degraded: boolean; degradationNotice: string | null }
  | { ready: false; reason: "run_missing" | "run_running" | "run_failed" | "notice_missing" };

/**
 * `ok` and `partial` are ready; `partial` must explain itself. A missing or
 * failed run is never ready — sending an empty digest is worse than sending none.
 */
export function runReadiness(run: Pick<RunRow, "status" | "degradation_notice"> | null): RunReadiness {
  if (!run) return { ready: false, reason: "run_missing" };
  if (run.status === "running") return { ready: false, reason: "run_running" };
  if (run.status === "failed") return { ready: false, reason: "run_failed" };

  const notice = run.degradation_notice?.trim() ?? "";
  if (run.status === "partial" && notice.length === 0) {
    return { ready: false, reason: "notice_missing" };
  }

  return {
    ready: true,
    degraded: run.status === "partial",
    degradationNotice: notice.length > 0 ? notice : null,
  };
}

export function isRunReady(status: RunStatus): boolean {
  return status === "ok" || status === "partial";
}

export function isLeaseExpired(
  delivery: Pick<DeliveryRow, "status" | "lease_expires_at">,
  now: Date,
): boolean {
  if (delivery.status !== "sending") return false;
  if (!delivery.lease_expires_at) return true;
  const expiry = Date.parse(delivery.lease_expires_at);
  return Number.isNaN(expiry) || expiry <= now.getTime();
}

/** `sent` is the only state that means "the owner has it". */
export function isDeliveryConfirmed(status: DeliveryStatus): boolean {
  return status === "sent";
}

/** `unknown` may already have reached the chat: only a human may resolve it. */
export function requiresManualReview(status: DeliveryStatus): boolean {
  return status === "unknown";
}

export type DeliveryDecision =
  | { allowed: true; mode: "first_attempt" | "retry"; degradationNotice: string | null }
  | { allowed: false; reason: string };

/**
 * The single gate used before a Telegram send. Deliberately conservative: an
 * existing `sending` lease, a confirmed send, or an ambiguous `unknown` blocks.
 */
export function canDeliverNow(
  input: {
    run: Pick<RunRow, "status" | "degradation_notice"> | null;
    delivery: Pick<DeliveryRow, "status" | "lease_expires_at"> | null;
  },
  now: Date,
): DeliveryDecision {
  const readiness = runReadiness(input.run);
  if (!readiness.ready) {
    return { allowed: false, reason: readiness.reason };
  }

  const delivery = input.delivery;
  if (!delivery) {
    return { allowed: true, mode: "first_attempt", degradationNotice: readiness.degradationNotice };
  }

  if (delivery.status === "sent") {
    return { allowed: false, reason: "already_sent" };
  }
  if (delivery.status === "unknown") {
    return { allowed: false, reason: "unknown_requires_manual_review" };
  }
  if (delivery.status === "sending" && !isLeaseExpired(delivery, now)) {
    return { allowed: false, reason: "send_in_flight" };
  }
  if (delivery.status === "sending" && isLeaseExpired(delivery, now)) {
    // The crash recovery step must run first; it escalates this row to `unknown`.
    return { allowed: false, reason: "expired_lease_requires_recovery" };
  }

  return { allowed: true, mode: "retry", degradationNotice: readiness.degradationNotice };
}
