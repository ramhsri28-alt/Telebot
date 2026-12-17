import {
  earningRepo,
  itemHistoryRepo,
  itemModulesRepo,
  itemsRepo,
  type DbResult,
  type ItemEventInput,
  type ItemRow,
  type QueryClient,
} from "@/core/db";
import { err, ok, type Result } from "@/shared/types/result";
import { jaccardSimilarity, normalizeTitle, tokenize } from "@/shared/utils/text";

import {
  earningDetailSchema,
  type EnrichedEarning,
  type PersistOutcome,
} from "./contract";

/**
 * Persist stage: natural-key upserts only.
 *
 *   items        unique on `url_hash`      (global identity)
 *   aliases      unique on `alias_url_hash` (one canonical item)
 *   details      unique on `item_id`       (1:1 with the item)
 *   memberships  unique on `(item_id, module)`
 *   events       unique on `event_key`     (append-only history)
 *
 * A repost under a new URL or the same source external ID is recorded as an
 * alias and a duplicate event, not as a second opportunity. Nothing is deleted.
 */

const TITLE_SIMILARITY_THRESHOLD = 0.6;
const TITLE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

function toItemUpsert(item: EnrichedEarning, sourceId: string | null) {
  return {
    url: item.url,
    canonicalUrl: item.canonicalUrl,
    urlHash: item.urlHash,
    identityKey: item.identityKey,
    title: item.title,
    titleNorm: item.titleNorm,
    language: item.language,
    sourceId,
    summary: item.summary.length > 0 ? item.summary : null,
    category: item.priorityClass,
    tags: item.tags,
    publishedAt: item.publishedAt,
    fetchedAt: item.fetchedAt,
    deadline: item.deadline,
  };
}

function eligibilitySummary(item: EnrichedEarning): string {
  return item.verdicts.map((verdict) => `${verdict.gate}: ${verdict.verdict}`).join("; ");
}

export type PersistInput = {
  db: QueryClient;
  items: readonly EnrichedEarning[];
  runKey: string;
  now: Date;
  sourceIdByKey?: ReadonlyMap<string, string>;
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

function withinWindow(a: string | null, b: string | null, now: Date): boolean {
  const left = a ? Date.parse(a) : NaN;
  const right = b ? Date.parse(b) : NaN;
  if (!Number.isFinite(left) || !Number.isFinite(right)) return true;
  if (Math.abs(now.getTime() - left) > 14 * 86_400_000) return false;
  return Math.abs(left - right) <= TITLE_WINDOW_MS;
}

function findTitleMatch(
  item: EnrichedEarning,
  recent: readonly ItemRow[],
  now: Date,
): ItemRow | null {
  const tokens = tokenize(normalizeTitle(item.title));
  if (tokens.length === 0) return null;
  let best: { row: ItemRow; score: number } | null = null;
  for (const row of recent) {
    if (row.url_hash === item.urlHash) continue;
    if (!withinWindow(item.publishedAt ?? item.fetchedAt, row.published_at ?? row.fetched_at, now)) {
      continue;
    }
    const score = jaccardSimilarity(tokens, tokenize(row.title_norm));
    if (score >= TITLE_SIMILARITY_THRESHOLD && (!best || score > best.score)) {
      best = { row, score };
    }
  }
  return best?.row ?? null;
}

export async function persistEarning(input: PersistInput): Promise<Result<PersistOutcome>> {
  const seen = new Set<string>();
  const unique = input.items.filter((item) => {
    if (seen.has(item.urlHash)) return false;
    seen.add(item.urlHash);
    return true;
  });

  if (unique.length === 0) {
    return ok({ created: 0, updated: 0, skipped: 0, details: 0, memberships: 0 });
  }

  const sourceIdFor = (item: EnrichedEarning): string | null =>
    input.sourceIdByKey?.get(item.sourceKey) ?? null;

  const existing = await itemsRepo.findByUrlHashes(
    input.db,
    unique.map((item) => item.urlHash),
  );
  if (!existing.ok) return fromDb(existing, "items_lookup_failed");
  const directIdByHash = new Map(existing.data.map((row) => [row.url_hash, row.id]));
  const known = new Set(directIdByHash.keys());

  const externalIds = unique
    .map((item) => item.externalId)
    .filter((value): value is string => value !== null && value.length > 0);

  const aliases = await itemHistoryRepo.findAliasMatches(input.db, {
    urlHashes: unique.map((item) => item.urlHash),
    externalIds,
  });
  if (!aliases.ok) return fromDb(aliases, "aliases_lookup_failed");

  const aliasIdByHash = new Map<string, string>();
  const aliasIdBySourceExternal = new Map<string, string>();
  for (const alias of aliases.data) {
    aliasIdByHash.set(alias.alias_url_hash, alias.item_id);
    if (alias.source_id && alias.external_id) {
      aliasIdBySourceExternal.set(`${alias.source_id}|${alias.external_id}`, alias.item_id);
    }
  }

  // Recent active earning items let a repost under a new URL and changed title
  // still merge with the original item for seven days.
  const recentMemberships = await itemModulesRepo.list(input.db, {
    module: "earning",
    status: "active",
    limit: 300,
  });
  let recentItems: ItemRow[] = [];
  if (recentMemberships.ok && recentMemberships.data.length > 0) {
    const recent = await itemsRepo.findByIds(
      input.db,
      recentMemberships.data.map((membership) => membership.item_id),
    );
    if (recent.ok) recentItems = recent.data;
  }

  const duplicateIdByHash = new Map<string, string>();
  const canonical: EnrichedEarning[] = [];

  for (const item of unique) {
    if (directIdByHash.has(item.urlHash)) {
      canonical.push(item);
      continue;
    }
    const sourceId = sourceIdFor(item);
    const externalKey = sourceId && item.externalId
      ? `${sourceId}|${item.externalId}`
      : null;
    const aliasId =
      aliasIdByHash.get(item.urlHash) ??
      (externalKey ? aliasIdBySourceExternal.get(externalKey) : undefined);
    if (aliasId) {
      duplicateIdByHash.set(item.urlHash, aliasId);
      continue;
    }
    const titleMatch = findTitleMatch(item, recentItems, input.now);
    if (titleMatch) {
      duplicateIdByHash.set(item.urlHash, titleMatch.id);
      continue;
    }
    canonical.push(item);
  }

  const written = await itemsRepo.upsertMany(
    input.db,
    canonical.map((item) => toItemUpsert(item, sourceIdFor(item))),
  );
  if (!written.ok) return fromDb(written, "items_upsert_failed");

  const idByHash = new Map(written.data.map((row) => [row.url_hash, row.id]));
  for (const [hash, id] of directIdByHash) {
    if (!idByHash.has(hash)) idByHash.set(hash, id);
  }

  const details = [];
  const memberships = [];
  const aliasWrites = [];
  const events: ItemEventInput[] = [];
  let skipped = 0;

  for (const item of unique) {
    const duplicateId = duplicateIdByHash.get(item.urlHash);
    const itemId = duplicateId ?? idByHash.get(item.urlHash);
    if (!itemId) {
      skipped += 1;
      continue;
    }
    const sourceId = sourceIdFor(item);

    aliasWrites.push({
      itemId,
      sourceId,
      externalId: item.externalId,
      aliasUrl: item.url,
      aliasUrlHash: item.urlHash,
    });

    if (duplicateId) {
      skipped += 1;
      events.push({
        itemId,
        module: "earning",
        eventType: "duplicate_seen",
        runKey: input.runKey,
        eventKey: `${itemId}:earning:duplicate_seen:${input.runKey}:${item.urlHash}`,
        details: { url: item.url, source: item.sourceKey },
      });
      continue;
    }

    const detail = earningDetailSchema.safeParse({
      itemId,
      payMin: item.pay.min,
      payMax: item.pay.max,
      currency: item.pay.currency,
      payPeriod: item.pay.period,
      isRemote: item.isRemote,
      location: item.location,
      eligibility: eligibilitySummary(item),
      deadline: item.deadline,
      minAge: typeof item.facts.minAge === "number" ? item.facts.minAge : null,
      countryScope: item.facts.countryScope ?? null,
      paymentMethods: [...(item.facts.paymentMethods ?? [])],
      priorityClass: item.priorityClass,
      eligibilityVerdicts: item.verdicts.map((verdict) => ({
        gate: verdict.gate,
        verdict: verdict.verdict,
        reason: verdict.reason.slice(0, 400),
      })),
    });

    if (!detail.success) {
      skipped += 1;
      continue;
    }

    details.push({
      itemId,
      payMin: detail.data.payMin,
      payMax: detail.data.payMax,
      currency: detail.data.currency,
      payPeriod: detail.data.payPeriod,
      isRemote: detail.data.isRemote,
      location: detail.data.location,
      eligibility: detail.data.eligibility,
      deadline: detail.data.deadline,
      minAge: detail.data.minAge,
      countryScope: detail.data.countryScope,
      paymentMethods: detail.data.paymentMethods,
      priorityClass: detail.data.priorityClass,
      eligibilityVerdicts: detail.data.eligibilityVerdicts,
    });

    memberships.push({
      itemId,
      module: "earning" as const,
      score: item.score,
      scoreBreakdown: item.breakdown,
      priorityClass: item.priorityClass,
      eligibilityStatus: item.eligibilityStatus,
      eligibilityVerdicts: item.verdicts,
      rejectionReason: item.rejectionReason,
      status: item.status,
      firstSeenRun: input.runKey,
      lastScoredAt: input.now.toISOString(),
    });

    const eventType =
      item.status === "rejected" ? "rejected" : item.status === "expired" ? "expired" : "seen";
    events.push({
      itemId,
      module: "earning",
      eventType,
      runKey: input.runKey,
      eventKey: `${itemId}:earning:${eventType}:${input.runKey}:${item.urlHash}`,
      details: {
        status: item.status,
        eligibility: item.eligibilityStatus,
        ...(item.rejectionReason ? { rejectionReason: item.rejectionReason } : {}),
      },
    });
  }

  const detailRows = await earningRepo.upsertMany(input.db, details);
  if (!detailRows.ok) return fromDb(detailRows, "details_upsert_failed");

  const membershipRows = await itemModulesRepo.upsertMany(input.db, memberships);
  if (!membershipRows.ok) return fromDb(membershipRows, "memberships_upsert_failed");

  const aliasRows = await itemHistoryRepo.recordAliases(input.db, aliasWrites);
  if (!aliasRows.ok) return fromDb(aliasRows, "aliases_write_failed");
  const eventRows = await itemHistoryRepo.recordEvents(input.db, events);
  if (!eventRows.ok) return fromDb(eventRows, "events_write_failed");

  const created = canonical.filter((item) => !known.has(item.urlHash)).length;

  return ok({
    created,
    updated: canonical.length - created,
    skipped,
    details: detailRows.data.length,
    memberships: membershipRows.data.length,
  });
}
