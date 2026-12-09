import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (
  message: { payload?: unknown; name: string },
  metadata?: { messageId?: string; deliveryCount?: number },
) => Promise<void>;

const captured = vi.hoisted(() => ({
  handler: null as Handler | null,
  options: null as { retry?: unknown } | null,
}));

const routes = vi.hoisted(() => ({
  earning: vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 })),
  career: vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 })),
  news: vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 })),
}));

vi.mock("server-only", () => ({}));

vi.mock("@vercel/queue", () => ({
  handleCallback: (handler: Handler, options?: { retry?: unknown }) => {
    captured.handler = handler;
    captured.options = options ?? null;
    return handler;
  },
}));

vi.mock("@/app/api/cron/earning/route", () => ({ GET: routes.earning }));
vi.mock("@/app/api/cron/career/route", () => ({ GET: routes.career }));
vi.mock("@/app/api/cron/news/route", () => ({ GET: routes.news }));

const ORIGINAL = { ...process.env };

beforeEach(async () => {
  for (const key of Object.keys(process.env)) {
    if (!(key in ORIGINAL)) delete process.env[key];
  }
  Object.assign(process.env, ORIGINAL);
  process.env.CRON_SECRET = "c".repeat(40);
  delete process.env.VERCEL;
  delete process.env.VERCEL_ENV;
  routes.earning.mockClear();
  routes.career.mockClear();
  routes.news.mockClear();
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

/** Every route that must stay untouched when a message is acknowledged. */
function expectNoCollection(): void {
  expect(routes.earning).not.toHaveBeenCalled();
  expect(routes.career).not.toHaveBeenCalled();
  expect(routes.news).not.toHaveBeenCalled();
}

describe("automation queue consumer", () => {
  it("registers a retry policy from the shared module", async () => {
    await import("./route");
    expect(typeof captured.options?.retry).toBe("function");
  });

  it("routes an explicit module payload", async () => {
    await dispatch({ name: "queue-job", payload: { module: "career", kind: "collection" } });

    expect(routes.career).toHaveBeenCalledTimes(1);
    expect(routes.earning).not.toHaveBeenCalled();
    expect(routes.news).not.toHaveBeenCalled();
  });

  it.each([
    ["telebot-earning-collection", "earning"],
    ["telebot-career-collection", "career"],
    ["telebot-news-collection", "news"],
  ] as const)("routes the recognised schedule name %s to %s", async (name, module) => {
    await dispatch({ name });

    expect(routes[module]).toHaveBeenCalledTimes(1);
  });

  it("acknowledges an explicit unknown module and starts no collection", async () => {
    await expect(
      dispatch({ name: "telebot-loksewa-collection", payload: { module: "loksewa" } }),
    ).resolves.toBeUndefined();

    expectNoCollection();
  });

  it("acknowledges an unknown schedule name with no module payload", async () => {
    await expect(dispatch({ name: "telebot-loksewa-collection" })).resolves.toBeUndefined();
    await expect(dispatch({ name: "some-other-schedule" })).resolves.toBeUndefined();

    expectNoCollection();
  });

  it("acknowledges an unknown schedule name with an invalid module payload", async () => {
    await expect(
      dispatch({ name: "some-other-schedule", payload: { module: "digest" } }),
    ).resolves.toBeUndefined();

    expectNoCollection();
  });

  it("acknowledges a malformed payload", async () => {
    await expect(dispatch({ name: "telebot-news-collection", payload: 42 })).resolves.toBeUndefined();
    await expect(
      dispatch({ name: "telebot-news-collection", payload: { module: 42 } }),
    ).resolves.toBeUndefined();

    expectNoCollection();
  });

  it("acknowledges a kind this consumer does not handle", async () => {
    await expect(
      dispatch({ name: "telebot-career-collection", payload: { kind: "digest" } }),
    ).resolves.toBeUndefined();

    expectNoCollection();
  });

  it("runs no collection from a preview deployment", async () => {
    process.env.VERCEL = "1";
    process.env.VERCEL_ENV = "preview";

    await expect(
      dispatch({ name: "telebot-career-collection", payload: { module: "career" } }),
    ).resolves.toBeUndefined();

    expectNoCollection();
  });

  it("throws a real collection failure so the queue retries it", async () => {
    routes.career.mockResolvedValueOnce(new Response("boom", { status: 500 }));

    await expect(
      dispatch({ name: "telebot-career-collection", payload: { module: "career" } }),
    ).rejects.toThrow(/career_collection_failed:500/);
  });
});
