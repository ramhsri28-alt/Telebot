/**
 * Nepal time helpers (pure, no I/O, clock always passed in).
 *
 * Nepal is UTC+05:45 with no daylight saving, so a fixed offset is exact and
 * avoids the platform differences of Intl in edge runtimes. Every day key used
 * by `runs`, `deliveries` and the AI budget is produced here, never by taking
 * the raw UTC date — a cron firing at 23:40 UTC still belongs to the next
 * Nepali day.
 */

export const NEPAL_OFFSET_MINUTES = 345;
const NEPAL_OFFSET_MS = NEPAL_OFFSET_MINUTES * 60_000;
const DAY_MS = 86_400_000;

function pad(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

/** Shift an instant into Nepal wall-clock time, expressed as a UTC-based Date. */
function toNepalWallClock(instant: Date): Date {
  return new Date(instant.getTime() + NEPAL_OFFSET_MS);
}

/** `YYYY-MM-DD` for the Nepali calendar day containing `instant`. */
export function nepalDate(instant: Date): string {
  const shifted = toNepalWallClock(instant);
  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`;
}

/** The `runKey` for a module run: the Nepali date, which is also the idempotency key. */
export function nepalRunKey(instant: Date): string {
  return nepalDate(instant);
}

/**
 * The half-open UTC window `[from, to)` covering the Nepali day that contains
 * `instant`. Used for the AI attempt budget, which must never be counted on the
 * UTC date.
 */
export function nepalDayWindow(instant: Date): { from: Date; to: Date } {
  const shifted = toNepalWallClock(instant);
  const startOfNepalDayUtc = Date.UTC(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth(),
    shifted.getUTCDate(),
  );
  const from = new Date(startOfNepalDayUtc - NEPAL_OFFSET_MS);
  return { from, to: new Date(from.getTime() + DAY_MS) };
}

/** Validate a `YYYY-MM-DD` day key (rejects impossible dates such as 2026-02-31). */
export function isValidDayKey(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** Shift a `YYYY-MM-DD` day key by whole days (negative shifts into the past). */
export function shiftDayKey(dayKey: string, days: number): string {
  if (!isValidDayKey(dayKey)) {
    throw new Error("shiftDayKey expects a YYYY-MM-DD day key");
  }
  const shifted = Date.parse(`${dayKey}T00:00:00.000Z`) + Math.trunc(days) * DAY_MS;
  return new Date(shifted).toISOString().slice(0, 10);
}

/**
 * Whole days between two day keys (`later - earlier`). Negative when `later`
 * precedes `earlier`. Used to size the missed-run catch-up window.
 */
export function daysBetweenDayKeys(earlier: string, later: string): number {
  if (!isValidDayKey(earlier) || !isValidDayKey(later)) {
    throw new Error("daysBetweenDayKeys expects YYYY-MM-DD day keys");
  }
  const a = Date.parse(`${earlier}T00:00:00.000Z`);
  const b = Date.parse(`${later}T00:00:00.000Z`);
  return Math.round((b - a) / DAY_MS);
}
