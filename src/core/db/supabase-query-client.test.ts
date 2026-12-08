import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createSupabaseQueryClient } from "./supabase-query-client";

/**
 * Regression tests for a production-only failure.
 *
 * `client.from(table)` returns a PostgrestQueryBuilder, which exposes `select`,
 * `insert`, `update` and `upsert` but **no** filter methods — `eq`, `is`, `in`
 * and friends only exist on the filter builder returned by those statements.
 * Applying filters to the bare builder therefore throws
 * `TypeError: c.eq is not a function` at runtime and returns a 500, which is
 * what broke `/api/dashboard/login` in production.
 *
 * The in-memory fake client accepts filters on its own table builder, so unit
 * tests against it can never catch this. These tests use the real
 * `@supabase/supabase-js` client with `fetch` stubbed out.
 */

const requests: Array<{ url: string; method: string }> = [];

function stubFetch(rows: unknown[], total = rows.length) {
  vi.stubGlobal("fetch", async (input: unknown, init?: { method?: string }) => {
    requests.push({ url: String(input), method: init?.method ?? "GET" });
    return new Response(JSON.stringify(rows), {
      status: 200,
      headers: {
        "content-type": "application/json",
        "content-range": `0-${Math.max(total - 1, 0)}/${total}`,
      },
    });
  });
}

function client() {
  return createSupabaseQueryClient({
    url: "https://example.supabase.co",
    serviceRoleKey: "test-service-role-key",
  });
}

beforeEach(() => {
  requests.length = 0;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("createSupabaseQueryClient", () => {
  it("counts with filters instead of throwing on the bare builder", async () => {
    stubFetch([], 0);

    const result = await client()
      .table("dashboard_login_attempts")
      .count({
        filters: [
          { column: "lock_key", op: "eq", value: "abc123" },
          { column: "succeeded", op: "eq", value: false },
          { column: "created_at", op: "gte", value: "2026-12-08T00:00:00.000Z" },
        ],
      });

    expect(result.ok).toBe(true);
    expect(result.ok ? result.data : -1).toBe(0);

    const url = requests[0]?.url ?? "";
    expect(url).toContain("lock_key=eq.abc123");
    expect(url).toContain("succeeded=eq.false");
    expect(url).toContain("created_at=gte.");
  });

  it("selects with filters and ordering", async () => {
    stubFetch([{ id: 1 }], 1);

    const result = await client()
      .table<{ id: number }>("sources")
      .select({
        filters: [{ column: "is_enabled", op: "eq", value: true }],
        order: [{ column: "created_at", ascending: false }],
        limit: 5,
      });

    expect(result.ok).toBe(true);
    expect(result.ok ? result.data : []).toEqual([{ id: 1 }]);

    const url = requests[0]?.url ?? "";
    expect(url).toContain("is_enabled=eq.true");
    expect(url).toContain("order=created_at.desc");
    expect(url).toContain("limit=5");
  });

  it("updates with filters", async () => {
    stubFetch([{ id: 1, name: "changed" }], 1);

    const result = await client()
      .table<{ id: number; name: string }>("sources")
      .update({ name: "changed" }, [{ column: "id", op: "eq", value: 1 }]);

    expect(result.ok).toBe(true);

    const request = requests[0];
    expect(request?.method).toBe("PATCH");
    expect(request?.url ?? "").toContain("id=eq.1");
  });

  it("short-circuits an empty `in` filter without calling the network", async () => {
    stubFetch([], 0);

    const result = await client()
      .table<{ id: number }>("items")
      .select({ filters: [{ column: "id", op: "in", value: [] }] });

    expect(result.ok).toBe(true);
    expect(result.ok ? result.data : null).toEqual([]);
    expect(requests).toHaveLength(0);
  });
});
