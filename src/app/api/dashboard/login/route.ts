import { NextResponse } from "next/server";

import { getConfigResult } from "@/core/config/env";
import {
  MAX_FAILED_ATTEMPTS,
  LOGIN_WINDOW_MS,
  dashboardLoginAttemptsRepo,
  getQueryClient,
} from "@/core/db";
import {
  clientAddressOf,
  clientLockKey,
  createSession,
  sessionCookie,
  verifyPassword,
} from "@/core/dashboard";
import { createLogger } from "@/core/scheduling/logger";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Owner login.
 *
 * A plain HTML form posts here, so the dashboard works without JavaScript. Every
 * outcome is a redirect back to a page (`/login?error=…` or `/dashboard`), never a
 * JSON body that a browser form cannot render.
 *
 * Throttling is persistent (5 failures / 15 min per hashed address) because
 * serverless instances share no memory; the raw address is never stored, nor is
 * the submitted password.
 */
export async function POST(request: Request) {
  const config = getConfigResult();
  // `NextResponse.redirect` only accepts 301/302/303/307/308, so failures that
  // carry a status (429 throttle, 503 unconfigured) are built directly.
  const failure = (code: string, status = 303) =>
    new NextResponse(null, {
      status,
      headers: {
        location: new URL(`/login?error=${code}`, request.url).toString(),
        "cache-control": "no-store",
      },
    });

  if (!config.ok) return failure("not_configured", 503);

  const { DASHBOARD_PASSWORD, DASHBOARD_SESSION_SECRET, LOG_LEVEL } = config.config;
  if (!DASHBOARD_PASSWORD || !DASHBOARD_SESSION_SECRET) return failure("not_configured", 503);

  const db = getQueryClient();
  if (!db.ok) return failure("not_configured", 503);

  const logger = createLogger({ level: LOG_LEVEL });
  const submitted = await readPassword(request);
  const lockKey = clientLockKey(clientAddressOf(request), DASHBOARD_SESSION_SECRET);
  const now = new Date();

  const recentFailures = await dashboardLoginAttemptsRepo.countFailuresSince(db.data, {
    lockKey,
    since: new Date(now.getTime() - LOGIN_WINDOW_MS),
  });
  if (!recentFailures.ok) {
    logger.error({ code: recentFailures.error.code }, "dashboard_login_throttle_unavailable");
    return failure("unavailable", 503);
  }

  if (recentFailures.data >= MAX_FAILED_ATTEMPTS) {
    logger.warn({ failures: recentFailures.data }, "dashboard_login_throttled");
    return failure("throttled", 429);
  }

  if (!verifyPassword(submitted, DASHBOARD_PASSWORD)) {
    const recorded = await dashboardLoginAttemptsRepo.record(db.data, {
      lockKey,
      succeeded: false,
      now,
    });
    if (!recorded.ok) {
      logger.warn({ code: recorded.error.code }, "dashboard_login_attempt_not_recorded");
    }
    logger.warn({}, "dashboard_login_failed");
    return failure("invalid");
  }

  const recorded = await dashboardLoginAttemptsRepo.record(db.data, {
    lockKey,
    succeeded: true,
    now,
  });
  if (!recorded.ok) {
    logger.warn({ code: recorded.error.code }, "dashboard_login_attempt_not_recorded");
  }

  const session = createSession(DASHBOARD_SESSION_SECRET, { now });
  const response = NextResponse.redirect(new URL("/dashboard", request.url), 303);
  response.cookies.set(sessionCookie(session, now));
  response.headers.set("cache-control", "no-store");
  logger.info({ expires_at: session.expiresAt }, "dashboard_login_ok");
  return response;
}

async function readPassword(request: Request): Promise<string | null> {
  const contentType = request.headers.get("content-type") ?? "";

  if (contentType.includes("application/json")) {
    const body = (await request.json().catch(() => null)) as unknown;
    if (body && typeof body === "object" && "password" in body) {
      const value = (body as { password?: unknown }).password;
      return typeof value === "string" ? value : null;
    }
    return null;
  }

  const form = await request.formData().catch(() => null);
  const value = form?.get("password");
  return typeof value === "string" ? value : null;
}
