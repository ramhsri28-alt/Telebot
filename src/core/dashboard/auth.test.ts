import { describe, expect, it } from "vitest";

import {
  SESSION_COOKIE,
  SESSION_TTL_MS,
  clientLockKey,
  createSession,
  readSessionCookie,
  sessionCookie,
  verifyPassword,
  verifySessionToken,
} from "./auth";

const SECRET = "s".repeat(32);
const PASSWORD = "a-long-owner-password";
const NOW = new Date("2026-12-05T00:00:00Z");

describe("verifyPassword", () => {
  it("accepts only the configured password", () => {
    expect(verifyPassword(PASSWORD, PASSWORD)).toBe(true);
    expect(verifyPassword(`${PASSWORD}x`, PASSWORD)).toBe(false);
    expect(verifyPassword(PASSWORD.slice(0, 8), PASSWORD)).toBe(false);
    expect(verifyPassword("", PASSWORD)).toBe(false);
    expect(verifyPassword(null, PASSWORD)).toBe(false);
  });

  it("never matches when no password is configured", () => {
    expect(verifyPassword("anything", undefined)).toBe(false);
    expect(verifyPassword("", "")).toBe(false);
  });
});

describe("session tokens", () => {
  it("round-trips a valid session", () => {
    const session = createSession(SECRET, { now: NOW });
    const check = verifySessionToken(session.token, SECRET, NOW);
    expect(check).toEqual({ valid: true, expiresAt: NOW.getTime() + SESSION_TTL_MS });
  });

  it("rejects a tampered expiry, a tampered signature and another secret", () => {
    const session = createSession(SECRET, { now: NOW });
    const [expiry = "", signature = ""] = session.token.split(".");

    expect(verifySessionToken(`${Number(expiry) + 60_000}.${signature}`, SECRET, NOW)).toEqual({
      valid: false,
      reason: "bad_signature",
    });
    expect(verifySessionToken(`${expiry}.${"0".repeat(64)}`, SECRET, NOW)).toEqual({
      valid: false,
      reason: "bad_signature",
    });
    expect(verifySessionToken(session.token, "x".repeat(32), NOW)).toEqual({
      valid: false,
      reason: "bad_signature",
    });
  });

  it("rejects missing, malformed and expired tokens", () => {
    expect(verifySessionToken(null, SECRET, NOW)).toEqual({ valid: false, reason: "missing" });
    expect(verifySessionToken("", SECRET, NOW)).toEqual({ valid: false, reason: "missing" });
    expect(verifySessionToken("not-a-token", SECRET, NOW)).toEqual({ valid: false, reason: "malformed" });
    expect(verifySessionToken(".abc", SECRET, NOW)).toEqual({ valid: false, reason: "malformed" });
    expect(verifySessionToken(createSession(SECRET).token, undefined, NOW)).toEqual({
      valid: false,
      reason: "malformed",
    });

    const old = createSession(SECRET, { now: new Date(NOW.getTime() - SESSION_TTL_MS - 1000) });
    expect(verifySessionToken(old.token, SECRET, NOW)).toEqual({ valid: false, reason: "expired" });
  });

  it("sets an HttpOnly, lax, root-scoped cookie", () => {
    const session = createSession(SECRET, { now: NOW });
    const cookie = sessionCookie(session, NOW);

    expect(cookie.name).toBe(SESSION_COOKIE);
    expect(cookie.value).toBe(session.token);
    expect(cookie.httpOnly).toBe(true);
    expect(cookie.sameSite).toBe("lax");
    expect(cookie.path).toBe("/");
    expect(cookie.maxAge).toBe(Math.floor(SESSION_TTL_MS / 1000));
  });
});

describe("request helpers", () => {
  it("reads the session cookie out of a Cookie header", () => {
    const withCookie = new Request("http://localhost/dashboard", {
      headers: { cookie: `other=1; ${SESSION_COOKIE}=abc.def; trailing=2` },
    });
    expect(readSessionCookie(withCookie)).toBe("abc.def");

    expect(readSessionCookie(new Request("http://localhost/dashboard"))).toBeNull();
  });

  it("hashes the client address instead of storing it", () => {
    const key = clientLockKey("203.0.113.7", SECRET);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(key).not.toContain("203.0.113.7");
    expect(clientLockKey("203.0.113.7", SECRET)).toBe(key);
    expect(clientLockKey("203.0.113.8", SECRET)).not.toBe(key);
  });
});
