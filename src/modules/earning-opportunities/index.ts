import { runsRepo, sourcesRepo, type DbResult, type QueryClient, type SourceRow } from "@/core/db";
import type { OwnerProfile } from "@/core/eligibility";
import { createHttpClient, type HttpClient } from "@/core/research";
import {
  beginRun,
  completeRun,
  loadRunPlan,
  recoverStaleRun,
  type RunContext,
} from "@/core/scheduling";
import type { TelegramClient } from "@/core/telegram";
import { err, ok, type Result } from "@/shared/types/result";

import { collectEarning } from "./collect";
import {
  EARNING_MODULE,
  type EarningRunOutcome,
  type EnrichCounts,
  type EarningSource,
  type SourceReport,
} from "./contract";
import { deliverEarningBriefing } from "./deliver";
import { enrichCollected } from "./enrich";
import { persistEarning } from "./persist";
import { earningSourceSeeds, resolveEarningSources } from "./sources";

/**
 * The whole earning run: `collect → enrich → persist → deliver`, with the run row
 * that makes the day's readiness observable.
 *
 * Ordering is never assumed (ARCHITECTURE.md §7.1): this function reads the
 * database to decide what to do, so it is correct when it runs first, last, twice,
 * or not at all. In particular:
 *   - a stale `running` row for today is recovered as `failed` first;
 *   - a day that already finished (`ok`/`partial`) is not re-collected — it only
 *     gets another (idempotent) delivery attempt;
 *   - a failed run is retried, and the upserts make the retry harmless;
 *   - a missed day is recorded as `catchup_days` and collected into today.
 */

export type EarningRunInput = {
  db: QueryClient;
  context: RunContext;
  owner: OwnerProfile;
  now: Date;
  http?: HttpClient;
  telegram?: TelegramClient | null;
  recipients?: readonly number[] | null;
  leaseOwner?: string;
  limit?: number;
  /** `false` collects and stores without sending. */
  deliver?: boolean;
  /** Delivery slot for the Nepal day (0 = first configured time, 1 = second). */
  deliverySlot?: number;
  /** Tests may inject the source list. */
  sources?: readonly EarningSource[];
  checkRobots?: boolean;
};

function emptyCounts(): EnrichCounts {
  return {
    collected: 0,
    duplicates: 0,
    invalid: 0,
    expired: 0,
    rejected: 0,
    needsConfirmation: 0,
    manualReview: 0,
    ineligible: 0,
    actionable: 0,
    qualified: 0,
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

function idBySourceKey(
  sources: readonly EarningSource[],
  rows: readonly SourceRow[],
): Map<string, string> {
  const byUrl = new Map(rows.map((row) => [row.url, row.id]));
  const map = new Map<string, string>();
  for (const source of sources) {
    const id = byUrl.get(source.url);
    if (id) map.set(source.key, id);
  }
  return map;
}

function emptyDelivery(reason: string): EarningRunOutcome["delivery"] {
  return { attempted: false, sent: 0, skipped: 0, failed: 0, readiness: null, reason };
}

async function maybeDeliver(
  input: EarningRunInput,
  runKey: string,
): Promise<Result<EarningRunOutcome["delivery"]>> {
  if (input.deliver === false) return ok(emptyDelivery("delivery_disabled"));
  if (!input.telegram) return ok(emptyDelivery("telegram_not_configured"));

  const recipients = input.recipients ?? [];
  if (recipients.length === 0) return ok(emptyDelivery("no_recipients"));

  const delivered = await deliverEarningBriefing({
    db: input.db,
    telegram: input.telegram,
    runKey,
    now: input.now,
    recipients,
    leaseOwner: input.leaseOwner ?? `earning-run:${runKey}`,
    ...(input.limit === undefined ? {} : { limit: input.limit }),
    ...(input.deliverySlot === undefined ? {} : { slot: input.deliverySlot }),
  });
  if (!delivered.ok) return err(delivered.error);

  const outcome = delivered.data;
  return ok({
    attempted: true,
    sent: outcome.sent.length,
    skipped: outcome.skipped.length,
    failed: outcome.failed.length,
    readiness: outcome.readiness,
    reason: outcome.readiness === "ready" ? null : outcome.readiness,
  });
}

export async function runEarningModule(
  input: EarningRunInput,
): Promise<Result<EarningRunOutcome>> {
  const { db } = input;
  const runKey = input.context.runKey;
  const now = input.now;
  const logger = input.context.logger;

  const recovered = await recoverStaleRun(db, {
    module: EARNING_MODULE,
    runKey,
    now,
    logger,
  });
  if (!recovered.ok) return recovered;

  const existing = await runsRepo.get(db, EARNING_MODULE, runKey);
  if (!existing.ok) return fromDb(existing, "run_lookup_failed");

  const finishedToday = existing.data;
  if (finishedToday && (finishedToday.status === "ok" || finishedToday.status === "partial")) {
    const delivery = await maybeDeliver(input, runKey);
    if (!delivery.ok) return delivery;

    return ok({
      runKey,
      status: finishedToday.status,
      alreadyCompleted: true,
      catchupDays: finishedToday.catchup_days,
      sources: [],
      counts: {
        ...emptyCounts(),
        collected: finishedToday.items_new + finishedToday.items_updated,
      },
      persist: null,
      delivery: delivery.data,
    });
  }

  const plan = await loadRunPlan(db, { module: EARNING_MODULE, todayKey: runKey });
  if (!plan.ok) return plan;

  const started = await beginRun(db, {
    module: EARNING_MODULE,
    runKey,
    catchupDays: plan.data.catchupDays,
    now,
    logger,
  });
  if (!started.ok) return started;

  const fail = async (code: string): Promise<Result<EarningRunOutcome>> => {
    await completeRun(db, {
      module: EARNING_MODULE,
      runKey,
      context: input.context,
      status: "failed",
      error: code,
      now,
    });
    return ok({
      runKey,
      status: "failed",
      alreadyCompleted: false,
      catchupDays: plan.data.catchupDays,
      sources: [],
      counts: emptyCounts(),
      persist: null,
      delivery: emptyDelivery(code),
    });
  };

  // Sources: seed the declarative list so health is recorded per source, then read
  // every row (including disabled ones) so an owner's disable is respected rather
  // than re-enabled by the seed.
  const seeded = await sourcesRepo.seedDefaults(db, earningSourceSeeds());
  if (!seeded.ok) return fail("sources_seed_failed");

  const rowsResult = await sourcesRepo.listAll(db, EARNING_MODULE);
  if (!rowsResult.ok) return fail("sources_read_failed");
  const rows = rowsResult.data.length > 0 ? rowsResult.data : seeded.data;

  const sources = input.sources ?? resolveEarningSources(rows);
  if (sources.length === 0) return fail("no_enabled_sources");

  const http = input.http ?? createHttpClient();
  const collected = await collectEarning({
    sources,
    http,
    context: input.context,
    now,
    ...(input.checkRobots === undefined ? {} : { checkRobots: input.checkRobots }),
  });

  const sourceIds = idBySourceKey(sources, rows);
  const itemCountBySource = new Map<string, number>();
  for (const item of collected.items) {
    itemCountBySource.set(item.sourceKey, (itemCountBySource.get(item.sourceKey) ?? 0) + 1);
  }
  for (const report of collected.sources) {
    const sourceId = sourceIds.get(report.key);
    if (!sourceId) continue;
    const recorded = await sourcesRepo.recordFetchResult(db, sourceId, {
      status: report.httpStatus,
      error: report.error,
      etag: report.etag,
      lastModified: report.lastModified,
      fetchedAt: now,
      itemCount: itemCountBySource.get(report.key) ?? 0,
    });
    if (!recorded.ok) {
      logger.warn(
        { code: recorded.error.code, source: report.key },
        "source_health_not_recorded",
      );
    }
  }

  const enriched = enrichCollected({
    items: collected.items,
    owner: input.owner,
    now,
    ...(input.limit === undefined ? {} : { limit: input.limit }),
  });
  if (!enriched.ok) return fail(enriched.error.code);

  const persisted = await persistEarning({
    db,
    items: enriched.data.items,
    runKey,
    now,
    sourceIdByKey: sourceIds,
  });
  if (!persisted.ok) return err(persisted.error);

  input.context.recordItems({
    created: persisted.data.created,
    updated: persisted.data.updated,
    skipped: persisted.data.skipped,
  });

  const { sourcesOk, sourcesFailed } = input.context.counters;
  const status: "ok" | "partial" | "failed" =
    sourcesOk === 0 ? "failed" : sourcesFailed > 0 ? "partial" : "ok";

  const completed = await completeRun(db, {
    module: EARNING_MODULE,
    runKey,
    context: input.context,
    status,
    error: status === "failed" ? "no_source_completed" : null,
    now,
  });
  if (!completed.ok) return completed;

  const delivery =
    status === "failed"
      ? ok(emptyDelivery("run_failed"))
      : await maybeDeliver(input, runKey);
  if (!delivery.ok) return delivery;

  return ok({
    runKey,
    status,
    alreadyCompleted: false,
    catchupDays: plan.data.catchupDays,
    sources: collected.sources.map((report) => report as SourceReport),
    counts: enriched.data.counts,
    persist: persisted.data,
    delivery: delivery.data,
  });
}

export { EARNING_MODULE, EARNING_PRIORITY_ORDER } from "./contract";
export { EARNING_SOURCES, EARNING_SOURCE_BY_KEY, resolveEarningSources } from "./sources";
export {
  collectEarning,
  type CollectInput,
} from "./collect";
export {
  ACTIONABLE_STATUSES,
  classifyPriority,
  eligibilityFactsFor,
  enrichCollected,
  parseCompensation,
  parseDeadline,
  parsePeriod,
  rejectionOf,
  type EnrichInput,
  type RejectionInput,
} from "./enrich";
export { persistEarning, type PersistInput } from "./persist";
export { earningSourceSeeds } from "./sources";
export { deliverEarningBriefing, type DeliverEarningInput } from "./deliver";
export type {
  CollectOutcome,
  Compensation,
  EarningRunOutcome,
  EarningSource,
  EnrichCounts,
  EnrichedEarning,
  EnrichOutcome,
  PayPeriod,
  PersistOutcome,
  RawEarningItem,
  SourceReport,
  SourceStatus,
} from "./contract";
