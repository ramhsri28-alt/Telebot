import { afterEach, describe, expect, it, vi } from "vitest";
import { describeError, fromUnknown, isAppError, isRetryable } from "./errors";
import { createLogger } from "./logger";
import { createRunContext } from "./run-context";

afterEach(() => {
  vi.useRealTimers();
});

describe("createRunContext", () => {
  it("records source and item counters", () => {
    const context = createRunContext({ module: "news", runKey: "2026-12-04" });
    context.recordSourceResult(true, { source: "kathmandu-post" });
    context.recordSourceResult(false);
    context.recordItems({ created: 4, updated: 1, skipped: 2 });

    expect(context.counters.sourcesOk).toBe(1);
    expect(context.counters.sourcesFailed).toBe(1);
    expect(context.counters.itemsNew).toBe(4);
    expect(context.counters.itemsUpdated).toBe(1);
    expect(context.counters.itemsSkipped).toBe(2);
    context.dispose();
  });

  it("enforces the per-day AI allowance", () => {
    const context = createRunContext({
      module: "news",
      runKey: "2026-12-04",
      maxAiCallsPerDay: 2,
      aiCallsUsedToday: 1,
    });

    expect(context.canUseAi()).toBe(true);
    context.recordAiCall();
    expect(context.counters.aiCalls).toBe(1);
    expect(context.canUseAi()).toBe(false);

    context.recordAiFallback();
    expect(context.counters.aiFallbacks).toBe(1);
    context.dispose();
  });

  it("aborts and refuses AI work once the deadline passes", () => {
    vi.useFakeTimers();
    const start = new Date("2026-12-04T00:00:00.000Z");
    vi.setSystemTime(start);
    const context = createRunContext({
      module: "news",
      runKey: "2026-12-04",
      maxDurationMs: 1_000,
      now: start,
    });

    expect(context.signal.aborted).toBe(false);
    expect(context.isExpired()).toBe(false);

    vi.advanceTimersByTime(1_000);

    expect(context.signal.aborted).toBe(true);
    expect(context.isExpired()).toBe(true);
    expect(context.canUseAi()).toBe(false);
    expect(context.remainingMs()).toBe(0);
    context.dispose();
  });

  it("warns when the run is nearly out of time", () => {
    vi.useFakeTimers();
    const start = new Date("2026-12-04T00:00:00.000Z");
    vi.setSystemTime(start);
    const context = createRunContext({
      module: "news",
      runKey: "2026-12-04",
      maxDurationMs: 10_000,
      now: start,
    });

    expect(context.isRunningOut(5_000)).toBe(false);
    vi.setSystemTime(new Date(start.getTime() + 6_000));
    expect(context.isRunningOut(5_000)).toBe(true);
    context.dispose();
  });
});

describe("createLogger", () => {
  function capture(level: "debug" | "info" | "warn" | "error" = "debug") {
    const lines: string[] = [];
    const logger = createLogger({
      level,
      sink: (line) => lines.push(line),
      now: () => new Date("2026-12-04T00:00:00.000Z"),
    });
    return { logger, lines };
  }

  it("writes one JSON object per line with a timestamp and level", () => {
    const { logger, lines } = capture();
    logger.info({ count: 3, stage: "fetch" }, "source_fetched");

    expect(lines).toHaveLength(1);
    const record = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>;
    expect(record.level).toBe("info");
    expect(record.msg).toBe("source_fetched");
    expect(record.time).toBe("2026-12-04T00:00:00.000Z");
    expect(record.count).toBe(3);
    expect(record.stage).toBe("fetch");
  });

  it("redacts secrets, masks chat ids and truncates long text", () => {
    const { logger, lines } = capture();
    logger.error({
      api_key: "sk-live-123",
      authorization: "Bearer abc",
      chat_id: 123456789,
      note: "x".repeat(500),
    });

    const record = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>;
    expect(record.api_key).toBe("[redacted]");
    expect(record.authorization).toBe("[redacted]");
    expect(record.chat_id).toBe("***89");
    expect(String(record.note).length).toBeLessThanOrEqual(301);
    expect(lines[0]).not.toContain("sk-live-123");
  });

  it("filters below the configured level", () => {
    const { logger, lines } = capture("warn");
    logger.debug({}, "ignored");
    logger.info({}, "ignored");
    logger.warn({}, "kept");
    expect(lines).toHaveLength(1);
  });

  it("carries child fields into every line", () => {
    const { logger, lines } = capture();
    logger.child({ module: "news", run_key: "2026-12-04" }).warn({ reason: "x" }, "degraded");
    const record = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>;
    expect(record.module).toBe("news");
    expect(record.run_key).toBe("2026-12-04");
  });
});

describe("error helpers", () => {
  it("maps aborts and network failures to retryable kernel errors", () => {
    const abort = new Error("aborted");
    abort.name = "AbortError";
    const abortError = fromUnknown(abort, { code: "x", message: "y", stage: "fetch" });
    expect(abortError.code).toBe("aborted");
    expect(isRetryable(abortError)).toBe(true);

    const network = fromUnknown(new TypeError("fetch failed"), {
      code: "x",
      message: "y",
      stage: "fetch",
    });
    expect(network.code).toBe("network_error");
    expect(network.retryable).toBe(true);
  });

  it("does not forward arbitrary throwables as messages", () => {
    const mapped = fromUnknown("some raw text", {
      code: "unexpected",
      message: "unexpected failure",
      stage: "parse",
    });
    expect(mapped.code).toBe("unexpected");
    expect(mapped.message).toBe("unexpected failure");
    expect(describeError(mapped)).not.toContain("some raw text");
  });

  it("recognises an existing kernel error", () => {
    const existing = { code: "timeout", message: "Request exceeded 10 ms" };
    expect(isAppError(existing)).toBe(true);
    expect(fromUnknown(existing, { code: "x", message: "y" })).toBe(existing);
  });
});
