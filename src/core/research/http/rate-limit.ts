/**
 * Per-domain request budget.
 *
 * A fixed window per hostname is deliberate: no long-lived timers, no reliance on
 * a warm instance, and a deterministic decision that can be unit-tested. State is
 * per invocation (serverless instances are not shared), which bounds a single
 * run's politeness; cross-run courtesy is the daily cron cadence plus conditional
 * requests.
 */

export const DEFAULT_MAX_REQUESTS_PER_WINDOW = 6;
export const DEFAULT_WINDOW_MS = 60_000;

export type RateLimitDecision =
  | { allowed: true }
  | { allowed: false; retryAfterMs: number; code: "domain_rate_limited" };

export type DomainRateLimiter = {
  check(hostname: string): RateLimitDecision;
  reset(hostname?: string): void;
};

export type RateLimiterOptions = {
  maxRequests?: number;
  windowMs?: number;
  now?: () => number;
};

type Window = { startedAt: number; count: number };

export function createDomainRateLimiter(options: RateLimiterOptions = {}): DomainRateLimiter {
  const maxRequests = Math.max(1, options.maxRequests ?? DEFAULT_MAX_REQUESTS_PER_WINDOW);
  const windowMs = Math.max(1_000, options.windowMs ?? DEFAULT_WINDOW_MS);
  const now = options.now ?? (() => Date.now());
  const windows = new Map<string, Window>();

  return {
    check(hostname: string): RateLimitDecision {
      const key = hostname.toLowerCase();
      const current = now();
      const existing = windows.get(key);

      if (!existing || current - existing.startedAt >= windowMs) {
        windows.set(key, { startedAt: current, count: 1 });
        return { allowed: true };
      }

      if (existing.count >= maxRequests) {
        return {
          allowed: false,
          retryAfterMs: Math.max(0, windowMs - (current - existing.startedAt)),
          code: "domain_rate_limited",
        };
      }

      existing.count += 1;
      return { allowed: true };
    },

    reset(hostname?: string) {
      if (hostname) windows.delete(hostname.toLowerCase());
      else windows.clear();
    },
  };
}
