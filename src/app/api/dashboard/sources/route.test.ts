import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createSession } from "@/core/dashboard";
import { createFakeQueryClient } from "@/core/db/testing/fake-query-client";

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

function restoreEnv(): void {
  for (const key of Object.keys(process.env)) {
    if (!(key in ORIGINAL)) delete process.env[key];
  }
  Object.assign(process.env, ORIGINAL);
}

async function configure(): Promise<void> {
  process.env.DASHBOARD_PASSWORD = PASSWORD;
  process.env.DASHBOARD_SESSION_SECRET = SECRET;
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  const { resetConfigCache } = await import("@/core/config/env");
  resetConfigCache();
}

function makeRequest(init: {
  method: "GET" | "POST" | "PATCH";
  url?: string;
  body?: unknown;
  cookie?: string | null;
}): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (init.cookie !== null) {
    headers.cookie = init.cookie ?? `oc_session=${createSession(SECRET).token}`;
  }
  return new Request(init.url ?? "http://localhost:3000/api/dashboard/sources", {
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

const VALID_SOURCE = {
  module: "news",
  name: "Owner feed",
  url: "https://owner.example/feed.xml",
  kind: "rss",
  trust: 60,
  fetchOrder: 20,
  categoryHint: "nepal",
};

describe("dashboard source API", () => {
  it("refuses every unauthenticated request with 401", async () => {
    const list = await import("./route");
    const test = await import("./test/route");
    const responses = await Promise.all([
      list.GET(makeRequest({ method: "GET", cookie: null })),
      list.POST(makeRequest({ method: "POST", cookie: null, body: VALID_SOURCE })),
      list.PATCH(makeRequest({ method: "PATCH", cookie: null, body: { id: "x", isEnabled: false } })),
      test.POST(
        makeRequest({
          method: "POST",
          url: "http://localhost:3000/api/dashboard/sources/test",
          cookie: null,
          body: { id: "x" },
        }),
      ),
    ]);
    for (const response of responses) {
      expect(response?.status).toBe(401);
      expect(response?.headers.get("cache-control")).toBe("no-store");
    }
    expect(holder.db?.rows("sources")).toHaveLength(0);
  });

  it("rejects unsupported modules and private URLs with clear errors", async () => {
    const { POST } = await import("./route");
    const badModule = await POST(makeRequest({ method: "POST", body: { ...VALID_SOURCE, module: "career" } }));
    expect(badModule?.status).toBe(400);
    expect(await badModule?.json()).toMatchObject({ error: "invalid_module" });

    const privateUrl = await POST(
      makeRequest({ method: "POST", body: { ...VALID_SOURCE, url: "http://127.0.0.1/feed" } }),
    );
    expect(privateUrl?.status).toBe(400);
    expect(await privateUrl?.json()).toMatchObject({ error: "blocked_address" });
  });

  it("lists, adds, pauses and archives sources, keeping duplicate URLs out", async () => {
    const { GET, POST, PATCH } = await import("./route");

    const added = await POST(makeRequest({ method: "POST", body: VALID_SOURCE }));
    expect(added?.status).toBe(201);
    const addedBody = (await added?.json()) as { source: { id: string; is_owner_added: boolean; is_enabled: boolean } };
    expect(addedBody.source).toMatchObject({ is_owner_added: true, is_enabled: true });

    const duplicate = await POST(makeRequest({ method: "POST", body: VALID_SOURCE }));
    expect(duplicate?.status).toBe(409);
    expect(await duplicate?.json()).toMatchObject({ error: "duplicate_source_url" });

    const paused = await PATCH(
      makeRequest({ method: "PATCH", body: { id: addedBody.source.id, isEnabled: false, trust: 33, fetchOrder: 5 } }),
    );
    expect(paused?.status).toBe(200);

    const listed = await GET(makeRequest({ method: "GET" }));
    const listBody = (await listed?.json()) as { sources: { id: string; is_enabled: boolean; trust: number; fetch_order: number }[] };
    expect(listBody.sources).toHaveLength(1);
    expect(listBody.sources[0]).toMatchObject({ is_enabled: false, trust: 33, fetch_order: 5 });

    const archived = await PATCH(
      makeRequest({ method: "PATCH", body: { id: addedBody.source.id, archive: true } }),
    );
    expect(archived?.status).toBe(200);
    const after = (await archived?.json()) as { source: { archived_at: string | null; is_enabled: boolean } };
    expect(after.source.archived_at).toBeTruthy();
    expect(after.source.is_enabled).toBe(false);
    expect(holder.db?.rows("sources")).toHaveLength(1);
  });
});
