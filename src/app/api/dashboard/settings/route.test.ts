import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createSession } from "@/core/dashboard";
import { createFakeQueryClient } from "@/core/db/testing/fake-query-client";

/**
 * Settings API contract: it is private, it validates, and what it saves is what the
 * next read returns.
 *
 * The database client is replaced by the port double so the route can be exercised
 * without Supabase, exactly as the cron routes are tested elsewhere. What is *not*
 * stubbed: config parsing, session verification, validation and the repositories.
 */

const holder = vi.hoisted(() => ({
  db: null as null | ReturnType<typeof import("@/core/db/testing/fake-query-client").createFakeQueryClient>,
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

const VALID = {
  age: 17,
  country: "NP",
  payoutMethods: [] as string[],
  notificationsEnabled: true,
  deliveriesPerDay: 1,
  deliveryTimes: ["06:00"],
};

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

function cookieFor(secret = SECRET): string {
  // Signature is computed with node:crypto inside the app's own helper.
  return `oc_session=${createSession(secret).token}`;
}

function makeRequest(init: {
  method: "GET" | "PATCH";
  body?: unknown;
  cookie?: string | null;
}): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (init.cookie !== null) headers.cookie = init.cookie ?? cookieFor();
  return new Request("http://localhost:3000/api/dashboard/settings", {
    method: init.method,
    headers,
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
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

describe("GET /api/dashboard/settings", () => {
  it("refuses without a session cookie", async () => {
    const { GET } = await import("./route");
    const response = await GET(makeRequest({ method: "GET", cookie: null }));

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ ok: false, error: "unauthorized" });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("refuses a tampered session cookie", async () => {
    const { GET } = await import("./route");
    const response = await GET(
      makeRequest({ method: "GET", cookie: "oc_session=9999999999999." + "0".repeat(64) }),
    );

    expect(response.status).toBe(401);
  });

  it("refuses when the dashboard is not configured, even with a cookie", async () => {
    delete process.env.DASHBOARD_PASSWORD;
    const { resetConfigCache } = await import("@/core/config/env");
    resetConfigCache();

    const { GET } = await import("./route");
    const response = await GET(makeRequest({ method: "GET" }));

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: "dashboard_not_configured" });
  });

  it("returns the defaults before anything is saved", async () => {
    const { GET } = await import("./route");
    const response = await GET(makeRequest({ method: "GET" }));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      ok: true,
      settings: { age: 17, country: "NP", deliveryTimes: ["06:00"], deliveriesPerDay: 1 },
      modules: { earning: true, career: true, news: true },
      ownerChatConfigured: true,
    });
    expect(body.timezone).toBe("Asia/Kathmandu");
  });
});

describe("PATCH /api/dashboard/settings", () => {
  it("saves an age change from 17 to 18 and returns the stored value", async () => {
    const { PATCH, GET } = await import("./route");

    const saved = await PATCH(
      makeRequest({ method: "PATCH", body: { settings: { ...VALID, age: 18 } } }),
    );
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({
      ok: true,
      settings: { age: 18 },
      eligibility: { checked: 0, changed: 0 },
      ownerChatConfigured: true,
      // Collection defaults (05:00/05:05/05:15) precede the 06:00 delivery.
      warnings: [],
    });

    const reloaded = await GET(makeRequest({ method: "GET" }));
    expect(await reloaded.json()).toMatchObject({ settings: { age: 18 } });
  });

  it("saves a delivery change from 06:00 to 05:00 and reloads it", async () => {
    const { PATCH, GET } = await import("./route");

    const saved = await PATCH(
      makeRequest({ method: "PATCH", body: { settings: { ...VALID, deliveryTimes: ["05:00"] } } }),
    );
    expect(saved.status).toBe(200);

    const reloaded = await GET(makeRequest({ method: "GET" }));
    expect(await reloaded.json()).toMatchObject({ settings: { deliveryTimes: ["05:00"] } });
  });

  it("saves twice-daily delivery and its module preferences", async () => {
    const { PATCH, GET } = await import("./route");

    const saved = await PATCH(
      makeRequest({
        method: "PATCH",
        body: {
          settings: { ...VALID, deliveriesPerDay: 2, deliveryTimes: ["05:00", "18:00"] },
          modules: { earning: true, career: false },
        },
      }),
    );
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({
      settings: { deliveriesPerDay: 2, deliveryTimes: ["05:00", "18:00"] },
      modules: { career: false },
      // Moving the first delivery to 05:00 makes every default collection time
      // (05:00/05:05/05:15) simultaneous with or later than delivery: advisory
      // warnings, but the save still succeeds and the values are kept.
      warnings: [
        "collection_not_before_delivery:earning",
        "collection_not_before_delivery:career",
        "collection_not_before_delivery:news",
      ],
    });

    const reloaded = await GET(makeRequest({ method: "GET" }));
    expect(await reloaded.json()).toMatchObject({
      settings: { deliveriesPerDay: 2, deliveryTimes: ["05:00", "18:00"] },
      modules: { career: false },
    });
  });

  it("rejects invalid settings with 400 and stores nothing", async () => {
    const { PATCH } = await import("./route");

    const response = await PATCH(
      makeRequest({ method: "PATCH", body: { settings: { ...VALID, age: 12 } } }),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ ok: false, error: "invalid_settings" });

    expect(holder.db?.rows("owner_settings")).toHaveLength(0);
  });

  it("rejects an inconsistent schedule with 400", async () => {
    const { PATCH } = await import("./route");

    const response = await PATCH(
      makeRequest({
        method: "PATCH",
        body: { settings: { ...VALID, deliveriesPerDay: 1, deliveryTimes: ["05:00", "18:00"] } },
      }),
    );
    expect(response.status).toBe(400);
  });

  it("refuses a write without a session", async () => {
    const { PATCH } = await import("./route");

    const response = await PATCH(
      makeRequest({ method: "PATCH", cookie: null, body: { settings: { ...VALID, age: 18 } } }),
    );
    expect(response.status).toBe(401);
    expect(holder.db?.rows("owner_settings")).toHaveLength(0);
  });

  it("reports 503 rather than writing when the database is not configured", async () => {
    holder.db = null;
    const { PATCH } = await import("./route");

    const response = await PATCH(
      makeRequest({ method: "PATCH", body: { settings: { ...VALID, age: 18 } } }),
    );
    expect(response.status).toBe(503);
  });
});
