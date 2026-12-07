import "server-only";

import { handleCallback } from "@vercel/queue";
import type { ScheduleQueueMessage } from "@vercel/schedules";

type AutomationPayload = {
  module?: "earning" | "career" | "news";
  kind?: string;
};

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = handleCallback<ScheduleQueueMessage<AutomationPayload>>(
  async (message) => {
    const moduleName =
      message.payload?.module ??
      (message.name.includes("career")
        ? "career"
        : message.name.includes("news")
          ? "news"
          : "earning");

    if (moduleName !== "earning" && moduleName !== "career" && moduleName !== "news") {
      throw new Error(`unknown_automation_module:${moduleName}`);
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
      throw new Error(
        `${moduleName}_collection_failed:${response.status}:${body.slice(0, 200)}`,
      );
    }
  },
);