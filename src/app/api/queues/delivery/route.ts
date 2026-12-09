import "server-only";

import { handleCallback } from "@vercel/queue";
import type { ScheduleQueueMessage } from "@vercel/schedules";

import { deploymentPolicy } from "@/core/config/deployment";
import { createLogger } from "@/core/scheduling/logger";
import { queueRetryDirective } from "@/core/scheduling/queue-retry";

type DeliveryPayload = {
  kind?: string;
  /** Zero-based delivery slot the schedule belongs to. */
  slot?: number;
};

const logger = createLogger();

/**
 * Delivery schedule dispatcher.
 *
 * Dynamic Vercel Schedules can only target a queue topic, so each saved delivery
 * slot (`telebot-delivery-slot-1`, `-2`) publishes here and this handler calls
 * the same delivery sweeper a static cron would. The sweeper re-reads the saved
 * settings and decides whether a slot is due, so the queue message never decides
 * what to send.
 *
 * Vercel Queues pins a push-mode message to the deployment that published it, so
 * a run always executes the code of the current deployment and needs no rebind
 * after a deploy. A delivery claim makes a duplicate run a no-op.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = handleCallback<ScheduleQueueMessage<DeliveryPayload>>(
  async (message, metadata) => {
    const kind = message.payload?.kind;
    if (kind !== undefined && kind !== "delivery") {
      // Acknowledged, not thrown: an unhandled kind can never succeed, and a throw
      // would retry it until TTL expiry.
      logger.warn(
        {
          stage: "queue",
          topic: "telebot-delivery",
          messageId: metadata?.messageId,
          kind,
        },
        "delivery_message_ignored_unknown_kind",
      );
      return;
    }

    const policy = deploymentPolicy();
    if (!policy.privileged) {
      logger.warn(
        { stage: "queue", topic: "telebot-delivery", scope: policy.scope },
        "delivery_message_ignored_read_only_environment",
      );
      return;
    }

    const secret = process.env.CRON_SECRET;
    if (!secret) {
      throw new Error("cron_not_configured");
    }

    const { GET } = await import("@/app/api/cron/deliver/route");

    const request = new Request("http://internal/api/cron/deliver", {
      headers: { authorization: `Bearer ${secret}` },
    });

    const response = await GET(request);
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new Error(`delivery_failed:${response.status}:${body.slice(0, 200)}`);
    }
  },
  { retry: queueRetryDirective },
);
