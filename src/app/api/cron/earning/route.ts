import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";

import { deploymentPolicy } from "@/core/config/deployment";
import { getConfigResult } from "@/core/config/env";
import { getQueryClient } from "@/core/db";
import { verifyCronAuth } from "@/core/scheduling/cron-auth";
import { createLogger } from "@/core/scheduling/logger";
import { planDelivery } from "@/core/scheduling/delivery-plan";
import { createRunContext } from "@/core/scheduling/run-context";
import { loadOwnerSettings, ownerProfileOf, settingsDefaultsFromConfig } from "@/core/settings";
import { createTelegramClient } from "@/core/telegram/client";
import { resolveRecipients } from "@/core/telegram/deliver";
import { parseOwnerChatId } from "@/core/telegram/verify";
import { runEarningModule } from "@/modules/earning-opportunities";
import { nepalRunKey } from "@/shared/utils/nepal-time";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Earning collection cron (daily, `15 23 * * *` UTC = 05:00 Nepal).
 *
 * Thin by design: authorise, build the run context, hand the day to the module,
 * return what happened. Everything about ordering, recovery and idempotency lives
 * in `runEarningModule` and the shared scheduling helpers, so this route can be
 * called first, last, twice or not at all.
 *
 * Responses:
 *   200 — the day's run finished as `ok` or `partial` (delivery is recorded in the
 *         body; an already-finished day is reported as `alreadyCompleted`);
 *   500 — the run failed (no source completed, or persistence failed). The `runs`
 *         row says so, delivery is held, and the next fire retries;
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

  // A preview or development deployment shares this project's secrets, so it must
  // not collect, persist or send. Refuse before any database read or write.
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

  // Owner profile and delivery schedule come from the owner's saved settings; the
  // OWNER_AGE / OWNER_COUNTRY environment values are only the first-run fallback.
  const settings = await loadOwnerSettings(db.data, settingsDefaultsFromConfig(config.config));
  if (!settings.ok) {
    logger.error({ code: settings.error.code }, "earning_settings_unavailable");
    return NextResponse.json(
      { ok: false, error: "settings_unavailable", runKey },
      { status: 500, headers: { "cache-control": "no-store" } },
    );
  }

  if (!settings.data.earningCollectionEnabled) {
    return NextResponse.json(
      { ok: true, module: "earning", runKey, skipped: "disabled" },
      { status: 200, headers: { "cache-control": "no-store" } },
    );
  }

  const deliveryPlan = planDelivery(now, {
    notificationsEnabled: settings.data.notificationsEnabled,
    deliveriesPerDay: settings.data.deliveriesPerDay,
    deliveryTimes: settings.data.deliveryTimes,
  });
  const sendNow = deliveryPlan.action === "send";

  const context = createRunContext({
    module: "earning",
    runKey,
    maxDurationMs: config.config.CRON_MAX_DURATION_MS,
    maxAiCallsPerDay: config.config.AI_MAX_CALLS_PER_DAY,
    now,
    logger,
  });

  try {
    const ownerChatId = parseOwnerChatId(config.config.TELEGRAM_OWNER_CHAT_ID);
    const telegram = config.config.TELEGRAM_BOT_TOKEN
      ? createTelegramClient({ token: config.config.TELEGRAM_BOT_TOKEN, logger })
      : null;

    let recipients: number[] = [];
    if (telegram && sendNow) {
      const resolved = await resolveRecipients(db.data, {
        module: "earning",
        ownerChatId,
      });
      if (!resolved.ok) {
        logger.error({ code: resolved.error.code }, "earning_recipients_failed");
        return NextResponse.json(
          { ok: false, error: "recipients_unavailable", runKey },
          { status: 500, headers: { "cache-control": "no-store" } },
        );
      }
      recipients = resolved.data;
    }

    const outcome = await runEarningModule({
      db: db.data,
      context,
      owner: ownerProfileOf(settings.data),
      now,
      telegram,
      recipients,
      deliver: sendNow,
      ...(deliveryPlan.action === "send" ? { deliverySlot: deliveryPlan.slot } : {}),
      leaseOwner: `cron-earning:${randomUUID()}`,
    });

    if (!outcome.ok) {
      logger.error({ code: outcome.error.code }, "earning_run_failed");
      return NextResponse.json(
        {
          ok: false,
          error: "run_failed",
          code: outcome.error.code,
          module: "earning",
          runKey,
        },
        { status: 500, headers: { "cache-control": "no-store" } },
      );
    }

    const data = outcome.data;
    const settled = data.status !== "failed";

    return NextResponse.json(
      {
        ok: settled,
        module: "earning",
        runKey,
        runStatus: data.status,
        alreadyCompleted: data.alreadyCompleted,
        catchupDays: data.catchupDays,
        degraded: data.status === "partial",
        sources: data.sources.map((source) => ({
          key: source.key,
          name: source.name,
          status: source.status,
          httpStatus: source.httpStatus,
          items: source.items,
          skipped: source.skipped,
          error: source.error,
        })),
        items: data.counts,
        persist: data.persist,
        delivery: data.delivery,
        schedule: {
          due: sendNow,
          slot: deliveryPlan.action === "send" ? deliveryPlan.slot : null,
          nextTime: deliveryPlan.action === "wait" ? deliveryPlan.nextTime : null,
          reason: deliveryPlan.action === "disabled" ? deliveryPlan.reason : null,
        },
        ...(settled
          ? {}
          : {
              message:
                "No source completed, so the day's run is failed and the briefing is held. The next fire retries.",
            }),
      },
      { status: settled ? 200 : 500, headers: { "cache-control": "no-store" } },
    );
  } finally {
    context.dispose();
  }
}
