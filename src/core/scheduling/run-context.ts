import type { ModuleId } from "@/shared/types/modules";
import type { Logger } from "./logger";
import { silentLogger } from "./logger";

/**
 * Per-invocation run context: one clock, one deadline, one abort signal, one AI
 * allowance, one set of counters.
 *
 * Vercel Hobby kills a function at 300 s; the design target is 55 s. Anything that
 * fetches receives `signal`, so an overrun aborts cleanly instead of being
 * terminated mid-write. A run that overruns is recorded as `partial` with a
 * degradation notice by `completeRun`.
 */

export const DEFAULT_RUN_DURATION_MS = 55_000;
export const DEFAULT_AI_CALLS_PER_DAY = 50;

export type RunCounters = {
  sourcesOk: number;
  sourcesFailed: number;
  itemsNew: number;
  itemsUpdated: number;
  itemsSkipped: number;
  aiCalls: number;
  aiFallbacks: number;
};

export type RunContext = {
  readonly module: ModuleId;
  readonly runKey: string;
  readonly startedAt: Date;
  readonly signal: AbortSignal;
  readonly logger: Logger;
  readonly counters: RunCounters;
  /** Milliseconds left inside the invocation budget. */
  remainingMs(now?: Date): number;
  /** True once the deadline passed or the signal was aborted. */
  isExpired(now?: Date): boolean;
  /** AI is allowed only while both the per-run and per-day allowances remain. */
  canUseAi(now?: Date): boolean;
  recordAiCall(): void;
  recordAiFallback(): void;
  recordSourceResult(ok: boolean, fields?: Record<string, unknown>): void;
  recordItems(input: { created?: number; updated?: number; skipped?: number }): void;
  /** Returns `true` when the remaining budget is below `thresholdMs`. */
  isRunningOut(thresholdMs?: number, now?: Date): boolean;
  dispose(): void;
};

export type RunContextOptions = {
  module: ModuleId;
  runKey: string;
  maxDurationMs?: number;
  maxAiCallsPerDay?: number;
  aiCallsUsedToday?: number;
  now?: Date;
  logger?: Logger;
  onAbort?: () => void;
};

export function createRunContext(options: RunContextOptions): RunContext {
  const maxDurationMs = Math.max(1_000, options.maxDurationMs ?? DEFAULT_RUN_DURATION_MS);
  const startedAt = options.now ?? new Date();
  const logger = (options.logger ?? silentLogger).child({
    module: options.module,
    run_key: options.runKey,
  });

  const controller = new AbortController();

  const timer = setTimeout(() => {
    controller.abort();
    options.onAbort?.();
  }, maxDurationMs);
  // Never keep the process alive because of this timer.
  if (typeof timer === "object" && "unref" in timer && typeof timer.unref === "function") {
    timer.unref();
  }

  const counters: RunCounters = {
    sourcesOk: 0,
    sourcesFailed: 0,
    itemsNew: 0,
    itemsUpdated: 0,
    itemsSkipped: 0,
    aiCalls: 0,
    aiFallbacks: 0,
  };

  const maxAiCallsPerDay = Math.max(0, options.maxAiCallsPerDay ?? DEFAULT_AI_CALLS_PER_DAY);
  let aiCallsUsedToday = Math.max(0, options.aiCallsUsedToday ?? 0);

  const remainingMs = (now: Date = new Date()): number =>
    Math.max(0, maxDurationMs - (now.getTime() - startedAt.getTime()));

  return {
    module: options.module,
    runKey: options.runKey,
    startedAt,
    signal: controller.signal,
    logger,
    counters,

    remainingMs,

    isExpired(now = new Date()) {
      return controller.signal.aborted || remainingMs(now) <= 0;
    },

    canUseAi(now = new Date()) {
      return (
        !controller.signal.aborted &&
        remainingMs(now) > 1_000 &&
        aiCallsUsedToday < maxAiCallsPerDay
      );
    },

    recordAiCall() {
      aiCallsUsedToday += 1;
      counters.aiCalls += 1;
    },

    recordAiFallback() {
      counters.aiFallbacks += 1;
    },

    recordSourceResult(ok, fields = {}) {
      if (ok) counters.sourcesOk += 1;
      else counters.sourcesFailed += 1;
      logger.info({ ...fields, ok, source: fields.source ?? null }, "source_result");
    },

    recordItems(input) {
      counters.itemsNew += Math.max(0, input.created ?? 0);
      counters.itemsUpdated += Math.max(0, input.updated ?? 0);
      counters.itemsSkipped += Math.max(0, input.skipped ?? 0);
    },

    isRunningOut(thresholdMs = 5_000, now = new Date()) {
      return remainingMs(now) <= thresholdMs;
    },

    dispose() {
      clearTimeout(timer);
    },
  };
}

/** Wall-clock helper kept for symmetry with `createRunContext`. */
export function elapsedMs(startedAt: Date, now: Date = new Date()): number {
  return Math.max(0, now.getTime() - startedAt.getTime());
}
