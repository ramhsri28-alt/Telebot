import {
  careerRepo,
  itemModulesRepo,
  itemsRepo,
  type DbResult,
  type QueryClient,
} from "@/core/db";
import { err, ok, type Result } from "@/shared/types/result";

import { careerDetailSchema, type EnrichedCareer, type PersistOutcome } from "./contract";

/**
 * Career persistence: `items` by global `url_hash`, `career_opportunities` by
 * `item_id`, `item_modules` by `(item_id, module)`. Re-running a day rewrites the
 * same rows. Rejected and expired listings are kept for auditability and never
 * delivered because their membership status is not `active`.
 */

function toItemUpsert(item: EnrichedCareer, sourceId: string | null) {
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
    category: item.opportunityType,
    tags: item.tags,
    publishedAt: item.publishedAt,
    fetchedAt: item.fetchedAt,
    deadline: item.deadline,
  };
}

function fromDb<T>(result: DbResult<T>, code: string): Result<T> {
  if (result.ok) return ok(result.data);
  return err({
    code: result.error.code ?? code,
    message: result.error.message,
    stage: "persist",
    retryable: true,
  });
}

export type PersistCareerInput = {
  db: QueryClient;
  items: readonly EnrichedCareer[];
  runKey: string;
  now: Date;
  sourceIdByKey?: ReadonlyMap<string, string>;
};

export async function persistCareer(input: PersistCareerInput): Promise<Result<PersistOutcome>> {
  const seen = new Set<string>();
  const unique = input.items.filter((item) => {
    if (seen.has(item.urlHash)) return false;
    seen.add(item.urlHash);
    return true;
  });

  if (unique.length === 0) {
    return ok({ created: 0, updated: 0, skipped: 0, details: 0, memberships: 0 });
  }

  const existing = await itemsRepo.findByUrlHashes(input.db, unique.map((item) => item.urlHash));
  if (!existing.ok) return fromDb(existing, "items_lookup_failed");
  const known = new Set(existing.data.map((row) => row.url_hash));

  const written = await itemsRepo.upsertMany(
    input.db,
    unique.map((item) => toItemUpsert(item, input.sourceIdByKey?.get(item.sourceKey) ?? null)),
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

    const detail = careerDetailSchema.safeParse({
      itemId,
      opportunityType: item.opportunityType,
      organisation: item.organisation,
      eligibility: item.verdicts.map((verdict) => `${verdict.gate}: ${verdict.verdict}`).join("; "),
      deadline: item.deadline,
      costType: item.costType,
      isRemote: item.isRemote,
      location: item.location,
      minAge: typeof item.facts.minAge === "number" ? item.facts.minAge : null,
      countryScope: item.facts.countryScope ?? null,
      paymentMethods: [...(item.facts.paymentMethods ?? [])],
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

    details.push(detail.data);
    memberships.push({
      itemId,
      module: "career" as const,
      score: item.score,
      scoreBreakdown: item.breakdown,
      priorityClass: item.opportunityType,
      eligibilityStatus: item.eligibilityStatus,
      eligibilityVerdicts: item.verdicts,
      status: item.status,
      firstSeenRun: input.runKey,
      lastScoredAt: input.now.toISOString(),
    });
  }

  const detailRows = await careerRepo.upsertMany(input.db, details);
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
