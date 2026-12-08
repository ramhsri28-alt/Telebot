import { NextResponse } from "next/server";

import { getConfigResult } from "@/core/config/env";
import { publicModuleStatuses } from "@/core/operations";
import { MODULE_IDS } from "@/shared/types/modules";
import { nepalDate } from "@/shared/utils/nepal-time";

import { loadSiteStatus } from "../../_lib/status";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Liveness + capability + real module status.
 *
 * Two rules make this honest:
 *   - `modules[].collection` and `modules[].delivery` are read from the `runs` and
 *     `deliveries` tables. A module with no rows is `never_run`, not "working".
 *   - Nothing from a private row is exposed: no error text, no source list, no chat
 *     id, no configuration value. Only enum states, timestamps and booleans.
 *
 * 200 — configuration parsed (capabilities may all be false; modules may never have run).
 * 503 — configuration is invalid; `configuration.issues` names the variables only.
 */
export async function GET() {
  const now = new Date();
  const result = getConfigResult();

  const status = await loadSiteStatus(now);
  const modules = status
    ? publicModuleStatuses(status)
    : MODULE_IDS.map((id) => ({
        id,
        collection: "unknown" as const,
        lastCollectedAt: null,
        delivery: "unknown" as const,
      }));

  const body = {
    ok: result.ok,
    service: "personal-opportunity-finder",
    stage: "operations",
    time: now.toISOString(),
    nepalDate: nepalDate(now),
    statusSource: status ? "database" : "unavailable",
    modules,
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
