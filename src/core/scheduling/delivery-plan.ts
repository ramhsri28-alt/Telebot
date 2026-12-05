import { NEPAL_OFFSET_MINUTES } from "@/shared/utils/nepal-time";

/**
 * Delivery timing decisions, in Nepal time.
 *
 * Nepal is UTC+05:45 with no daylight saving, so wall-clock minutes are computed
 * from a fixed offset (`shared/utils/nepal-time` owns the offset; it is imported
 * here rather than re-declared).
 *
 * The output is deliberately a *decision*, not a side effect: `planDelivery` says
 * "slot 0 was due 30 minutes ago" or "wait for 18:00", and the route decides what
 * to do. That keeps the awkward parts — DST-free offsets, midnight wrap-around,
 * ordering, one-vs-two deliveries — unit-testable without a clock.
 *
 * A slot becomes due at its configured time and stays due for the rest of the
 * Nepal day. Late is better than missing: a cron that fires at 07:10 still sends
 * the 06:00 briefing, and the per-slot claim makes the second fire of the same
 * slot a no-op.
 */

export const MINUTES_PER_DAY = 24 * 60;
const TIME_PATTERN = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

export type DeliverySchedule = {
  notificationsEnabled: boolean;
  deliveriesPerDay: 1 | 2;
  /** Wall-clock `HH:MM` in Asia/Kathmandu. */
  deliveryTimes: readonly string[];
};

export type DeliveryPlan =
  | { action: "send"; slot: number; scheduledTime: string; lateMinutes: number }
  | { action: "wait"; nextTime: string | null; waitMinutes: number | null }
  | { action: "disabled"; reason: "notifications_disabled" };

/** Minutes since Nepal midnight for an instant (18:45 UTC = 00:30 NPT). */
export function nepalMinutesOfDay(instant: Date): number {
  const utcMinutes = instant.getUTCHours() * 60 + instant.getUTCMinutes();
  return (utcMinutes + NEPAL_OFFSET_MINUTES) % MINUTES_PER_DAY;
}

/** `"05:00"` → 300. Invalid input is `null`, never a silent 0. */
export function parseTimeOfDay(value: string): number | null {
  if (!TIME_PATTERN.test(value)) return null;
  const [hours = "", minutes = ""] = value.split(":");
  return Number(hours) * 60 + Number(minutes);
}

export function formatTimeOfDay(minutes: number): string {
  const normalized = ((minutes % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  const hours = Math.floor(normalized / 60);
  const mins = normalized % 60;
  return `${hours < 10 ? "0" : ""}${hours}:${mins < 10 ? "0" : ""}${mins}`;
}

/**
 * The configured times that actually count: valid, de-duplicated, ascending, and
 * no more than `deliveriesPerDay`. A stored schedule with a malformed entry is
 * skipped here rather than trusted downstream.
 */
export function effectiveDeliveryTimes(schedule: DeliverySchedule): string[] {
  const valid = schedule.deliveryTimes.filter((time) => parseTimeOfDay(time) !== null);
  const unique = [...new Set(valid)].sort();
  return unique.slice(0, schedule.deliveriesPerDay);
}

export function planDelivery(now: Date, schedule: DeliverySchedule): DeliveryPlan {
  if (!schedule.notificationsEnabled) {
    return { action: "disabled", reason: "notifications_disabled" };
  }

  const times = effectiveDeliveryTimes(schedule);
  const currentMinutes = nepalMinutesOfDay(now);

  const first = times[0];
  if (first === undefined) {
    return { action: "wait", nextTime: null, waitMinutes: null };
  }

  let dueIndex = -1;
  for (let index = 0; index < times.length; index += 1) {
    const minutes = parseTimeOfDay(times[index] ?? "");
    if (minutes === null) continue;
    if (currentMinutes >= minutes) dueIndex = index;
  }

  if (dueIndex >= 0) {
    const scheduledTime = times[dueIndex] ?? first;
    const scheduledMinutes = parseTimeOfDay(scheduledTime) ?? 0;
    return {
      action: "send",
      slot: dueIndex,
      scheduledTime,
      lateMinutes: currentMinutes - scheduledMinutes,
    };
  }

  const firstMinutes = parseTimeOfDay(first) ?? 0;
  return {
    action: "wait",
    nextTime: first,
    waitMinutes: firstMinutes - currentMinutes,
  };
}
