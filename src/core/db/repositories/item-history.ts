import { z } from "zod";
import type { ModuleId } from "@/shared/types/modules";
import { dbOk, type DbResult, type QueryClient } from "../query-client";

const aliasRowSchema = z.object({
  item_id: z.string().uuid(),
  source_id: z.string().uuid().nullable(),
  external_id: z.string().nullable(),
  alias_url_hash: z.string(),
});
export type ItemAliasRow = z.infer<typeof aliasRowSchema>;

export type ItemAliasInput = {
  itemId: string;
  sourceId: string | null;
  externalId: string | null;
  aliasUrl: string;
  aliasUrlHash: string;
};

export type ItemEventType =
  | "seen"
  | "duplicate_seen"
  | "status_changed"
  | "expired"
  | "rejected"
  | "delivered"
  | "feedback";

export type ItemEventInput = {
  itemId: string;
  module: ModuleId;
  eventType: ItemEventType;
  runKey: string | null;
  eventKey: string;
  details?: Record<string, unknown>;
};

const ALIAS_COLUMNS = "item_id,source_id,external_id,alias_url_hash";

async function findAliasMatches(
  db: QueryClient,
  input: { urlHashes: readonly string[]; externalIds: readonly string[] },
): Promise<DbResult<ItemAliasRow[]>> {
  const rows: ItemAliasRow[] = [];
  const queries: Promise<DbResult<unknown[]>>[] = [];

  if (input.urlHashes.length > 0) {
    queries.push(
      db.table<unknown>("item_aliases").select({
        columns: ALIAS_COLUMNS,
        filters: [{ column: "alias_url_hash", op: "in", value: [...input.urlHashes] }],
        limit: input.urlHashes.length,
      }) as Promise<DbResult<unknown[]>>,
    );
  }
  if (input.externalIds.length > 0) {
    queries.push(
      db.table<unknown>("item_aliases").select({
        columns: ALIAS_COLUMNS,
        filters: [{ column: "external_id", op: "in", value: [...input.externalIds] }],
        limit: Math.max(100, input.externalIds.length),
      }) as Promise<DbResult<unknown[]>>,
    );
  }

  for (const result of await Promise.all(queries)) {
    if (!result.ok) return result;
    const parsed = z.array(aliasRowSchema).safeParse(result.data);
    if (!parsed.success) {
      return { ok: false, error: { message: "invalid_row_shape: item_aliases", code: "invalid_row_shape" } };
    }
    rows.push(...parsed.data);
  }
  return dbOk(rows);
}

/** Adds aliases; an existing URL hash keeps its first canonical item. */
async function recordAliases(db: QueryClient, aliases: readonly ItemAliasInput[]): Promise<DbResult<number>> {
  if (aliases.length === 0) return dbOk(0);
  const result = await db.table<unknown>("item_aliases").upsert(
    aliases.map((alias) => ({
      item_id: alias.itemId,
      source_id: alias.sourceId,
      external_id: alias.externalId,
      alias_url: alias.aliasUrl,
      alias_url_hash: alias.aliasUrlHash,
    })),
    { onConflict: "alias_url_hash", ignoreDuplicates: true, select: "id" },
  );
  if (!result.ok) return result;
  return dbOk(result.data.length);
}

/** Appends events once per event key so repeated runs do not duplicate history. */
async function recordEvents(db: QueryClient, events: readonly ItemEventInput[]): Promise<DbResult<number>> {
  if (events.length === 0) return dbOk(0);
  const result = await db.table<unknown>("item_events").upsert(
    events.map((event) => ({
      item_id: event.itemId,
      module: event.module,
      event_type: event.eventType,
      run_key: event.runKey,
      event_key: event.eventKey,
      details: event.details ?? {},
    })),
    { onConflict: "event_key", ignoreDuplicates: true, select: "id" },
  );
  if (!result.ok) return result;
  return dbOk(result.data.length);
}

export const itemHistoryRepo = { findAliasMatches, recordAliases, recordEvents };
