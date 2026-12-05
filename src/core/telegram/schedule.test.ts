import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { NEPAL_OFFSET_MINUTES, nepalDate, nepalRunKey } from "@/shared/utils/nepal-time";

/**
 * Scheduling contract.
 *
 * Vercel Cron is UTC-only, may fire anywhere inside the scheduled minute, and on
 * the Hobby plan fires at most once a day with no retry. These tests pin the
 * relationship between the configured schedule and the Nepal day the job writes
 * to, so a future schedule change cannot silently shift the briefing to the
 * wrong day.
 */

type Cron = { path: string; schedule: string };

function readCrons(): Cron[] {
  const raw = readFileSync(new URL("../../../vercel.json", import.meta.url), "utf8");
  const parsed = JSON.parse(raw) as { crons?: Cron[] };
  return parsed.crons ?? [];
}

/** `m h * * *` → the UTC instant it fires on a given day. */
function cronUtcInstant(schedule: string, dayUtc: string): Date {
  const [minuteRaw = "", hourRaw = ""] = schedule.split(" ");
  const minute = Number(minuteRaw);
  const hour = Number(hourRaw);
  expect(Number.isInteger(minute)).toBe(true);
  expect(Number.isInteger(hour)).toBe(true);
  return new Date(Date.parse(`${dayUtc}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00.000Z`));
}

function nepalClock(utc: Date): { day: string; hour: number; minute: number } {
  const shifted = new Date(utc.getTime() + NEPAL_OFFSET_MINUTES * 60_000);
  return {
    day: nepalDate(utc),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
  };
}

describe("Nepal-time scheduling", () => {
  const crons = readCrons();

  it("schedules both the collection trigger and the delivery sweeper", () => {
    const paths = crons.map((cron) => cron.path);
    expect(paths).toContain("/api/cron/earning");
    expect(paths).toContain("/api/cron/deliver");
  });

  it("fires the briefing in the morning, Nepal time", () => {
    const deliver = crons.find((cron) => cron.path === "/api/cron/deliver");
    expect(deliver).toBeDefined();

    const clock = nepalClock(cronUtcInstant(deliver?.schedule ?? "", "2026-12-05"));
    expect(clock.day).toBe("2026-12-05");
    expect(clock.hour).toBe(7);
    expect(clock.minute).toBe(30);
  });

  it("collects before it delivers, and never relies on the exact minute", () => {
    const earning = crons.find((cron) => cron.path === "/api/cron/earning");
    const deliver = crons.find((cron) => cron.path === "/api/cron/deliver");
    expect(earning).toBeDefined();

    const collect = cronUtcInstant(earning?.schedule ?? "", "2026-12-05");
    const send = cronUtcInstant(deliver?.schedule ?? "", "2026-12-05");
    expect(collect.getTime()).toBeLessThan(send.getTime());

    // Vercel can fire up to 59 minutes late; the delivery job still lands on the
    // same Nepal day, and readiness (not ordering) decides whether it sends.
    const late = new Date(send.getTime() + 59 * 60_000);
    expect(nepalRunKey(late)).toBe(nepalRunKey(send));
  });

  it("keys the run to the Nepal date, not the UTC date", () => {
    // 23:40 UTC on 5 Dec is 05:25 on 6 Dec in Nepal.
    const lateUtc = new Date("2026-12-05T23:40:00.000Z");
    expect(nepalRunKey(lateUtc)).toBe("2026-12-06");

    // 18:15 UTC is exactly midnight in Nepal.
    expect(nepalDate(new Date("2026-12-05T18:14:59.999Z"))).toBe("2026-12-05");
    expect(nepalDate(new Date("2026-12-05T18:15:00.000Z"))).toBe("2026-12-06");
  });
});
