import { dbFailInvalid, dbOk, type DbResult, type QueryClient } from "../query-client";

/**
 * Dashboard login throttling (ARCHITECTURE.md §10.1).
 *
 * Serverless instances share no memory, so the counter is persisted in
 * `dashboard_login_attempts`. Only a salted hash of the client address is stored —
 * never the raw address, never the submitted password. Successes are recorded too,
 * so the log shows a burst attempt even when it eventually succeeded.
 */

export const LOGIN_WINDOW_MS = 15 * 60_000;
export const MAX_FAILED_ATTEMPTS = 5;

async function record(
  db: QueryClient,
  input: { lockKey: string; succeeded: boolean; now?: Date },
): Promise<DbResult<number>> {
  if (typeof input.lockKey !== "string" || input.lockKey.length === 0) {
    return dbFailInvalid("lock_key");
  }

  const inserted = await db.table<unknown>("dashboard_login_attempts").insert([
    {
      lock_key: input.lockKey,
      succeeded: input.succeeded,
      created_at: (input.now ?? new Date()).toISOString(),
    },
  ]);
  if (!inserted.ok) return inserted;
  return dbOk(inserted.data.length);
}

async function countFailuresSince(
  db: QueryClient,
  input: { lockKey: string; since: Date },
): Promise<DbResult<number>> {
  if (typeof input.lockKey !== "string" || input.lockKey.length === 0) {
    return dbFailInvalid("lock_key");
  }

  return db.table<unknown>("dashboard_login_attempts").count({
    filters: [
      { column: "lock_key", op: "eq", value: input.lockKey },
      { column: "succeeded", op: "eq", value: false },
      { column: "created_at", op: "gte", value: input.since.toISOString() },
    ],
  });
}

export const dashboardLoginAttemptsRepo = { record, countFailuresSince };
