import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createSession } from "@/core/dashboard";
import { createFakeQueryClient } from "@/core/db/testing/fake-query-client";

const holder = vi.hoisted(() => ({
  db: null as null | ReturnType<typeof import("@/core/db/testing/fake-query-client").createFakeQueryClient>,
  available: true,
}));

vi.mock("@/core/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/core/db")>();
  return {
    ...actual,
    getQueryClient: () =>
      holder.available && holder.db
        ? { ok: true as const, data: holder.db.client }
        : {
            ok: false as const,
            error: { message: "database_not_configured", code: "database_not_configured" },
          },
  };
});

const SECRET = "s".repeat(32);
const ORIGINAL = { ...process.env };

function restoreEnv(): void {
  for (const key of Object.keys(process.env)) {
    if (!(key in ORIGINAL)) delete process.env[key];
  }
  Object.assign(process.env, ORIGINAL);
}

function request(cookie?: string | null): Request {
  const headers: Record<string, string> = {};
  if (cookie !== null) headers.cookie = cookie ?? `oc_session=${createSession(SECRET).token}`;
  return new Request("http://localhost:3000/api/news", { headers });
}

beforeEach(async () => {
  restoreEnv();
  holder.available = true;
  holder.db = createFakeQueryClient({ news_briefs: [] });
  process.env.DASHBOARD_PASSWORD = "a-long-owner-password";
  process.env.DASHBOARD_SESSION_SECRET = SECRET;
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  const { resetConfigCache } = await import("@/core/config/env");
  resetConfigCache();
});

afterEach(() => {
  restoreEnv();
  holder.db = null;
});

describe("GET /api/news", () => {
  it("refuses without a dashboard session", async () => {
    const { GET } = await import("./route");
    const response = await GET(request(null));

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ ok: false, error: "unauthorized" });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("returns the latest brief to the signed-in owner", async () => {
    const { GET } = await import("./route");
    const response = await GET(request());

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, brief: null });
  });

  it("reports a missing database instead of exposing data", async () => {
    holder.available = false;
    const { GET } = await import("./route");
    const response = await GET(request());

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ ok: false, error: "database_not_configured" });
  });
});
