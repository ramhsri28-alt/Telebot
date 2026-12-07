import { runReadiness, runsRepo, type QueryClient } from "@/core/db";
import { fail, ok, err, type Result } from "@/shared/types/result";
import type { ModuleId } from "@/shared/types/modules";
import { isValidDayKey, shiftDayKey } from "@/shared/utils/nepal-time";

/**
 * Delivery look-back, bounded by the same three-day window as collection
 * catch-up.
 *
 * Collection is not guaranteed to finish before the delivery sweep: the owner
 * may schedule collection after the first delivery time, a source may be slow,
 * or a cron expression may fire late (Vercel Hobby runs inside the hour). Without
 * a look-back, a run that finished after the sweep would never be delivered — the
 * next sweep looks at a new day key. This resolves the newest day (today, then up
 * to three days back) that has a deliverable run, so a late-collected module is
 * still sent, one sweep later.
 *
 * Idempotency is unchanged: the `deliveries` claim is keyed by
 * `(chat, module, run_key, slot)`, so an already-sent day is skipped.
 */

export const DELIVERY_LOOKBACK_DAYS = 3;

/** `["2026-12-07", "2026-12-06", "2026-12-05", "2026-12-04"]`, newest first. */
export function deliveryRunCandidates(
  todayKey: string,
  lookbackDays: number = DELIVERY_LOOKBACK_DAYS,
): string[] {
  if (!isValidDayKey(todayKey)) {
    throw new Error("deliveryRunCandidates expects a YYYY-MM-DD day key");
  }
  const bounded = Math.max(0, Math.min(DELIVERY_LOOKBACK_DAYS, Math.trunc(lookbackDays)));
  const candidates: string[] = [];
  for (let offset = 0; offset <= bounded; offset += 1) {
    candidates.push(shiftDayKey(todayKey, -offset));
  }
  return candidates;
}

export type ResolvedDeliveryRun = {
  /** The day key whose run will be delivered (today's when it is ready). */
  runKey: string;
  /** 0 when today's run is deliverable, otherwise the age of the chosen run. */
  lookbackDays: number;
};

/**
 * The newest candidate day that has a deliverable (`ok`/`partial`) run. When no
 * candidate is ready the caller keeps today's key, so the outcome reports
 * `run_missing` for today rather than pretending an old run is current.
 */
export async function resolveDeliveryRunKey(
  db: QueryClient,
  input: { module: ModuleId; todayKey: string; lookbackDays?: number },
): Promise<Result<ResolvedDeliveryRun>> {
  let candidates: string[];
  try {
    candidates = deliveryRunCandidates(input.todayKey, input.lookbackDays);
  } catch (error) {
    return err(fail("invalid_run_key", String(error), { stage: "deliver" }));
  }

  for (let offset = 0; offset < candidates.length; offset += 1) {
    const candidate = candidates[offset] ?? input.todayKey;
    const run = await runsRepo.get(db, input.module, candidate);
    if (!run.ok) {
      return err(fail(run.error.code ?? "db_error", run.error.message, { stage: "deliver" }));
    }
    if (runReadiness(run.data).ready) {
      return ok({ runKey: candidate, lookbackDays: offset });
    }
  }

  return ok({ runKey: input.todayKey, lookbackDays: 0 });
}
