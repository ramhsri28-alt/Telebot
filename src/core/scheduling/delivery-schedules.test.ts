import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createFakeQueryClient } from "@/core/db/testing/fake-query-client";
import { saveOwnerSettings } from "@/core/settings";

/**
 * The saved dashboard schedule must move the *real* scheduler, without a
 * redeployment and without leaving a stale or duplicate job behind.
 *
 * `@vercel/schedules` is mocked with a persistent in-memory store so the second
 * save sees the schedule the first save created — that is what exercises the
 * create-then-update path instead of a create-only happy path.
 */

type StoredSchedule = {
  name: string;
  state: "active" | "inactive";
  expression?: { type: "cron"; cron: string };
  payload?: unknown;
};

const store = vi.hoisted(() => new Map<string, StoredSchedule>());
const calls = vi.hoisted(() => ({
  create: [] as StoredSchedule[],
  update: [] as StoredSchedule[],
  deleted: [] as string[],
  enabled: [] as string[],
  failCreate: false,
}));

vi.mock("@vercel/schedules", () => ({
  Schedules: {
    async get({ name }: { name: string }) {
      const found = store.get(name);
      if (!found) throw Object.assign(new Error("not found"), { code: "not_found" });
      return found;
    },
    async create(input: StoredSchedule) {
      if (calls.failCreate) throw new Error("scheduler unavailable");
      if (store.has(input.name)) {
        throw Object.assign(new Error("exists"), { code: "schedule_already_exists" });
      }
      const stored = { ...input, state: "active" as const };
      store.set(input.name, stored);
      calls.create.push(stored);
    },
    async update(input: StoredSchedule) {
      if (!store.has(input.name)) {
        throw Object.assign(new Error("not found"), { code: "not_found" });
      }
      const stored = { ...input, state: "active" as const };
      store.set(input.name, stored);
      calls.update.push(stored);
    },
    async delete({ name }: { name: string }) {
      if (!store.delete(name)) {
        throw Object.assign(new Error("not found"), { code: "not_found" });
      }
      calls.deleted.push(name);
    },
    async enable({ name }: { name: string }) {
      calls.enabled.push(name);
    },
  },
}));

const NOW = new Date("2026-12-08T00:20:00Z"); // 06:05 NPT
const ORIGINAL = { ...process.env };

const BASE = {
  age: 17,
  country: "NP",
  payoutMethods: [],
  notificationsEnabled: true,
  deliveriesPerDay: 1 as const,
  deliveryTimes: ["06:00"],
};

function schedules(prefix: string): Array<{ name: string; cron: string | undefined }> {
  return [...store.values()]
    .filter((entry) => entry.name.startsWith(prefix))
    .map((entry) => ({ name: entry.name, cron: entry.expression?.cron }));
}

beforeEach(() => {
  store.clear();
  calls.create = [];
  calls.update = [];
  calls.deleted = [];
  calls.enabled = [];
  calls.failCreate = false;
  process.env.VERCEL = "1";
  process.env.VERCEL_ENV = "production";
});

afterEach(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in ORIGINAL)) delete process.env[key];
  }
  Object.assign(process.env, ORIGINAL);
});

async function sync() {
  return import("./automation-schedules");
}

describe("syncDeliverySchedules", () => {
  it("never moves a production slot from a preview deployment", async () => {
    process.env.VERCEL_ENV = "preview";
    const { syncDeliverySchedules } = await sync();
    const result = await syncDeliverySchedules({
      notificationsEnabled: true,
      deliveriesPerDay: 1,
      deliveryTimes: ["12:00"],
    });

    expect(result.ok).toBe(true);
    expect(result.synced).toBe(false);
    expect(result.warnings).toEqual(["scheduler_read_only_environment"]);
    expect(calls.create).toHaveLength(0);
    expect(calls.update).toHaveLength(0);
  });

  it("registers the owner's 12:00 Nepal delivery as `15 6 * * *` UTC", async () => {
    const { syncDeliverySchedules } = await sync();
    await syncDeliverySchedules({
      notificationsEnabled: true,
      deliveriesPerDay: 1,
      deliveryTimes: ["12:00"],
    });

    expect(schedules("telebot-delivery-")).toEqual([
      { name: "telebot-delivery-slot-1", cron: "15 6 * * *" },
    ]);
  });

  it("is a no-op outside Vercel, where there is no scheduler to call", async () => {
    delete process.env.VERCEL;
    delete process.env.VERCEL_ENV;
    const { syncDeliverySchedules } = await sync();
    const result = await syncDeliverySchedules({
      notificationsEnabled: true,
      deliveriesPerDay: 1,
      deliveryTimes: ["06:00"],
    });

    expect(result).toEqual({ ok: true, synced: false, warnings: [] });
    expect(calls.create).toHaveLength(0);
  });

  it("registers the saved time as a UTC cron for the delivery queue", async () => {
    const { syncDeliverySchedules } = await sync();
    const result = await syncDeliverySchedules({
      notificationsEnabled: true,
      deliveriesPerDay: 1,
      deliveryTimes: ["06:00"],
    });

    expect(result).toEqual({ ok: true, synced: true, warnings: [] });
    expect(schedules("telebot-delivery-")).toEqual([
      { name: "telebot-delivery-slot-1", cron: "15 0 * * *" }, // 06:00 NPT = 00:15 UTC
    ]);
    expect(calls.create[0]?.payload).toEqual({ kind: "delivery", slot: 0 });
  });

  it("updates the same schedule when the saved time changes", async () => {
    const { syncDeliverySchedules } = await sync();
    await syncDeliverySchedules({
      notificationsEnabled: true,
      deliveriesPerDay: 1,
      deliveryTimes: ["06:00"],
    });
    await syncDeliverySchedules({
      notificationsEnabled: true,
      deliveriesPerDay: 1,
      deliveryTimes: ["07:30"],
    });

    // One job, moved — not a second job next to the old one.
    expect(schedules("telebot-delivery-")).toEqual([
      { name: "telebot-delivery-slot-1", cron: "45 1 * * *" }, // 07:30 NPT = 01:45 UTC
    ]);
    expect(calls.create).toHaveLength(1);
    expect(calls.update).toHaveLength(1);
  });

  it("keeps two slots twice daily and removes the second when it goes back to once", async () => {
    const { syncDeliverySchedules } = await sync();
    await syncDeliverySchedules({
      notificationsEnabled: true,
      deliveriesPerDay: 2,
      deliveryTimes: ["05:00", "18:00"],
    });
    expect(schedules("telebot-delivery-")).toEqual([
      { name: "telebot-delivery-slot-1", cron: "15 23 * * *" }, // 05:00 NPT
      { name: "telebot-delivery-slot-2", cron: "15 12 * * *" }, // 18:00 NPT
    ]);

    await syncDeliverySchedules({
      notificationsEnabled: true,
      deliveriesPerDay: 1,
      deliveryTimes: ["07:00"],
    });
    expect(schedules("telebot-delivery-")).toEqual([
      { name: "telebot-delivery-slot-1", cron: "15 1 * * *" },
    ]);
    expect(calls.deleted).toEqual(["telebot-delivery-slot-2"]);
  });

  it("removes every slot when notifications are turned off", async () => {
    const { syncDeliverySchedules } = await sync();
    await syncDeliverySchedules({
      notificationsEnabled: true,
      deliveriesPerDay: 2,
      deliveryTimes: ["05:00", "18:00"],
    });
    await syncDeliverySchedules({
      notificationsEnabled: false,
      deliveriesPerDay: 2,
      deliveryTimes: ["05:00", "18:00"],
    });

    expect(schedules("telebot-delivery-")).toEqual([]);
    expect(calls.deleted.sort()).toEqual([
      "telebot-delivery-slot-1",
      "telebot-delivery-slot-2",
    ]);
  });
});

describe("saving settings moves the production schedule", () => {
  it("applies a new delivery time and a new collection time on save", async () => {
    const db = createFakeQueryClient({}, { now: () => NOW });

    const first = await saveOwnerSettings(db.client, {
      settings: { ...BASE, deliveryTimes: ["06:00"], earningCollectionTime: "05:00" },
      ownerChatId: null,
    });
    expect(first.ok).toBe(true);

    const second = await saveOwnerSettings(db.client, {
      settings: {
        ...BASE,
        deliveryTimes: ["07:30"],
        earningCollectionTime: "04:30",
      },
      ownerChatId: null,
    });
    expect(second.ok).toBe(true);
    if (second.ok) expect(second.data.warnings).toEqual([]);

    // Persisted: the saved row is what the routes read back.
    expect(db.rows("owner_settings")[0]?.delivery_times).toEqual(["07:30"]);
    expect(db.rows("owner_settings")[0]?.earning_collection_time).toBe("04:30");

    // Scheduled: production now fires at the saved times, with no redeployment.
    expect(schedules("telebot-delivery-")).toEqual([
      { name: "telebot-delivery-slot-1", cron: "45 1 * * *" },
    ]);
    expect(schedules("telebot-earning-collection")).toEqual([
      { name: "telebot-earning-collection", cron: "45 22 * * *" }, // 04:30 NPT
    ]);
  });

  it("reports a scheduler failure while keeping the saved settings authoritative", async () => {
    calls.failCreate = true;
    const db = createFakeQueryClient({}, { now: () => NOW });
    const saved = await saveOwnerSettings(db.client, {
      settings: { ...BASE, deliveryTimes: ["07:30"] },
      ownerChatId: null,
    });

    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(saved.data.warnings).toContain("delivery_schedule_sync_failed:slot-1");
    expect(saved.data.warnings).toContain("delivery_schedule_sync_failed");
    expect(db.rows("owner_settings")[0]?.delivery_times).toEqual(["07:30"]);
  });
});
