import { describe, expect, it } from "vitest";

import { collectionOrderWarnings } from "./automation-window";
import { deliveryRunCandidates } from "./delivery-lookback";

const AT = (earning: string, career: string, news: string, enabled = true) => ({
  earning: { enabled, time: earning },
  career: { enabled, time: career },
  news: { enabled, time: news },
});

describe("collectionOrderWarnings", () => {
  it("accepts the default schedule, which collects before the 06:00 delivery", () => {
    expect(
      collectionOrderWarnings({
        collections: AT("05:00", "05:05", "05:15"),
        deliveryTimes: ["06:00"],
      }),
    ).toEqual([]);
  });

  it("warns for every module whose collection is at or after the first delivery", () => {
    // The hosted singleton row held exactly this shape before 20261207110000.
    expect(
      collectionOrderWarnings({
        collections: AT("07:00", "05:05", "07:15"),
        deliveryTimes: ["06:00"],
      }),
    ).toEqual([
      "collection_not_before_delivery:earning",
      "collection_not_before_delivery:news",
    ]);

    // The same minute is ambiguous on Vercel: two crons in one hour have no order.
    expect(
      collectionOrderWarnings({
        collections: AT("05:00", "05:05", "05:15"),
        deliveryTimes: ["05:00"],
      }),
    ).toEqual([
      "collection_not_before_delivery:earning",
      "collection_not_before_delivery:career",
      "collection_not_before_delivery:news",
    ]);
  });

  it("uses the earliest of two delivery slots", () => {
    expect(
      collectionOrderWarnings({
        collections: AT("05:00", "05:05", "05:15"),
        deliveryTimes: ["05:30", "18:00"],
      }),
    ).toEqual([]);
    expect(
      collectionOrderWarnings({
        collections: AT("05:00", "05:05", "05:15"),
        deliveryTimes: ["04:00", "19:00"],
      }),
    ).toHaveLength(3);
    // Collection before the earliest slot is fine even when a later slot exists.
    expect(
      collectionOrderWarnings({
        collections: AT("05:00", "05:05", "05:15"),
        deliveryTimes: ["18:00", "19:00"],
      }),
    ).toEqual([]);
  });

  it("stays quiet for disabled modules, disabled notifications and invalid times", () => {
    expect(
      collectionOrderWarnings({
        collections: {
          earning: { enabled: false, time: "07:00" },
          career: { enabled: true, time: "05:05" },
          news: { enabled: false, time: "07:15" },
        },
        deliveryTimes: ["06:00"],
      }),
    ).toEqual([]);

    expect(
      collectionOrderWarnings({
        collections: AT("07:00", "07:05", "07:15"),
        deliveryTimes: ["06:00"],
        notificationsEnabled: false,
      }),
    ).toEqual([]);

    expect(
      collectionOrderWarnings({
        collections: AT("not-a-time", "05:05", "05:15"),
        deliveryTimes: ["06:00"],
      }),
    ).toEqual([]);
  });
});

describe("deliveryRunCandidates", () => {
  it("lists today first, then up to three previous Nepal days", () => {
    expect(deliveryRunCandidates("2026-12-07")).toEqual([
      "2026-12-07",
      "2026-12-06",
      "2026-12-05",
      "2026-12-04",
    ]);
  });

  it("crosses month and year boundaries", () => {
    expect(deliveryRunCandidates("2026-01-01", 2)).toEqual([
      "2026-01-01",
      "2025-12-31",
      "2025-12-30",
    ]);
  });

  it("never looks back further than three days and rejects a malformed day key", () => {
    expect(deliveryRunCandidates("2026-03-01", 99)).toHaveLength(4);
    expect(deliveryRunCandidates("2026-03-01", 0)).toEqual(["2026-03-01"]);
    expect(() => deliveryRunCandidates("01-03-2026")).toThrow();
  });
});
