import { describe, expect, it } from "vitest";

import {
  QUEUE_MAX_DELIVERIES,
  isPermanentQueueFailure,
  queueRetryDirective,
  retryDelaySeconds,
  retryWindowSeconds,
} from "./queue-retry";

describe("queue retry policy", () => {
  it("backs off from one minute to a fixed ceiling", () => {
    expect([1, 2, 3, 4, 5, 6, 7].map(retryDelaySeconds)).toEqual([
      60, 120, 240, 480, 900, 900, 900,
    ]);
  });

  it("covers long enough for a transient outage and finishes before the next run", () => {
    const window = retryWindowSeconds();

    // 60 + 120 + 240 + 480 + seven 900s delays = 2 hours, against a 24 hour gap
    // to the next collection.
    expect(window).toBe(2 * 60 * 60);
    expect(QUEUE_MAX_DELIVERIES).toBe(12);
  });

  it("keeps retrying real collection failures", () => {
    expect(queueRetryDirective(new Error("career_collection_failed:500:boom"), { deliveryCount: 2 }))
      .toEqual({ afterSeconds: 120 });
    expect(queueRetryDirective(new Error("delivery_failed:503:no_db"), { deliveryCount: 3 }))
      .toEqual({ afterSeconds: 240 });
    expect(queueRetryDirective(new Error("fetch failed"), { deliveryCount: 1 }))
      .toEqual({ afterSeconds: 60 });
  });

  it("acknowledges only failures that cannot recover by themselves", () => {
    expect(isPermanentQueueFailure(new Error("cron_not_configured"))).toBe(true);
    expect(isPermanentQueueFailure(new Error("career_collection_failed:401:unauthorized"))).toBe(
      true,
    );

    expect(isPermanentQueueFailure(new Error("career_collection_failed:500:boom"))).toBe(false);
    expect(isPermanentQueueFailure(new Error("earning_collection_failed:503:config"))).toBe(false);
    expect(isPermanentQueueFailure(new Error("timeout"))).toBe(false);

    expect(queueRetryDirective(new Error("cron_not_configured"))).toEqual({ acknowledge: true });
  });
});
