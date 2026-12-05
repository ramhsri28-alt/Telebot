import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createFakeQueryClient } from "@/core/db/testing/fake-query-client";

/**
 * Login contract: the right password issues a signed HttpOnly cookie, the wrong one
 * does not, and repeated failures are throttled through the database (not memory,
 * which a serverless instance cannot share).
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

function restoreEnv(): void {
  for (const key of Object.keys(process.env)) {
    if (!(key in ORIGINAL)) delete process.env[key];
  }
  Object.assign(process.env, ORIGINAL);
}

function formRequest(password: string): Request {
  return new Request("http://localhost:3000/api/dashboard/login", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "x-forwarded-for": "203.0.113.7",
    },
    body: new URLSearchParams({ password }).toString(),
  });
}

beforeEach(async () => {
  restoreEnv();
  holder.db = createFakeQueryClient({});
  process.env.DASHBOARD_PASSWORD = PASSWORD;
  process.env.DASHBOARD_SESSION_SECRET = SECRET;
  const { resetConfigCache } = await import("@/core/config/env");
  resetConfigCache();
});

afterEach(() => {
  restoreEnv();
  holder.db = null;
});

describe("POST /api/dashboard/login", () => {
  it("issues a signed HttpOnly session for the owner password", async () => {
    const { POST } = await import("./route");
    const response = await POST(formRequest(PASSWORD));

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toContain("/dashboard");
    expect(response.headers.get("cache-control")).toBe("no-store");

    const cookie = response.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("oc_session=");
    expect(cookie.toLowerCase()).toContain("httponly");
    expect(cookie.toLowerCase()).toContain("samesite=lax");
    expect(cookie).not.toContain(PASSWORD);

    expect(holder.db?.rows("dashboard_login_attempts")[0]).toMatchObject({ succeeded: true });
  });

  it("rejects a wrong password without a cookie", async () => {
    const { POST } = await import("./route");
    const response = await POST(formRequest("not-the-password"));

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toContain("error=invalid");
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(holder.db?.rows("dashboard_login_attempts")[0]).toMatchObject({ succeeded: false });
  });

  it("throttles after five failures", async () => {
    const { POST } = await import("./route");

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await POST(formRequest("wrong-password"));
      expect(response.status).toBe(303);
    }

    const throttled = await POST(formRequest(PASSWORD));
    expect(throttled.status).toBe(429);
    expect(throttled.headers.get("location")).toContain("error=throttled");
    expect(throttled.headers.get("set-cookie")).toBeNull();
  });

  it("does not throttle another address", async () => {
    const { POST } = await import("./route");
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await POST(formRequest("wrong-password"));
    }

    const otherAddress = new Request("http://localhost:3000/api/dashboard/login", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-forwarded-for": "198.51.100.9",
      },
      body: new URLSearchParams({ password: PASSWORD }).toString(),
    });

    expect((await POST(otherAddress)).status).toBe(303);
  });

  it("refuses when the dashboard is not configured", async () => {
    delete process.env.DASHBOARD_SESSION_SECRET;
    const { resetConfigCache } = await import("@/core/config/env");
    resetConfigCache();

    const { POST } = await import("./route");
    const response = await POST(formRequest(PASSWORD));

    expect(response.status).toBe(503);
    expect(response.headers.get("set-cookie")).toBeNull();
  });
});
