import type { ModuleId } from "@/shared/types/modules";
import { dbFailInvalid, type DbResult, type QueryClient } from "../query-client";
import { parseRows, sourceRowSchema, type SourceRow } from "../schema";

const SOURCE_COLUMNS =
  "id,module,name,url,kind,parser_key,language,trust,is_enabled,fetch_order,last_fetched_at,last_status,last_error,failure_count,etag,last_modified,platform,notes,category_hint,settings,archived_at,last_success_at,last_item_count,is_owner_added,created_at,updated_at";

// `SourceSeed` and `upsertMany` are declared at the bottom of this file, next to
// the repository object they belong to.

async function listAll(db: QueryClient, module: ModuleId): Promise<DbResult<SourceRow[]>> {
  const result = await db.table<unknown>("sources").select({
    columns: SOURCE_COLUMNS,
    filters: [{ column: "module", op: "eq", value: module }],
    order: [{ column: "fetch_order", ascending: true }],
  });
  if (!result.ok) return result;
  return parseRows(sourceRowSchema, result.data);
}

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
  itemCount?: number;
  /** Explicit success flag for checks; otherwise derived from status and error. */
  ok?: boolean;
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

  const at = (outcome.fetchedAt ?? new Date()).toISOString();
  const succeeded =
    outcome.ok ??
    (outcome.error === null &&
      outcome.status !== null &&
      outcome.status >= 200 &&
      outcome.status < 300);
  const patch: Record<string, unknown> = {
    last_status: outcome.status,
    last_error: outcome.error,
    last_fetched_at: at,
  };
  if (succeeded) {
    patch.last_success_at = at;
    patch.failure_count = 0;
  } else {
    patch.failure_count = 1;
  }
  if (outcome.itemCount !== undefined) patch.last_item_count = Math.max(0, outcome.itemCount);
  if (outcome.etag !== undefined) patch.etag = outcome.etag;
  if (outcome.lastModified !== undefined) patch.last_modified = outcome.lastModified;

  const result = await db.table<unknown>("sources").update(patch, [
    { column: "id", op: "eq", value: sourceId },
  ]);
  if (!result.ok) return result;
  return parseRows(sourceRowSchema, result.data);
}

/**
 * Every source row across every module. The status reader needs one query, not
 * one per module, so the dashboard stays a fixed number of round trips.
 */
async function listEvery(db: QueryClient): Promise<DbResult<SourceRow[]>> {
  const result = await db.table<unknown>("sources").select({
    columns: SOURCE_COLUMNS,
    order: [{ column: "fetch_order", ascending: true }],
  });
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

export type SourceSeed = {
  module: ModuleId;
  name: string;
  url: string;
  kind?: "rss" | "json" | "html_list" | "manual";
  parserKey?: string | null;
  language?: "ne" | "en" | "other";
  trust?: number;
  fetchOrder?: number;
  isEnabled?: boolean;
  platform?: string;
  notes?: string;
  categoryHint?: "nepal" | "world" | "technology" | "ai" | "science" | "business" | null;
  settings?: Record<string, unknown>;
};

/**
 * Seeds the declarative source list into `sources` so health is recorded per
 * source. Natural key `(module, url)`; only the descriptive columns are written,
 * so an owner's `is_enabled` change and the fetch history are never reset by a
 * re-seed.
 */
async function upsertMany(
  db: QueryClient,
  seeds: readonly SourceSeed[],
  options: { ignoreDuplicates?: boolean } = {},
): Promise<DbResult<SourceRow[]>> {
  if (seeds.length === 0) return dbFailInvalid("source_seeds");

  const rows = seeds.map((seed) => {
    const row: Record<string, unknown> = {
      module: seed.module,
      name: seed.name,
      url: seed.url,
      kind: seed.kind ?? "rss",
    };
    if (seed.parserKey !== undefined) row.parser_key = seed.parserKey;
    if (seed.language !== undefined) row.language = seed.language;
    if (seed.trust !== undefined) row.trust = seed.trust;
    if (seed.fetchOrder !== undefined) row.fetch_order = seed.fetchOrder;
    if (seed.isEnabled !== undefined) row.is_enabled = seed.isEnabled;
    if (seed.platform !== undefined) row.platform = seed.platform;
    if (seed.notes !== undefined) row.notes = seed.notes;
    if (seed.categoryHint !== undefined) row.category_hint = seed.categoryHint;
    if (seed.settings !== undefined) row.settings = seed.settings;
    return row;
  });

  const result = await db.table<unknown>("sources").upsert(rows, {
    onConflict: "module,url",
    ignoreDuplicates: options.ignoreDuplicates === true,
    select: SOURCE_COLUMNS,
  });
  if (!result.ok) return result;
  return parseRows(sourceRowSchema, result.data);
}

/**
 * Adds missing default rows only. Existing rows are never rewritten, so owner
 * edits to enabled state, trust and order survive every collection run.
 */
async function seedDefaults(
  db: QueryClient,
  seeds: readonly SourceSeed[],
): Promise<DbResult<SourceRow[]>> {
  return upsertMany(db, seeds, { ignoreDuplicates: true });
}

export const sourcesRepo = {
  listAll,
  listEvery,
  listEnabled,
  upsertMany,
  seedDefaults,
  recordFetchResult,
  countEnabled,
  countAll,
};
