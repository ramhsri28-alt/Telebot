import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (message: { payload?: unknown; name: string }) => Promise<void>;

const captured = vi.hoisted(() => ({
  handler: null as Handler | null,
  options: null as { retry?: unknown } | null,
}));

const deliverRoute = vi.hoisted(() =>
  vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 })),
);

vi.mock("server-only", () => ({}));

vi.mock("@vercel/queue", () => ({
  handleCallback: (handler: Handler, options?: { retry?: unknown }) => {
    captured.handler = handler;
    captured.options = options ?? null;
    return handler;
  },
}));

vi.mock("@/app/api/cron/deliver/route", () => ({ GET: deliverRoute }));

const ORIGINAL = { ...process.env };

beforeEach(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in ORIGINAL)) delete process.env[key];
  }
  Object.assign(process.env, ORIGINAL);
  process.env.CRON_SECRET = "c".repeat(40);
  delete process.env.VERCEL;
  delete process.env.VERCEL_ENV;
  deliverRoute.mockClear();
});

afterEach(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in ORIGINAL)) delete process.env[key];
  }
  Object.assign(process.env, ORIGINAL);
});

const MESSAGE = { name: "telebot-delivery-slot-1", payload: { kind: "delivery", slot: 0 } };

async function dispatch(message: { payload?: unknown; name: string }): Promise<void> {
  await import("./route");
  if (!captured.handler) throw new Error("queue handler was not registered");
  await captured.handler(message);
}

describe("delivery queue consumer", () => {
  it("runs the delivery sweeper with the shared retry policy", async () => {
    await dispatch(MESSAGE);

    expect(deliverRoute).toHaveBeenCalledTimes(1);
    expect(typeof captured.options?.retry).toBe("function");
  });

  it("does nothing from a preview deployment", async () => {
    process.env.VERCEL = "1";
    process.env.VERCEL_ENV = "preview";

    await expect(dispatch(MESSAGE)).resolves.toBeUndefined();
    expect(deliverRoute).not.toHaveBeenCalled();
  });

  it("does nothing from a Vercel development deployment", async () => {
    process.env.VERCEL = "1";
    process.env.VERCEL_ENV = "development";

    await expect(dispatch(MESSAGE)).resolves.toBeUndefined();
    expect(deliverRoute).not.toHaveBeenCalled();
  });

  it("acknowledges an unknown kind", async () => {
    await expect(
      dispatch({ name: "telebot-delivery-slot-1", payload: { kind: "digest" } }),
    ).resolves.toBeUndefined();

    expect(deliverRoute).not.toHaveBeenCalled();
  });
});
