import "server-only";

import { handleCallback } from "@vercel/queue";
import type { ScheduleQueueMessage } from "@vercel/schedules";
import { z } from "zod";

import { deploymentPolicy } from "@/core/config/deployment";
import { createLogger } from "@/core/scheduling/logger";
import { queueRetryDirective } from "@/core/scheduling/queue-retry";

/**
 * Automation queue consumer.
 *
 * Vercel Queues pins a push-mode message to the deployment that published it, so
 * a message runs the code of the publishing deployment and needs no rebind after a
 * deploy. This handler must be safe to run more than once: the collection routes
 * are idempotent per Nepal day.
 *
 * A payload that can no longer be served is acknowledged instead of thrown:
 * an unknown module, an unrecognised schedule name, or a `kind` this consumer does
 * not handle. Throwing would retry a message that can never succeed until its TTL
 * expires. Real work failures still throw and are retried by `queueRetryDirective`.
 *
 * The module comes from the validated payload, or from an exact schedule name.
 * There is deliberately no default: an unrecognised name must never start a
 * collection for a module the schedule did not ask for.
 */

type AutomationModule = "earning" | "career" | "news";

/** The complete set of production collection schedule names. */
const MODULE_BY_SCHEDULE_NAME: Readonly<Record<string, AutomationModule>> = {
  "telebot-earning-collection": "earning",
  "telebot-career-collection": "career",
  "telebot-news-collection": "news",
};

const payloadSchema = z.object({
  module: z.enum(["earning", "career", "news"]).optional(),
  kind: z.string().max(40).optional(),
});

const logger = createLogger();

/** Exact match only: a legacy or renamed schedule name resolves to nothing. */
function moduleFromScheduleName(name: string): AutomationModule | null {
  return MODULE_BY_SCHEDULE_NAME[name] ?? null;
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = handleCallback<ScheduleQueueMessage<unknown>>(
  async (message, metadata) => {
    const parsed = payloadSchema.safeParse(message.payload ?? {});
    if (!parsed.success) {
      logger.warn(
        {
          stage: "queue",
          topic: "telebot-automation",
          messageId: metadata?.messageId,
          name: message.name,
        },
        "automation_message_ignored_invalid_payload",
      );
      return;
    }

    if (parsed.data.kind !== undefined && parsed.data.kind !== "collection") {
      logger.warn(
        {
          stage: "queue",
          topic: "telebot-automation",
          messageId: metadata?.messageId,
          kind: parsed.data.kind,
        },
        "automation_message_ignored_unknown_kind",
      );
      return;
    }

    const moduleName = parsed.data.module ?? moduleFromScheduleName(message.name);
    if (moduleName === null) {
      logger.warn(
        {
          stage: "queue",
          topic: "telebot-automation",
          messageId: metadata?.messageId,
          name: message.name,
        },
        "automation_message_ignored_unknown_schedule_name",
      );
      return;
    }

    const policy = deploymentPolicy();
    if (!policy.privileged) {
      logger.warn(
        {
          stage: "queue",
          topic: "telebot-automation",
          messageId: metadata?.messageId,
          scope: policy.scope,
        },
        "automation_message_ignored_read_only_environment",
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
  },
  { retry: queueRetryDirective },
);
