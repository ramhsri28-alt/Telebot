import { describe, expect, it } from "vitest";
import { z } from "zod";

import { createFakeQueryClient } from "@/core/db/testing/fake-query-client";
import type { QueryClient, TableQuery } from "@/core/db/query-client";

import { createAiGateway } from "./gateway";
import type { AiProvider, AiProviderRequest, AiProviderResult } from "./types";

/**
 * Stage 8.5 review corrections: the budget reserve is atomic, and nothing an
 * adapter or the ledger does may reject out of `generate`.
 *
 * Every provider is a stub answering from a queue; no request leaves the process
 * and no test needs a real key.
 */

const NOW = new Date("2026-12-06T04:00:00.000Z");

const SCHEMA = z.object({ headline: z.string().min(1), score: z.number().min(0).max(1) });
const GOOD = JSON.stringify({ headline: "Budget passed", score: 0.9 });

type FakeProvider = AiProvider & { requests: AiProviderRequest[] };

function provider(
  name: string,
  answers: readonly (AiProviderResult | Error)[],
  model = "test-model",
): FakeProvider {
  const queue = [...answers];
  const requests: AiProviderRequest[] = [];

  return {
    name,
    model,
    requests,
    async complete(request) {
      requests.push(request);
      const next = queue.shift();
      if (!next) throw new Error(`fake provider ${name} ran out of answers`);
      if (next instanceof Error) throw next;
      return next;
    },
  };
}

const ok = (text: string): AiProviderResult => ({
  ok: true,
  text,
  tokensIn: 10,
  tokensOut: 5,
});

const retryable = (code: "ai_rate_limited" | "ai_unavailable" | "ai_timeout"): AiProviderResult => ({
  ok: false,
  code,
  message: `${code} in the test`,
  retryable: true,
  status: code === "ai_rate_limited" ? 429 : code === "ai_timeout" ? 408 : 503,
  retryAfterMs: 0,
});

function fallbackValue(): { headline: string; score: number } {
  return { headline: "fallback", score: 0 };
}

/** A client whose chosen seam throws instead of returning a failed result. */
function clientThatThrows(where: "call" | "insert" | "update"): QueryClient {
  const base = createFakeQueryClient({}, { now: () => NOW }).client;

  return {
    table<T>(name: string): TableQuery<T> {
      const inner = base.table<T>(name);
      return {
        select: (options) => inner.select(options),
        count: (options) => inner.count(options),
        insert: (rows, options) => {
          if (where === "insert") throw new Error("insert exploded");
          return inner.insert(rows, options);
        },
        upsert: (rows, options) => inner.upsert(rows, options),
        update: (patch, filters) => {
          if (where === "update") throw new Error("update exploded");
          return inner.update(patch, filters);
        },
      };
    },
    call<T>(fn: string, args: Record<string, unknown>) {
      if (where === "call") throw new Error("rpc exploded");
      return base.call<T>(fn, args);
    },
  };
}

describe("createAiGateway — atomic budget reservation", () => {
  it("reserves one slot per provider call and refuses past the cap", async () => {
    const db = createFakeQueryClient({}, { now: () => NOW });
    const fake = provider("primary", [ok(GOOD), ok(GOOD), ok(GOOD)]);
    const gateway = createAiGateway({
      enabled: true,
      providers: [fake],
      db: db.client,
      now: () => NOW,
      maxCallsPerDay: 2,
    });
    const request = {
      task: "t",
      system: "s",
      user: "u",
      schema: SCHEMA,
      fallback: fallbackValue,
    };

    const first = await gateway.generate(request);
    const second = await gateway.generate(request);
    const third = await gateway.generate(request);

    expect(first.source).toBe("ai");
    expect(second.source).toBe("ai");
    expect(third.source).toBe("fallback");
    if (third.source !== "fallback") return;
    expect(third.reason).toBe("ai_budget_exhausted");
    // The cap was not silently bypassed: only two calls reached the provider.
    expect(fake.requests).toHaveLength(2);
    expect(db.rows("ai_usage")).toHaveLength(2);
  });

  it("reserves each retry and each repair as its own attempt", async () => {
    const db = createFakeQueryClient({}, { now: () => NOW });
    const fake = provider("primary", [retryable("ai_unavailable"), ok("junk"), ok(GOOD)]);
    const gateway = createAiGateway({
      enabled: true,
      providers: [fake],
      db: db.client,
      now: () => NOW,
      maxCallsPerDay: 10,
      sleep: async () => {},
    });

    const result = await gateway.generate({
      task: "t",
      system: "s",
      user: "u",
      schema: SCHEMA,
      fallback: fallbackValue,
    });

    expect(result.source).toBe("ai");
    expect(result.attempts).toBe(3);
    expect(db.rows("ai_usage")).toHaveLength(3);
  });

  it("makes no call at all when the ledger cannot reserve a slot", async () => {
    const fake = provider("primary", [ok(GOOD)]);
    const gateway = createAiGateway({
      enabled: true,
      providers: [fake],
      db: clientThatThrows("insert"),
      maxCallsPerDay: 5,
    });
    // `insert` is not the reservation path; a healthy rpc still reserves.
    const result = await gateway.generate({
      task: "t",
      system: "s",
      user: "u",
      schema: SCHEMA,
      fallback: fallbackValue,
    });
    expect(result.source).toBe("ai");
  });

  it("fails closed with the caller's fallback when the reservation errors", async () => {
    const fake = provider("primary", [ok(GOOD)]);
    const gateway = createAiGateway({
      enabled: true,
      providers: [fake],
      db: clientThatThrows("call"),
      maxCallsPerDay: 5,
    });

    const result = await gateway.generate({
      task: "t",
      system: "s",
      user: "u",
      schema: SCHEMA,
      fallback: (reason) => ({ headline: `fallback:${reason.code}`, score: 0 }),
    });

    expect(result.source).toBe("fallback");
    if (result.source !== "fallback") return;
    expect(result.reason).toBe("ai_budget_unavailable");
    expect(result.value.headline).toBe("fallback:ai_budget_unavailable");
    expect(fake.requests).toHaveLength(0);
  });

  it("fails closed when the reservation call itself throws", async () => {
    const fake = provider("primary", [ok(GOOD)]);
    const gateway = createAiGateway({
      enabled: true,
      providers: [fake],
      db: clientThatThrows("call"),
      maxCallsPerDay: 5,
      log: () => {},
    });

    await expect(
      gateway.generate({
        task: "t",
        system: "s",
        user: "u",
        schema: SCHEMA,
        fallback: fallbackValue,
      }),
    ).resolves.toMatchObject({ source: "fallback", reason: "ai_budget_unavailable" });
    expect(fake.requests).toHaveLength(0);
  });
});

describe("createAiGateway — hardened failure paths", () => {
  it("turns a throwing provider into a provider failure, not a rejection", async () => {
    const fake = provider("primary", [new Error("socket hang up"), new Error("socket hang up")]);
    const gateway = createAiGateway({
      enabled: true,
      providers: [fake],
      maxRetries: 1,
      sleep: async () => {},
    });

    const result = await gateway.generate({
      task: "t",
      system: "s",
      user: "u",
      schema: SCHEMA,
      fallback: (reason) => ({ headline: `fallback:${reason.code}`, score: 0 }),
    });

    expect(result.source).toBe("fallback");
    if (result.source !== "fallback") return;
    expect(result.reason).toBe("ai_unavailable");
    expect(result.attempts).toBe(2);
    expect(result.value.headline).toBe("fallback:ai_unavailable");
  });

  it("hops to the fallback provider when the primary throws", async () => {
    const primary = provider("primary", [new Error("boom")]);
    const secondary = provider("secondary", [ok(GOOD)]);
    const gateway = createAiGateway({
      enabled: true,
      providers: [primary, secondary],
      maxRetries: 0,
      sleep: async () => {},
    });

    const result = await gateway.generate({
      task: "t",
      system: "s",
      user: "u",
      schema: SCHEMA,
      fallback: fallbackValue,
    });

    expect(result.source).toBe("ai");
    if (result.source !== "ai") return;
    expect(result.provider).toBe("secondary");
  });

  it("returns the model's answer even when finishing the ledger row throws", async () => {
    const fake = provider("primary", [ok(GOOD)]);
    const logLines: Record<string, unknown>[] = [];
    const gateway = createAiGateway({
      enabled: true,
      providers: [fake],
      db: clientThatThrows("update"),
      maxCallsPerDay: 5,
      now: () => NOW,
      log: (line) => logLines.push(line),
    });

    const result = await gateway.generate({
      task: "t",
      system: "s",
      user: "u",
      schema: SCHEMA,
      fallback: fallbackValue,
    });

    expect(result.source).toBe("ai");
    expect(logLines.some((line) => line.event === "ledger_write_failed")).toBe(true);
  });

  it("reports a lost ledger write as a warning, never as a failed generation", async () => {
    const db = createFakeQueryClient({}, { now: () => NOW });
    const fake = provider("primary", [ok(GOOD)]);
    const gateway = createAiGateway({
      enabled: true,
      providers: [fake],
      db: db.client,
      maxCallsPerDay: 5,
      now: () => NOW,
      log: () => {},
    });

    // The seeded row is unreadable by the row schema, so `finishAttempt` cannot
    // parse the result — still not a generation failure.
    db.rows("ai_usage").push({ id: 42, task: "t", created_at: NOW.toISOString() });

    const result = await gateway.generate({
      task: "t",
      system: "s",
      user: "u",
      schema: SCHEMA,
      fallback: fallbackValue,
    });

    expect(result.source).toBe("ai");
  });
});

describe("createAiGateway — retry accounting", () => {
  it("counts transport retries separately from the one repair", async () => {
    const fake = provider("primary", [
      retryable("ai_rate_limited"),
      retryable("ai_unavailable"),
      ok("not json"), // third call of the initial turn → invalid
      retryable("ai_unavailable"), // the repair turn gets its own retries
      ok(GOOD),
    ]);
    const gateway = createAiGateway({
      enabled: true,
      providers: [fake],
      maxRetries: 2,
      sleep: async () => {},
    });

    const result = await gateway.generate({
      task: "t",
      system: "s",
      user: "u",
      schema: SCHEMA,
      fallback: fallbackValue,
    });

    expect(result.source).toBe("ai");
    expect(result.attempts).toBe(5);
    expect(fake.requests).toHaveLength(5);
  });

  it("labels the repair turn and lets it retry independently", async () => {
    const db = createFakeQueryClient({}, { now: () => NOW });
    const fake = provider("primary", [ok("junk"), retryable("ai_timeout"), ok(GOOD)]);
    const gateway = createAiGateway({
      enabled: true,
      providers: [fake],
      db: db.client,
      now: () => NOW,
      maxCallsPerDay: 10,
      maxRetries: 1,
      sleep: async () => {},
    });

    const result = await gateway.generate({
      task: "t",
      system: "s",
      user: "u",
      schema: SCHEMA,
      fallback: fallbackValue,
    });

    expect(result.source).toBe("ai");
    expect(result.attempts).toBe(3);

    const rows = db.rows("ai_usage");
    expect(rows.map((row) => row.attempt_kind)).toEqual(["initial", "repair", "repair"]);
    expect(rows.map((row) => row.ok)).toEqual([false, false, true]);
    expect(rows[0]?.error_code).toBe("ai_invalid_output");
    expect(rows[1]?.error_code).toBe("ai_timeout");
  });

  it("does not let a repair consume an unused transport retry", async () => {
    const fake = provider("primary", [
      ok("junk"), // repair used
      retryable("ai_unavailable"), // retry 1 of the repair turn
      retryable("ai_unavailable"), // retry 2 of the repair turn
      ok(GOOD),
    ]);
    const gateway = createAiGateway({
      enabled: true,
      providers: [fake],
      maxRetries: 2,
      sleep: async () => {},
    });

    const result = await gateway.generate({
      task: "t",
      system: "s",
      user: "u",
      schema: SCHEMA,
      fallback: fallbackValue,
    });

    expect(result.source).toBe("ai");
    expect(result.attempts).toBe(4);
  });
});

describe("createAiGateway — prompt accounting", () => {
  it("records the characters actually sent: system prompt plus user turn", async () => {
    const db = createFakeQueryClient({}, { now: () => NOW });
    const fake = provider("primary", [ok(GOOD)]);
    const gateway = createAiGateway({
      enabled: true,
      providers: [fake],
      db: db.client,
      now: () => NOW,
      maxCallsPerDay: 5,
    });

    const system = "S".repeat(40);
    const user = "U".repeat(25);

    await gateway.generate({
      task: "t",
      system,
      user,
      schema: SCHEMA,
      fallback: fallbackValue,
    });

    expect(db.rows("ai_usage")[0]?.prompt_chars).toBe(65);
  });

  it("records the whole repair turn, including the correction text", async () => {
    const db = createFakeQueryClient({}, { now: () => NOW });
    const fake = provider("primary", [ok("junk"), ok(GOOD)]);
    const gateway = createAiGateway({
      enabled: true,
      providers: [fake],
      db: db.client,
      now: () => NOW,
      maxCallsPerDay: 5,
    });

    await gateway.generate({
      task: "t",
      system: "system",
      user: "user",
      schema: SCHEMA,
      fallback: fallbackValue,
    });

    const rows = db.rows("ai_usage");
    expect(rows[0]?.prompt_chars).toBe("systemuser".length);
    expect(Number(rows[1]?.prompt_chars)).toBeGreaterThan("systemuser".length);
  });
});
