import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";

import { deploymentPolicy } from "@/core/config/deployment";
import { getConfigResult } from "@/core/config/env";
import { getQueryClient } from "@/core/db";
import {
  syncAutomationSchedules,
  syncDeliverySchedules,
} from "@/core/scheduling/automation-schedules";
import { resolveDeliveryRunKey } from "@/core/scheduling/delivery-lookback";
import { planDelivery } from "@/core/scheduling/delivery-plan";
import { verifyCronAuth } from "@/core/scheduling/cron-auth";
import { createLogger } from "@/core/scheduling/logger";
import { loadOwnerSettings, settingsDefaultsFromConfig } from "@/core/settings";
import { createTelegramClient } from "@/core/telegram/client";
import { deliverBriefing, resolveRecipients } from "@/core/telegram/deliver";
import { parseOwnerChatId } from "@/core/telegram/verify";
import { MODULE_IDS, type ModuleId } from "@/shared/types/modules";
import { nepalRunKey } from "@/shared/utils/nepal-time";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Delivery sweeper for every enabled module.
 *
 * It does not collect and it does not assume collection order. Each module is
 * gated by its own `runs` row and claimed separately in `deliveries`, so:
 *   - news can be delivered after a later collection or by this sweep alone;
 *   - a career failure cannot suppress an earning message;
 *   - a duplicate fire sends nothing twice.
 *
 * The first deployment has no dynamic schedules. This route also reconciles the
 * Vercel collection schedules when OIDC is available, so a first delivery fire
 * bootstraps the next day's collection jobs. Outside Vercel that sync is a no-op.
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

  // A preview or development deployment shares this project's secrets, so it must
  // not deliver, claim a delivery or move a schedule. Refuse before any side effect.
  const policy = deploymentPolicy();
  if (!policy.privileged) {
    return NextResponse.json(
      { ok: false, error: "read_only_environment", scope: policy.scope },
      { status: 403, headers: { "cache-control": "no-store" } },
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

  const scheduleSync = await syncAutomationSchedules({
    earning: {
      enabled: settings.data.earningCollectionEnabled,
      time: settings.data.earningCollectionTime,
    },
    career: {
      enabled: settings.data.careerCollectionEnabled,
      time: settings.data.careerCollectionTime,
    },
    news: {
      enabled: settings.data.newsCollectionEnabled,
      time: settings.data.newsCollectionTime,
    },
  });
  if (!scheduleSync.ok) {
    logger.warn({ warnings: scheduleSync.warnings }, "deliver_schedule_sync_failed");
  }

  // Reconcile the delivery slots too, so a deployment or a save made while the
  // scheduler was unreachable corrects itself on the next fire. This is a no-op
  // outside Vercel and never sends anything by itself.
  const deliverySync = await syncDeliverySchedules({
    notificationsEnabled: settings.data.notificationsEnabled,
    deliveriesPerDay: settings.data.deliveriesPerDay,
    deliveryTimes: settings.data.deliveryTimes,
  });
  if (!deliverySync.ok) {
    logger.warn({ warnings: deliverySync.warnings }, "deliver_slot_schedule_sync_failed");
  }

  const plan = planDelivery(now, {
    notificationsEnabled: settings.data.notificationsEnabled,
    deliveriesPerDay: settings.data.deliveriesPerDay,
    deliveryTimes: settings.data.deliveryTimes,
  });

  if (plan.action === "disabled") {
    return NextResponse.json(
      {
        ok: true,
        delivered: false,
        runKey,
        reason: plan.reason,
        scheduleSync,
        deliveryScheduleSync: deliverySync,
      },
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
        scheduleSync,
        deliveryScheduleSync: deliverySync,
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
  const telegram = createTelegramClient({
    token: config.config.TELEGRAM_BOT_TOKEN,
    logger,
  });

  const enabled: Record<ModuleId, boolean> = {
    earning: settings.data.earningCollectionEnabled,
    career: settings.data.careerCollectionEnabled,
    news: settings.data.newsCollectionEnabled,
  };

  const results: Array<Record<string, unknown>> = [];

  for (const moduleId of MODULE_IDS) {
    if (!enabled[moduleId]) {
      results.push({ module: moduleId, skipped: "module_disabled" });
      continue;
    }

    // A run collected after the previous sweep (the owner schedules collection
    // later than delivery, or a source was slow) belongs to an earlier day key.
    // Deliver the newest deliverable day within the bounded look-back instead of
    // losing it; an already-sent day is skipped by the deliveries claim.
    const target = await resolveDeliveryRunKey(db.data, {
      module: moduleId,
      todayKey: runKey,
    });
    if (!target.ok) {
      logger.error({ code: target.error.code, module: moduleId }, "deliver_run_key_failed");
      results.push({ module: moduleId, ok: false, error: "run_key_unavailable" });
      continue;
    }

    const recipients = await resolveRecipients(db.data, { module: moduleId, ownerChatId });
    if (!recipients.ok) {
      logger.error({ code: recipients.error.code, module: moduleId }, "deliver_recipients_failed");
      results.push({ module: moduleId, ok: false, error: "recipients_unavailable" });
      continue;
    }

    const outcome = await deliverBriefing({
      db: db.data,
      telegram,
      module: moduleId,
      runKey: target.data.runKey,
      now,
      recipients: recipients.data,
      leaseOwner: `cron-deliver:${moduleId}:${randomUUID()}`,
      slot: plan.slot,
      logger,
    });

    if (!outcome.ok) {
      logger.error({ code: outcome.error.code, module: moduleId }, "deliver_module_failed");
      results.push({ module: moduleId, ok: false, error: "delivery_failed", code: outcome.error.code });
      continue;
    }

    const data = outcome.data;
    results.push({
      module: moduleId,
      ok: true,
      runKey: target.data.runKey,
      lookbackDays: target.data.lookbackDays,
      readiness: data.readiness,
      runStatus: data.runStatus,
      items: data.itemCount,
      recipients: recipients.data.length,
      sent: data.sent.length,
      skipped: data.skipped.length,
      failed: data.failed.length,
      recoveredLeases: data.recoveredLeases,
    });
  }

  const settled = results.every((result) => result.skipped !== undefined || result.ok === true);

  return NextResponse.json(
    {
      ok: settled,
      runKey,
      slot: plan.slot,
      scheduledTime: plan.scheduledTime,
      lateMinutes: plan.lateMinutes,
      scheduleSync,
      deliveryScheduleSync: deliverySync,
      modules: results,
      ...(settled
        ? {}
        : { message: "One or more modules could not be delivered; successful modules were kept." }),
    },
    { status: settled ? 200 : 500, headers: { "cache-control": "no-store" } },
  );
}
