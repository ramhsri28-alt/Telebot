import type { ModuleId } from "@/shared/types/modules";
import { dbFail, dbFailInvalid, dbOk, type DbResult, type QueryClient } from "../query-client";
import {
  parseFirstRow,
  parseRows,
  runRowSchema,
  type RunRow,
  type RunStatus,
} from "../schema";

/**
 * Run bookkeeping. A run row is the readiness signal:
 *   ready(module, runKey) = status ∈ {ok, partial}
 * A `partial` run must store its degradation notice (constraint + guard), so it
 * cannot be delivered as though nothing went wrong.
 *
 * Writes are upserts keyed by `(module, run_key)`, so re-firing a day updates the
 * existing row instead of duplicating it.
 */

const RUN_COLUMNS =
  "id,module,run_key,status,started_at,heartbeat_at,finished_at,sources_ok,sources_failed,items_new,items_updated,items_skipped,catchup_days,ai_calls,ai_fallbacks,degradation_notice,error,stats,created_at,updated_at";

export type RunStartInput = {
  module: ModuleId;
  runKey: string;
  catchupDays?: number;
  now?: Date;
};

async function start(db: QueryClient, input: RunStartInput): Promise<DbResult<RunRow>> {
  if (!input.runKey) return dbFailInvalid("run_key");
  if (input.catchupDays !== undefined && (input.catchupDays < 0 || input.catchupDays > 3)) {
    return dbFailInvalid("catchup_days");
  }

  const now = (input.now ?? new Date()).toISOString();
  const row = {
    module: input.module,
    run_key: input.runKey,
    status: "running",
    started_at: now,
    heartbeat_at: now,
    finished_at: null,
    sources_ok: 0,
    sources_failed: 0,
    items_new: 0,
    items_updated: 0,
    items_skipped: 0,
    catchup_days: input.catchupDays ?? 0,
    ai_calls: 0,
    ai_fallbacks: 0,
    degradation_notice: null,
    error: null,
    stats: {},
  };

  const result = await db.table<unknown>("runs").upsert([row], {
    onConflict: "module,run_key",
    select: RUN_COLUMNS,
  });
  if (!result.ok) return result;
  const parsed = parseFirstRow(runRowSchema, result.data);
  if (!parsed.ok) return parsed;
  if (!parsed.data) return dbFail({ message: "run_not_written", code: "run_not_written" });
  return dbOk(parsed.data);
}

export type RunFinishInput = {
  module: ModuleId;
  runKey: string;
  status: Exclude<RunStatus, "running">;
  sourcesOk?: number;
  sourcesFailed?: number;
  itemsNew?: number;
  itemsUpdated?: number;
  itemsSkipped?: number;
  aiCalls?: number;
  aiFallbacks?: number;
  degradationNotice?: string | null;
  error?: string | null;
  stats?: Record<string, unknown>;
  now?: Date;
};

async function finish(db: QueryClient, input: RunFinishInput): Promise<DbResult<RunRow>> {
  if (!input.runKey) return dbFailInvalid("run_key");

  const notice = input.degradationNotice?.trim() ?? "";
  if (input.status === "partial" && notice.length === 0) {
    return dbFail({
      message: "degradation_notice_required",
      code: "degradation_notice_required",
    });
  }

  const now = (input.now ?? new Date()).toISOString();
  const patch: Record<string, unknown> = {
    status: input.status,
    finished_at: now,
    heartbeat_at: now,
    degradation_notice: notice.length > 0 ? notice : null,
    error: input.error ?? null,
  };
  if (input.sourcesOk !== undefined) patch.sources_ok = input.sourcesOk;
  if (input.sourcesFailed !== undefined) patch.sources_failed = input.sourcesFailed;
  if (input.itemsNew !== undefined) patch.items_new = input.itemsNew;
  if (input.itemsUpdated !== undefined) patch.items_updated = input.itemsUpdated;
  if (input.itemsSkipped !== undefined) patch.items_skipped = input.itemsSkipped;
  if (input.aiCalls !== undefined) patch.ai_calls = input.aiCalls;
  if (input.aiFallbacks !== undefined) patch.ai_fallbacks = input.aiFallbacks;
  if (input.stats !== undefined) patch.stats = input.stats;

  const result = await db.table<unknown>("runs").update(patch, [
    { column: "module", op: "eq", value: input.module },
    { column: "run_key", op: "eq", value: input.runKey },
  ]);
  if (!result.ok) return result;
  const parsed = parseFirstRow(runRowSchema, result.data);
  if (!parsed.ok) return parsed;
  if (!parsed.data) return dbFail({ message: "run_not_found", code: "run_not_found" });
  return dbOk(parsed.data);
}

async function get(
  db: QueryClient,
  module: ModuleId,
  runKey: string,
): Promise<DbResult<RunRow | null>> {
  if (!runKey) return dbFailInvalid("run_key");

  const result = await db.table<unknown>("runs").select({
    columns: RUN_COLUMNS,
    filters: [
      { column: "module", op: "eq", value: module },
      { column: "run_key", op: "eq", value: runKey },
    ],
    limit: 1,
  });
  if (!result.ok) return result;
  return parseFirstRow(runRowSchema, result.data);
}

/**
 * Recent runs across every module, newest first. One query for the operational
 * status reader instead of one query per module.
 */
async function listRecent(db: QueryClient, limit = 60): Promise<DbResult<RunRow[]>> {
  if (!Number.isInteger(limit) || limit <= 0) return dbFailInvalid("limit");

  const result = await db.table<unknown>("runs").select({
    columns: RUN_COLUMNS,
    order: [{ column: "started_at", ascending: false }],
    limit,
  });
  if (!result.ok) return result;
  return parseRows(runRowSchema, result.data);
}

/** Last day the module produced deliverable content — the catch-up anchor. */
async function lastSuccessfulRunKey(
  db: QueryClient,
  module: ModuleId,
): Promise<DbResult<string | null>> {
  const result = await db.table<{ run_key: string }>("runs").select({
    columns: "run_key",
    filters: [
      { column: "module", op: "eq", value: module },
      { column: "status", op: "in", value: ["ok", "partial"] },
    ],
    order: [{ column: "run_key", ascending: false }],
    limit: 1,
  });
  if (!result.ok) return result;
  return dbOk(result.data[0]?.run_key ?? null);
}

/**
 * Crash recovery: a `running` row with no heartbeat past the deadline is dead.
 * Re-marking it `failed` lets the next invocation re-collect idempotently.
 */
async function markStale(
  db: QueryClient,
  input: { module: ModuleId; runKey: string; staleAfterMs: number; now?: Date },
): Promise<DbResult<RunRow[]>> {
  if (!input.runKey) return dbFailInvalid("run_key");

  const now = input.now ?? new Date();
  const cutoff = new Date(now.getTime() - input.staleAfterMs).toISOString();

  const result = await db.table<unknown>("runs").update(
    {
      status: "failed",
      finished_at: now.toISOString(),
      error: "stale_running_row",
    },
    [
      { column: "module", op: "eq", value: input.module },
      { column: "run_key", op: "eq", value: input.runKey },
      { column: "status", op: "eq", value: "running" },
      { column: "heartbeat_at", op: "lt", value: cutoff },
    ],
  );
  if (!result.ok) return result;
  return parseRows(runRowSchema, result.data);
}

async function heartbeat(
  db: QueryClient,
  input: { module: ModuleId; runKey: string; now?: Date },
): Promise<DbResult<RunRow[]>> {
  if (!input.runKey) return dbFailInvalid("run_key");

  const result = await db.table<unknown>("runs").update(
    { heartbeat_at: (input.now ?? new Date()).toISOString() },
    [
      { column: "module", op: "eq", value: input.module },
      { column: "run_key", op: "eq", value: input.runKey },
      { column: "status", op: "eq", value: "running" },
    ],
  );
  if (!result.ok) return result;
  return parseRows(runRowSchema, result.data);
}

export const runsRepo = {
  start,
  finish,
  get,
  listRecent,
  lastSuccessfulRunKey,
  markStale,
  heartbeat,
};
