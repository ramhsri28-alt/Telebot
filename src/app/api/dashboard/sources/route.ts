import { NextResponse } from "next/server";

import { getConfigResult } from "@/core/config/env";
import { getQueryClient, sourceManagementRepo } from "@/core/db";
import { guardDashboardRequest } from "@/core/dashboard";
import { validateNewSource, validateSourcePatch } from "@/core/source-management";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" } as const;

function guardResponse(guard: ReturnType<typeof guardDashboardRequest>) {
  if (guard.ok) return null;
  return NextResponse.json(
    { ok: false, error: guard.error },
    { status: guard.status, headers: NO_STORE },
  );
}

function setup() {
  const config = getConfigResult();
  if (!config.ok) {
    return {
      response: NextResponse.json(
        { ok: false, error: "configuration_invalid", issues: config.issues },
        { status: 503, headers: NO_STORE },
      ),
    };
  }
  const db = getQueryClient();
  if (!db.ok) {
    return {
      response: NextResponse.json(
        { ok: false, error: "database_not_configured" },
        { status: 503, headers: NO_STORE },
      ),
    };
  }
  return { db: db.data };
}

function failure(error: { code?: string | null; message: string }) {
  const code = error.code ?? "source_operation_failed";
  const status =
    code === "duplicate_source_url"
      ? 409
      : code === "source_not_found"
        ? 404
        : code === "code_defined_source_cannot_be_archived" || code === "source_archived"
          ? 409
          : 500;
  return NextResponse.json(
    { ok: false, error: code, message: error.message },
    { status, headers: NO_STORE },
  );
}

/** List earning and news sources for the owner. Private and never cached. */
export async function GET(request: Request) {
  const guard = guardDashboardRequest(request);
  const denied = guardResponse(guard);
  if (denied) return denied;

  const ready = setup();
  if ("response" in ready) return ready.response;

  const url = new URL(request.url);
  const moduleParam = url.searchParams.get("module");
  if (moduleParam !== null && moduleParam !== "earning" && moduleParam !== "news") {
    return NextResponse.json(
      { ok: false, error: "invalid_module", message: "module must be earning or news" },
      { status: 400, headers: NO_STORE },
    );
  }

  const listed = await sourceManagementRepo.listManaged(
    ready.db,
    moduleParam === "earning" || moduleParam === "news" ? moduleParam : undefined,
  );
  if (!listed.ok) {
    return NextResponse.json(
      { ok: false, error: "sources_read_failed", code: listed.error.code },
      { status: 500, headers: NO_STORE },
    );
  }
  return NextResponse.json(
    { ok: true, modules: ["earning", "news"], sources: listed.data },
    { headers: NO_STORE },
  );
}

/** Add an owner source. Owner-added sources can be archived later, never hard-deleted. */
export async function POST(request: Request) {
  const guard = guardDashboardRequest(request);
  const denied = guardResponse(guard);
  if (denied) return denied;
  const ready = setup();
  if ("response" in ready) return ready.response;

  const body = (await request.json().catch(() => null)) as unknown;
  const validated = validateNewSource(body);
  if (!validated.ok) {
    return NextResponse.json(
      { ok: false, error: validated.error.code, message: validated.error.message },
      { status: 400, headers: NO_STORE },
    );
  }

  const saved = await sourceManagementRepo.addOwnerSource(ready.db, validated.data);
  if (!saved.ok) return failure(saved.error);
  return NextResponse.json({ ok: true, source: saved.data }, { status: 201, headers: NO_STORE });
}

/** Edit, enable, pause, reorder, or archive a source. Code-defined sources cannot be archived. */
export async function PATCH(request: Request) {
  const guard = guardDashboardRequest(request);
  const denied = guardResponse(guard);
  if (denied) return denied;
  const ready = setup();
  if ("response" in ready) return ready.response;

  const body = (await request.json().catch(() => null)) as unknown;
  const validated = validateSourcePatch(body);
  if (!validated.ok) {
    return NextResponse.json(
      { ok: false, error: validated.error.code, message: validated.error.message },
      { status: 400, headers: NO_STORE },
    );
  }

  const saved = await sourceManagementRepo.updateSource(ready.db, {
    sourceId: validated.data.sourceId,
    patch: validated.data.patch,
  });
  if (!saved.ok) return failure(saved.error);
  return NextResponse.json({ ok: true, source: saved.data }, { headers: NO_STORE });
}
