import { describe, expect, it } from "vitest";

import { readConfig } from "./env";

describe("readConfig", () => {
  it("succeeds with an empty environment and reports every capability as false", () => {
    const result = readConfig({});
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.capabilities).toEqual({
      database: false,
      cron: false,
      telegram: false,
      dashboard: false,
      ai: false,
    });
    expect(result.config.OWNER_AGE).toBe(17);
    expect(result.config.OWNER_COUNTRY).toBe("NP");
    expect(result.config.AI_ENABLED).toBe(false);
    expect(result.config.AI_PROVIDER).toBe("none");
    expect(result.config.CRON_MAX_DURATION_MS).toBe(55_000);
  });

  it("derives cron capability only when the secret is long enough", () => {
    expect(readConfig({ CRON_SECRET: "short" }).ok).toBe(false);
    const ok = readConfig({ CRON_SECRET: "a".repeat(32) });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.capabilities.cron).toBe(true);
  });

  it("treats an enabled but unconfigured AI gateway as unavailable and warns by name", () => {
    const result = readConfig({ AI_ENABLED: "true", AI_PROVIDER: "openai-compatible" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.capabilities.ai).toBe(false);
    expect(result.warnings.join(" ")).toContain("AI_BASE_URL");
    expect(result.warnings.join(" ")).not.toContain("secret-value");
  });

  it("enables AI only when every required value is present", () => {
    const result = readConfig({
      AI_ENABLED: "true",
      AI_PROVIDER: "openai-compatible",
      AI_BASE_URL: "https://api.example.com/v1",
      AI_API_KEY: "test-key-not-real",
      AI_MODEL: "some-model",
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.capabilities.ai).toBe(true);
      expect(result.warnings).toEqual([]);
    }
  });

  it("defaults the retry count and warns about a half-configured fallback", () => {
    const base = readConfig({});
    expect(base.ok).toBe(true);
    if (base.ok) expect(base.config.AI_MAX_RETRIES).toBe(1);

    const half = readConfig({
      AI_ENABLED: "true",
      AI_PROVIDER: "openai-compatible",
      AI_BASE_URL: "https://api.example.com/v1",
      AI_API_KEY: "test-key-not-real",
      AI_MODEL: "some-model",
      AI_FALLBACK_BASE_URL: "https://backup.example.com/v1",
    });
    expect(half.ok).toBe(true);
    if (half.ok) {
      expect(half.warnings.join(" ")).toContain("AI_FALLBACK_MODEL");
      expect(half.warnings.join(" ")).not.toContain("test-key-not-real");
    }
  });

  it("asks providers for JSON mode by default, and can be switched off", () => {
    const base = readConfig({});
    expect(base.ok).toBe(true);
    if (base.ok) expect(base.config.AI_JSON_MODE).toBe(true);

    const off = readConfig({ AI_JSON_MODE: "false" });
    expect(off.ok).toBe(true);
    if (off.ok) expect(off.config.AI_JSON_MODE).toBe(false);
  });

  it("rejects invalid values with the offending variable name, not the value", () => {
    const result = readConfig({ CRON_MAX_DURATION_MS: "999999", TELEGRAM_OWNER_CHAT_ID: "abc" });
    expect(result.ok).toBe(false);
    if (result.ok) return;

    const joined = result.issues.join(" ");
    expect(joined).toContain("CRON_MAX_DURATION_MS");
    expect(joined).toContain("TELEGRAM_OWNER_CHAT_ID");
    expect(joined).not.toContain("999999");
  });

  it("keeps the dashboard closed unless both values are set", () => {
    const onlyPassword = readConfig({ DASHBOARD_PASSWORD: "a-long-password" });
    expect(onlyPassword.ok).toBe(true);
    if (onlyPassword.ok) expect(onlyPassword.capabilities.dashboard).toBe(false);

    const both = readConfig({
      DASHBOARD_PASSWORD: "a-long-password",
      DASHBOARD_SESSION_SECRET: "b".repeat(32),
    });
    expect(both.ok).toBe(true);
    if (both.ok) expect(both.capabilities.dashboard).toBe(true);
  });

  it("does not require the owner age to be 18 to boot (the gate reports it instead)", () => {
    const result = readConfig({ OWNER_AGE: "17" });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.config.OWNER_AGE).toBe(17);
  });
});
