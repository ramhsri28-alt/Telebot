import type { ModuleId } from "@/shared/types/modules";
import { dbFailInvalid, type DbResult, type QueryClient } from "../query-client";
import { parseRows, sourceRowSchema, type SourceRow } from "../schema";

const SOURCE_COLUMNS =
  "id,module,name,url,kind,parser_key,language,trust,is_enabled,fetch_order,last_fetched_at,last_status,last_error,failure_count,etag,last_modified,created_at,updated_at";

async function listEnabled(db: QueryClient, module: ModuleId): Promise<DbResult<SourceRow[]>> {
  const result = await db.table<unknown>("sources").select({
    columns: SOURCE_COLUMNS,
    filters: [
      { column: "module", op: "eq", value: module },
      { column: "is_enabled", op: "eq", value: true },
    ],
    order: [{ column: "fetch_order", ascending: true }],
  });
  if (!result.ok) return result;
  return parseRows(sourceRowSchema, result.data);
}

export type SourceOutcome = {
  status: number | null;
  error: string | null;
  etag?: string | null;
  lastModified?: string | null;
  fetchedAt?: Date;
};

/**
 * A failing source is recorded and skipped; it must never fail the run
 * (AGENTS.md §2). `failure_count` is reset by the caller passing `error: null`.
 */
async function recordFetchResult(
  db: QueryClient,
  sourceId: string,
  outcome: SourceOutcome,
): Promise<DbResult<SourceRow[]>> {
  if (!sourceId) return dbFailInvalid("source_id");

  const patch: Record<string, unknown> = {
    last_status: outcome.status,
    last_error: outcome.error,
    last_fetched_at: (outcome.fetchedAt ?? new Date()).toISOString(),
  };
  if (outcome.etag !== undefined) patch.etag = outcome.etag;
  if (outcome.lastModified !== undefined) patch.last_modified = outcome.lastModified;

  const result = await db.table<unknown>("sources").update(patch, [
    { column: "id", op: "eq", value: sourceId },
  ]);
  if (!result.ok) return result;
  return parseRows(sourceRowSchema, result.data);
}

async function countEnabled(db: QueryClient): Promise<DbResult<number>> {
  return db.table<unknown>("sources").count({
    filters: [{ column: "is_enabled", op: "eq", value: true }],
  });
}

async function countAll(db: QueryClient): Promise<DbResult<number>> {
  return db.table<unknown>("sources").count();
}

export const sourcesRepo = {
  listEnabled,
  recordFetchResult,
  countEnabled,
  countAll,
};
