import { NextResponse } from "next/server";

import { getConfigResult } from "@/core/config/env";
import { guardDashboardRequest } from "@/core/dashboard";
import { getQueryClient } from "@/core/db";
import { loadOperationalStatus } from "@/core/operations";

import { declaredSources } from "../../../_lib/status";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" } as const;

/**
 * The private operational snapshot behind the dashboard session.
 *
 * This is deliberately a separate route from `/api/health`: it carries the raw
 * `runs`/`deliveries`/`sources` detail (including error strings), so it is gated
 * by the same session guard as the settings API and is never cacheable.
 */
export async function GET(request: Request) {
  const guard = guardDashboardRequest(request);
  if (!guard.ok) {
    return NextResponse.json(
      { ok: false, error: guard.error },
      { status: guard.status, headers: NO_STORE },
    );
  }

  const config = getConfigResult();
  if (!config.ok) {
    return NextResponse.json(
      { ok: false, error: "configuration_invalid", issues: config.issues },
      { status: 503, headers: NO_STORE },
    );
  }

  const db = getQueryClient();
  if (!db.ok) {
    return NextResponse.json(
      { ok: false, error: "database_not_configured" },
      { status: 503, headers: NO_STORE },
    );
  }

  const status = await loadOperationalStatus(db.data, {
    now: new Date(),
    declaredSources: declaredSources(),
    telegramConfigured: Boolean(config.config.TELEGRAM_BOT_TOKEN),
  });
  if (!status.ok) {
    return NextResponse.json(
      { ok: false, error: "status_read_failed" },
      { status: 500, headers: NO_STORE },
    );
  }

  return NextResponse.json({ ok: true, ...status.data }, { headers: NO_STORE });
}
