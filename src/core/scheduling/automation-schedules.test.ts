import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Schedule synchronisation must be idempotent and production-only.
 *
 * The mock keeps a persistent store, so a second sync exercises the update path
 * instead of a create-only happy path. That is what proves a rebind needs no
 * delete and recreate: the same names are updated in place, and a repeated sync
 * leaves exactly one schedule per name.
 */

type StoredSchedule = {
  name: string;
  state: "active" | "inactive";
  expression?: { type: "cron"; cron: string };
  timezone?: string;
  target?: { topic: string };
  payload?: unknown;
};

const store = vi.hoisted(() => new Map<string, StoredSchedule>());
const calls = vi.hoisted(() => ({
  create: [] as StoredSchedule[],
  update: [] as StoredSchedule[],
  deleted: [] as string[],
  enabled: [] as string[],
  failOn: null as string | null,
}));

vi.mock("@vercel/schedules", () => ({
  Schedules: {
    async get({ name }: { name: string }) {
      if (calls.failOn === `get:${name}`) throw new Error("boom");
      const found = store.get(name);
      if (!found) throw Object.assign(new Error("not found"), { code: "not_found" });
      return found;
    },
    async create(input: StoredSchedule) {
      if (calls.failOn === `create:${input.name}`) throw new Error("boom");
      if (store.has(input.name)) {
        throw Object.assign(new Error("exists"), { code: "schedule_already_exists" });
      }
      const stored = { ...input, state: "active" as const };
      store.set(input.name, stored);
      calls.create.push(stored);
    },
    async update(input: StoredSchedule) {
      if (calls.failOn === `update:${input.name}`) throw new Error("boom");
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

const SETTINGS = {
  earning: { enabled: true, time: "05:00" },
  career: { enabled: true, time: "05:05" },
  news: { enabled: true, time: "05:15" },
};

const ORIGINAL = { ...process.env };

beforeEach(() => {
  store.clear();
  calls.create = [];
  calls.update = [];
  calls.deleted = [];
  calls.enabled = [];
  calls.failOn = null;
  process.env.VERCEL = "1";
  process.env.VERCEL_ENV = "production";
});

afterEach(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in ORIGINAL)) delete process.env[key];
  }
  Object.assign(process.env, ORIGINAL);
});

describe("syncAutomationSchedules", () => {
  it("is a no-op outside Vercel", async () => {
    delete process.env.VERCEL;
    delete process.env.VERCEL_ENV;
    const { syncAutomationSchedules } = await import("./automation-schedules");
    const result = await syncAutomationSchedules(SETTINGS);

    expect(result).toEqual({ ok: true, synced: false, warnings: [] });
    expect(calls.create).toHaveLength(0);
  });

  it("never touches schedules from a preview deployment", async () => {
    process.env.VERCEL_ENV = "preview";
    const { syncAutomationSchedules } = await import("./automation-schedules");
    const result = await syncAutomationSchedules(SETTINGS);

    expect(result.ok).toBe(true);
    expect(result.synced).toBe(false);
    expect(result.warnings).toEqual(["scheduler_read_only_environment"]);
    expect(calls.create).toHaveLength(0);
    expect(calls.update).toHaveLength(0);
    expect(calls.deleted).toHaveLength(0);
  });

  it("creates one collection schedule per enabled module, including career", async () => {
    const { syncAutomationSchedules } = await import("./automation-schedules");
    const result = await syncAutomationSchedules(SETTINGS);

    expect(result).toEqual({ ok: true, synced: true, warnings: [] });
    expect(calls.create.map((entry) => entry.name)).toEqual([
      "telebot-earning-collection",
      "telebot-career-collection",
      "telebot-news-collection",
    ]);
    expect(calls.create[1]).toMatchObject({
      payload: { module: "career", kind: "collection" },
      expression: { type: "cron", cron: "20 23 * * *" },
      timezone: "UTC",
      target: { topic: "telebot-automation" },
    });
  });

  it("maps the owner's Nepal collection times to the documented UTC crons", async () => {
    const { syncAutomationSchedules } = await import("./automation-schedules");
    await syncAutomationSchedules({
      earning: { enabled: true, time: "11:00" },
      career: { enabled: true, time: "11:05" },
      news: { enabled: true, time: "11:15" },
    });

    expect(
      calls.create.map((entry) => [entry.name, entry.expression?.cron]),
    ).toEqual([
      ["telebot-earning-collection", "15 5 * * *"],
      ["telebot-career-collection", "20 5 * * *"],
      ["telebot-news-collection", "30 5 * * *"],
    ]);
  });

  it("updates the same names in place, so a repeat sync leaves no duplicate", async () => {
    const { syncAutomationSchedules } = await import("./automation-schedules");
    await syncAutomationSchedules(SETTINGS);
    const second = await syncAutomationSchedules(SETTINGS);

    expect(second).toEqual({ ok: true, synced: true, warnings: [] });
    expect(calls.create).toHaveLength(3);
    expect(calls.update).toHaveLength(3);
    expect([...store.keys()].sort()).toEqual([
      "telebot-career-collection",
      "telebot-earning-collection",
      "telebot-news-collection",
    ]);
  });

  it("deletes the schedule when a module is disabled", async () => {
    const { syncAutomationSchedules } = await import("./automation-schedules");
    await syncAutomationSchedules(SETTINGS);
    const result = await syncAutomationSchedules({
      ...SETTINGS,
      career: { enabled: false, time: "05:05" },
    });

    expect(result.ok).toBe(true);
    expect(calls.deleted).toEqual(["telebot-career-collection"]);
    expect([...store.keys()].sort()).toEqual([
      "telebot-earning-collection",
      "telebot-news-collection",
    ]);
  });

  it("reports a per-module failure without hiding the others", async () => {
    calls.failOn = "create:telebot-career-collection";
    const { syncAutomationSchedules } = await import("./automation-schedules");
    const result = await syncAutomationSchedules(SETTINGS);

    expect(result.ok).toBe(false);
    expect(result.synced).toBe(true);
    expect(result.warnings).toContain("automation_schedule_sync_failed:career");
    expect(calls.create.map((entry) => entry.name)).toEqual([
      "telebot-earning-collection",
      "telebot-news-collection",
    ]);
  });
});
