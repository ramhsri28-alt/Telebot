import "server-only";

import { handleCallback } from "@vercel/queue";
import type { ScheduleQueueMessage } from "@vercel/schedules";
import { z } from "zod";

import { createLogger } from "@/core/scheduling/logger";

/**
 * Automation queue consumer.
 *
 * Vercel Queues pins a push-mode message to the deployment that published it, so
 * a message only ever runs the code of the deployment whose schedule fired it.
 * A run therefore needs no rebind after a deploy, and this handler must be safe
 * to run more than once: the collection routes are idempotent per Nepal day.
 *
 * A payload that can no longer be served (an unknown module, or a `kind` this
 * consumer does not handle) is acknowledged instead of thrown: throwing would
 * retry a message that can never succeed until its 24 hour TTL expires, on
 * whichever deployment published it. Real work failures still throw so the
 * queue retries them, bounded by `maxDeliveries` in `vercel.json`.
 */

const MODULES = ["earning", "career", "news"] as const;

type AutomationModule = (typeof MODULES)[number];

const payloadSchema = z.object({
  module: z.enum(["earning", "career", "news"]).optional(),
  kind: z.string().max(40).optional(),
});

const logger = createLogger();

function isAutomationModule(value: string): value is AutomationModule {
  return (MODULES as readonly string[]).includes(value);
}

/** Schedules created before the payload carried a module name it by the handler. */
function moduleFromScheduleName(name: string): AutomationModule {
  if (name.includes("career")) return "career";
  if (name.includes("news")) return "news";
  return "earning";
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = handleCallback<ScheduleQueueMessage<unknown>>(async (message, metadata) => {
  const parsed = payloadSchema.safeParse(message.payload ?? {});
  if (!parsed.success) {
    logger.warn(
      { stage: "queue", topic: "telebot-automation", messageId: metadata?.messageId, name: message.name },
      "automation_message_ignored_invalid_payload",
    );
    return;
  }

  if (parsed.data.kind !== undefined && parsed.data.kind !== "collection") {
    logger.warn(
      { stage: "queue", topic: "telebot-automation", messageId: metadata?.messageId, kind: parsed.data.kind },
      "automation_message_ignored_unknown_kind",
    );
    return;
  }

  const moduleName = parsed.data.module ?? moduleFromScheduleName(message.name);
  if (!isAutomationModule(moduleName)) {
    logger.warn(
      { stage: "queue", topic: "telebot-automation", messageId: metadata?.messageId },
      "automation_message_ignored_unknown_module",
    );
    return;
  }

  const secret = process.env.CRON_SECRET;
  if (!secret) {
    throw new Error("cron_not_configured");
  }

  const routePath = `/api/cron/${moduleName}`;

  const { GET } =
    moduleName === "earning"
      ? await import("@/app/api/cron/earning/route")
      : moduleName === "career"
        ? await import("@/app/api/cron/career/route")
        : await import("@/app/api/cron/news/route");

  const request = new Request(`http://internal${routePath}`, {
    headers: { authorization: `Bearer ${secret}` },
  });

  const response = await GET(request);
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`${moduleName}_collection_failed:${response.status}:${body.slice(0, 200)}`);
  }
});
