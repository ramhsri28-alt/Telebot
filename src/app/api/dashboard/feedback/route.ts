import { NextResponse } from "next/server";

import { getConfigResult } from "@/core/config/env";
import { feedbackVerdictSchema, getQueryClient, itemFeedbackRepo } from "@/core/db";
import { guardDashboardRequest } from "@/core/dashboard";
import { recordFeedback } from "@/core/feedback";
import { parseOwnerChatId } from "@/core/telegram/verify";
import type { ModuleId } from "@/shared/types/modules";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" } as const;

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
  return {
    db: db.data,
    ownerChatId: parseOwnerChatId(config.config.TELEGRAM_OWNER_CHAT_ID),
  };
}

/** Latest feedback for the dashboard. Private and never cached. */
export async function GET(request: Request) {
  const guard = guardDashboardRequest(request);
  if (!guard.ok) {
    return NextResponse.json(
      { ok: false, error: guard.error },
      { status: guard.status, headers: NO_STORE },
    );
  }
  const ready = setup();
  if ("response" in ready) return ready.response;

  const recent = await itemFeedbackRepo.listRecent(ready.db, { limit: 50 });
  if (!recent.ok) {
    return NextResponse.json(
      { ok: false, error: "feedback_read_failed", code: recent.error.code },
      { status: 500, headers: NO_STORE },
    );
  }
  return NextResponse.json(
    { ok: true, ownerChatConfigured: ready.ownerChatId !== null, feedback: recent.data },
    { headers: NO_STORE },
  );
}

/** Dashboard feedback uses the configured owner chat; only that chat is accepted. */
export async function POST(request: Request) {
  const guard = guardDashboardRequest(request);
  if (!guard.ok) {
    return NextResponse.json(
      { ok: false, error: guard.error },
      { status: guard.status, headers: NO_STORE },
    );
  }
  const ready = setup();
  if ("response" in ready) return ready.response;

  if (ready.ownerChatId === null) {
    return NextResponse.json(
      {
        ok: false,
        error: "owner_chat_not_configured",
        message: "Set TELEGRAM_OWNER_CHAT_ID before saving dashboard feedback.",
      },
      { status: 400, headers: NO_STORE },
    );
  }

  const body = (await request.json().catch(() => null)) as unknown;
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return NextResponse.json(
      { ok: false, error: "invalid_body" },
      { status: 400, headers: NO_STORE },
    );
  }
  const record = body as Record<string, unknown>;
  const itemId = typeof record.itemId === "string" ? record.itemId : "";
  const moduleId = record.module;
  const verdict = record.verdict;
  const note = typeof record.note === "string" ? record.note : null;

  if (!itemId) {
    return NextResponse.json(
      { ok: false, error: "invalid_item" },
      { status: 400, headers: NO_STORE },
    );
  }
  if (moduleId !== "earning" && moduleId !== "news" && moduleId !== "career") {
    return NextResponse.json(
      { ok: false, error: "invalid_module" },
      { status: 400, headers: NO_STORE },
    );
  }
  if (!feedbackVerdictSchema.safeParse(verdict).success) {
    return NextResponse.json(
      { ok: false, error: "invalid_verdict" },
      { status: 400, headers: NO_STORE },
    );
  }

  const recorded = await recordFeedback(ready.db, {
    chatId: ready.ownerChatId,
    itemId,
    module: moduleId as ModuleId,
    verdict: verdict as "useful" | "not_interested" | "wrong" | "expired",
    note,
  });
  if (!recorded.ok) {
    const status =
      recorded.error.code === "item_not_found"
        ? 404
        : recorded.error.code === "item_not_in_module" ||
            recorded.error.code === "invalid_verdict" ||
            recorded.error.code === "invalid_module"
          ? 400
          : 500;
    return NextResponse.json(
      { ok: false, error: recorded.error.code, message: recorded.error.message },
      { status, headers: NO_STORE },
    );
  }

  return NextResponse.json(
    { ok: true, feedback: recorded.data.feedback, flaggedSourceId: recorded.data.flaggedSourceId },
    { headers: NO_STORE },
  );
}
