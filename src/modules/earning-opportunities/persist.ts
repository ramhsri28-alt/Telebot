import {
  earningRepo,
  itemModulesRepo,
  itemsRepo,
  type DbResult,
  type QueryClient,
} from "@/core/db";
import { err, ok, type Result } from "@/shared/types/result";

import {
  earningDetailSchema,
  type EnrichedEarning,
  type PersistOutcome,
} from "./contract";

/**
 * Persist stage: natural-key upserts only.
 *
 *   items        unique on `url_hash`      (global identity)
 *   details      unique on `item_id`       (1:1 with the item)
 *   memberships  unique on `(item_id, module)`
 *
 * Re-running a day therefore produces the same rows, with the same ids, and no
 * duplicates. Nothing is deleted: an expired or rejected listing keeps its row and
 * its reason so the decision stays auditable.
 */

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

  const existing = await itemsRepo.findByUrlHashes(
    input.db,
    unique.map((item) => item.urlHash),
  );
  if (!existing.ok) return fromDb(existing, "items_lookup_failed");
  const known = new Set(existing.data.map((row) => row.url_hash));

  const written = await itemsRepo.upsertMany(
    input.db,
    unique.map((item) =>
      toItemUpsert(item, input.sourceIdByKey?.get(item.sourceKey) ?? null),
    ),
  );
  if (!written.ok) return fromDb(written, "items_upsert_failed");

  const idByHash = new Map(written.data.map((row) => [row.url_hash, row.id]));

  const details = [];
  const memberships = [];
  let skipped = 0;

  for (const item of unique) {
    const itemId = idByHash.get(item.urlHash);
    if (!itemId) {
      skipped += 1;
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
  }

  const detailRows = await earningRepo.upsertMany(input.db, details);
  if (!detailRows.ok) return fromDb(detailRows, "details_upsert_failed");

  const membershipRows = await itemModulesRepo.upsertMany(input.db, memberships);
  if (!membershipRows.ok) return fromDb(membershipRows, "memberships_upsert_failed");

  const created = unique.filter((item) => !known.has(item.urlHash)).length;

  return ok({
    created,
    updated: unique.length - created,
    skipped,
    details: detailRows.data.length,
    memberships: membershipRows.data.length,
  });
}
