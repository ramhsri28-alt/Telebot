import { NextResponse } from "next/server";

import { getQueryClient } from "@/core/db";
import { newsRepo } from "@/core/db/repositories/news";
import { guardDashboardRequest } from "@/core/dashboard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The latest brief is private owner data, so the API uses the dashboard session. */
export async function GET(request: Request) {
  const guard = guardDashboardRequest(request);
  if (!guard.ok) {
    return NextResponse.json(
      { ok: false, error: guard.error },
      { status: guard.status, headers: { "cache-control": "no-store" } },
    );
  }

  const db = getQueryClient();
  if (!db.ok) {
    return NextResponse.json(
      { ok: false, error: "database_not_configured" },
      { status: 503, headers: { "cache-control": "no-store" } },
    );
  }

  const briefs = await newsRepo.listBriefs(db.data, { limit: 1 });
  if (!briefs.ok) {
    return NextResponse.json(
      { ok: false, error: "brief_lookup_failed" },
      { status: 500, headers: { "cache-control": "no-store" } },
    );
  }

  const brief = briefs.data[0] ?? null;
  return NextResponse.json(
    { ok: true, brief },
    { headers: { "cache-control": "no-store" } },
  );
}
