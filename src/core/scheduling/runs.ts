import type { ModuleId } from "@/shared/types/modules";
import { daysBetweenDayKeys, isValidDayKey } from "@/shared/utils/nepal-time";
import { err, fail, ok, type Result } from "@/shared/types/result";
import { RUN_STALE_AFTER_MS, runsRepo } from "@/core/db";
import type { DbResult, QueryClient, RunRow } from "@/core/db";
import type { RunContext } from "./run-context";
import type { Logger } from "./logger";

/**
 * Run bookkeeping around `runsRepo`, plus the recovery rules from
 * ARCHITECTURE.md §7.3:
 *
 *   - a missed day is recovered, not skipped: the catch-up window is
 *     `min(today − lastSuccess, 3)` days;
 *   - a stale `running` row is dead, so it is re-marked `failed` and the day is
 *     re-collected idempotently;
 *   - a run that saw source failures is `partial`, and a `partial` run always
 *     carries an owner-facing degradation notice.
 */

export const MAX_CATCHUP_DAYS = 3;

export type CatchUpPlan = {
  runKey: string;
  catchupDays: number;
  truncated: boolean;
  lastSuccessRunKey: string | null;
};

export function planCatchUp(input: {
  todayKey: string;
  lastSuccessRunKey: string | null;
  maxDays?: number;
}): Result<CatchUpPlan> {
  if (!isValidDayKey(input.todayKey)) {
    return err(fail("invalid_run_key", "Today's run key is not a valid YYYY-MM-DD date", { stage: "persist" }));
  }

  const maxDays = Math.min(MAX_CATCHUP_DAYS, Math.max(1, input.maxDays ?? MAX_CATCHUP_DAYS));

  // A corrupt last-success key is treated as "never ran": fetch the default
  // window instead of refusing to work. The caller logs the anomaly.
  if (!input.lastSuccessRunKey || !isValidDayKey(input.lastSuccessRunKey)) {
    return ok({
      runKey: input.todayKey,
      catchupDays: 0,
      truncated: false,
      lastSuccessRunKey: null,
    });
  }

  const gap = daysBetweenDayKeys(input.lastSuccessRunKey, input.todayKey);
  if (gap <= 0) {
    return ok({
      runKey: input.todayKey,
      catchupDays: 0,
      truncated: false,
      lastSuccessRunKey: input.lastSuccessRunKey,
    });
  }

  return ok({
    runKey: input.todayKey,
    catchupDays: Math.min(gap, maxDays),
    truncated: gap > maxDays,
    lastSuccessRunKey: input.lastSuccessRunKey,
  });
}

export function buildDegradationNotice(input: {
  sourcesOk: number;
  sourcesFailed: number;
  itemsNew: number;
}): string {
  const total = input.sourcesOk + input.sourcesFailed;
  const parts: string[] = [];
  if (input.sourcesFailed > 0) {
    parts.push(`${input.sourcesFailed} of ${total} sources failed`);
  }
  if (input.itemsNew === 0) parts.push("no new items were collected");
  if (parts.length === 0) parts.push("the run finished with incomplete data");
  const notice = `Partial digest: ${parts.join(" and ")}.`;
  return notice.length > 500 ? `${notice.slice(0, 497)}...` : notice;
}

function fromDb<T>(result: DbResult<T>): Result<T> {
  if (result.ok) return ok(result.data);
  return err({
    code: result.error.code ?? "db_error",
    message: result.error.message,
    stage: "persist",
    retryable: true,
  });
}

export async function beginRun(
  db: QueryClient,
  input: {
    module: ModuleId;
    runKey: string;
    catchupDays?: number;
    now?: Date;
    logger?: Logger;
  },
): Promise<Result<RunRow>> {
  const started = fromDb(
    await runsRepo.start(db, {
      module: input.module,
      runKey: input.runKey,
      catchupDays: input.catchupDays ?? 0,
      now: input.now,
    }),
  );
  if (!started.ok) return started;

  input.logger?.info(
    { run_key: input.runKey, catchup_days: started.data.catchup_days },
    "run_started",
  );
  return started;
}

export type CompleteRunInput = {
  module: ModuleId;
  runKey: string;
  context: RunContext;
  status: "ok" | "partial" | "failed";
  error?: string | null;
  degradationNotice?: string | null;
  now?: Date;
};

export async function completeRun(
  db: QueryClient,
  input: CompleteRunInput,
): Promise<Result<RunRow>> {
  const { counters } = input.context;

  // A run that lost sources is partial even if the caller said "ok": the digest
  // must never claim completeness it does not have.
  const status: "ok" | "partial" | "failed" =
    input.status === "ok" && counters.sourcesFailed > 0 ? "partial" : input.status;

  const notice =
    status === "partial"
      ? (input.degradationNotice?.trim() ||
        buildDegradationNotice({
          sourcesOk: counters.sourcesOk,
          sourcesFailed: counters.sourcesFailed,
          itemsNew: counters.itemsNew,
        }))
      : null;

  const finished = fromDb(
    await runsRepo.finish(db, {
      module: input.module,
      runKey: input.runKey,
      status,
      sourcesOk: counters.sourcesOk,
      sourcesFailed: counters.sourcesFailed,
      itemsNew: counters.itemsNew,
      itemsUpdated: counters.itemsUpdated,
      itemsSkipped: counters.itemsSkipped,
      aiCalls: counters.aiCalls,
      aiFallbacks: counters.aiFallbacks,
      degradationNotice: notice,
      error: input.error ?? null,
      now: input.now,
    }),
  );

  if (finished.ok) {
    input.context.logger.info(
      {
        status: finished.data.status,
        sources_ok: counters.sourcesOk,
        sources_failed: counters.sourcesFailed,
        items_new: counters.itemsNew,
        degraded: status === "partial",
      },
      "run_finished",
    );
  }

  return finished;
}

export async function recoverStaleRun(
  db: QueryClient,
  input: {
    module: ModuleId;
    runKey: string;
    now?: Date;
    staleAfterMs?: number;
    logger?: Logger;
  },
): Promise<Result<RunRow[]>> {
  const staleAfterMs = input.staleAfterMs ?? RUN_STALE_AFTER_MS;

  const recovered = fromDb(
    await runsRepo.markStale(db, {
      module: input.module,
      runKey: input.runKey,
      staleAfterMs,
      now: input.now,
    }),
  );
  if (!recovered.ok) return recovered;

  if (recovered.data.length > 0) {
    input.logger?.warn(
      { run_key: input.runKey, recovered: recovered.data.length },
      "stale_run_marked_failed",
    );
  }
  return recovered;
}

export async function loadRunPlan(
  db: QueryClient,
  input: { module: ModuleId; todayKey: string; maxDays?: number },
): Promise<Result<CatchUpPlan>> {
  const lastSuccess = fromDb(await runsRepo.lastSuccessfulRunKey(db, input.module));
  if (!lastSuccess.ok) return lastSuccess;

  return planCatchUp({
    todayKey: input.todayKey,
    lastSuccessRunKey: lastSuccess.data,
    maxDays: input.maxDays,
  });
}
