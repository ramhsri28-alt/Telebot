import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { QUEUE_MAX_DELIVERIES } from "./queue-retry";

/**
 * Regression guard for the production queue wiring.
 *
 * Vercel Queues pins a push-mode message to the deployment that published it, so
 * a message published by an old deployment keeps running that old code until it
 * is acknowledged, expires, or reaches `maxDeliveries`. The bound is what stops
 * a bad deployment from consuming compute for the whole 24 hour retention
 * window. Topics must stay stable: a renamed topic needs a new consumer.
 */

type Trigger = {
  type: string;
  topic: string;
  retryAfterSeconds?: number;
  maxDeliveries?: number;
};

const configPath = fileURLToPath(new URL("../../../vercel.json", import.meta.url));
const config = JSON.parse(readFileSync(configPath, "utf8")) as {
  crons?: Array<{ path: string; schedule: string }>;
  functions?: Record<string, { experimentalTriggers?: Trigger[] }>;
};

function triggers(): Array<{ route: string; trigger: Trigger }> {
  return Object.entries(config.functions ?? {}).flatMap(([route, entry]) =>
    (entry.experimentalTriggers ?? []).map((trigger) => ({ route, trigger })),
  );
}

describe("production queue deployment config", () => {
  it("keeps both queue topics with a bounded retry", () => {
    expect(triggers()).toHaveLength(2);
    for (const { trigger } of triggers()) {
      expect(trigger.type).toBe("queue/v2beta");
      expect(typeof trigger.maxDeliveries).toBe("number");
      expect(trigger.maxDeliveries).toBeGreaterThan(0);
      // Bounded, but large enough for the backoff window in queue-retry.ts.
      expect(trigger.maxDeliveries).toBe(QUEUE_MAX_DELIVERIES);
    }
    expect(triggers().map(({ trigger }) => trigger.topic).sort()).toEqual([
      "telebot-automation",
      "telebot-delivery",
    ]);
  });

  it("keeps the bootstrap delivery cron and no static collection cron", () => {
    // Collection runs from the dynamic, owner-time schedules in production.
    expect(config.crons).toEqual([{ path: "/api/cron/deliver", schedule: "15 0 * * *" }]);
  });
});
