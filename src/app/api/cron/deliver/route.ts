import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";

import { getConfigResult } from "@/core/config/env";
import { getQueryClient } from "@/core/db";
import { planDelivery } from "@/core/scheduling/delivery-plan";
import { verifyCronAuth } from "@/core/scheduling/cron-auth";
import { createLogger } from "@/core/scheduling/logger";
import { loadOwnerSettings, settingsDefaultsFromConfig } from "@/core/settings";
import { createTelegramClient } from "@/core/telegram/client";
import { deliverBriefing, resolveRecipients } from "@/core/telegram/deliver";
import { parseOwnerChatId } from "@/core/telegram/verify";
import { nepalRunKey } from "@/shared/utils/nepal-time";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Delivery sweeper.
 *
 * Self-sufficient: it never assumes a collection job ran before it. It asks the
 * database whether today's run is ready (`ok`/`partial`), claims each chat's
 * delivery row for the due slot, sends, then records the outcome.
 *
 * Timing is the owner's, not the cron's: `planDelivery` decides from the saved
 * settings whether a configured Nepal-time slot is due, which slot it is, and
 * whether notifications are on. Firing this route repeatedly is a no-op outside a
 * due slot, and the per-slot claim makes a second fire inside the same slot a
 * no-op too.
 *
 * Scheduling note: Vercel Hobby crons run **once per expression per day**, so
 * arbitrary delivery times need an external scheduler calling this route (see
 * README "Production scheduling"). This route is written for that: it is cheap,
 * authenticated, idempotent and safe to call every few minutes.
 *
 * Response codes are part of the contract:
 *   200 — settled (sent, or nothing to do yet: schedule not due / notifications off);
 *   409 — today's run is not ready yet (missing / running / failed);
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

  const now = new Date();
  const runKey = nepalRunKey(now);
  const logger = createLogger({ level: config.config.LOG_LEVEL });

  const settings = await loadOwnerSettings(db.data, settingsDefaultsFromConfig(config.config));
  if (!settings.ok) {
    logger.error({ code: settings.error.code }, "deliver_settings_unavailable");
    return NextResponse.json(
      { ok: false, error: "settings_unavailable", runKey },
      { status: 500, headers: { "cache-control": "no-store" } },
    );
  }

  const plan = planDelivery(now, {
    notificationsEnabled: settings.data.notificationsEnabled,
    deliveriesPerDay: settings.data.deliveriesPerDay,
    deliveryTimes: settings.data.deliveryTimes,
  });

  if (plan.action === "disabled") {
    return NextResponse.json(
      { ok: true, delivered: false, runKey, reason: plan.reason },
      { status: 200, headers: { "cache-control": "no-store" } },
    );
  }

  if (plan.action === "wait") {
    return NextResponse.json(
      {
        ok: true,
        delivered: false,
        runKey,
        reason: "before_delivery_time",
        nextTime: plan.nextTime,
        waitMinutes: plan.waitMinutes,
      },
      { status: 200, headers: { "cache-control": "no-store" } },
    );
  }

  if (!config.config.TELEGRAM_BOT_TOKEN) {
    return NextResponse.json(
      { ok: false, error: "telegram_not_configured" },
      { status: 503, headers: { "cache-control": "no-store" } },
    );
  }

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
    slot: plan.slot,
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
      slot: plan.slot,
      scheduledTime: plan.scheduledTime,
      lateMinutes: plan.lateMinutes,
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
