import { dbFailInvalid, dbOk, type DbResult, type QueryClient } from "../query-client";
import {
  itemRowSchema,
  parseFirstRow,
  parseRows,
  type ItemRow,
  type Language,
} from "../schema";

/**
 * `items` is module-agnostic and globally unique on `url_hash` (decision 3).
 * Membership lives in `item_modules`; nothing here takes a module argument.
 */

const ITEM_COLUMNS =
  "id,source_id,external_id,url,canonical_url,url_hash,identity_key,title,title_norm,summary,body_excerpt,language,category,tags,published_at,fetched_at,deadline,ai_enriched,ai_provider,ai_model,cluster_id,created_at,updated_at";

export type ItemUpsert = {
  url: string;
  canonicalUrl: string;
  /** sha256 hex of the canonical URL — the global natural key. */
  urlHash: string;
  /** `urlHash`, or a content hash for URL-less feed entries. */
  identityKey: string;
  title: string;
  titleNorm: string;
  language?: Language;
  sourceId?: string | null;
  externalId?: string | null;
  summary?: string | null;
  bodyExcerpt?: string | null;
  category?: string | null;
  tags?: readonly string[];
  publishedAt?: string | null;
  fetchedAt?: string;
  deadline?: string | null;
  aiEnriched?: boolean;
  aiProvider?: string | null;
  aiModel?: string | null;
  raw?: unknown;
};

/** Only columns the caller actually supplied, so a re-fetch never blanks a field. */
function toRow(item: ItemUpsert): Record<string, unknown> {
  const row: Record<string, unknown> = {
    url: item.url,
    canonical_url: item.canonicalUrl,
    url_hash: item.urlHash,
    identity_key: item.identityKey,
    title: item.title,
    title_norm: item.titleNorm,
    language: item.language ?? "en",
  };

  if (item.sourceId !== undefined) row.source_id = item.sourceId;
  if (item.externalId !== undefined) row.external_id = item.externalId;
  if (item.summary !== undefined) row.summary = item.summary;
  if (item.bodyExcerpt !== undefined) row.body_excerpt = item.bodyExcerpt;
  if (item.category !== undefined) row.category = item.category;
  if (item.tags !== undefined) row.tags = [...item.tags];
  if (item.publishedAt !== undefined) row.published_at = item.publishedAt;
  if (item.fetchedAt !== undefined) row.fetched_at = item.fetchedAt;
  if (item.deadline !== undefined) row.deadline = item.deadline;
  if (item.aiEnriched !== undefined) row.ai_enriched = item.aiEnriched;
  if (item.aiProvider !== undefined) row.ai_provider = item.aiProvider;
  if (item.aiModel !== undefined) row.ai_model = item.aiModel;
  if (item.raw !== undefined) row.raw = item.raw;

  return row;
}

async function upsertMany(
  db: QueryClient,
  items: readonly ItemUpsert[],
): Promise<DbResult<ItemRow[]>> {
  if (items.length === 0) return dbOk([]);

  const result = await db.table<unknown>("items").upsert(items.map(toRow), {
    onConflict: "url_hash",
    select: ITEM_COLUMNS,
  });
  if (!result.ok) return result;
  return parseRows(itemRowSchema, result.data);
}

async function findByUrlHashes(
  db: QueryClient,
  urlHashes: readonly string[],
): Promise<DbResult<ItemRow[]>> {
  const uniqueHashes = [...new Set(urlHashes)];
  if (uniqueHashes.length === 0) return dbOk([]);

  const rows: ItemRow[] = [];
  const batchSize = 100;

  for (let offset = 0; offset < uniqueHashes.length; offset += batchSize) {
    const batch = uniqueHashes.slice(offset, offset + batchSize);

    const result = await db.table<unknown>("items").select({
      columns: ITEM_COLUMNS,
      filters: [{ column: "url_hash", op: "in", value: batch }],
      limit: batch.length,
    });

    if (!result.ok) return result;

    const parsed = parseRows(itemRowSchema, result.data);
    if (!parsed.ok) return parsed;

    rows.push(...parsed.data);
  }

  return dbOk(rows);
}
async function findByIds(db: QueryClient, ids: readonly string[]): Promise<DbResult<ItemRow[]>> {
  if (ids.length === 0) return dbOk([]);

  const result = await db.table<unknown>("items").select({
    columns: ITEM_COLUMNS,
    filters: [{ column: "id", op: "in", value: ids }],
    limit: ids.length,
  });
  if (!result.ok) return result;
  return parseRows(itemRowSchema, result.data);
}

async function findById(db: QueryClient, id: string): Promise<DbResult<ItemRow | null>> {
  if (!id) return dbFailInvalid("item_id");

  const result = await db.table<unknown>("items").select({
    columns: ITEM_COLUMNS,
    filters: [{ column: "id", op: "eq", value: id }],
    limit: 1,
  });
  if (!result.ok) return result;
  return parseFirstRow(itemRowSchema, result.data);
}

/** Total item count — used by health/diagnostics, never by a module. */
async function countAll(db: QueryClient): Promise<DbResult<number>> {
  return db.table<unknown>("items").count();
}

export const itemsRepo = {
  upsertMany,
  findByUrlHashes,
  findByIds,
  findById,
  countAll,
};
