import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createSession } from "@/core/dashboard";
import { createFakeQueryClient } from "@/core/db/testing/fake-query-client";

/**
 * The operational snapshot carries raw run/delivery/source detail, so it is a
 * private endpoint: same session guard as the settings API, never cacheable, and
 * never available when the dashboard is unconfigured.
 */

const holder = vi.hoisted(() => ({
  db: null as null | ReturnType<
    typeof import("@/core/db/testing/fake-query-client").createFakeQueryClient
  >,
}));

vi.mock("@/core/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/core/db")>();
  return {
    ...actual,
    getQueryClient: () =>
      holder.db
        ? { ok: true as const, data: holder.db.client }
        : {
            ok: false as const,
            error: { message: "database_not_configured", code: "database_not_configured" },
          },
  };
});

const SECRET = "s".repeat(32);
const PASSWORD = "a-long-owner-password";
const ORIGINAL = { ...process.env };

function restoreEnv(): void {
  for (const key of Object.keys(process.env)) {
    if (!(key in ORIGINAL)) delete process.env[key];
  }
  Object.assign(process.env, ORIGINAL);
}

async function configure(): Promise<void> {
  process.env.DASHBOARD_PASSWORD = PASSWORD;
  process.env.DASHBOARD_SESSION_SECRET = SECRET;
  process.env.TELEGRAM_OWNER_CHAT_ID = "4242";
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  const { resetConfigCache } = await import("@/core/config/env");
  resetConfigCache();
}

function makeRequest(cookie: string | null): Request {
  const headers: Record<string, string> = {};
  if (cookie !== null) headers.cookie = cookie;
  return new Request("http://localhost:3000/api/dashboard/status", { headers });
}

beforeEach(async () => {
  restoreEnv();
  holder.db = createFakeQueryClient({});
  await configure();
});

afterEach(() => {
  restoreEnv();
  holder.db = null;
});

describe("GET /api/dashboard/status", () => {
  it("refuses without a session cookie", async () => {
    const { GET } = await import("./route");
    const response = await GET(makeRequest(null));

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ ok: false, error: "unauthorized" });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("refuses when the dashboard is not configured", async () => {
    delete process.env.DASHBOARD_PASSWORD;
    const { resetConfigCache } = await import("@/core/config/env");
    resetConfigCache();

    const { GET } = await import("./route");
    const response = await GET(makeRequest(`oc_session=${createSession(SECRET).token}`));

    expect(response.status).toBe(503);
  });

  it("returns the real status for a signed-in owner, with no cache", async () => {
    const { GET } = await import("./route");
    const response = await GET(makeRequest(`oc_session=${createSession(SECRET).token}`));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(body).toMatchObject({
      ok: true,
      telegramConfigured: false,
      degraded: { collection: false, delivery: false, sources: false },
    });
    // Empty database: nothing is claimed as working.
    expect(body.collection).toHaveLength(3);
    expect(body.collection.every((entry: { state: string }) => entry.state === "never_run")).toBe(
      true,
    );
    expect(body.delivery.every((entry: { state: string }) => entry.state === "never_delivered")).toBe(
      true,
    );
    expect(body.sources.length).toBeGreaterThan(0);
    expect(
      body.sources.every((entry: { state: string }) => entry.state === "not_checked"),
    ).toBe(true);
  });

  it("reports a missing database instead of inventing a status", async () => {
    holder.db = null;
    const { GET } = await import("./route");
    const response = await GET(makeRequest(`oc_session=${createSession(SECRET).token}`));

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ ok: false, error: "database_not_configured" });
  });
});
