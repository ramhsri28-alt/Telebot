import { describe, expect, it } from "vitest";

import {
  daysBetweenDayKeys,
  isValidDayKey,
  nepalDate,
  nepalDayWindow,
  nepalRunKey,
  shiftDayKey,
} from "./nepal-time";

describe("nepalDate", () => {
  it("uses the Nepali day, not the UTC day, late in the UTC evening", () => {
    // 18:14 UTC is 23:59 NPT on the same date.
    expect(nepalDate(new Date("2026-12-04T18:14:00Z"))).toBe("2026-12-04");
    // 18:16 UTC is 00:01 NPT on the next date.
    expect(nepalDate(new Date("2026-12-04T18:16:00Z"))).toBe("2026-12-05");
  });

  it("maps the 06:00 NPT cron slot to the previous UTC day", () => {
    expect(nepalRunKey(new Date("2026-12-04T00:15:00Z"))).toBe("2026-12-04");
    expect(nepalDate(new Date("2026-12-03T23:59:00Z"))).toBe("2026-12-04");
  });

  it("handles a leap-day boundary", () => {
    expect(nepalDate(new Date("2028-02-28T18:20:00Z"))).toBe("2028-02-29");
  });
});

describe("nepalDayWindow", () => {
  it("returns the half-open UTC window for the Nepali day", () => {
    const { from, to } = nepalDayWindow(new Date("2026-12-04T00:15:00Z"));
    expect(from.toISOString()).toBe("2026-12-03T18:15:00.000Z");
    expect(to.toISOString()).toBe("2026-12-04T18:15:00.000Z");
  });

  it("contains the instant it was derived from", () => {
    const instant = new Date("2026-12-04T18:14:59Z");
    const { from, to } = nepalDayWindow(instant);
    expect(from.getTime()).toBeLessThanOrEqual(instant.getTime());
    expect(to.getTime()).toBeGreaterThan(instant.getTime());
    // 18:15Z is exactly Nepali midnight, so it opens a new window.
    const next = nepalDayWindow(new Date("2026-12-04T18:15:00Z"));
    expect(next.from.getTime()).toBe(to.getTime());
  });
});

describe("day keys", () => {
  it("validates real dates only", () => {
    expect(isValidDayKey("2026-12-04")).toBe(true);
    expect(isValidDayKey("2026-02-31")).toBe(false);
    expect(isValidDayKey("04-12-2026")).toBe(false);
  });

  it("counts whole days for the catch-up window", () => {
    expect(daysBetweenDayKeys("2026-12-01", "2026-12-04")).toBe(3);
    expect(daysBetweenDayKeys("2026-12-04", "2026-12-04")).toBe(0);
    expect(() => daysBetweenDayKeys("nope", "2026-12-04")).toThrow();
  });

  it("shifts day keys by whole days, across month and year boundaries", () => {
    expect(shiftDayKey("2026-12-07", -1)).toBe("2026-12-06");
    expect(shiftDayKey("2026-03-01", -1)).toBe("2026-02-28");
    expect(shiftDayKey("2026-01-01", -1)).toBe("2025-12-31");
    expect(shiftDayKey("2026-12-07", 0)).toBe("2026-12-07");
    expect(() => shiftDayKey("07-12-2026", -1)).toThrow();
  });
});
