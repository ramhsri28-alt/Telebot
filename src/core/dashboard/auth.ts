import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/**
 * Single-owner dashboard authentication (ARCHITECTURE.md §10.1).
 *
 * Password: compared with `timingSafeEqual` over SHA-256 digests, so neither the
 * length nor a shared prefix leaks through timing. The password itself is never
 * stored, logged or returned — only the environment value is compared against.
 *
 * Session: `oc_session = <expiryMs>.<hex hmac sha256(expiryMs)>`. No session table,
 * no JWT library. Verification is signature-first, then expiry; a tampered token
 * fails before the clock is consulted.
 *
 * Fail closed: no `DASHBOARD_PASSWORD` or no `DASHBOARD_SESSION_SECRET` means the
 * dashboard is unavailable, never public.
 */

export const SESSION_COOKIE = "oc_session";
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function sha256(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function hmac(secret: string, value: string): string {
  return createHmac("sha256", secret).update(value, "utf8").digest("hex");
}

function safeEqualHex(left: string, right: string): boolean {
  const a = Buffer.from(left, "hex");
  const b = Buffer.from(right, "hex");
  if (a.length !== b.length || a.length === 0) return false;
  return timingSafeEqual(a, b);
}

/** True only for the configured password. An unset password never matches. */
export function verifyPassword(submitted: unknown, expected: string | undefined): boolean {
  if (typeof submitted !== "string" || submitted.length === 0) return false;
  if (typeof expected !== "string" || expected.length === 0) return false;
  return timingSafeEqual(sha256(submitted), sha256(expected));
}

export function signSession(expiresAtMs: number, secret: string): string {
  return hmac(secret, String(expiresAtMs));
}

export type Session = { token: string; expiresAt: number };

export function createSession(
  secret: string,
  options: { now?: Date; ttlMs?: number } = {},
): Session {
  const expiresAt = (options.now ?? new Date()).getTime() + (options.ttlMs ?? SESSION_TTL_MS);
  return { token: `${expiresAt}.${signSession(expiresAt, secret)}`, expiresAt };
}

export type SessionCheck =
  | { valid: true; expiresAt: number }
  | { valid: false; reason: "missing" | "malformed" | "bad_signature" | "expired" };

export function verifySessionToken(
  token: string | null | undefined,
  secret: string | undefined,
  now: Date = new Date(),
): SessionCheck {
  if (typeof token !== "string" || token.length === 0) return { valid: false, reason: "missing" };
  if (typeof secret !== "string" || secret.length === 0) return { valid: false, reason: "malformed" };

  const separator = token.indexOf(".");
  if (separator <= 0) return { valid: false, reason: "malformed" };

  const expiryPart = token.slice(0, separator);
  const signature = token.slice(separator + 1);
  if (!/^\d{1,16}$/.test(expiryPart) || !/^[0-9a-f]{64}$/.test(signature)) {
    return { valid: false, reason: "malformed" };
  }

  if (!safeEqualHex(signature, signSession(Number(expiryPart), secret))) {
    return { valid: false, reason: "bad_signature" };
  }

  const expiresAt = Number(expiryPart);
  if (expiresAt <= now.getTime()) return { valid: false, reason: "expired" };

  return { valid: true, expiresAt };
}

export type SessionCookie = {
  name: string;
  value: string;
  httpOnly: true;
  secure: boolean;
  sameSite: "lax";
  path: "/";
  maxAge: number;
};

export function sessionCookie(session: Session, now: Date = new Date()): SessionCookie {
  return {
    name: SESSION_COOKIE,
    value: session.token,
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: Math.max(0, Math.floor((session.expiresAt - now.getTime()) / 1000)),
  };
}

/** Reads the session cookie from a `Request`'s `Cookie` header. */
export function readSessionCookie(request: Request): string | null {
  const header = request.headers.get("cookie");
  if (!header) return null;

  for (const part of header.split(";")) {
    const [rawName = "", ...rest] = part.trim().split("=");
    if (rawName !== SESSION_COOKIE) continue;
    return rest.join("=");
  }
  return null;
}

/** A stable, non-reversible throttle key: the address is never stored raw. */
export function clientLockKey(address: string, secret: string): string {
  return createHash("sha256").update(`${address}|${secret}`, "utf8").digest("hex");
}

export function clientAddressOf(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  return request.headers.get("x-real-ip")?.trim() || "unknown";
}
