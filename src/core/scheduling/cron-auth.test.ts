import { describe, expect, it } from "vitest";

import { parseBearerToken, verifyCronAuth } from "./cron-auth";

const SECRET = "a".repeat(32);

describe("parseBearerToken", () => {
  it("accepts only a Bearer header with a non-empty token", () => {
    expect(parseBearerToken(`Bearer ${SECRET}`)).toBe(SECRET);
    expect(parseBearerToken("bearer abc")).toBeNull();
    expect(parseBearerToken("Basic abc")).toBeNull();
    expect(parseBearerToken("Bearer ")).toBeNull();
    expect(parseBearerToken(null)).toBeNull();
    expect(parseBearerToken(undefined)).toBeNull();
  });
});

describe("verifyCronAuth", () => {
  it("accepts the configured secret", () => {
    expect(verifyCronAuth(`Bearer ${SECRET}`, SECRET)).toBe(true);
  });

  it("rejects a wrong token of the same length", () => {
    expect(verifyCronAuth(`Bearer ${"b".repeat(32)}`, SECRET)).toBe(false);
  });

  it("rejects a wrong token of a different length without throwing", () => {
    expect(verifyCronAuth("Bearer short", SECRET)).toBe(false);
    expect(verifyCronAuth(`Bearer ${SECRET}extra`, SECRET)).toBe(false);
  });

  it("fails closed when no secret is configured", () => {
    expect(verifyCronAuth(`Bearer ${SECRET}`, undefined)).toBe(false);
    expect(verifyCronAuth(`Bearer ${SECRET}`, "")).toBe(false);
  });

  it("rejects a missing header", () => {
    expect(verifyCronAuth(null, SECRET)).toBe(false);
  });
});
