// This module reads the database, so it must never reach the browser bundle. The
// guard is the repository's convention (see core/db/client.ts) and, unlike the
// `server-only` package, it is also importable by the Vitest suite.
if (typeof window !== "undefined") {
  throw new Error("core/operations is server-only and must not be imported by client code");
}

import {
  RUN_STALE_AFTER_MS,
  deliveriesRepo,
  runsRepo,
  sourcesRepo,
  type DeliveryRow,
  type QueryClient,
  type RunRow,
  type SourceRow,
} from "@/core/db";
import { MODULE_IDS, type ModuleId } from "@/shared/types/modules";
import { ok, type Result } from "@/shared/types/result";

/**
 * Operational status: what the database says actually happened.
 *
 * Every value here is read from persisted rows (`runs`, `deliveries`, `sources`)
 * or explicitly reported as `never_run` / `never_delivered` / `not_checked`.
 * Nothing is inferred from a module being registered, a route returning 200, or a
 * constant in the code. When a read fails the section is reported as `unknown`
 * and `degraded` says which section could not be established.
 *
 * Deliberately not in this file: any claim that Telegram works. A `sent` row is
 * the only evidence a message was delivered; a missing token only means no send
 * was attempted.
 */

export type CollectionState = "never_run" | "running" | "ok" | "partial" | "failed" | "unknown";
export type DeliveryState =
  | "never_delivered"
  | "pending"
  | "sending"
  | "sent"
  | "failed"
  | "unknown";
export type SourceState = "working" | "failing" | "unusable" | "not_checked" | "unknown";

export type CollectionStatus = {
  module: ModuleId;
  state: CollectionState;
  /** Nepal run key of the run the state was taken from. */
  runKey: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  /** Most recent finished run that was `ok` or `partial`. */
  lastSuccessAt: string | null;
  itemsNew: number;
  sourcesOk: number;
  sourcesFailed: number;
  error: string | null;
  degradationNotice: string | null;
};

export type DeliveryStatus = {
  module: ModuleId;
  state: DeliveryState;
  runKey: string | null;
  lastSentAt: string | null;
  lastFailedAt: string | null;
  lastError: string | null;
  attempts: number;
};

export type SourceHealth = {
  module: ModuleId;
  name: string;
  url: string;
  state: SourceState;
  /** False only when the source is disabled in code or in the `sources` table. */
  enabled: boolean;
  lastCheckedAt: string | null;
  lastStatus: number | null;
  lastError: string | null;
};

/** A source the code declares, used to show `not_checked` before the first run. */
export type DeclaredSource = {
  module: ModuleId;
  name: string;
  url: string;
};

export type OperationalStatus = {
  generatedAt: string;
  collection: CollectionStatus[];
  delivery: DeliveryStatus[];
  sources: SourceHealth[];
  /** Whether a bot token exists. Not evidence that a message was sent. */
  telegramConfigured: boolean;
  degraded: { collection: boolean; delivery: boolean; sources: boolean };
};

export const COLLECTION_STATE_LABELS: Record<CollectionState, string> = {
  never_run: "never run",
  running: "running",
  ok: "successful",
  partial: "partially successful",
  failed: "failed",
  unknown: "unknown",
};

export const DELIVERY_STATE_LABELS: Record<DeliveryState, string> = {
  never_delivered: "never delivered",
  pending: "pending",
  sending: "sending",
  sent: "delivered",
  failed: "failed",
  unknown: "unknown",
};

export const SOURCE_STATE_LABELS: Record<SourceState, string> = {
  working: "working",
  failing: "failing",
  unusable: "unusable",
  not_checked: "not checked yet",
  unknown: "unknown",
};

/** Nepal wall-clock rendering; the stored timestamps stay UTC. */
export function formatNepalTime(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return `${date.toLocaleString("en-GB", {
    timeZone: "Asia/Kathmandu",
    dateStyle: "medium",
    timeStyle: "short",
  })} NPT`;
}

function isoOf(value: string | null): string | null {
  return value;
}

function latestFor<T extends { module: ModuleId }>(rows: readonly T[], module: ModuleId): T | null {
  for (const row of rows) {
    if (row.module === module) return row;
  }
  return null;
}

function collectionOf(
  module: ModuleId,
  runs: readonly RunRow[],
  now: Date,
  unavailable: boolean,
): CollectionStatus {
  const base = {
    module,
    runKey: null,
    startedAt: null,
    finishedAt: null,
    lastSuccessAt: null,
    itemsNew: 0,
    sourcesOk: 0,
    sourcesFailed: 0,
    error: null,
    degradationNotice: null,
  } satisfies Omit<CollectionStatus, "state">;

  if (unavailable) return { ...base, state: "unknown" };

  const latest = latestFor(runs, module);
  if (!latest) return { ...base, state: "never_run" };

  const success = runs.find(
    (run) => run.module === module && (run.status === "ok" || run.status === "partial"),
  );

  let state: CollectionState;
  switch (latest.status) {
    case "ok":
      state = "ok";
      break;
    case "partial":
      state = "partial";
      break;
    case "failed":
      state = "failed";
      break;
    default: {
      // A `running` row is only "running" while its heartbeat is inside the stale
      // window; a run that stopped reporting has an unknown outcome until the next
      // invocation marks it failed.
      const heartbeat = new Date(latest.heartbeat_at).getTime();
      const age = Number.isNaN(heartbeat) ? Number.POSITIVE_INFINITY : now.getTime() - heartbeat;
      state = age > RUN_STALE_AFTER_MS ? "unknown" : "running";
    }
  }

  return {
    module,
    state,
    runKey: latest.run_key,
    startedAt: latest.started_at,
    finishedAt: latest.finished_at,
    lastSuccessAt: success?.finished_at ?? success?.started_at ?? null,
    itemsNew: latest.items_new,
    sourcesOk: latest.sources_ok,
    sourcesFailed: latest.sources_failed,
    error: latest.error,
    degradationNotice: latest.degradation_notice,
  };
}

function deliveryOf(
  module: ModuleId,
  rows: readonly DeliveryRow[],
  unavailable: boolean,
): DeliveryStatus {
  if (unavailable) {
    return {
      module,
      state: "unknown",
      runKey: null,
      lastSentAt: null,
      lastFailedAt: null,
      lastError: null,
      attempts: 0,
    };
  }

  const forModule = rows.filter((row) => row.module === module);
  const latest = forModule[0] ?? null;
  const sent = forModule.find((row) => row.status === "sent") ?? null;
  const failed = forModule.find((row) => row.status === "failed") ?? null;
  const unknown = forModule.find((row) => row.status === "unknown") ?? null;

  let state: DeliveryState;
  if (!latest) state = "never_delivered";
  else if (latest.status === "sent") state = "sent";
  else if (latest.status === "failed") state = "failed";
  else if (latest.status === "sending") state = "sending";
  else if (latest.status === "pending") state = "pending";
  else state = "unknown";

  return {
    module,
    state,
    runKey: latest?.run_key ?? null,
    lastSentAt: sent?.sent_at ?? null,
    lastFailedAt: failed?.failed_at ?? unknown?.unknown_at ?? null,
    lastError: latest?.error ?? failed?.error ?? unknown?.error ?? null,
    attempts: latest?.attempt ?? 0,
  };
}

function sourceState(row: SourceRow | undefined): SourceState {
  if (!row) return "not_checked";
  if (!row.is_enabled) return "unusable";
  if (!row.last_fetched_at) return "not_checked";
  if (row.last_error !== null && row.last_error !== "") return "failing";
  if (row.last_status !== null && row.last_status >= 400) return "failing";
  if (row.last_status === null) return "unknown";
  return "working";
}

function sourceHealthOf(
  declared: readonly DeclaredSource[],
  recorded: readonly SourceRow[],
  unavailable: boolean,
): SourceHealth[] {
  if (unavailable) {
    return declared.map((source) => ({
      module: source.module,
      name: source.name,
      url: source.url,
      state: "unknown",
      enabled: true,
      lastCheckedAt: null,
      lastStatus: null,
      lastError: null,
    }));
  }

  const rowByUrl = new Map(recorded.map((row) => [`${row.module}|${row.url}`, row]));
  const health: SourceHealth[] = [];
  const seen = new Set<string>();

  for (const source of declared) {
    const key = `${source.module}|${source.url}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const row = rowByUrl.get(key);
    health.push({
      module: source.module,
      name: source.name,
      url: source.url,
      state: sourceState(row),
      enabled: row ? row.is_enabled : true,
      lastCheckedAt: isoOf(row?.last_fetched_at ?? null),
      lastStatus: row?.last_status ?? null,
      lastError: row?.last_error ?? null,
    });
  }

  // Rows the owner added directly to the `sources` table.
  for (const row of recorded) {
    const key = `${row.module}|${row.url}`;
    if (seen.has(key)) continue;
    seen.add(key);
    health.push({
      module: row.module,
      name: row.name,
      url: row.url,
      state: sourceState(row),
      enabled: row.is_enabled,
      lastCheckedAt: isoOf(row.last_fetched_at),
      lastStatus: row.last_status,
      lastError: row.last_error,
    });
  }

  const moduleRank = (id: ModuleId) => MODULE_IDS.indexOf(id);
  return health.sort((a, b) => moduleRank(a.module) - moduleRank(b.module));
}

export type LoadStatusInput = {
  now: Date;
  /** The sources the code declares, from each module's own source list. */
  declaredSources?: readonly DeclaredSource[];
  telegramConfigured?: boolean;
  /** How many run/delivery rows to read; the newest drive every state. */
  historyLimit?: number;
};

/**
 * Reads `runs`, `deliveries` and `sources` once each. A failed read degrades only
 * its own section to `unknown` — a missing run history must not blank the profile
 * or the source list.
 */
export async function loadOperationalStatus(
  db: QueryClient,
  input: LoadStatusInput,
): Promise<Result<OperationalStatus>> {
  const limit = input.historyLimit ?? 60;
  const [runs, deliveries, sources] = await Promise.all([
    runsRepo.listRecent(db, limit),
    deliveriesRepo.listRecent(db, { limit }),
    sourcesRepo.listEvery(db),
  ]);

  const collectionUnavailable = !runs.ok;
  const deliveryUnavailable = !deliveries.ok;
  const sourcesUnavailable = !sources.ok;

  const runRows = runs.ok ? runs.data : [];
  const deliveryRows = deliveries.ok ? deliveries.data : [];
  const sourceRows = sources.ok ? sources.data : [];

  return ok({
    generatedAt: input.now.toISOString(),
    collection: MODULE_IDS.map((id) =>
      collectionOf(id, runRows, input.now, collectionUnavailable),
    ),
    delivery: MODULE_IDS.map((id) => deliveryOf(id, deliveryRows, deliveryUnavailable)),
    sources: sourceHealthOf(input.declaredSources ?? [], sourceRows, sourcesUnavailable),
    telegramConfigured: input.telegramConfigured ?? false,
    degraded: {
      collection: collectionUnavailable,
      delivery: deliveryUnavailable,
      sources: sourcesUnavailable,
    },
  });
}

/** One sentence for a collection state. Never implies content that was not stored. */
export function describeCollection(status: CollectionStatus): string {
  switch (status.state) {
    case "never_run":
      return "No collection run has been recorded for this module yet.";
    case "running":
      return `A run for ${status.runKey ?? "today"} is in progress.`;
    case "ok": {
      const at = formatNepalTime(status.finishedAt ?? status.startedAt);
      return `${status.itemsNew} new item${status.itemsNew === 1 ? "" : "s"} from ${status.sourcesOk} source${status.sourcesOk === 1 ? "" : "s"}${at ? `, finished ${at}` : ""}.`;
    }
    case "partial": {
      const at = formatNepalTime(status.finishedAt ?? status.startedAt);
      return `${status.sourcesOk} source${status.sourcesOk === 1 ? "" : "s"} succeeded and ${status.sourcesFailed} failed${at ? ` (${at})` : ""}. ${status.degradationNotice ?? "The briefing is marked as degraded."}`;
    }
    case "failed":
      return `The last run failed${status.error ? `: ${status.error}` : "."}`;
    default:
      return status.runKey === null
        ? "The run history could not be read, so the current state is unknown."
        : `A run for ${status.runKey} started but stopped reporting before it finished; the outcome is unknown until the next run marks it failed.`;
  }
}

export function describeDelivery(status: DeliveryStatus): string {
  switch (status.state) {
    case "never_delivered":
      return "No delivery has been recorded for this module yet.";
    case "pending":
      return "A delivery is recorded but has not been attempted yet.";
    case "sending":
      return "A delivery attempt is in flight (a lease is held).";
    case "sent": {
      const at = formatNepalTime(status.lastSentAt);
      return `Telegram confirmed the message ids${at ? ` at ${at}` : ""}.`;
    }
    case "failed":
      return `The last delivery attempt failed${status.lastError ? `: ${status.lastError}` : "."}`;
    default:
      return "The outcome of the last attempt is ambiguous — Telegram may or may not have delivered it. It is not retried automatically.";
  }
}

/** Coarse, public-safe view for `/api/health` and the homepage. No error text. */
export type PublicModuleStatus = {
  id: ModuleId;
  collection: CollectionState;
  lastCollectedAt: string | null;
  delivery: DeliveryState;
};

export function publicModuleStatuses(status: OperationalStatus): PublicModuleStatus[] {
  return status.collection.map((collection) => {
    const delivery = status.delivery.find((entry) => entry.module === collection.module);
    return {
      id: collection.module,
      collection: collection.state,
      lastCollectedAt: collection.lastSuccessAt,
      delivery: delivery?.state ?? "unknown",
    };
  });
}
