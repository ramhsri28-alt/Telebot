import { describe, expect, it } from "vitest";
import { z } from "zod";

import { createFakeQueryClient } from "@/core/db/testing/fake-query-client";

import { createAiGateway, createAiGatewayFromConfig, extractJsonText } from "./gateway";
import { readConfig } from "@/core/config/env";
import type {
  AiProvider,
  AiProviderRequest,
  AiProviderResult,
} from "./types";

/**
 * Gateway behaviour: resolution order, retries, the repair attempt, the ledger and
 * the guarantee that a caller always gets a value.
 *
 * Providers are fakes that answer from a queue, so no request leaves the process
 * and no test needs a real key.
 */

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

describe("createAiGateway — success", () => {
  it("returns the validated value with provenance", async () => {
    const fake = provider("primary", [ok(GOOD)]);
    const gateway = createAiGateway({ enabled: true, providers: [fake] });

    const result = await gateway.generate({
      task: "news_enrich",
      moduleId: "news",
      system: "system",
      user: "user",
      schema: SCHEMA,
      fallback: () => null,
    });

    expect(result.source).toBe("ai");
    if (result.source !== "ai") return;
    expect(result.value).toEqual({ headline: "Budget passed", score: 0.9 });
    expect(result.provider).toBe("primary");
    expect(result.attempts).toBe(1);
    expect(gateway.enabled).toBe(true);
  });

  it("tolerates a fenced JSON block", async () => {
    const fake = provider("primary", [ok("```json\n" + GOOD + "\n```")]);
    const gateway = createAiGateway({ enabled: true, providers: [fake] });

    const result = await gateway.generate({
      task: "t",
      system: "s",
      user: "u",
      schema: SCHEMA,
      fallback: () => null,
    });

    expect(result.source).toBe("ai");
    expect(extractJsonText("```\n{\"a\":1}\n```")).toBe("{\"a\":1}");
  });
});

describe("createAiGateway — deterministic paths", () => {
  it("skips the provider entirely when AI is disabled", async () => {
    const fake = provider("primary", []);
    const gateway = createAiGateway({ enabled: false, providers: [fake] });

    const result = await gateway.generate({
      task: "t",
      system: "s",
      user: "u",
      schema: SCHEMA,
      fallback: (reason) => ({ headline: reason.code, score: 0 }),
    });

    expect(result.source).toBe("fallback");
    if (result.source !== "fallback") return;
    expect(result.reason).toBe("ai_disabled");
    expect(result.value.headline).toBe("ai_disabled");
    expect(fake.requests).toHaveLength(0);
    expect(gateway.enabled).toBe(false);
  });

  it("reports a missing provider as not configured", async () => {
    const gateway = createAiGateway({ enabled: true, providers: [] });

    const result = await gateway.generate({
      task: "t",
      system: "s",
      user: "u",
      schema: SCHEMA,
      fallback: () => ({ headline: "fallback-value", score: 0 }),
    });

    expect(result.source).toBe("fallback");
    if (result.source !== "fallback") return;
    expect(result.reason).toBe("ai_not_configured");
    expect(result.value.headline).toBe("fallback-value");
  });

  it("stops calling the provider once the Nepal-day budget is spent", async () => {
    const now = new Date("2026-12-06T03:00:00.000Z");
    const db = createFakeQueryClient(
      {
        ai_usage: Array.from({ length: 3 }, () => ({
          task: "t",
          ok: true,
          created_at: now.toISOString(),
        })),
      },
      { now: () => now },
    );
    const fake = provider("primary", [ok(GOOD)]);
    const gateway = createAiGateway({
      enabled: true,
      providers: [fake],
      db: db.client,
      maxCallsPerDay: 3,
      now: () => now,
    });

    const result = await gateway.generate({
      task: "t",
      system: "s",
      user: "u",
      schema: SCHEMA,
      fallback: () => null,
    });

    expect(result.source).toBe("fallback");
    if (result.source !== "fallback") return;
    expect(result.reason).toBe("ai_budget_exhausted");
    expect(fake.requests).toHaveLength(0);
  });
});

describe("createAiGateway — recovery", () => {
  it("retries a recoverable failure once, then succeeds", async () => {
    const fake = provider("primary", [
      { ok: false, code: "ai_rate_limited", message: "slow down", retryable: true, status: 429, retryAfterMs: 0 },
      ok(GOOD),
    ]);
    const gateway = createAiGateway({
      enabled: true,
      providers: [fake],
      sleep: async () => {},
    });

    const result = await gateway.generate({
      task: "t",
      system: "s",
      user: "u",
      schema: SCHEMA,
      fallback: () => null,
    });

    expect(result.source).toBe("ai");
    expect(result.attempts).toBe(2);
    expect(fake.requests).toHaveLength(2);
  });

  it("hops to the single fallback provider when the primary fails permanently", async () => {
    const primary = provider("primary", [
      { ok: false, code: "ai_unauthorized", message: "bad key", retryable: false, status: 401, retryAfterMs: null },
    ]);
    const secondary = provider("secondary", [ok(GOOD)]);
    const gateway = createAiGateway({ enabled: true, providers: [primary, secondary] });

    const result = await gateway.generate({
      task: "t",
      system: "s",
      user: "u",
      schema: SCHEMA,
      fallback: () => null,
    });

    expect(result.source).toBe("ai");
    if (result.source !== "ai") return;
    expect(result.provider).toBe("secondary");
    expect(primary.requests).toHaveLength(1);
    expect(secondary.requests).toHaveLength(1);
  });

  it("falls back when every provider fails, and reports the last reason", async () => {
    const primary = provider("primary", [
      { ok: false, code: "ai_timeout", message: "timed out", retryable: true, status: null, retryAfterMs: null },
      { ok: false, code: "ai_timeout", message: "timed out", retryable: true, status: null, retryAfterMs: null },
    ]);
    const secondary = provider("secondary", [
      { ok: false, code: "ai_unavailable", message: "down", retryable: true, status: 503, retryAfterMs: null },
      { ok: false, code: "ai_unavailable", message: "down", retryable: true, status: 503, retryAfterMs: null },
    ]);
    const gateway = createAiGateway({
      enabled: true,
      providers: [primary, secondary],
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
    expect(result.value.headline).toBe("fallback:ai_unavailable");
    expect(result.provider).toBe("secondary");
    expect(result.attempts).toBe(4);
  });

  it("clamps retries to three, whatever the configuration asks for", async () => {
    const fake = provider(
      "primary",
      Array.from({ length: 10 }, () => ({
        ok: false as const,
        code: "ai_unavailable" as const,
        message: "down",
        retryable: true,
        status: 503,
        retryAfterMs: null,
      })),
    );
    const gateway = createAiGateway({
      enabled: true,
      providers: [fake],
      maxRetries: 99,
      sleep: async () => {},
    });

    const result = await gateway.generate({
      task: "t",
      system: "s",
      user: "u",
      schema: SCHEMA,
      fallback: () => null,
    });

    expect(result.source).toBe("fallback");
    expect(fake.requests).toHaveLength(4);
  });
});

describe("createAiGateway — output validation", () => {
  it("repairs invalid JSON once, using field paths only", async () => {
    const fake = provider("primary", [ok("not json at all"), ok(GOOD)]);
    const gateway = createAiGateway({ enabled: true, providers: [fake] });

    const result = await gateway.generate({
      task: "t",
      system: "s",
      user: "<content>data</content>",
      schema: SCHEMA,
      fallback: () => null,
    });

    expect(result.source).toBe("ai");
    expect(result.attempts).toBe(2);
    const repairPrompt = fake.requests[1]?.user ?? "";
    expect(repairPrompt).toContain("rejected");
    // The rejected completion is never echoed back to the model.
    expect(repairPrompt).not.toContain("not json at all");
  });

  it("rejects schema-invalid output after one repair and falls back", async () => {
    const fake = provider("primary", [
      ok(JSON.stringify({ headline: "", score: 5 })),
      ok(JSON.stringify({ headline: 42 })),
    ]);
    const gateway = createAiGateway({ enabled: true, providers: [fake] });

    const result = await gateway.generate({
      task: "t",
      system: "s",
      user: "u",
      schema: SCHEMA,
      fallback: () => ({ headline: "deterministic", score: 0 }),
    });

    expect(result.source).toBe("fallback");
    if (result.source !== "fallback") return;
    expect(result.reason).toBe("ai_invalid_output");
    expect(result.value.headline).toBe("deterministic");
    expect(fake.requests).toHaveLength(2);
    expect(fake.requests[1]?.user).toContain("headline");
  });

  it("never returns partial or invalid data to the caller", async () => {
    const fake = provider("primary", [ok(JSON.stringify({ headline: "ok" })), ok("{}")]);
    const gateway = createAiGateway({ enabled: true, providers: [fake] });

    const result = await gateway.generate({
      task: "t",
      system: "s",
      user: "u",
      schema: SCHEMA,
      fallback: () => null,
    });

    expect(result.source).toBe("fallback");
    expect(result.value).toBeNull();
  });
});

describe("createAiGateway — ledger and safety", () => {
  it("writes one attempt row per call and finishes both the failed and the repaired attempt", async () => {
    const now = new Date("2026-12-06T04:00:00.000Z");
    const db = createFakeQueryClient({}, { now: () => now });
    const fake = provider("primary", [ok("nope"), ok(GOOD)]);
    const gateway = createAiGateway({
      enabled: true,
      providers: [fake],
      db: db.client,
      now: () => now,
    });

    await gateway.generate({
      task: "news_enrich",
      moduleId: "news",
      system: "s",
      user: "u",
      schema: SCHEMA,
      fallback: () => null,
    });

    const rows = db.rows("ai_usage");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      module: "news",
      task: "news_enrich",
      provider: "primary",
      attempt_kind: "initial",
      ok: false,
      error_code: "ai_invalid_output",
    });
    expect(rows[1]).toMatchObject({ attempt_kind: "repair", ok: true, error_code: null });
  });

  it("records a provider failure by code, never by response body", async () => {
    const now = new Date("2026-12-06T04:00:00.000Z");
    const db = createFakeQueryClient({}, { now: () => now });
    const fake = provider("primary", [
      { ok: false, code: "ai_unauthorized", message: "provider rejected the credential (HTTP 401)", retryable: false, status: 401, retryAfterMs: null },
    ]);
    const logLines: Record<string, unknown>[] = [];
    const gateway = createAiGateway({
      enabled: true,
      providers: [fake],
      db: db.client,
      now: () => now,
      maxRetries: 0,
      log: (line) => logLines.push(line),
    });

    await gateway.generate({
      task: "news_enrich",
      moduleId: "news",
      system: "s",
      user: "secret-looking prompt",
      schema: SCHEMA,
      fallback: () => null,
    });

    expect(db.rows("ai_usage")[0]).toMatchObject({ ok: false, error_code: "ai_unauthorized" });
    expect(logLines).toHaveLength(1);
    expect(logLines[0]).toMatchObject({ stage: "ai", error_code: "ai_unauthorized" });
    expect(JSON.stringify(logLines)).not.toContain("secret-looking prompt");
  });

  it("works without a database (no ledger, no budget)", async () => {
    const fake = provider("primary", [ok(GOOD)]);
    const gateway = createAiGateway({ enabled: true, providers: [fake], db: null });

    const result = await gateway.generate({
      task: "t",
      system: "s",
      user: "u",
      schema: SCHEMA,
      fallback: () => null,
    });

    expect(result.source).toBe("ai");
  });
});

describe("createAiGatewayFromConfig", () => {
  const configured = {
    AI_ENABLED: "true",
    AI_PROVIDER: "openai-compatible",
    AI_BASE_URL: "https://api.example.com/v1",
    AI_API_KEY: "test-key-not-real",
    AI_MODEL: "some-model",
  };

  it("builds a provider only when every value is present", () => {
    const complete = readConfig(configured);
    expect(complete.ok).toBe(true);
    if (!complete.ok) return;
    const gateway = createAiGatewayFromConfig(complete.config, {
      fetchImpl: async () => new Response("{}"),
    });
    expect(gateway.enabled).toBe(true);
    expect(gateway.providerNames).toEqual(["openai-compatible"]);
  });

  it("has no provider when the key is missing, so nothing is called", () => {
    const partial = readConfig({ ...configured, AI_API_KEY: "" });
    expect(partial.ok).toBe(true);
    if (!partial.ok) return;
    const gateway = createAiGatewayFromConfig(partial.config, {
      fetchImpl: async () => new Response("{}"),
    });
    expect(gateway.enabled).toBe(false);
    expect(gateway.providerNames).toEqual([]);
  });

  it("adds a single fallback hop when the fallback endpoint is configured", () => {
    const withFallback = readConfig({
      ...configured,
      AI_FALLBACK_BASE_URL: "https://backup.example.com/v1",
      AI_FALLBACK_MODEL: "backup-model",
    });
    expect(withFallback.ok).toBe(true);
    if (!withFallback.ok) return;

    const gateway = createAiGatewayFromConfig(withFallback.config, {
      fetchImpl: async () => new Response("{}"),
    });
    expect(gateway.providerNames).toEqual(["openai-compatible", "openai-compatible-fallback"]);
  });

  it("stays disabled with AI_ENABLED=false even when every key is set", () => {
    const disabled = readConfig({ ...configured, AI_ENABLED: "false" });
    expect(disabled.ok).toBe(true);
    if (!disabled.ok) return;
    const gateway = createAiGatewayFromConfig(disabled.config, {
      fetchImpl: async () => new Response("{}"),
    });
    expect(gateway.enabled).toBe(false);
  });
});
