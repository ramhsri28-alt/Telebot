import { NextResponse } from "next/server";

import { deploymentPolicy } from "@/core/config/deployment";
import { getConfigResult } from "@/core/config/env";
import { getQueryClient } from "@/core/db";
import { createLogger } from "@/core/scheduling/logger";
import { createTelegramClient } from "@/core/telegram/client";
import { handleUpdate } from "@/core/telegram/router";
import {
  WEBHOOK_SECRET_HEADER,
  parseOwnerChatId,
  parseUpdate,
  verifyWebhookSecret,
} from "@/core/telegram/verify";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * Telegram webhook.
 *
 * Order is deliberate:
 *   1. configuration present (fail closed, 503 — never a half-configured bot);
 *   2. `X-Telegram-Bot-Api-Secret-Token` verified in constant time (401);
 *   3. update parsed; unknown types ignored with 200 so Telegram stops retrying;
 *   4. only then does any handler run.
 *
 * The route answers 200 even when a command could not be completed: a 5xx makes
 * Telegram retry the same update and can duplicate a reply. Failures are logged,
 * and the owner sees a short message instead.
 *
 * No secret is ever read from the request or written to the response.
 */
export async function POST(request: Request) {
  const config = getConfigResult();
  if (!config.ok) {
    return NextResponse.json(
      { ok: false, error: "configuration_invalid", issues: config.issues },
      { status: 503, headers: { "cache-control": "no-store" } },
    );
  }

  const { TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET, TELEGRAM_OWNER_CHAT_ID, LOG_LEVEL } =
    config.config;

  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_WEBHOOK_SECRET) {
    return NextResponse.json(
      { ok: false, error: "telegram_not_configured" },
      { status: 503, headers: { "cache-control": "no-store" } },
    );
  }

  if (!verifyWebhookSecret(request.headers.get(WEBHOOK_SECRET_HEADER), TELEGRAM_WEBHOOK_SECRET)) {
    return NextResponse.json(
      { ok: false, error: "unauthorized" },
      { status: 401, headers: { "cache-control": "no-store" } },
    );
  }

  const logger = createLogger({ level: LOG_LEVEL });

  // Only production answers updates: a preview shares the bot token, so it could
  // otherwise subscribe the owner or for that matter reply. Answer 200 anyway, so
  // Telegram does not retry an update this deployment will never handle.
  const policy = deploymentPolicy();
  if (!policy.privileged) {
    logger.warn({ scope: policy.scope }, "telegram_update_ignored_read_only_environment");
    return NextResponse.json(
      { ok: true, ignored: "read_only_environment" },
      { status: 200, headers: { "cache-control": "no-store" } },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    logger.warn({}, "telegram_update_invalid_json");
    return NextResponse.json(
      { ok: true, ignored: true },
      { status: 200, headers: { "cache-control": "no-store" } },
    );
  }

  const parsed = parseUpdate(body);
  if (!parsed.ok) {
    logger.warn({ code: parsed.error.code }, "telegram_update_rejected");
    return NextResponse.json(
      { ok: true, ignored: true },
      { status: 200, headers: { "cache-control": "no-store" } },
    );
  }

  if (parsed.data === null) {
    return NextResponse.json(
      { ok: true, ignored: true },
      { status: 200, headers: { "cache-control": "no-store" } },
    );
  }

  // A missing database is not fatal: `/start` and `/help` still answer, and the
  // data commands report "not configured" instead of failing the webhook.
  const db = getQueryClient();

  try {
    const outcome = await handleUpdate(parsed.data, {
      db: db.ok ? db.data : null,
      ownerChatId: parseOwnerChatId(TELEGRAM_OWNER_CHAT_ID),
      now: new Date(),
      telegram: createTelegramClient({ token: TELEGRAM_BOT_TOKEN, logger }),
      logger,
    });

    if (!outcome.ok) {
      logger.error({ code: outcome.error.code }, "telegram_router_failed");
      return NextResponse.json(
        { ok: true, handled: false },
        { status: 200, headers: { "cache-control": "no-store" } },
      );
    }

    return NextResponse.json(
      {
        ok: true,
        handled: outcome.data.handled,
        command: outcome.data.command,
        messages: outcome.data.messagesSent,
        ignored: outcome.data.ignoredReason,
      },
      { status: 200, headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    // Never let a stack trace reach Telegram, and never 500 (retry storm).
    logger.error(
      { message: error instanceof Error ? error.message : "unknown_error" },
      "telegram_router_exception",
    );
    return NextResponse.json(
      { ok: true, handled: false },
      { status: 200, headers: { "cache-control": "no-store" } },
    );
  }
}
