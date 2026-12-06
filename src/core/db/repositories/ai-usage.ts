import type { ModuleId } from "@/shared/types/modules";
import { dbFailInvalid, dbOk, type DbResult, type QueryClient } from "../query-client";
import { aiUsageRowSchema, parseFirstRow, type AiUsageRow } from "../schema";

/**
 * AI attempt ledger. Every attempt is reserved BEFORE the provider call with
 * `ok: false`; a crash therefore still consumes budget. The daily cap counts
 * attempts, not successes, over an explicit Nepal-day window `[from, to)`
 * (never a `created_at::date` cast, which is both index-hostile and wrong across
 * the UTC/Nepal boundary).
 *
 * The cap is enforced by `reserve_ai_attempt()`, which bumps a per-window counter
 * row atomically and then writes the ledger row. A read-then-write pair in this
 * file would be a check-then-act race across concurrent invocations.
 */

const AI_USAGE_COLUMNS =
  "id,module,task,provider,model,prompt_chars,output_chars,tokens_in,tokens_out,latency_ms,ok,error_code,attempt_kind,created_at";

export type AttemptStart = {
  module: ModuleId | null;
  task: string;
  provider: string | null;
  model: string | null;
  promptChars?: number;
  attemptKind?: "initial" | "repair";
};

async function recordAttempt(db: QueryClient, input: AttemptStart): Promise<DbResult<AiUsageRow>> {
  if (!input.task) return dbFailInvalid("task");

  const row: Record<string, unknown> = {
    module: input.module,
    task: input.task,
    provider: input.provider,
    model: input.model,
    ok: false,
    error_code: "attempt",
    attempt_kind: input.attemptKind ?? "initial",
  };
  if (input.promptChars !== undefined) row.prompt_chars = input.promptChars;

  const result = await db.table<unknown>("ai_usage").insert([row], {
    select: AI_USAGE_COLUMNS,
  });
  if (!result.ok) return result;

  const parsed = parseFirstRow(aiUsageRowSchema, result.data);
  if (!parsed.ok) return parsed;
  if (!parsed.data) {
    return { ok: false, error: { message: "ai_usage_not_written", code: "ai_usage_not_written" } };
  }
  return dbOk(parsed.data);
}

export type AttemptFinish = {
  ok: boolean;
  errorCode?: string | null;
  outputChars?: number;
  tokensIn?: number;
  tokensOut?: number;
  latencyMs?: number;
};

async function finishAttempt(
  db: QueryClient,
  attemptId: string,
  outcome: AttemptFinish,
): Promise<DbResult<AiUsageRow | null>> {
  if (!attemptId) return dbFailInvalid("ai_usage_id");

  const patch: Record<string, unknown> = {
    ok: outcome.ok,
    error_code: outcome.ok ? null : (outcome.errorCode ?? "unknown_error"),
  };
  if (outcome.outputChars !== undefined) patch.output_chars = outcome.outputChars;
  if (outcome.tokensIn !== undefined) patch.tokens_in = outcome.tokensIn;
  if (outcome.tokensOut !== undefined) patch.tokens_out = outcome.tokensOut;
  if (outcome.latencyMs !== undefined) patch.latency_ms = outcome.latencyMs;

  const result = await db.table<unknown>("ai_usage").update(patch, [
    { column: "id", op: "eq", value: attemptId },
  ]);
  if (!result.ok) return result;
  return parseFirstRow(aiUsageRowSchema, result.data);
}

async function countAttemptsBetween(
  db: QueryClient,
  window: { from: Date; to: Date },
): Promise<DbResult<number>> {
  return db.table<unknown>("ai_usage").count({
    filters: [
      { column: "created_at", op: "gte", value: window.from.toISOString() },
      { column: "created_at", op: "lt", value: window.to.toISOString() },
    ],
  });
}

/**
 * Reserve one attempt, atomically.
 *
 * `data: null` means the allowance is spent (callers take the deterministic
 * path). `ok: false` means the ledger could not be reached at all — callers must
 * not treat that as permission to call the provider, because that is exactly how
 * a configured cap becomes an unlimited one.
 */
async function reserveAttempt(
  db: QueryClient,
  input: AttemptStart,
  window: { from: Date; to: Date },
  maxAttempts: number,
): Promise<DbResult<AiUsageRow | null>> {
  if (!input.task) return dbFailInvalid("task");
  if (maxAttempts <= 0) return dbOk(null);

  const result = await db.call<unknown>("reserve_ai_attempt", {
    p_window_start: window.from.toISOString(),
    p_window_end: window.to.toISOString(),
    p_max_attempts: maxAttempts,
    p_module: input.module,
    p_task: input.task,
    p_provider: input.provider,
    p_model: input.model,
    p_prompt_chars: input.promptChars ?? null,
    p_attempt_kind: input.attemptKind ?? "initial",
  });
  if (!result.ok) return result;

  return parseFirstRow(aiUsageRowSchema, result.data);
}

/** True when the day's allowance is spent — callers then take the fallback path. */
async function isBudgetExhausted(
  db: QueryClient,
  window: { from: Date; to: Date },
  maxAttempts: number,
): Promise<DbResult<boolean>> {
  if (maxAttempts <= 0) return dbOk(true);

  const used = await countAttemptsBetween(db, window);
  if (!used.ok) return used;
  return dbOk(used.data >= maxAttempts);
}

export const aiUsageRepo = {
  recordAttempt,
  reserveAttempt,
  finishAttempt,
  countAttemptsBetween,
  isBudgetExhausted,
};
