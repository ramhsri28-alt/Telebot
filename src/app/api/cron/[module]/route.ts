import { NextResponse } from "next/server";

import { getConfigResult } from "@/core/config/env";
import { verifyCronAuth } from "@/core/scheduling/cron-auth";
import { isModuleId } from "@/shared/types/modules";
import { nepalRunKey } from "@/shared/utils/nepal-time";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Authenticated cron entry point, one route per module.
 *
 * Stage 1 wiring only: authorise, resolve the module and the Nepal-day run key,
 * then answer 501. No collection, no delivery, no cross-module sequencing —
 * each module route will later be self-sufficient and self-delivering so the
 * order Vercel fires them in never matters.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ module: string }> },
) {
  const result = getConfigResult();

  if (!result.ok) {
    return NextResponse.json(
      { ok: false, error: "configuration_invalid", issues: result.issues },
      { status: 503, headers: { "cache-control": "no-store" } },
    );
  }

  // Fail closed: no secret configured means no authorised caller at all.
  if (!result.config.CRON_SECRET) {
    return NextResponse.json(
      { ok: false, error: "cron_not_configured" },
      { status: 503, headers: { "cache-control": "no-store" } },
    );
  }

  if (!verifyCronAuth(request.headers.get("authorization"), result.config.CRON_SECRET)) {
    return NextResponse.json(
      { ok: false, error: "unauthorized" },
      { status: 401, headers: { "cache-control": "no-store" } },
    );
  }

  const { module } = await context.params;
  if (!isModuleId(module)) {
    return NextResponse.json(
      { ok: false, error: "unknown_module" },
      { status: 404, headers: { "cache-control": "no-store" } },
    );
  }

  const now = new Date();

  return NextResponse.json(
    {
      ok: false,
      error: "not_implemented",
      module,
      runKey: nepalRunKey(now),
      stage: "1-foundation",
      message: "Cron wiring is in place; collection and delivery arrive in later stages.",
    },
    { status: 501, headers: { "cache-control": "no-store" } },
  );
}
