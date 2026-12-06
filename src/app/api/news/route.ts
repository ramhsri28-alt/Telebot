import { NextResponse } from "next/server";

import { getQueryClient } from "@/core/db";
import { newsRepo } from "@/core/db/repositories/news";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const db = getQueryClient();
  if (!db.ok) {
    return NextResponse.json({ ok: false, error: "database_not_configured" }, { status: 503 });
  }

  const briefs = await newsRepo.listBriefs(db.data, { limit: 1 });
  if (!briefs.ok) {
    return NextResponse.json({ ok: false, error: "brief_lookup_failed" }, { status: 500 });
  }

  const brief = briefs.data[0] ?? null;
  return NextResponse.json(
    { ok: true, brief },
    { headers: { "cache-control": "no-store" } },
  );
}
