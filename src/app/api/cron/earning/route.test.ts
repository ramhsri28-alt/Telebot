import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { resetConfigCache } from "@/core/config/env";

/**
 * Route-level contract: authorisation only. Collection, persistence and delivery
 * are exercised against a fake database in
 * `src/modules/earning-opportunities/pipeline.test.ts` — this file proves the
 * endpoint fails closed, which needs no database.
 */

const ORIGINAL = { ...process.env };

function resetEnv(): void {
  for (const key of Object.keys(process.env)) {
    if (!(key in ORIGINAL)) delete process.env[key];
  }
  Object.assign(process.env, ORIGINAL);
  resetConfigCache();
}

beforeEach(() => {
  resetEnv();
  delete process.env.CRON_SECRET;
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  resetConfigCache();
});

afterEach(() => {
  resetEnv();
});

describe("GET /api/cron/earning — authorisation", () => {
  it("refuses to run when no cron secret is configured", async () => {
    const { GET } = await import("./route");

    const response = await GET(new Request("http://localhost:3000/api/cron/earning"));

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ ok: false, error: "cron_not_configured" });
  });

  it("rejects a wrong bearer token", async () => {
    process.env.CRON_SECRET = "a".repeat(40);
    resetConfigCache();
    const { GET } = await import("./route");

    const response = await GET(
      new Request("http://localhost:3000/api/cron/earning", {
        headers: { authorization: "Bearer not-the-secret" },
      }),
    );

    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ ok: false, error: "unauthorized" });
  });

  it("rejects a missing authorization header", async () => {
    process.env.CRON_SECRET = "a".repeat(40);
    resetConfigCache();
    const { GET } = await import("./route");

    const response = await GET(new Request("http://localhost:3000/api/cron/earning"));

    expect(response.status).toBe(401);
  });

  it("refuses to run without a configured database", async () => {
    process.env.CRON_SECRET = "a".repeat(40);
    resetConfigCache();
    const { GET } = await import("./route");

    const response = await GET(
      new Request("http://localhost:3000/api/cron/earning", {
        headers: { authorization: `Bearer ${"a".repeat(40)}` },
      }),
    );

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ ok: false, error: "database_not_configured" });
  });
});
