import { getConfigResult } from "@/core/config/env";

import { readSessionCookie, verifySessionToken } from "./auth";

/**
 * Request guard for the private dashboard.
 *
 * Every dashboard page and `/api/dashboard/*` route calls this before doing
 * anything. There is deliberately no edge middleware: the HMAC verification uses
 * `node:crypto`, and one implementation in one runtime is preferable to two that
 * can drift. A missing cookie, a tampered cookie and an expired cookie all fail
 * identically from the caller's point of view (401), while the reason is kept for
 * the server log.
 */

export * from "./auth";

export type DashboardGuard =
  | { ok: true; expiresAt: number }
  | { ok: false; status: 401 | 503; error: "dashboard_not_configured" | "unauthorized" };

/** Guard from a raw cookie value (server components read it via `cookies()`). */
export function guardDashboardToken(token: string | null, now: Date = new Date()): DashboardGuard {
  const config = getConfigResult();
  if (!config.ok) return { ok: false, status: 503, error: "dashboard_not_configured" };

  const { DASHBOARD_PASSWORD, DASHBOARD_SESSION_SECRET } = config.config;
  if (!DASHBOARD_PASSWORD || !DASHBOARD_SESSION_SECRET) {
    return { ok: false, status: 503, error: "dashboard_not_configured" };
  }

  const check = verifySessionToken(token, DASHBOARD_SESSION_SECRET, now);

  return check.valid
    ? { ok: true, expiresAt: check.expiresAt }
    : { ok: false, status: 401, error: "unauthorized" };
}

export function guardDashboardRequest(request: Request, now: Date = new Date()): DashboardGuard {
  return guardDashboardToken(readSessionCookie(request), now);
}
