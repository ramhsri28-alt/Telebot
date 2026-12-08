import "server-only";

import { handleCallback } from "@vercel/queue";
import type { ScheduleQueueMessage } from "@vercel/schedules";

type DeliveryPayload = {
  kind?: string;
  /** Zero-based delivery slot the schedule belongs to. */
  slot?: number;
};

/**
 * Delivery schedule dispatcher.
 *
 * Dynamic Vercel Schedules can only target a queue topic, so each saved delivery
 * slot (`telebot-delivery-slot-1`, `-2`) publishes here and this handler calls
 * the same delivery sweeper a static cron would. The sweeper re-reads the saved
 * settings and decides whether a slot is due, so the queue message never decides
 * what to send.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = handleCallback<ScheduleQueueMessage<DeliveryPayload>>(async () => {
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
});
