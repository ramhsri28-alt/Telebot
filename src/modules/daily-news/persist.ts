import { z } from "zod";

import {
  itemHistoryRepo,
  itemModulesRepo,
  itemsRepo,
  newsCategorySchema,
  newsGroupSchema,
  newsRepo,
  newsTopicSchema,
  type DbResult,
  type ItemEventInput,
  type ItemRow,
  type NewsClusterRow,
  type QueryClient,
} from "@/core/db";
import { err, ok, type Result } from "@/shared/types/result";
import { isValidDayKey, nepalDate } from "@/shared/utils/nepal-time";
import { normalizeTitle } from "@/shared/utils/text";

import type { AiNewsOverlay } from "./ai";
import { NEWS_MODULE, newsLanguageSchema } from "./contract";
import { sameStoryFingerprint, type EnrichedNewsRecord, type NewsClusterDraft, type StoryFingerprint } from "./enrich";

/**
 * Persist stage: natural-key upserts only.
 *
 *   items        unique on `url_hash`        (global identity)
 *   news_details unique on `item_id`         (1:1 with the item)
 *   item_modules unique on `(item_id, module)` (`module = 'news'`)
 *   news_clusters unique on `story_key`
 *   news_briefs  unique on `(digest_date, module)`
 *
 * Re-running a day therefore rewrites the same rows with the same ids: no second
 * brief, no duplicate cluster, no duplicate membership. Nothing is deleted — a
 * story that drops out of today's digest keeps its row so yesterday's brief still
 * resolves.
 *
 * Honesty rules carried through from enrichment:
 *   - the URL written to `items` is the one the outlet published; the canonical
 *     form is only the identity key;
 *   - `publishedAt` stays `null` when the feed stated no date — the fetch time is
 *     never promoted to a publication date;
 *   - a headline is stored in the slot of the language it was written in. The
 *     other slot stays `null`, because no translation exists.
 *   - optional AI output arrives as an overlay keyed by `itemKey` and is written
 *     only to the `*_ai` columns with its provider, model and prompt version. The
 *     source columns are written from the enriched record alone, so a model can
 *     never alter what the outlet published. A re-run without AI clears the
 *     overlay columns, which keeps `ai_enriched` an honest statement about the
 *     current run rather than a stale claim.
 *
 * Failure policy: the item write is the anchor, so an item lookup or upsert
 * failure aborts the run (`ok: false`) — the caller retries the whole stage, and
 * idempotency makes that safe. Every later table is independent; one failing
 * write is reported in `failedStages` and the rest still persist, so a transient
 * error on the brief does not throw away the day's stories.
 */

const HASH = /^[a-f0-9]{64}$/;

const httpUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(2_048)
  .refine((value) => /^https?:\/\//i.test(value), { message: "must be an http(s) URL" });

const isoInstantSchema = z
  .string()
  .min(1)
  .refine((value) => Number.isFinite(Date.parse(value)), { message: "must be an ISO-8601 instant" });

const headlineSchema = z.string().trim().min(1).max(500).nullable();
const summarySchema = z.string().trim().max(400).nullable();

/**
 * Validated shape of an enriched record on its way to the database. It mirrors
 * `EnrichedNewsRecord` but re-checks the invariants the SQL constraints enforce,
 * so a malformed record is counted and skipped instead of failing a whole batch.
 */
export const newsPersistRecordSchema = z
  .object({
    itemKey: z.string().regex(HASH),
    storyKey: z.string().trim().min(1).max(200),
    urlHash: z.string().regex(HASH),
    category: newsCategorySchema,
    topic: newsTopicSchema,
    topicGroup: newsGroupSchema,
    language: newsLanguageSchema,
    headlineEn: headlineSchema,
    headlineNe: headlineSchema,
    summaryEn: summarySchema,
    summaryNe: summarySchema,
    publisher: z.string().trim().min(1).max(200),
    sourceKey: z.string().trim().min(1).max(64),
    sourceName: z.string().trim().min(1).max(200),
    sourceUrl: httpUrlSchema,
    canonicalUrl: httpUrlSchema,
    publishedAt: isoInstantSchema.nullable(),
    trust: z.number().int().min(0).max(100),
    score: z.number().min(0).max(100),
    scoreBreakdown: z.record(z.number()),
    clusterSize: z.number().int().nonnegative(),
    clusterSources: z.array(z.string().min(1).max(200)).max(50),
    clusterPublishedAt: isoInstantSchema.nullable(),
    rank: z.number().int().nonnegative(),
    categoryHint: newsCategorySchema.nullable(),
  })
  .superRefine((value, ctx) => {
    // `items.url_hash` is the identity, and enrichment defines `itemKey` as that
    // same hash. A mismatch means the caller mixed two records up.
    if (value.itemKey !== value.urlHash) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["itemKey"],
        message: "itemKey must equal urlHash",
      });
    }
    if (!value.headlineEn && !value.headlineNe) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["headlineEn"],
        message: "at least one headline is required",
      });
    }
  });

export type NewsPersistRecord = z.output<typeof newsPersistRecordSchema>;

/** Validated cluster draft: `story_key` is the natural key, so it must exist. */
export const newsPersistClusterSchema = z.object({
  storyKey: z.string().trim().min(1).max(200),
  leadItemKey: z.string().regex(HASH),
  headline: z.string().trim().min(1).max(500),
  headlineLanguage: newsLanguageSchema,
  category: newsCategorySchema,
  topic: newsTopicSchema,
  topicGroup: newsGroupSchema,
  itemKeys: z.array(z.string().regex(HASH)).min(1).max(200),
  publishers: z.array(z.string().min(1).max(200)).max(50),
  publishedAt: isoInstantSchema.nullable(),
  score: z.number().min(0).max(100),
  rank: z.number().int().nonnegative(),
});

export type NewsPersistCluster = z.output<typeof newsPersistClusterSchema>;

export type PersistNewsInput = {
  db: QueryClient;
  records: readonly EnrichedNewsRecord[];
  clusters?: readonly NewsClusterDraft[];
  now: Date;
  /** Nepal-day key; defaults to the Nepali day containing `now`. */
  digestDate?: string;
  /** Set `item_modules.first_seen_run` to the run that first saw the item. */
  runKey?: string | null;
  /** Resolved `sources.id` per source key, when the caller has it. */
  sourceIdByKey?: ReadonlyMap<string, string>;
  /** Optional AI overlays by `itemKey` (`url_hash`). Absent ⇒ no AI output. */
  aiOverlays?: ReadonlyMap<string, AiNewsOverlay>;
};

export type NewsPersistOutcome = {
  digestDate: string;
  created: number;
  updated: number;
  /** Records already present in this batch (same `url_hash`). */
  duplicates: number;
  /** Records rejected by validation, never written. */
  skipped: number;
  details: number;
  memberships: number;
  clusters: number;
  /** `items.cluster_id` updates applied. */
  linked: number;
  /** 1 when the day's brief was written, 0 otherwise. */
  briefs: number;
  partial: boolean;
  /** Stages whose write failed while the run continued. */
  failedStages: string[];
};

type ClusterSnapshot = {
  storyKey: string;
  rank: number;
  category: NewsPersistCluster["category"];
  topic: NewsPersistCluster["topic"];
  topicGroup: NewsPersistCluster["topicGroup"];
  /** Plain source names that covered the story in this run. */
  sources: string[];
  /** Lead item id (the linked headline); used for feedback buttons. */
  leadItemId: string | null;
  headline: string;
  headlineLanguage: NewsPersistCluster["headlineLanguage"];
  headlineEn: string | null;
  headlineNe: string | null;
  summaryEn: string | null;
  summaryNe: string | null;
  publisher: string | null;
  sourceUrl: string | null;
  publishedAt: string | null;
  score: number;
  itemCount: number;
  publishers: string[];
  itemIds: string[];
  /** Present only when the lead item has a usable AI overlay. */
  ai: {
    headlineEn: string | null;
    headlineNe: string | null;
    summaryEn: string | null;
    summaryNe: string | null;
    category: NewsPersistCluster["category"] | null;
      provider: string;
    model: string;
    promptVersion: string;
  } | null;
};

function fromDb<T>(result: DbResult<T>, code: string): Result<T> {
  if (result.ok) return ok(result.data);
  return err({
    code: result.error.code ?? code,
    message: result.error.message,
    stage: "persist",
    retryable: true,
  });
}

function isoOrNull(value: string | null): string | null {
  if (value === null) return null;
  return Number.isFinite(Date.parse(value)) ? value : null;
}

function emptyOutcome(digestDate: string): NewsPersistOutcome {
  return {
    digestDate,
    created: 0,
    updated: 0,
    duplicates: 0,
    skipped: 0,
    details: 0,
    memberships: 0,
    clusters: 0,
    linked: 0,
    briefs: 0,
    partial: false,
    failedStages: [],
  };
}

function leadFor(
  cluster: NewsPersistCluster,
  records: readonly NewsPersistRecord[],
): NewsPersistRecord | null {
  return records.find((record) => record.itemKey === cluster.leadItemKey) ?? null;
}

function recordFingerprint(record: NewsPersistRecord): StoryFingerprint {
  return {
    urlHash: record.urlHash,
    canonicalUrl: record.canonicalUrl,
    language: record.language,
    titleNorm: normalizeTitle(record.headlineEn ?? record.headlineNe ?? ""),
    publishedAt: record.publishedAt,
  };
}

/** How far back a reused story may last have been seen. */
const STORY_REUSE_WINDOW_MS = 4 * 24 * 60 * 60 * 1000;

type ReusedCluster = NewsPersistCluster & { existingMemberIds: string[] };

/**
 * Match today's clusters to stories stored earlier: by URL / canonical link
 * target from an existing item, then by the same-story title check against
 * recent cluster members. A match keeps the old `story_key` so the story row is
 * reused and same-day delivery suppression can use `items.cluster_id`.
 */
async function matchExistingStories(input: {
  db: QueryClient;
  clusters: readonly NewsPersistCluster[];
  records: readonly NewsPersistRecord[];
  existingItems: readonly ItemRow[];
  now: Date;
}): Promise<DbResult<ReusedCluster[]>> {
  const recordByKey = new Map(input.records.map((record) => [record.urlHash, record]));
  const clusterIdByUrlHash = new Map<string, string>();
  for (const item of input.existingItems) {
    if (item.cluster_id) clusterIdByUrlHash.set(item.url_hash, item.cluster_id);
  }

  const sinceIso = new Date(input.now.getTime() - STORY_REUSE_WINDOW_MS).toISOString();
  const recent = await newsRepo.listRecentClusters(input.db, { sinceIso, limit: 200 });
  if (!recent.ok) return recent;

  const referencedIds = [...new Set(clusterIdByUrlHash.values())];
  const byId = await newsRepo.findClustersByIds(input.db, referencedIds);
  if (!byId.ok) return byId;

  const clusterById = new Map<string, NewsClusterRow>();
  for (const row of [...recent.data, ...byId.data]) clusterById.set(row.id, row);

  const members = await newsRepo.listClusterMembers(input.db, [...clusterById.keys()]);
  if (!members.ok) return members;

  const storyKeysByClusterId = new Map<string, string>();
  const existingItemIdsByClusterId = new Map<string, string[]>();
  const storyMembersByKey = new Map<string, StoryFingerprint[]>();
  for (const row of clusterById.values()) {
    storyKeysByClusterId.set(row.id, row.story_key);
    if (!storyMembersByKey.has(row.story_key)) storyMembersByKey.set(row.story_key, []);
  }
  for (const row of members.data) {
    const list = existingItemIdsByClusterId.get(row.cluster_id) ?? [];
    list.push(row.id);
    existingItemIdsByClusterId.set(row.cluster_id, list);
    const storyKey = storyKeysByClusterId.get(row.cluster_id);
    if (!storyKey) continue;
    storyMembersByKey.get(storyKey)?.push({
      urlHash: row.url_hash,
      canonicalUrl: row.canonical_url,
      language: row.language,
      titleNorm: row.title_norm,
      publishedAt: row.published_at,
    });
  }
  const sortedStoryKeys = [...storyMembersByKey.keys()].sort((a, b) => a.localeCompare(b));

  const raw: ReusedCluster[] = input.clusters.map((cluster) => {
    let matchedStoryKey: string | null = null;

    for (const key of cluster.itemKeys) {
      const clusterId = clusterIdByUrlHash.get(key);
      const storyKey = clusterId ? storyKeysByClusterId.get(clusterId) : undefined;
      if (storyKey) {
        matchedStoryKey = storyKey;
        break;
      }
    }

    if (matchedStoryKey === null) {
      const fingerprints = cluster.itemKeys
        .map((key) => recordByKey.get(key))
        .filter((record): record is NewsPersistRecord => record !== undefined)
        .map(recordFingerprint);
      for (const storyKey of sortedStoryKeys) {
        const storyMembers = storyMembersByKey.get(storyKey) ?? [];
        if (
          fingerprints.some((fingerprint) =>
            storyMembers.some((member) => sameStoryFingerprint(fingerprint, member)),
          )
        ) {
          matchedStoryKey = storyKey;
          break;
        }
      }
    }

    const existingMemberIds =
      matchedStoryKey === null
        ? []
        : [
            ...new Set(
              [...clusterById.values()]
                .filter((row) => row.story_key === matchedStoryKey)
                .flatMap((row) => existingItemIdsByClusterId.get(row.id) ?? []),
            ),
          ];

    return {
      ...cluster,
      storyKey: matchedStoryKey ?? cluster.storyKey,
      existingMemberIds,
    };
  });

  // Clusters that resolved to the same existing story merge into one draft.
  const merged = new Map<string, ReusedCluster>();
  for (const draft of raw) {
    const existing = merged.get(draft.storyKey);
    if (!existing) {
      merged.set(draft.storyKey, draft);
      continue;
    }
    merged.set(draft.storyKey, {
      ...existing,
      itemKeys: [...new Set([...existing.itemKeys, ...draft.itemKeys])],
      publishers: [...new Set([...existing.publishers, ...draft.publishers])].sort((a, b) =>
        a.localeCompare(b),
      ),
      existingMemberIds: [...new Set([...existing.existingMemberIds, ...draft.existingMemberIds])],
      score: Math.max(existing.score, draft.score),
    });
  }

  return ok([...merged.values()]);
}

/**
 * Persist one enrichment outcome. See the module comment for the table order and
 * the failure policy.
 */
export async function persistNews(input: PersistNewsInput): Promise<Result<NewsPersistOutcome>> {
  const db = input.db;
  const digestDate = input.digestDate ?? nepalDate(input.now);

  if (!isValidDayKey(digestDate)) {
    return err({
      code: "invalid_digest_date",
      message: "digest date must be a valid YYYY-MM-DD day key",
      stage: "persist",
    });
  }

  // 1. Validate every record. A bad one is dropped and counted; it never blocks
  //    the rest of the batch and it is never written half-formed.
  const outcome = emptyOutcome(digestDate);
  const accepted: NewsPersistRecord[] = [];
  for (const record of input.records) {
    const parsed = newsPersistRecordSchema.safeParse(record);
    if (!parsed.success) {
      outcome.skipped += 1;
      continue;
    }
    accepted.push(parsed.data);
  }

  // 2. Collapse repeats of the same canonical URL inside one run. The first
  //    occurrence wins, which keeps the result independent of duplicates.
  const byUrlHash = new Map<string, NewsPersistRecord>();
  for (const record of accepted) {
    if (byUrlHash.has(record.urlHash)) {
      outcome.duplicates += 1;
      continue;
    }
    byUrlHash.set(record.urlHash, record);
  }
  const records = [...byUrlHash.values()];

  if (records.length === 0) {
    if (input.records.length > 0) {
      return err({
        code: "invalid_news_records",
        message: "no record passed validation",
        stage: "persist",
      });
    }
    return ok(outcome);
  }

  const existing = await itemsRepo.findByUrlHashes(
    db,
    records.map((record) => record.urlHash),
  );
  if (!existing.ok) return fromDb(existing, "items_lookup_failed");
  const known = new Set(existing.data.map((row) => row.url_hash));

  // 3. Global identity. `items` is shared with other modules, so only the news
  //    columns are touched: `category` is written for a row this stage creates
  //    and left alone on a row another module already owns.
  const written = await itemsRepo.upsertMany(
    db,
    records.map((record) => {
      const title = record.headlineEn ?? record.headlineNe ?? "";
      const sourceId = input.sourceIdByKey?.get(record.sourceKey);
      return {
        url: record.sourceUrl,
        canonicalUrl: record.canonicalUrl,
        urlHash: record.urlHash,
        identityKey: record.urlHash,
        title,
        titleNorm: normalizeTitle(title),
        language: record.language,
        ...(known.has(record.urlHash) ? {} : { category: record.category }),
        ...(sourceId === undefined ? {} : { sourceId }),
        summary: record.summaryEn ?? record.summaryNe,
        tags: [],
        publishedAt: record.publishedAt,
        fetchedAt: input.now.toISOString(),
      };
    }),
  );
  if (!written.ok) return fromDb(written, "items_upsert_failed");

  const idByUrlHash = new Map(written.data.map((row) => [row.url_hash, row.id]));
  const created = records.filter((record) => !known.has(record.urlHash)).length;
  outcome.created = created;
  outcome.updated = records.length - created;

  // 4. Detail rows (1:1 with the item) and news membership.
  const detailWrites = [];
  const membershipWrites = [];
  for (const record of records) {
    const itemId = idByUrlHash.get(record.urlHash);
    if (!itemId) {
      outcome.skipped += 1;
      continue;
    }

    const overlay = input.aiOverlays?.get(record.urlHash) ?? null;

    detailWrites.push({
      itemId,
      category: record.category,
      topic: record.topic,
      topicGroup: record.topicGroup,
      headlineEn: record.headlineEn,
      headlineNe: record.headlineNe,
      summaryEn: record.summaryEn,
      summaryNe: record.summaryNe,
      publisher: record.publisher,
      sourceUrl: record.sourceUrl,
      publishedAt: isoOrNull(record.publishedAt),
      headlineEnAi: overlay?.headlineEn ?? null,
      headlineNeAi: overlay?.headlineNe ?? null,
      summaryEnAi: overlay?.summaryEn ?? null,
      summaryNeAi: overlay?.summaryNe ?? null,
      categoryAi: overlay?.category ?? null,
      aiEnriched: overlay !== null,
      aiProvider: overlay?.provider ?? null,
      aiModel: overlay?.model ?? null,
      aiPromptVersion: overlay?.promptVersion ?? null,
    });

    membershipWrites.push({
      itemId,
      module: NEWS_MODULE,
      score: record.score,
      scoreBreakdown: record.scoreBreakdown,
      // Content modules carry no eligibility verdict — the SQL check requires
      // `eligibility_status is null` for `module = 'news'`.
      eligibilityStatus: null,
      status: "active" as const,
      firstSeenRun: input.runKey ?? null,
      lastScoredAt: input.now.toISOString(),
    });
  }

  const detailRows = await newsRepo.upsertDetails(db, detailWrites);
  if (detailRows.ok) outcome.details = detailRows.data.length;
  else outcome.failedStages.push("details");

  const membershipRows = await itemModulesRepo.upsertMany(db, membershipWrites);
  if (membershipRows.ok) outcome.memberships = membershipRows.data.length;
  else outcome.failedStages.push("memberships");

  // 5. Clusters. `first_seen_at` is deliberately omitted: the column defaults on
  //    insert and is preserved on conflict, so a re-run does not move the story's
  //    first-seen time.
  const clusterDrafts: NewsPersistCluster[] = [];
  for (const draft of input.clusters ?? []) {
    const parsed = newsPersistClusterSchema.safeParse(draft);
    if (parsed.success) clusterDrafts.push(parsed.data);
  }

  const matched = await matchExistingStories({
    db,
    clusters: clusterDrafts,
    records,
    existingItems: existing.data,
    now: input.now,
  });
  let reusedClusters: ReusedCluster[];
  if (matched.ok) {
    reusedClusters = matched.data;
  } else {
    outcome.failedStages.push("story_reuse");
    reusedClusters = clusterDrafts.map((cluster) => ({ ...cluster, existingMemberIds: [] }));
  }

  const totalItemCount = (cluster: ReusedCluster): number => {
    const todayIds = cluster.itemKeys
      .map((key) => idByUrlHash.get(key))
      .filter((id): id is string => typeof id === "string");
    return new Set([...cluster.existingMemberIds, ...todayIds]).size;
  };

  const clusterWrites = reusedClusters.map((cluster) => ({
    storyKey: cluster.storyKey,
    itemCount: totalItemCount(cluster),
    leadItemId: idByUrlHash.get(cluster.leadItemKey) ?? null,
    topic: cluster.topic,
    topicGroup: cluster.topicGroup,
    lastSeenAt: input.now.toISOString(),
  }));

  const clusterRows = await newsRepo.upsertClusters(db, clusterWrites);
  const clusterIdByStoryKey = new Map<string, string>();
  if (clusterRows.ok) {
    outcome.clusters = clusterRows.data.length;
    for (const row of clusterRows.data) clusterIdByStoryKey.set(row.story_key, row.id);
  } else {
    outcome.failedStages.push("clusters");
  }

  // 6. Link each item to its story. This is what lets a reader open an item and
  //    see the other outlets that carried the same story.
  let linkFailure = false;
  for (const cluster of reusedClusters) {
    const clusterId = clusterIdByStoryKey.get(cluster.storyKey);
    if (!clusterId) continue;

    const itemIds = cluster.itemKeys
      .map((key) => idByUrlHash.get(key))
      .filter((id): id is string => typeof id === "string");
    if (itemIds.length === 0) continue;

    const linked = await newsRepo.attachItemsToCluster(db, { clusterId, itemIds });
    if (linked.ok) outcome.linked += linked.data.length;
    else linkFailure = true;
  }
  if (linkFailure) outcome.failedStages.push("cluster_links");

  // 6b. History: a new item was seen; a non-lead member was a duplicate of the
  //     same story. Event keys are deterministic so a re-run adds no duplicates.
  const eventRunTag = input.runKey ?? digestDate;
  const events: ItemEventInput[] = [];
  for (const record of records) {
    if (known.has(record.urlHash)) continue;
    const itemId = idByUrlHash.get(record.urlHash);
    if (!itemId) continue;
    events.push({
      itemId,
      module: NEWS_MODULE,
      eventType: "seen",
      runKey: input.runKey ?? null,
      eventKey: `news:seen:${eventRunTag}:${itemId}`,
      details: { storyKey: record.storyKey, topic: record.topic, topicGroup: record.topicGroup },
    });
  }
  for (const cluster of reusedClusters) {
    for (const key of cluster.itemKeys) {
      if (key === cluster.leadItemKey) continue;
      const itemId = idByUrlHash.get(key);
      if (!itemId) continue;
      events.push({
        itemId,
        module: NEWS_MODULE,
        eventType: "duplicate_seen",
        runKey: input.runKey ?? null,
        eventKey: `news:duplicate_seen:${eventRunTag}:${itemId}`,
        details: { storyKey: cluster.storyKey },
      });
    }
  }
  if (events.length > 0) {
    const recorded = await itemHistoryRepo.recordEvents(db, events);
    if (!recorded.ok) outcome.failedStages.push("events");
  }

  // 7. The day's brief: one row per (digest_date, module), rewritten on a re-run.
  const recordByKey = new Map(records.map((record) => [record.urlHash, record]));
  const snapshots: ClusterSnapshot[] = reusedClusters.map((cluster) => {
    const lead = leadFor(cluster, records);
    const members = cluster.itemKeys
      .map((key) => recordByKey.get(key))
      .filter((record): record is NewsPersistRecord => record !== undefined);
    const sources = [...new Set(members.map((member) => member.sourceName))].sort((a, b) =>
      a.localeCompare(b),
    );
    const todayIds = cluster.itemKeys
      .map((key) => idByUrlHash.get(key))
      .filter((id): id is string => typeof id === "string");
    return {
      storyKey: cluster.storyKey,
      rank: cluster.rank,
      category: cluster.category,
      topic: cluster.topic,
      topicGroup: cluster.topicGroup,
      sources,
      leadItemId: idByUrlHash.get(cluster.leadItemKey) ?? todayIds[0] ?? null,
      headline: cluster.headline,
      headlineLanguage: cluster.headlineLanguage,
      headlineEn: lead?.headlineEn ?? null,
      headlineNe: lead?.headlineNe ?? null,
      summaryEn: lead?.summaryEn ?? null,
      summaryNe: lead?.summaryNe ?? null,
      publisher: lead?.publisher ?? null,
      sourceUrl: lead?.sourceUrl ?? null,
      publishedAt: cluster.publishedAt,
      score: cluster.score,
      itemCount: totalItemCount(cluster),
      publishers: [...cluster.publishers],
      itemIds: todayIds,
      ai: (() => {
        const overlay = lead ? (input.aiOverlays?.get(lead.urlHash) ?? null) : null;
        if (!overlay) return null;
        return {
          headlineEn: overlay.headlineEn,
          headlineNe: overlay.headlineNe,
          summaryEn: overlay.summaryEn,
          summaryNe: overlay.summaryNe,
          category: overlay.category,
          provider: overlay.provider,
          model: overlay.model,
          promptVersion: overlay.promptVersion,
        };
      })(),
    };
  });

  const briefItemIds = [...new Set(snapshots.flatMap((snapshot) => snapshot.itemIds))].slice(0, 500);

  const brief = await newsRepo.upsertBrief(db, {
    digestDate,
    module: NEWS_MODULE,
    payload: {
      version: 2,
      module: NEWS_MODULE,
      digestDate,
      generatedAt: input.now.toISOString(),
      counts: {
        clusters: snapshots.length,
        items: records.length,
        publishers: new Set(records.map((record) => record.publisher)).size,
        partial: outcome.failedStages.length > 0,
      },
      clusters: snapshots,
      ai: {
        overlays: snapshots.filter((snapshot) => snapshot.ai !== null).length,
        // Provenance label only: which task format produced the text. The
        // provider and model live per cluster, so a mixed-provider day stays
        // traceable.
        promptVersion: snapshots.find((snapshot) => snapshot.ai !== null)?.ai?.promptVersion ?? null,
      },
    },
    itemIds: briefItemIds,
  });
  if (brief.ok) outcome.briefs = 1;
  else outcome.failedStages.push("brief");

  outcome.partial = outcome.failedStages.length > 0;
  return ok(outcome);
}
