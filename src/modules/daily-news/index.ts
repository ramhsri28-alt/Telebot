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

import { collectNews } from "./collect";
import { NEWS_MODULE, type NewsSource, type NewsSourceReport } from "./contract";
import { deliverNewsDigest } from "./deliver";
import { enrichNews } from "./enrich";
import { enrichNewsWithAi } from "./ai";
import type { AiGateway } from "@/core/ai-gateway";
import type { AiNewsOverlay } from "./ai";
import { persistNews, type NewsPersistOutcome } from "./persist";
import { newsSourceSeeds, resolveNewsSources } from "./sources";

export type NewsRunInput = {
  db: QueryClient;
  context: RunContext;
  owner: OwnerProfile;
  now: Date;
  http?: HttpClient;
  telegram?: TelegramClient | null;
  recipients?: readonly number[] | null;
  leaseOwner?: string;
  limit?: number;
  deliver?: boolean;
  deliverySlot?: number;
  sources?: readonly NewsSource[];
  checkRobots?: boolean;
  aiGateway?: AiGateway | null;
};

export type NewsRunOutcome = {
  runKey: string;
  status: "ok" | "partial" | "failed";
  alreadyCompleted: boolean;
  catchupDays: number;
  sources: NewsSourceReport[];
  counts: {
    collected: number;
    invalid: number;
    duplicates: number;
    titleDuplicates: number;
    clusters: number;
    records: number;
    enriched: number;
  };
  persist: null | NewsPersistOutcome;
  delivery: {
    attempted: boolean;
    sent: number;
    skipped: number;
    failed: number;
    readiness: string | null;
    reason: string | null;
  };
};

function emptyDelivery(reason: string): NewsRunOutcome["delivery"] {
  return { attempted: false, sent: 0, skipped: 0, failed: 0, readiness: null, reason };
}

function fromDb<T>(result: DbResult<T>, code: string): Result<T> {
  if (result.ok) return ok(result.data);
  return err({ code: result.error.code ?? code, message: result.error.message, stage: "persist", retryable: true });
}

function idBySourceKey(sources: readonly NewsSource[], rows: readonly SourceRow[]): Map<string, string> {
  const byUrl = new Map(rows.map((row) => [row.url, row.id]));
  const map = new Map<string, string>();
  for (const source of sources) {
    const id = byUrl.get(source.url);
    if (id) map.set(source.key, id);
  }
  return map;
}

export async function runNewsModule(input: NewsRunInput): Promise<Result<NewsRunOutcome>> {
  const { db } = input;
  const runKey = input.context.runKey;
  const now = input.now;
  const logger = input.context.logger;

  const recovered = await recoverStaleRun(db, { module: NEWS_MODULE, runKey, now, logger });
  if (!recovered.ok) return recovered;

  const existing = await runsRepo.get(db, NEWS_MODULE, runKey);
  if (!existing.ok) return fromDb(existing, "run_lookup_failed");

  const finishedToday = existing.data;
  if (finishedToday && (finishedToday.status === "ok" || finishedToday.status === "partial")) {
    let delivery = emptyDelivery("already_completed");
    if (input.deliver !== false && input.telegram) {
      const recipients = input.recipients ?? [];
      if (recipients.length > 0) {
        const delivered = await deliverNewsDigest({
          db,
          telegram: input.telegram,
          runKey,
          now,
          recipients,
          leaseOwner: input.leaseOwner ?? `news-run:${runKey}`,
          ...(input.limit === undefined ? {} : { limit: input.limit }),
          ...(input.deliverySlot === undefined ? {} : { slot: input.deliverySlot }),
        });
        if (delivered.ok) {
          const outcome = delivered.data;
          delivery = {
            attempted: true,
            sent: outcome.sent.length,
            skipped: outcome.skipped.length,
            failed: outcome.failed.length,
            readiness: outcome.readiness,
            reason: outcome.readiness === "ready" ? null : outcome.readiness,
          };
        }
      }
    }
    return ok({
      runKey,
      status: finishedToday.status,
      alreadyCompleted: true,
      catchupDays: finishedToday.catchup_days,
      sources: [],
      counts: { collected: finishedToday.items_new + finishedToday.items_updated, invalid: 0, duplicates: 0, titleDuplicates: 0, clusters: 0, records: 0, enriched: 0 },
      persist: null,
      delivery,
    });
  }

  const plan = await loadRunPlan(db, { module: NEWS_MODULE, todayKey: runKey });
  if (!plan.ok) return plan;

  const started = await beginRun(db, { module: NEWS_MODULE, runKey, catchupDays: plan.data.catchupDays, now, logger });
  if (!started.ok) return started;

  const fail = async (code: string): Promise<Result<NewsRunOutcome>> => {
    await completeRun(db, { module: NEWS_MODULE, runKey, context: input.context, status: "failed", error: code, now });
    return ok({
      runKey,
      status: "failed",
      alreadyCompleted: false,
      catchupDays: plan.data.catchupDays,
      sources: [],
      counts: { collected: 0, invalid: 0, duplicates: 0, titleDuplicates: 0, clusters: 0, records: 0, enriched: 0 },
      persist: null,
      delivery: emptyDelivery(code),
    });
  };

  const seeded = await sourcesRepo.seedDefaults(db, newsSourceSeeds());
  if (!seeded.ok) return fail("sources_seed_failed");

  const rowsResult = await sourcesRepo.listAll(db, NEWS_MODULE);
  if (!rowsResult.ok) return fail("sources_read_failed");
  const rows = rowsResult.data.length > 0 ? rowsResult.data : seeded.data;

  const sources = input.sources ?? resolveNewsSources(rows);
  if (sources.length === 0) return fail("no_enabled_sources");

  const http = input.http ?? createHttpClient();
  const collected = await collectNews({ sources, http, context: input.context, now, ...(input.checkRobots === undefined ? {} : { checkRobots: input.checkRobots }) });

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
    if (!recorded.ok) logger.warn({ code: recorded.error.code, source: report.key }, "source_health_not_recorded");
  }

  const enriched = enrichNews({ items: collected.items, now });
  let overlays = new Map<string, AiNewsOverlay>();
  let enrichedCount = 0;
  if (input.aiGateway) {
    const aiResult = await enrichNewsWithAi({ records: enriched.records, gateway: input.aiGateway });
    overlays = aiResult.overlays;
    enrichedCount = aiResult.stats.enriched;
  }

  const persisted = await persistNews({
    db,
    records: enriched.records,
    clusters: enriched.clusters,
    runKey,
    now,
    aiOverlays: overlays,
    sourceIdByKey: sourceIds,
  });
  if (!persisted.ok) return err(persisted.error);

  input.context.recordItems({ created: persisted.data.created, updated: persisted.data.updated, skipped: persisted.data.skipped });

  const { sourcesOk, sourcesFailed } = input.context.counters;
  const status: "ok" | "partial" | "failed" = sourcesOk === 0 ? "failed" : sourcesFailed > 0 ? "partial" : "ok";

  const completed = await completeRun(db, { module: NEWS_MODULE, runKey, context: input.context, status, error: status === "failed" ? "no_source_completed" : null, now });
  if (!completed.ok) return completed;

  let delivery = emptyDelivery(status === "failed" ? "run_failed" : "delivery_disabled");
  if (status !== "failed" && input.deliver !== false) {
    const recipients = input.recipients ?? [];
    if (input.telegram && recipients.length > 0) {
      const delivered = await deliverNewsDigest({
        db,
        telegram: input.telegram,
        runKey,
        now,
        recipients,
        leaseOwner: input.leaseOwner ?? `news-run:${runKey}`,
        ...(input.limit === undefined ? {} : { limit: input.limit }),
        ...(input.deliverySlot === undefined ? {} : { slot: input.deliverySlot }),
      });
      if (delivered.ok) {
        const outcome = delivered.data;
        delivery = {
          attempted: true,
          sent: outcome.sent.length,
          skipped: outcome.skipped.length,
          failed: outcome.failed.length,
          readiness: outcome.readiness,
          reason: outcome.readiness === "ready" ? null : outcome.readiness,
        };
      }
    }
  }

  return ok({
    runKey,
    status,
    alreadyCompleted: false,
    catchupDays: plan.data.catchupDays,
    sources: collected.sources.map((report) => report as NewsSourceReport),
    counts: {
      collected: collected.items.length,
      invalid: enriched.stats.invalid,
      duplicates: enriched.stats.duplicates,
      titleDuplicates: enriched.stats.titleDuplicates,
      clusters: enriched.stats.clusters,
      records: enriched.stats.records,
      enriched: enrichedCount,
    },
    persist: persisted.data,
    delivery,
  });
}

export { NEWS_MODULE, NEWS_CATEGORY_ORDER } from "./contract";
export {
  NEWS_SOURCES,
  NEWS_SOURCE_BY_KEY,
  newsSourceSeeds,
  resolveNewsSources,
} from "./sources";
export { collectNews } from "./collect";
export { enrichNews } from "./enrich";
export { persistNews } from "./persist";
export { deliverNewsDigest } from "./deliver";
export type { CollectNewsInput } from "./collect";
export type { EnrichNewsInput } from "./enrich";
export type { PersistNewsInput } from "./persist";
export type { DeliverNewsInput } from "./deliver";
