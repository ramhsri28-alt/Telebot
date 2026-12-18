import { z } from "zod";

import { dbFail, dbOk, type DbResult, type QueryClient } from "../query-client";
import {
  NEWS_CATEGORIES,
  newsBriefRowSchema,
  newsCategorySchema,
  newsGroupSchema,
  newsTopicSchema,
  newsClusterRowSchema,
  itemRowSchema,
  newsDetailRowSchema,
  parseFirstRow,
  parseRows,
  type ItemRow,
  type NewsBriefRow,
  type NewsClusterRow,
  type NewsDetailRow,
} from "../schema";

/**
 * Daily-news repositories: `news_details`, `news_clusters`, `news_briefs`.
 *
 * Same conventions as every other repository:
 *   - the database port is injected (`QueryClient`), so tests use the fake;
 *   - writes are upserts keyed by the natural key, never blind inserts;
 *   - every row crossing the boundary is parsed by a Zod schema;
 *   - inputs are validated before a query is built, and a duplicate key inside
 *     one batch is collapsed (Postgres refuses two updates to the same conflict
 *     target in a single `insert ... on conflict`).
 *
 * No secret and no user identity is handled here: the server role is the only
 * caller, and the tables are RLS-on with no policy.
 */

const DETAIL_COLUMNS =
  "item_id,category,headline_en,headline_ne,summary_en,summary_ne,publisher,source_url,published_at,headline_en_ai,headline_ne_ai,summary_en_ai,summary_ne_ai,category_ai,ai_enriched,ai_provider,ai_model,ai_prompt_version,topic,topic_group,created_at,updated_at";
const CLUSTER_COLUMNS =
  "id,story_key,first_seen_at,item_count,lead_item_id,topic,topic_group,last_seen_at,created_at,updated_at";
const BRIEF_COLUMNS = "id,digest_date,module,payload,item_ids,created_at,updated_at";

export const newsClusterMemberRowSchema = z.object({
  id: z.string().uuid(),
  cluster_id: z.string().uuid(),
  url_hash: z.string(),
  canonical_url: z.string(),
  title: z.string(),
  title_norm: z.string(),
  language: z.enum(["ne", "en", "other"]),
  published_at: z.string().nullable().default(null),
});
export type NewsClusterMemberRow = z.infer<typeof newsClusterMemberRowSchema>;

const MAX_HEADLINE = 500;
const MAX_SUMMARY = 600;
const MAX_PUBLISHER = 200;
const MAX_URL = 2_048;
const MAX_STORY_KEY = 200;
const MAX_BRIEF_ITEMS = 500;

const httpUrl = z
  .string()
  .trim()
  .min(1)
  .max(MAX_URL)
  .refine((value) => /^https?:\/\//i.test(value), { message: "must be an http(s) URL" });

/**
 * Validated shape of a `news_details` write. At least one headline is required,
 * mirroring the SQL constraint, so a caller learns the rule before the database
 * rejects the batch.
 */
export const newsDetailWriteSchema = z
  .object({
    itemId: z.string().uuid(),
    category: newsCategorySchema,
    headlineEn: z.string().trim().min(1).max(MAX_HEADLINE).nullable().optional(),
    headlineNe: z.string().trim().min(1).max(MAX_HEADLINE).nullable().optional(),
    summaryEn: z.string().trim().max(MAX_SUMMARY).nullable().optional(),
    summaryNe: z.string().trim().max(MAX_SUMMARY).nullable().optional(),
    publisher: z.string().trim().min(1).max(MAX_PUBLISHER).nullable().optional(),
    sourceUrl: httpUrl,
    publishedAt: z.string().min(1).nullable().optional(),
    // Optional AI output. A separate slot for every field, so a model can never
    // overwrite what the outlet published. `aiEnriched` without provenance is
    // rejected here as well as by the SQL constraint.
    headlineEnAi: z.string().trim().min(1).max(MAX_HEADLINE).nullable().optional(),
    headlineNeAi: z.string().trim().min(1).max(MAX_HEADLINE).nullable().optional(),
    summaryEnAi: z.string().trim().max(MAX_SUMMARY).nullable().optional(),
    summaryNeAi: z.string().trim().max(MAX_SUMMARY).nullable().optional(),
    categoryAi: newsCategorySchema.nullable().optional(),
    aiEnriched: z.boolean().optional(),
    aiProvider: z.string().trim().min(1).max(120).nullable().optional(),
    aiModel: z.string().trim().min(1).max(200).nullable().optional(),
    aiPromptVersion: z.string().trim().min(1).max(120).nullable().optional(),
    topic: newsTopicSchema.default("other"),
    topicGroup: newsGroupSchema.default("international"),
  })
  .superRefine((value, ctx) => {
    if (!value.headlineEn && !value.headlineNe) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["headlineEn"],
        message: "at least one headline (English or Nepali) is required",
      });
    }

    if (value.aiEnriched) {
      if (!value.aiProvider || !value.aiModel) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["aiProvider"],
          message: "ai_enriched requires ai_provider and ai_model",
        });
      }
      const hasText = Boolean(
        value.headlineEnAi ||
          value.headlineNeAi ||
          value.summaryEnAi ||
          value.summaryNeAi,
      );
      if (!hasText) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["headlineEnAi"],
          message: "ai_enriched requires at least one AI text field",
        });
      }
    }
  });

export type NewsDetailWrite = z.input<typeof newsDetailWriteSchema>;

/** Validated `news_clusters` write. */
export const newsClusterWriteSchema = z.object({
  storyKey: z.string().trim().min(1).max(MAX_STORY_KEY),
  itemCount: z.number().int().min(0).default(0),
  leadItemId: z.string().uuid().nullable().optional(),
  firstSeenAt: z.string().min(1).optional(),
  topic: newsTopicSchema.default("other"),
  topicGroup: newsGroupSchema.default("international"),
  lastSeenAt: z.string().min(1).optional(),
});

export type NewsClusterWrite = z.input<typeof newsClusterWriteSchema>;

/** Validated `news_briefs` write: one row per `(digest_date, module)`. */
export const newsBriefWriteSchema = z.object({
  digestDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "expected YYYY-MM-DD"),
  module: z.literal("news").default("news"),
  payload: z.record(z.unknown()).default({}),
  itemIds: z.array(z.string().uuid()).max(MAX_BRIEF_ITEMS).default([]),
});

export type NewsBriefWrite = z.input<typeof newsBriefWriteSchema>;

function invalid(what: string, issues: readonly z.ZodIssue[]): DbResult<never> {
  const paths = issues
    .map((issue) => issue.path.join(".") || "(root)")
    .slice(0, 8)
    .join(", ");
  return dbFail({ message: `invalid_${what}: ${paths}`, code: "invalid_argument" });
}

function toDetailRow(detail: z.output<typeof newsDetailWriteSchema>): Record<string, unknown> {
  return {
    item_id: detail.itemId,
    category: detail.category,
    headline_en: detail.headlineEn ?? null,
    headline_ne: detail.headlineNe ?? null,
    summary_en: detail.summaryEn ?? null,
    summary_ne: detail.summaryNe ?? null,
    publisher: detail.publisher ?? null,
    source_url: detail.sourceUrl,
    published_at: detail.publishedAt ?? null,
    headline_en_ai: detail.headlineEnAi ?? null,
    headline_ne_ai: detail.headlineNeAi ?? null,
    summary_en_ai: detail.summaryEnAi ?? null,
    summary_ne_ai: detail.summaryNeAi ?? null,
    category_ai: detail.categoryAi ?? null,
    ai_enriched: detail.aiEnriched ?? false,
    ai_provider: detail.aiProvider ?? null,
    ai_model: detail.aiModel ?? null,
    ai_prompt_version: detail.aiPromptVersion ?? null,
    topic: detail.topic,
    topic_group: detail.topicGroup,
  };
}

function toClusterRow(cluster: z.output<typeof newsClusterWriteSchema>): Record<string, unknown> {
  const row: Record<string, unknown> = {
    story_key: cluster.storyKey,
    item_count: cluster.itemCount,
    lead_item_id: cluster.leadItemId ?? null,
    topic: cluster.topic,
    topic_group: cluster.topicGroup,
  };
  if (cluster.firstSeenAt) row.first_seen_at = cluster.firstSeenAt;
  if (cluster.lastSeenAt) row.last_seen_at = cluster.lastSeenAt;
  return row;
}

function toBriefRow(brief: z.output<typeof newsBriefWriteSchema>): Record<string, unknown> {
  return {
    digest_date: brief.digestDate,
    module: brief.module,
    payload: brief.payload,
    item_ids: [...brief.itemIds],
  };
}

/**
 * Upsert detail rows by `item_id`. Duplicate ids in one batch are collapsed to
 * the last occurrence, which is the only safe way to send such a batch to
 * Postgres (`on conflict do update` cannot touch one row twice).
 */
async function upsertDetails(
  db: QueryClient,
  details: readonly NewsDetailWrite[],
): Promise<DbResult<NewsDetailRow[]>> {
  if (details.length === 0) return dbOk([]);

  const parsed: z.output<typeof newsDetailWriteSchema>[] = [];
  for (const detail of details) {
    const result = newsDetailWriteSchema.safeParse(detail);
    if (!result.success) return invalid("news_detail", result.error.issues);
    parsed.push(result.data);
  }

  const byItem = new Map<string, z.output<typeof newsDetailWriteSchema>>();
  for (const detail of parsed) byItem.set(detail.itemId, detail);
  const unique = [...byItem.values()];

  const written = await db.table<unknown>("news_details").upsert(unique.map(toDetailRow), {
    onConflict: "item_id",
    select: DETAIL_COLUMNS,
  });
  if (!written.ok) return written;
  return parseRows(newsDetailRowSchema, written.data);
}

async function findDetailsByIds(
  db: QueryClient,
  itemIds: readonly string[],
): Promise<DbResult<NewsDetailRow[]>> {
  const valid = itemIds.filter((id) => z.string().uuid().safeParse(id).success);
  if (valid.length === 0) return dbOk([]);

  const result = await db.table<unknown>("news_details").select({
    columns: DETAIL_COLUMNS,
    filters: [{ column: "item_id", op: "in", value: [...new Set(valid)] }],
    limit: new Set(valid).size,
  });
  if (!result.ok) return result;
  return parseRows(newsDetailRowSchema, result.data);
}

/** Upsert clusters by `story_key`, collapsing duplicate keys in the batch. */
async function upsertClusters(
  db: QueryClient,
  clusters: readonly NewsClusterWrite[],
): Promise<DbResult<NewsClusterRow[]>> {
  if (clusters.length === 0) return dbOk([]);

  const parsed: z.output<typeof newsClusterWriteSchema>[] = [];
  for (const cluster of clusters) {
    const result = newsClusterWriteSchema.safeParse(cluster);
    if (!result.success) return invalid("news_cluster", result.error.issues);
    parsed.push(result.data);
  }

  const byStory = new Map<string, z.output<typeof newsClusterWriteSchema>>();
  for (const cluster of parsed) byStory.set(cluster.storyKey, cluster);
  const unique = [...byStory.values()];

  const written = await db.table<unknown>("news_clusters").upsert(unique.map(toClusterRow), {
    onConflict: "story_key",
    select: CLUSTER_COLUMNS,
  });
  if (!written.ok) return written;
  return parseRows(newsClusterRowSchema, written.data);
}

/** Clusters seen recently (by `last_seen_at`), newest first. */
async function listRecentClusters(
  db: QueryClient,
  input: { sinceIso: string; limit?: number },
): Promise<DbResult<NewsClusterRow[]>> {
  const limit = Math.min(300, Math.max(1, input.limit ?? 200));
  const result = await db.table<unknown>("news_clusters").select({
    columns: CLUSTER_COLUMNS,
    filters: [{ column: "last_seen_at", op: "gte", value: input.sinceIso }],
    order: [{ column: "last_seen_at", ascending: false }],
    limit,
  });
  if (!result.ok) return result;
  return parseRows(newsClusterRowSchema, result.data);
}

/** Load clusters by id, for stories already referenced by an existing item. */
async function findClustersByIds(
  db: QueryClient,
  clusterIds: readonly string[],
): Promise<DbResult<NewsClusterRow[]>> {
  const ids = [...new Set(clusterIds.filter((id) => z.string().uuid().safeParse(id).success))];
  if (ids.length === 0) return dbOk([]);
  const result = await db.table<unknown>("news_clusters").select({
    columns: CLUSTER_COLUMNS,
    filters: [{ column: "id", op: "in", value: ids }],
    limit: ids.length,
  });
  if (!result.ok) return result;
  return parseRows(newsClusterRowSchema, result.data);
}

/** Member items for a set of clusters, used to match new stories to old ones. */
async function listClusterMembers(
  db: QueryClient,
  clusterIds: readonly string[],
): Promise<DbResult<NewsClusterMemberRow[]>> {
  const ids = [...new Set(clusterIds.filter((id) => z.string().uuid().safeParse(id).success))];
  if (ids.length === 0) return dbOk([]);
  const result = await db.table<unknown>("items").select({
    columns: "id,cluster_id,url_hash,canonical_url,title,title_norm,language,published_at",
    filters: [{ column: "cluster_id", op: "in", value: ids }],
    limit: 2000,
  });
  if (!result.ok) return result;
  return parseRows(newsClusterMemberRowSchema, result.data);
}

async function findClusterByStoryKey(
  db: QueryClient,
  storyKey: string,
): Promise<DbResult<NewsClusterRow | null>> {
  const key = storyKey.trim();
  if (key.length === 0 || key.length > MAX_STORY_KEY) {
    return dbOk(null);
  }

  const result = await db.table<unknown>("news_clusters").select({
    columns: CLUSTER_COLUMNS,
    filters: [{ column: "story_key", op: "eq", value: key }],
    limit: 1,
  });
  if (!result.ok) return result;
  return parseFirstRow(newsClusterRowSchema, result.data);
}

/**
 * Point items at their story cluster (`items.cluster_id`). Membership is a
 * property of the article, so a cluster can be re-derived from `items` alone.
 * Ids that are not UUIDs are dropped rather than sent to Postgres.
 */
async function attachItemsToCluster(
  db: QueryClient,
  input: { clusterId: string; itemIds: readonly string[] },
): Promise<DbResult<ItemRow[]>> {
  if (!z.string().uuid().safeParse(input.clusterId).success) return dbOk([]);

  const itemIds = [...new Set(input.itemIds.filter((id) => z.string().uuid().safeParse(id).success))];
  if (itemIds.length === 0) return dbOk([]);

  const result = await db.table<unknown>("items").update(
    { cluster_id: input.clusterId },
    [{ column: "id", op: "in", value: itemIds }],
  );
  if (!result.ok) return result;
  return parseRows(itemRowSchema, result.data);
}

/**
 * Upsert the day's brief. `(digest_date, module)` is the natural key, so a second
 * run of the same Nepal day updates the payload instead of creating a second
 * brief.
 */
async function upsertBrief(
  db: QueryClient,
  brief: NewsBriefWrite,
): Promise<DbResult<NewsBriefRow>> {
  const parsed = newsBriefWriteSchema.safeParse(brief);
  if (!parsed.success) return invalid("news_brief", parsed.error.issues);

  const written = await db.table<unknown>("news_briefs").upsert([toBriefRow(parsed.data)], {
    onConflict: "digest_date,module",
    select: BRIEF_COLUMNS,
  });
  if (!written.ok) return written;

  const rows = await parseRows(newsBriefRowSchema, written.data);
  if (!rows.ok) return rows;

  const first = rows.data[0];
  if (!first) {
    return dbFail({ message: "news_brief_not_returned", code: "empty_write" });
  }
  return dbOk(first);
}

async function findBrief(
  db: QueryClient,
  input: { digestDate: string; module?: "news" },
): Promise<DbResult<NewsBriefRow | null>> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.digestDate)) return dbOk(null);

  const result = await db.table<unknown>("news_briefs").select({
    columns: BRIEF_COLUMNS,
    filters: [
      { column: "digest_date", op: "eq", value: input.digestDate },
      { column: "module", op: "eq", value: input.module ?? "news" },
    ],
    limit: 1,
  });
  if (!result.ok) return result;
  return parseFirstRow(newsBriefRowSchema, result.data);
}

/** Most recent briefs for a module, newest first. */
async function listBriefs(
  db: QueryClient,
  input: { module?: "news"; limit?: number } = {},
): Promise<DbResult<NewsBriefRow[]>> {
  const limit = Math.min(31, Math.max(1, input.limit ?? 1));

  const result = await db.table<unknown>("news_briefs").select({
    columns: BRIEF_COLUMNS,
    filters: [{ column: "module", op: "eq", value: input.module ?? "news" }],
    order: [{ column: "digest_date", ascending: false }],
    limit,
  });
  if (!result.ok) return result;
  return parseRows(newsBriefRowSchema, result.data);
}

export const newsRepo = {
  upsertDetails,
  findDetailsByIds,
  upsertClusters,
  attachItemsToCluster,
  listRecentClusters,
  findClustersByIds,
  listClusterMembers,
  findClusterByStoryKey,
  upsertBrief,
  findBrief,
  listBriefs,
};

/** The fixed category allow-list, re-exported for callers that classify items. */
export { NEWS_CATEGORIES, newsCategorySchema };
