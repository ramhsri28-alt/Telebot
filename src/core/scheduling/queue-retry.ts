/**
 * Queue retry policy.
 *
 * A queue message must retry a genuine temporary failure (a Supabase blip, a slow
 * source, a timeout) and must not retry a failure that can never succeed.
 *
 * Backoff: 60s, 120s, 240s, 480s, then 900s. With `maxDeliveries: 12` in
 * `vercel.json` that is about 1 hour 40 minutes of coverage — long enough for a
 * transient outage, and finished well before the next day's collection, which is
 * when the work is recovered anyway (catch-up covers up to three days).
 *
 * Only permanent failures are acknowledged early: a missing cron secret or a
 * rejected bearer token cannot fix itself between two deliveries.
 */

/** Must match `maxDeliveries` for both topics in `vercel.json`. */
export const QUEUE_MAX_DELIVERIES = 12;

const MAX_DELAY_SECONDS = 900;
const BASE_DELAY_SECONDS = 60;

/** Delay before the next delivery. `deliveryCount` is 1 on the first failure. */
export function retryDelaySeconds(deliveryCount: number): number {
  const attempt = Number.isFinite(deliveryCount) ? Math.max(1, Math.floor(deliveryCount)) : 1;
  return Math.min(BASE_DELAY_SECONDS * 2 ** (attempt - 1), MAX_DELAY_SECONDS);
}

/** Total coverage of the attempts, in seconds; used by tests and by the docs. */
export function retryWindowSeconds(deliveries: number = QUEUE_MAX_DELIVERIES): number {
  let total = 0;
  for (let attempt = 1; attempt < Math.max(1, deliveries); attempt += 1) {
    total += retryDelaySeconds(attempt);
  }
  return total;
}

/**
 * A permanent failure is one that cannot succeed on a later delivery of the same
 * message. Collection work that failed for a real reason is never permanent.
 */
export function isPermanentQueueFailure(error: unknown): boolean {
  const message =
    error instanceof Error ? error.message : typeof error === "string" ? error : "";

  if (message.startsWith("cron_not_configured")) return true;
  // The route rejected our bearer token: the secret will not change by itself.
  return /_collection_failed:401/.test(message);
}

export type QueueRetryDirective = { afterSeconds: number } | { acknowledge: true };

export function queueRetryDirective(
  error: unknown,
  metadata: { deliveryCount?: number } = {},
): QueueRetryDirective {
  if (isPermanentQueueFailure(error)) return { acknowledge: true };
  return { afterSeconds: retryDelaySeconds(metadata.deliveryCount ?? 1) };
}
