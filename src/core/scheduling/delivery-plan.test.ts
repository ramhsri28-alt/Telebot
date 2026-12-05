import { describe, expect, it } from "vitest";

import {
  effectiveDeliveryTimes,
  formatTimeOfDay,
  nepalMinutesOfDay,
  parseTimeOfDay,
  planDelivery,
} from "./delivery-plan";

/**
 * Delivery timing in Nepal time (UTC+05:45, no DST).
 *
 * The fixed dates below are deliberate: 2026-12-05T00:20:00Z is 06:05 NPT, which
 * is the morning window the cron targets.
 */

const ONCE_AT_SIX = {
  notificationsEnabled: true,
  deliveriesPerDay: 1 as const,
  deliveryTimes: ["06:00"],
};

describe("Nepal wall-clock minutes", () => {
  it("shifts UTC by +05:45 and wraps at midnight", () => {
    expect(nepalMinutesOfDay(new Date("2026-12-05T00:20:00Z"))).toBe(6 * 60 + 5);
    // 18:20 UTC is 00:05 the next Nepal day.
    expect(nepalMinutesOfDay(new Date("2026-12-05T18:20:00Z"))).toBe(5);
    expect(nepalMinutesOfDay(new Date("2026-12-05T00:00:00Z"))).toBe(345);
  });

  it("round-trips HH:MM and rejects impossible hours", () => {
    expect(parseTimeOfDay("05:00")).toBe(300);
    expect(parseTimeOfDay("23:59")).toBe(1439);
    expect(parseTimeOfDay("24:00")).toBeNull();
    expect(parseTimeOfDay("06:60")).toBeNull();
    expect(parseTimeOfDay("6:00")).toBeNull();
    expect(formatTimeOfDay(300)).toBe("05:00");
    expect(formatTimeOfDay(0)).toBe("00:00");
  });
});

describe("planDelivery", () => {
  it("waits before the configured hour and sends at it", () => {
    // 04:50 NPT with a 06:00 delivery: too early.
    const early = planDelivery(new Date("2026-12-04T23:05:00Z"), ONCE_AT_SIX);
    expect(early).toEqual({ action: "wait", nextTime: "06:00", waitMinutes: 70 });

    // 06:05 NPT: due.
    const due = planDelivery(new Date("2026-12-05T00:20:00Z"), ONCE_AT_SIX);
    expect(due).toMatchObject({ action: "send", slot: 0, scheduledTime: "06:00" });
  });

  it("moves from 06:00 to 05:00 without any other change", () => {
    const at0505 = new Date("2026-12-04T23:20:00Z"); // 05:05 NPT

    // With the old 06:00 setting this fire is early and waits; after the owner
    // saves 05:00 it is the due slot.
    expect(planDelivery(at0505, ONCE_AT_SIX).action).toBe("wait");
    expect(
      planDelivery(at0505, { ...ONCE_AT_SIX, deliveryTimes: ["05:00"] }),
    ).toMatchObject({ action: "send", slot: 0, scheduledTime: "05:00", lateMinutes: 5 });
  });

  it("sends the second slot after it is due and keeps slot 0 for the day", () => {
    const twice = {
      notificationsEnabled: true,
      deliveriesPerDay: 2 as const,
      deliveryTimes: ["05:00", "18:00"],
    };

    // 04:30 NPT: still waiting for the first slot.
    expect(planDelivery(new Date("2026-12-04T22:45:00Z"), twice)).toMatchObject({
      action: "wait",
      nextTime: "05:00",
    });

    // 12:00 NPT: the first slot is the latest one that is due.
    expect(planDelivery(new Date("2026-12-05T06:15:00Z"), twice)).toMatchObject({
      action: "send",
      slot: 0,
    });

    // 18:20 NPT: the second slot is due.
    expect(planDelivery(new Date("2026-12-05T12:35:00Z"), twice)).toMatchObject({
      action: "send",
      slot: 1,
      scheduledTime: "18:00",
    });
  });

  it("still sends a late slot instead of skipping the day", () => {
    const late = planDelivery(new Date("2026-12-05T05:00:00Z"), ONCE_AT_SIX); // 10:45 NPT
    expect(late).toMatchObject({ action: "send", slot: 0, lateMinutes: 285 });
  });

  it("is disabled — not merely late — when notifications are off", () => {
    expect(
      planDelivery(new Date("2026-12-05T00:20:00Z"), { ...ONCE_AT_SIX, notificationsEnabled: false }),
    ).toEqual({ action: "disabled", reason: "notifications_disabled" });
  });

  it("ignores extra, duplicated or malformed stored times", () => {
    const messy = {
      notificationsEnabled: true,
      deliveriesPerDay: 2 as const,
      deliveryTimes: ["18:00", "25:00", "05:00", "18:00"],
    };

    expect(effectiveDeliveryTimes(messy)).toEqual(["05:00", "18:00"]);
    expect(planDelivery(new Date("2026-12-05T06:15:00Z"), messy)).toMatchObject({
      action: "send",
      slot: 0,
      scheduledTime: "05:00",
    });

    const empty = { notificationsEnabled: true, deliveriesPerDay: 1 as const, deliveryTimes: [] };
    expect(planDelivery(new Date("2026-12-05T06:15:00Z"), empty)).toEqual({
      action: "wait",
      nextTime: null,
      waitMinutes: null,
    });
  });
});
