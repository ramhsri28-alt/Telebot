import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (
  message: { payload?: { module?: string; kind?: string }; name: string },
  metadata?: { messageId?: string },
) => Promise<void>;

const captured = vi.hoisted(() => ({ handler: null as Handler | null }));

vi.mock("server-only", () => ({}));

vi.mock("@vercel/queue", () => ({
  handleCallback: (handler: Handler) => {
    captured.handler = handler;
    return handler;
  },
}));

const ORIGINAL = { ...process.env };

beforeEach(async () => {
  for (const key of Object.keys(process.env)) {
    if (!(key in ORIGINAL)) delete process.env[key];
  }
  Object.assign(process.env, ORIGINAL);
  process.env.CRON_SECRET = "c".repeat(40);
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  const { resetConfigCache } = await import("@/core/config/env");
  resetConfigCache();
});

afterEach(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in ORIGINAL)) delete process.env[key];
  }
  Object.assign(process.env, ORIGINAL);
});

async function dispatch(message: Parameters<Handler>[0]): Promise<void> {
  await import("./route");
  if (!captured.handler) throw new Error("queue handler was not registered");
  await captured.handler(message);
}

describe("automation queue consumer", () => {
  it("routes a career payload to the career collection route", async () => {
    await expect(
      dispatch({ name: "queue-job", payload: { module: "career", kind: "collection" } }),
    ).rejects.toThrow(/career_collection_failed:503/);
  });

  it("routes a news payload to the news collection route", async () => {
    await expect(
      dispatch({ name: "queue-job", payload: { module: "news", kind: "collection" } }),
    ).rejects.toThrow(/news_collection_failed:503/);
  });

  it("acknowledges a module that no longer exists instead of retrying it", async () => {
    // A throw would retry a message that can never succeed until it expires.
    await expect(
      dispatch({ name: "telebot-loksewa-collection", payload: { module: "loksewa" } }),
    ).resolves.toBeUndefined();
  });

  it("acknowledges a kind this consumer does not handle", async () => {
    await expect(
      dispatch({ name: "telebot-career-collection", payload: { module: "career", kind: "digest" } }),
    ).resolves.toBeUndefined();
  });
});
