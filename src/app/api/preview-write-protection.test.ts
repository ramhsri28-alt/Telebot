import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createSession } from "@/core/dashboard";
import { resetConfigCache } from "@/core/config/env";

/**
 * Preview and development deployments share the production environment variables,
 * so every privileged entry point must refuse them before it touches the shared
 * Supabase database, sends a Telegram message or moves a schedule.
 *
 * These tests hold a valid session and a valid secret on purpose: authorisation is
 * not the reason the request is refused.
 */

const CRON_SECRET = "s".repeat(40);
const SESSION_SECRET = "m".repeat(40);
const DASHBOARD_PASSWORD = "p".repeat(12);
const BOT_TOKEN = "123456:abcdefghijklmnopqrstuvwxyz";
const WEBHOOK_SECRET = "webhook-secret-value";

const ORIGINAL = { ...process.env };

function applyEnv(values: Record<string, string | undefined>): void {
  for (const key of Object.keys(process.env)) {
    if (!(key in ORIGINAL)) delete process.env[key];
  }
  Object.assign(process.env, ORIGINAL, values);
  resetConfigCache();
}

function preview(): void {
  applyEnv({
    VERCEL: "1",
    VERCEL_ENV: "preview",
    CRON_SECRET,
    DASHBOARD_PASSWORD,
    DASHBOARD_SESSION_SECRET: SESSION_SECRET,
    TELEGRAM_BOT_TOKEN: BOT_TOKEN,
    TELEGRAM_WEBHOOK_SECRET: WEBHOOK_SECRET,
    // Present, so the refusal cannot be explained by a missing database.
    SUPABASE_URL: "https://example.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "k".repeat(40),
  });
}

function sessionCookie(): string {
  return `oc_session=${createSession(SESSION_SECRET).token}`;
}

beforeEach(() => {
  preview();
});

afterEach(() => {
  applyEnv({});
});

describe("dashboard settings save on a preview deployment", () => {
  it("is refused with 403 and never claims a save", async () => {
    const { PATCH } = await import("./dashboard/settings/route");

    const response = await PATCH(
      new Request("http://preview.local/api/dashboard/settings", {
        method: "PATCH",
        headers: { cookie: sessionCookie(), "content-type": "application/json" },
        body: JSON.stringify({ settings: { age: 18 } }),
      }),
    );

    expect(response.status).toBe(403);
    const body = await response.json();
    expect(body).toMatchObject({ ok: false, error: "read_only_environment", scope: "preview" });
    expect(body.settings).toBeUndefined();
  });
});

describe("cron routes on a preview deployment", () => {
  const cases = ["earning", "career", "news", "deliver"] as const;

  it.each(cases)("refuses /api/cron/%s with a valid bearer token", async (moduleName) => {
    const { GET } = await import(`./cron/${moduleName}/route`);

    const response = await GET(
      new Request(`http://preview.local/api/cron/${moduleName}`, {
        headers: { authorization: `Bearer ${CRON_SECRET}` },
      }),
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      ok: false,
      error: "read_only_environment",
      scope: "preview",
    });
  });
});

describe("telegram webhook on a preview deployment", () => {
  it("answers 200 without handling the update", async () => {
    const { POST } = await import("./telegram/webhook/route");

    const response = await POST(
      new Request("http://preview.local/api/telegram/webhook", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-telegram-bot-api-secret-token": WEBHOOK_SECRET,
        },
        body: JSON.stringify({
          update_id: 1,
          message: {
            message_id: 2,
            chat: { id: 123456789, type: "private" },
            date: 1_800_000_000,
            text: "/start",
          },
        }),
      }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ignored: "read_only_environment" });
  });
});

describe("production keeps its behaviour", () => {
  it("does not refuse a production cron call", async () => {
    applyEnv({ VERCEL: "1", VERCEL_ENV: "production", CRON_SECRET });

    const { GET } = await import("./cron/deliver/route");
    const response = await GET(
      new Request("http://prod.local/api/cron/deliver", {
        headers: { authorization: `Bearer ${CRON_SECRET}` },
      }),
    );

    // Past the policy gate: it stops at the missing database instead of a 403.
    expect(response.status).not.toBe(403);
    expect(await response.json()).toMatchObject({ ok: false, error: "database_not_configured" });
  });
});
