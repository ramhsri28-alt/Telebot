import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
  create: [] as Record<string, unknown>[],
  update: [] as Record<string, unknown>[],
  delete: [] as Record<string, unknown>[],
  enable: [] as Record<string, unknown>[],
  failOn: null as string | null,
}));

vi.mock("@vercel/schedules", () => ({
  Schedules: {
    async get(input: { name: string }) {
      if (calls.failOn === `get:${input.name}`) throw new Error("boom");
      const error = Object.assign(new Error("not found"), { code: "not_found" });
      throw error;
    },
    async create(input: Record<string, unknown>) {
      if (calls.failOn === `create:${String(input.name)}`) throw new Error("boom");
      calls.create.push(input);
    },
    async update(input: Record<string, unknown>) {
      calls.update.push(input);
    },
    async delete(input: Record<string, unknown>) {
      calls.delete.push(input);
    },
    async enable(input: Record<string, unknown>) {
      calls.enable.push(input);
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
  CallsReset();
  process.env.VERCEL_OIDC_TOKEN = "test-oidc-token";
});

afterEach(() => {
  CallsReset();
  for (const key of Object.keys(process.env)) {
    if (!(key in ORIGINAL)) delete process.env[key];
  }
  Object.assign(process.env, ORIGINAL);
});

function CallsReset() {
  calls.create = [];
  calls.update = [];
  calls.delete = [];
  calls.enable = [];
  calls.failOn = null;
}

describe("syncAutomationSchedules", () => {
  it("is a no-op outside Vercel", async () => {
    delete process.env.VERCEL_OIDC_TOKEN;
    const { syncAutomationSchedules } = await import("./automation-schedules");
    const result = await syncAutomationSchedules(SETTINGS);
    expect(result).toEqual({ ok: true, synced: false, warnings: [] });
    expect(calls.create).toHaveLength(0);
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
    });
  });

  it("deletes the schedule when a module is disabled", async () => {
    const { syncAutomationSchedules } = await import("./automation-schedules");
    const result = await syncAutomationSchedules({
      ...SETTINGS,
      career: { enabled: false, time: "05:05" },
    });

    expect(result.ok).toBe(true);
    expect(calls.delete).toEqual([{ name: "telebot-career-collection" }]);
    expect(calls.create.map((entry) => entry.name)).not.toContain("telebot-career-collection");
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
