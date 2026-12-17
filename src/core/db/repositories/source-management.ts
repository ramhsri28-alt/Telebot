import type { ModuleId } from "@/shared/types/modules";
import {
  dbFail,
  dbFailInvalid,
  type DbResult,
  type QueryClient,
} from "../query-client";
import {
  parseRows,
  sourceChangeRowSchema,
  sourceCheckRowSchema,
  sourceRowSchema,
  type SourceChangeRow,
  type SourceCheckRow,
  type SourceRow,
} from "../schema";
import { sourcesRepo } from "./sources";

export const MANAGED_SOURCE_MODULES: readonly ModuleId[] = ["earning", "news"];

const SOURCE_COLUMNS =
  "id,module,name,url,kind,parser_key,language,trust,is_enabled,fetch_order,last_fetched_at,last_status,last_error,failure_count,etag,last_modified,platform,notes,category_hint,settings,archived_at,last_success_at,last_item_count,is_owner_added,created_at,updated_at";
const CHECK_COLUMNS =
  "id,source_id,checked_at,ok,http_status,error,item_count,duration_ms";
const CHANGE_COLUMNS =
  "id,source_id,module,action,actor,changes,created_at";

function isManagedModule(module: string): module is "earning" | "news" {
  return module === "earning" || module === "news";
}

async function listManaged(
  db: QueryClient,
  module?: "earning" | "news",
): Promise<DbResult<SourceRow[]>> {
  const filters = module
    ? [{ column: "module", op: "eq" as const, value: module }]
    : [{ column: "module", op: "in" as const, value: [...MANAGED_SOURCE_MODULES] }];
  const result = await db.table<unknown>("sources").select({
    columns: SOURCE_COLUMNS,
    filters,
    order: [{ column: "fetch_order", ascending: true }],
  });
  if (!result.ok) return result;
  return parseRows(sourceRowSchema, result.data);
}

async function findById(db: QueryClient, sourceId: string): Promise<DbResult<SourceRow | null>> {
  if (!sourceId) return dbFailInvalid("source_id");
  const result = await db.table<unknown>("sources").select({
    columns: SOURCE_COLUMNS,
    filters: [{ column: "id", op: "eq", value: sourceId }],
    limit: 1,
  });
  if (!result.ok) return result;
  const parsed = parseRows(sourceRowSchema, result.data);
  if (!parsed.ok) return parsed;
  return { ok: true, data: parsed.data[0] ?? null };
}

async function findByUrl(
  db: QueryClient,
  module: ModuleId,
  url: string,
): Promise<DbResult<SourceRow | null>> {
  const result = await db.table<unknown>("sources").select({
    columns: SOURCE_COLUMNS,
    filters: [
      { column: "module", op: "eq", value: module },
      { column: "url", op: "eq", value: url },
    ],
    limit: 1,
  });
  if (!result.ok) return result;
  const parsed = parseRows(sourceRowSchema, result.data);
  if (!parsed.ok) return parsed;
  return { ok: true, data: parsed.data[0] ?? null };
}

async function audit(
  db: QueryClient,
  input: {
    sourceId: string | null;
    module: ModuleId;
    action: string;
    changes: Record<string, unknown>;
    actor?: string;
  },
): Promise<DbResult<SourceChangeRow | null>> {
  const result = await db.table<unknown>("source_changes").insert([
    {
      source_id: input.sourceId,
      module: input.module,
      action: input.action,
      actor: input.actor ?? "owner",
      changes: input.changes,
    },
  ]);
  if (!result.ok) return result;
  const parsed = parseRows(sourceChangeRowSchema, result.data);
  if (!parsed.ok) return parsed;
  return { ok: true, data: parsed.data[0] ?? null };
}

export type AddSourceRecord = {
  module: "earning" | "news";
  name: string;
  url: string;
  kind: "rss" | "json" | "html_list" | "manual";
  parserKey: string | null;
  language: "ne" | "en" | "other";
  trust: number;
  fetchOrder: number;
  platform: string;
  notes: string;
  categoryHint: "nepal" | "world" | "technology" | "ai" | "science" | "business" | null;
  settings: Record<string, unknown>;
};

async function addOwnerSource(
  db: QueryClient,
  input: AddSourceRecord,
): Promise<DbResult<SourceRow>> {
  if (!isManagedModule(input.module)) return dbFailInvalid("module");
  if (!input.url || !input.name) return dbFailInvalid("source");

  const duplicate = await findByUrl(db, input.module, input.url);
  if (!duplicate.ok) return duplicate;
  if (duplicate.data) {
    return dbFail({
      code: "duplicate_source_url",
      message: "A source with this URL already exists for this module",
    });
  }

  const inserted = await db.table<unknown>("sources").insert([
    {
      module: input.module,
    name: input.name,
    url: input.url,
    kind: input.kind,
    parser_key: input.parserKey,
    language: input.language,
    trust: input.trust,
    fetch_order: input.fetchOrder,
    is_enabled: true,
    platform: input.platform,
    notes: input.notes,
    category_hint: input.categoryHint,
      settings: input.settings,
      is_owner_added: true,
    },
  ]);
  if (!inserted.ok) return inserted;
  const parsed = parseRows(sourceRowSchema, inserted.data);
  if (!parsed.ok) return parsed;
  const row = parsed.data[0];
  if (!row) return dbFail({ code: "source_insert_failed", message: "Source insert returned no row" });
  const logged = await audit(db, {
    sourceId: row.id,
    module: row.module,
    action: "add",
    changes: { name: row.name, url: row.url, kind: row.kind, parser_key: row.parser_key },
  });
  if (!logged.ok) return logged;
  return { ok: true, data: row };
}

export type UpdateSourceRecord = {
  isEnabled?: boolean;
  name?: string;
  trust?: number;
  fetchOrder?: number;
  platform?: string;
  notes?: string;
  categoryHint?: "nepal" | "world" | "technology" | "ai" | "science" | "business" | null;
  settings?: Record<string, unknown>;
  archive?: boolean;
};

async function updateSource(
  db: QueryClient,
  input: { sourceId: string; patch: UpdateSourceRecord; now?: Date },
): Promise<DbResult<SourceRow>> {
  const existing = await findById(db, input.sourceId);
  if (!existing.ok) return existing;
  const row = existing.data;
  if (!row) return dbFail({ code: "source_not_found", message: "Source was not found" });
  if (!isManagedModule(row.module)) return dbFailInvalid("module");
  if (row.archived_at && input.patch.archive !== false && input.patch.isEnabled === true) {
    return dbFail({ code: "source_archived", message: "An archived source cannot be enabled" });
  }
  if (input.patch.archive === true && !row.is_owner_added) {
    return dbFail({
      code: "code_defined_source_cannot_be_archived",
      message: "Code-defined sources can be paused but not archived",
    });
  }

  const update: Record<string, unknown> = {};
  if (input.patch.name !== undefined) update.name = input.patch.name;
  if (input.patch.trust !== undefined) update.trust = input.patch.trust;
  if (input.patch.fetchOrder !== undefined) update.fetch_order = input.patch.fetchOrder;
  if (input.patch.platform !== undefined) update.platform = input.patch.platform;
  if (input.patch.notes !== undefined) update.notes = input.patch.notes;
  if (input.patch.categoryHint !== undefined) update.category_hint = input.patch.categoryHint;
  if (input.patch.settings !== undefined) update.settings = input.patch.settings;
  if (input.patch.isEnabled !== undefined) update.is_enabled = input.patch.isEnabled;
  if (input.patch.archive === true) {
    update.is_enabled = false;
    update.archived_at = (input.now ?? new Date()).toISOString();
  }
  if (Object.keys(update).length === 0) {
    return dbFail({ code: "no_changes", message: "No source fields were supplied" });
  }

  const updated = await db.table<unknown>("sources").update(update, [
    { column: "id", op: "eq", value: row.id },
  ]);
  if (!updated.ok) return updated;
  const parsed = parseRows(sourceRowSchema, updated.data);
  if (!parsed.ok) return parsed;
  const saved = parsed.data[0];
  if (!saved) return dbFail({ code: "source_update_failed", message: "Source update returned no row" });

  const action =
    input.patch.archive === true
      ? "archive"
      : input.patch.isEnabled === false
        ? "pause"
        : input.patch.isEnabled === true
          ? "enable"
          : input.patch.fetchOrder !== undefined
            ? "reorder"
            : "edit";
  const logged = await audit(db, {
    sourceId: saved.id,
    module: saved.module,
    action,
    changes: update,
  });
  if (!logged.ok) return logged;
  return { ok: true, data: saved };
}

async function recordCheck(
  db: QueryClient,
  input: {
    sourceId: string;
    ok: boolean;
    httpStatus: number | null;
    error: string | null;
    itemCount: number;
    durationMs: number;
    now?: Date;
  },
): Promise<DbResult<{ source: SourceRow; check: SourceCheckRow }>> {
  const existing = await findById(db, input.sourceId);
  if (!existing.ok) return existing;
  const row = existing.data;
  if (!row) return dbFail({ code: "source_not_found", message: "Source was not found" });

  const at = input.now ?? new Date();
  const inserted = await db.table<unknown>("source_checks").insert([
    {
      source_id: row.id,
      checked_at: at.toISOString(),
      ok: input.ok,
      http_status: input.httpStatus,
      error: input.error,
      item_count: Math.max(0, input.itemCount),
      duration_ms: Math.max(0, Math.round(input.durationMs)),
    },
  ]);
  if (!inserted.ok) return inserted;
  const parsedCheck = parseRows(sourceCheckRowSchema, inserted.data);
  if (!parsedCheck.ok) return parsedCheck;
  const check = parsedCheck.data[0];
  if (!check) return dbFail({ code: "source_check_failed", message: "Check insert returned no row" });

  const health = await sourcesRepo.recordFetchResult(db, row.id, {
    status: input.httpStatus,
    error: input.error,
    fetchedAt: at,
    itemCount: input.itemCount,
    ok: input.ok,
  });
  if (!health.ok) return health;
  const source = health.data[0] ?? row;

  const logged = await audit(db, {
    sourceId: row.id,
    module: row.module,
    action: "test",
    changes: { ok: input.ok, http_status: input.httpStatus, item_count: input.itemCount },
  });
  if (!logged.ok) return logged;
  return { ok: true, data: { source, check } };
}

async function listChecks(
  db: QueryClient,
  input: { sourceId: string; limit?: number },
): Promise<DbResult<SourceCheckRow[]>> {
  const result = await db.table<unknown>("source_checks").select({
    columns: CHECK_COLUMNS,
    filters: [{ column: "source_id", op: "eq", value: input.sourceId }],
    order: [{ column: "checked_at", ascending: false }],
    limit: Math.min(100, Math.max(1, input.limit ?? 20)),
  });
  if (!result.ok) return result;
  return parseRows(sourceCheckRowSchema, result.data);
}

async function listChanges(
  db: QueryClient,
  input: { sourceId?: string; limit?: number } = {},
): Promise<DbResult<SourceChangeRow[]>> {
  const result = await db.table<unknown>("source_changes").select({
    columns: CHANGE_COLUMNS,
    ...(input.sourceId
      ? { filters: [{ column: "source_id", op: "eq" as const, value: input.sourceId }] }
      : {}),
    order: [{ column: "created_at", ascending: false }],
    limit: Math.min(100, Math.max(1, input.limit ?? 50)),
  });
  if (!result.ok) return result;
  return parseRows(sourceChangeRowSchema, result.data);
}

export const sourceManagementRepo = {
  listManaged,
  findById,
  findByUrl,
  addOwnerSource,
  updateSource,
  recordCheck,
  listChecks,
  listChanges,
};
