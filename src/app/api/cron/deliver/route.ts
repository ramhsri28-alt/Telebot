import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";

import { getConfigResult } from "@/core/config/env";
import { getQueryClient } from "@/core/db";
import { verifyCronAuth } from "@/core/scheduling/cron-auth";
import { createLogger } from "@/core/scheduling/logger";
import { createTelegramClient } from "@/core/telegram/client";
import { deliverBriefing, resolveRecipients } from "@/core/telegram/deliver";
import { parseOwnerChatId } from "@/core/telegram/verify";
import { nepalRunKey } from "@/shared/utils/nepal-time";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Daily delivery sweeper.
 *
 * Self-sufficient: it never assumes a collection job ran before it. It asks the
 * database whether today's run is ready (`ok`/`partial`), claims each chat's
 * delivery row, sends, then records the outcome. Firing it twice on the same
 * Nepal day sends nothing the second time.
 *
 * Response codes are part of the contract:
 *   200 — the briefing for today is settled (sent, or nothing to do);
 *   409 — today's run is not ready yet (missing / running / failed). Not silent:
 *         the reason is returned and logged, and `/status` shows it to the owner.
 *   401/503 — authorisation or configuration problems.
 */
export async function GET(request: Request) {
  const config = getConfigResult();
  if (!config.ok) {
    return NextResponse.json(
      { ok: false, error: "configuration_invalid", issues: config.issues },
      { status: 503, headers: { "cache-control": "no-store" } },
    );
  }

  if (!config.config.CRON_SECRET) {
    return NextResponse.json(
      { ok: false, error: "cron_not_configured" },
      { status: 503, headers: { "cache-control": "no-store" } },
    );
  }

  if (!verifyCronAuth(request.headers.get("authorization"), config.config.CRON_SECRET)) {
    return NextResponse.json(
      { ok: false, error: "unauthorized" },
      { status: 401, headers: { "cache-control": "no-store" } },
    );
  }

  const db = getQueryClient();
  if (!db.ok) {
    return NextResponse.json(
      { ok: false, error: "database_not_configured" },
      { status: 503, headers: { "cache-control": "no-store" } },
    );
  }

  if (!config.config.TELEGRAM_BOT_TOKEN) {
    return NextResponse.json(
      { ok: false, error: "telegram_not_configured" },
      { status: 503, headers: { "cache-control": "no-store" } },
    );
  }

  const now = new Date();
  const runKey = nepalRunKey(now);
  const logger = createLogger({ level: config.config.LOG_LEVEL });

  const ownerChatId = parseOwnerChatId(config.config.TELEGRAM_OWNER_CHAT_ID);

  const recipients = await resolveRecipients(db.data, { module: "earning", ownerChatId });
  if (!recipients.ok) {
    logger.error({ code: recipients.error.code }, "deliver_recipients_failed");
    return NextResponse.json(
      { ok: false, error: "recipients_unavailable", runKey },
      { status: 500, headers: { "cache-control": "no-store" } },
    );
  }

  const outcome = await deliverBriefing({
    db: db.data,
    telegram: createTelegramClient({ token: config.config.TELEGRAM_BOT_TOKEN, logger }),
    module: "earning",
    runKey,
    now,
    recipients: recipients.data,
    leaseOwner: `cron-deliver:${randomUUID()}`,
    logger,
  });

  if (!outcome.ok) {
    logger.error({ code: outcome.error.code }, "deliver_failed");
    return NextResponse.json(
      { ok: false, error: "delivery_failed", runKey, code: outcome.error.code },
      { status: 500, headers: { "cache-control": "no-store" } },
    );
  }

  const data = outcome.data;
  const settled = data.readiness === "ready";

  return NextResponse.json(
    {
      ok: settled,
      runKey,
      module: data.module,
      runStatus: data.runStatus,
      readiness: data.readiness,
      items: data.itemCount,
      recipients: recipients.data.length,
      recoveredLeases: data.recoveredLeases,
      sent: data.sent.length,
      skipped: data.skipped,
      failed: data.failed,
      ...(settled
        ? {}
        : {
            message:
              "Today's briefing is held until the earning run finishes as ok or partial. Nothing was sent.",
          }),
    },
    { status: settled ? 200 : 409, headers: { "cache-control": "no-store" } },
  );
}
