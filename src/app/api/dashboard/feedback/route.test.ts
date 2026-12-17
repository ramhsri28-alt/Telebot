import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createSession } from "@/core/dashboard";
import { createFakeQueryClient } from "@/core/db/testing/fake-query-client";
import { makeItem, makeMembership, TEST_NOW } from "@/core/telegram/testing";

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
        : { ok: false as const, error: { message: "database_not_configured", code: "database_not_configured" } },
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

function makeRequest(init: { method: "GET" | "POST"; body?: unknown; cookie?: string | null }): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (init.cookie !== null) headers.cookie = init.cookie ?? `oc_session=${createSession(SECRET).token}`;
  return new Request("http://localhost:3000/api/dashboard/feedback", {
    method: init.method,
    headers,
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
}

beforeEach(async () => {
  restoreEnv();
  const item = makeItem({ title: "Dashboard feedback item" });
  holder.db = createFakeQueryClient(
    {
      items: [{ ...item }],
      item_modules: [{ ...makeMembership({ item_id: item.id, module: "earning" }) }],
    },
    { now: () => TEST_NOW },
  );
  await configure();
});

afterEach(() => {
  restoreEnv();
  holder.db = null;
});

describe("dashboard feedback API", () => {
  it("refuses unauthenticated GET and POST with 401", async () => {
    const { GET, POST } = await import("./route");
    const get = await GET(makeRequest({ method: "GET", cookie: null }));
    const post = await POST(
      makeRequest({
        method: "POST",
        cookie: null,
        body: { itemId: "00000000-0000-4000-8000-000000000001", module: "earning", verdict: "useful" },
      }),
    );
    expect(get?.status).toBe(401);
    expect(post?.status).toBe(401);
    expect(holder.db?.rows("item_feedback")).toHaveLength(0);
  });

  it("saves dashboard feedback for the configured owner chat and is safe on repeats", async () => {
    const { GET, POST } = await import("./route");
    const itemId = holder.db?.rows("items")[0]?.id as string;
    const first = await POST(
      makeRequest({ method: "POST", body: { itemId, module: "earning", verdict: "useful" } }),
    );
    expect(first?.status).toBe(200);
    const second = await POST(
      makeRequest({ method: "POST", body: { itemId, module: "earning", verdict: "expired" } }),
    );
    expect(second?.status).toBe(200);
    expect(holder.db?.rows("item_feedback")).toHaveLength(1);
    expect(holder.db?.rows("item_feedback")[0]).toMatchObject({ chat_id: 4242, verdict: "expired" });

    const listed = await GET(makeRequest({ method: "GET" }));
    const body = (await listed?.json()) as { feedback: { verdict: string }[] };
    expect(body.feedback[0]?.verdict).toBe("expired");
  });

  it("rejects invalid verdicts and modules with 400", async () => {
    const { POST } = await import("./route");
    const itemId = holder.db?.rows("items")[0]?.id as string;
    const badVerdict = await POST(
      makeRequest({ method: "POST", body: { itemId, module: "earning", verdict: "meh" } }),
    );
    expect(badVerdict?.status).toBe(400);
    const badModule = await POST(
      makeRequest({ method: "POST", body: { itemId, module: "loksewa", verdict: "useful" } }),
    );
    expect(badModule?.status).toBe(400);
  });
});
