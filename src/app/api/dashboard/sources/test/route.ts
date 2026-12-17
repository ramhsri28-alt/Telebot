import { NextResponse } from "next/server";

import { getConfigResult } from "@/core/config/env";
import { getQueryClient, sourceManagementRepo } from "@/core/db";
import { guardDashboardRequest } from "@/core/dashboard";
import { createHttpClient } from "@/core/research";
import { checkSource } from "@/core/source-management";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" } as const;

/**
 * Test one earning/news source with the real HTTP client (private-address guard,
 * robots.txt, timeout and 2 MB cap). Records the check and health fields only;
 * it never enables or disables the source.
 */
export async function POST(request: Request) {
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

  const body = (await request.json().catch(() => null)) as unknown;
  const sourceId =
    typeof body === "object" && body !== null && typeof (body as { id?: unknown }).id === "string"
      ? (body as { id: string }).id
      : null;
  if (!sourceId) {
    return NextResponse.json(
      { ok: false, error: "invalid_source_id", message: "Source id is required" },
      { status: 400, headers: NO_STORE },
    );
  }

  const found = await sourceManagementRepo.findById(db.data, sourceId);
  if (!found.ok) {
    return NextResponse.json(
      { ok: false, error: "source_read_failed", code: found.error.code },
      { status: 500, headers: NO_STORE },
    );
  }
  const source = found.data;
  if (!source) {
    return NextResponse.json(
      { ok: false, error: "source_not_found" },
      { status: 404, headers: NO_STORE },
    );
  }
  if (source.module !== "earning" && source.module !== "news") {
    return NextResponse.json(
      { ok: false, error: "invalid_module", message: "Only earning and news sources can be tested here" },
      { status: 400, headers: NO_STORE },
    );
  }

  const checked = await checkSource(source, createHttpClient());
  if (!checked.ok) {
    return NextResponse.json(
      { ok: false, error: checked.error.code, message: checked.error.message },
      { status: 500, headers: NO_STORE },
    );
  }

  const recorded = await sourceManagementRepo.recordCheck(db.data, {
    sourceId: source.id,
    ok: checked.data.ok,
    httpStatus: checked.data.httpStatus,
    error: checked.data.error,
    itemCount: checked.data.itemCount,
    durationMs: checked.data.durationMs,
  });
  if (!recorded.ok) {
    return NextResponse.json(
      { ok: false, error: "source_check_not_recorded", code: recorded.error.code },
      { status: 500, headers: NO_STORE },
    );
  }

  return NextResponse.json(
    { ok: true, result: checked.data, source: recorded.data.source, check: recorded.data.check },
    { headers: NO_STORE },
  );
}
