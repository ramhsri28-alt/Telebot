import { NextResponse } from "next/server";

import { getConfigResult } from "@/core/config/env";
import { MODULE_IDS } from "@/shared/types/modules";
import { nepalDate } from "@/shared/utils/nepal-time";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Liveness + capability report. Values are never included: only booleans and
 * variable names, so this route is safe to hit from anywhere.
 *
 * 200 — configuration parsed (capabilities may all be false).
 * 503 — configuration is invalid; `configuration.issues` names the variables.
 */
export function GET() {
  const now = new Date();
  const result = getConfigResult();

  const body = {
    ok: result.ok,
    service: "personal-opportunity-finder",
    stage: "1-foundation",
    time: now.toISOString(),
    nepalDate: nepalDate(now),
    modules: MODULE_IDS.map((id) => ({ id, status: "not_implemented" as const })),
    capabilities: result.ok ? result.capabilities : null,
    configuration: {
      ok: result.ok,
      issues: result.ok ? [] : result.issues,
      warnings: result.warnings,
    },
  };

  return NextResponse.json(body, {
    status: result.ok ? 200 : 503,
    headers: { "cache-control": "no-store" },
  });
}
