import {
  deliveriesRepo,
  runsRepo,
  subscriptionsRepo,
  telegramUsersRepo,
  type QueryClient,
} from "@/core/db";
import { err, ok, type Result } from "@/shared/types/result";
import { nepalDate } from "@/shared/utils/nepal-time";

import { buildBriefingBlocks, buildNoDataBlocks } from "./briefing";
import { loadBriefingEntries } from "./queries";
import { footer, heading, note, paragraph, type RenderBlock } from "./render";

/**
 * Command handlers.
 *
 * A handler only reads (or toggles a subscription); it never triggers collection,
 * because Telegram expects an answer in seconds. Every handler returns blocks —
 * the router owns sending, so formatting and splitting stay in one place.
 */

export const COMMANDS = ["start", "help", "status", "latest", "stop", "resume"] as const;
export type CommandName = (typeof COMMANDS)[number];

/** Commands that expose stored data and are therefore owner-only. */
const OWNER_ONLY: readonly string[] = ["status", "latest", "stop", "resume"];

export const BRIEFING_LIMIT = 6;
const MODULE = "earning" as const;

export function isOwnerOnlyCommand(name: string): boolean {
  return OWNER_ONLY.includes(name);
}

/** `/status@MyBot arg` → `{ name: "status", args: "arg" }`. */
export function parseCommand(text: string | null): { name: string; args: string } | null {
  if (typeof text !== "string") return null;
  const trimmed = text.trim();
  if (!trimmed.startsWith("/")) return null;

  const [rawName = "", ...rest] = trimmed.slice(1).split(/\s+/);
  const name = rawName.split("@")[0]?.toLowerCase() ?? "";
  if (name.length === 0) return null;

  return { name, args: rest.join(" ").trim() };
}

export type CommandContext = {
  db: QueryClient | null;
  chatId: number;
  now: Date;
  runKey: string;
};

const DB_UNAVAILABLE =
  "The database is not configured or did not answer. Nothing was changed. Check the deployment environment and try again.";

function helpBlocks(): RenderBlock[] {
  return [
    heading("What this bot does"),
    paragraph(
      "It finds genuine paid opportunities you can take from Nepal — small coding jobs, website builds, " +
        "automation, scraping, testing and funded competitions — checks them against the age, country and " +
        "payout rules you saved in the dashboard, and sends a short briefing in Nepal time.",
    ),
    paragraph("Commands:"),
    paragraph(
      "/start — register this chat and turn on the daily briefing\n" +
        "/help — show this list\n" +
        "/status — today's run and delivery status\n" +
        "/latest — the latest qualified opportunities\n" +
        "/stop — pause daily notifications\n" +
        "/resume — restart daily notifications",
    ),
    note(
      "Only the authorized owner chat can use /status, /latest, /stop and /resume. " +
        "No opportunity data is ever sent to another chat.",
    ),
    footer("Eligibility is always read from the posting — never guessed, never worked around."),
  ];
}

async function startCommand(context: CommandContext): Promise<Result<RenderBlock[]>> {
  if (!context.db) {
    return ok([
      heading("Personal Opportunity Finder"),
      paragraph("This chat is the authorized owner chat, but the database is not configured yet."),
      ...helpBlocks().slice(1),
    ]);
  }

  const registered = await telegramUsersRepo.register(context.db, {
    chatId: context.chatId,
    role: "owner",
    language: "en",
    now: context.now,
  });
  if (!registered.ok) {
    return err({ code: registered.error.code ?? "db_error", message: DB_UNAVAILABLE, stage: "deliver" });
  }

  const subscribed = await subscriptionsRepo.setEnabled(context.db, {
    chatId: context.chatId,
    module: MODULE,
    isEnabled: true,
  });
  if (!subscribed.ok) {
    return err({ code: subscribed.error.code ?? "db_error", message: DB_UNAVAILABLE, stage: "deliver" });
  }

  return ok([
    heading("Registered — you are the owner of this bot"),
    paragraph(
      `This chat is now the only chat that can read opportunities or change settings. The daily briefing ` +
        `is on, and arrives in Nepal time (${nepalDate(context.now)}).`,
    ),
    ...helpBlocks().slice(0, 2),
    note("Use /stop to pause the daily briefing and /resume to restart it. Nothing is sent to any other chat."),
    ...helpBlocks().slice(2),
  ]);
}

function stopOrResumeBlocks(resumed: boolean): RenderBlock[] {
  return resumed
    ? [
        heading("Daily briefing resumed"),
        paragraph("You will receive the daily earning briefing again, in Nepal time."),
        note("Use /stop to pause it."),
      ]
    : [
        heading("Daily briefing paused"),
        paragraph("No daily briefing will be sent until you run /resume."),
        note("Existing deliveries and runs are kept; nothing is deleted."),
      ];
}

async function setSubscriptionCommand(
  context: CommandContext,
  enabled: boolean,
): Promise<Result<RenderBlock[]>> {
  if (!context.db) {
    return err({ code: "database_not_configured", message: DB_UNAVAILABLE, stage: "deliver" });
  }

  const result = await subscriptionsRepo.setEnabled(context.db, {
    chatId: context.chatId,
    module: MODULE,
    isEnabled: enabled,
  });
  if (!result.ok) {
    return err({ code: result.error.code ?? "db_error", message: DB_UNAVAILABLE, stage: "deliver" });
  }

  return ok(stopOrResumeBlocks(enabled));
}

async function statusCommand(context: CommandContext): Promise<Result<RenderBlock[]>> {
  if (!context.db) {
    return err({ code: "database_not_configured", message: DB_UNAVAILABLE, stage: "deliver" });
  }

  const run = await runsRepo.get(context.db, MODULE, context.runKey);
  if (!run.ok) {
    return err({ code: run.error.code ?? "db_error", message: DB_UNAVAILABLE, stage: "deliver" });
  }

  const delivery = await deliveriesRepo.get(context.db, {
    chatId: context.chatId,
    module: MODULE,
    runKey: context.runKey,
  });
  if (!delivery.ok) {
    return err({ code: delivery.error.code ?? "db_error", message: DB_UNAVAILABLE, stage: "deliver" });
  }

  const subscription = await subscriptionsRepo.get(context.db, {
    chatId: context.chatId,
    module: MODULE,
  });
  if (!subscription.ok) {
    return err({
      code: subscription.error.code ?? "db_error",
      message: DB_UNAVAILABLE,
      stage: "deliver",
    });
  }

  const blocks: RenderBlock[] = [
    heading(`Status — earning opportunities (${context.runKey}, Nepal time)`),
  ];

  const runRow = run.data;
  if (!runRow) {
    blocks.push(paragraph("Today's collection run: not started."));
    blocks.push(
      note(
        "No briefing is sent until the day's run finishes as ok or partial — an empty message would be worse than none.",
      ),
    );
  } else {
    blocks.push(paragraph(`Today's collection run: ${runRow.status}.`));
    const finished = runRow.finished_at ? runRow.finished_at.slice(0, 16).replace("T", " ") : "—";
    blocks.push(
      paragraph(
        `${runRow.items_new} new · ${runRow.items_updated} updated · ` +
          `${runRow.sources_ok} sources ok · ${runRow.sources_failed} failed · finished ${finished} UTC`,
      ),
    );
    if (runRow.degradation_notice) blocks.push(note(`Partial data — ${runRow.degradation_notice}`));
    if (runRow.error) blocks.push(note(`Run error — ${runRow.error}`));
    if (runRow.status === "failed") {
      blocks.push(
        note(
          "The run failed, so today's briefing is held back rather than sent empty. Nothing is lost: " +
            "the next run recovers up to three missed days.",
        ),
      );
    }
  }

  const deliveryRow = delivery.data;
  const sentAt = deliveryRow?.sent_at ? ` at ${deliveryRow.sent_at.slice(0, 16).replace("T", " ")} UTC` : "";
  blocks.push(
    paragraph(
      `Today's delivery: ${deliveryRow ? `${deliveryRow.status}${sentAt}` : "nothing sent yet"}.`,
    ),
  );
  if (deliveryRow?.error) blocks.push(note(`Delivery note — ${deliveryRow.error}`));

  const paused = subscription.data?.is_enabled === false;
  blocks.push(
    paragraph(`Daily briefing: ${paused ? "paused (/resume to restart)" : "on (/stop to pause)"}.`),
  );

  blocks.push(footer("Nepal time is UTC+05:45; runs and deliveries are keyed by the Nepal date."));
  return ok(blocks);
}

async function latestCommand(context: CommandContext): Promise<Result<RenderBlock[]>> {
  if (!context.db) {
    return err({ code: "database_not_configured", message: DB_UNAVAILABLE, stage: "deliver" });
  }

  const loaded = await loadBriefingEntries(context.db, { module: MODULE, limit: BRIEFING_LIMIT });
  if (!loaded.ok) {
    return err({ code: loaded.error.code ?? "db_error", message: DB_UNAVAILABLE, stage: "deliver" });
  }

  if (loaded.data.entries.length === 0 && loaded.data.evaluated === 0) {
    return ok(buildNoDataBlocks({ now: context.now, module: MODULE }));
  }

  return ok(
    buildBriefingBlocks({
      module: MODULE,
      now: context.now,
      entries: loaded.data.entries,
      counts: { evaluated: loaded.data.evaluated, qualified: loaded.data.entries.length },
      title: "Latest earning opportunities",
    }),
  );
}

export async function runCommand(
  name: CommandName,
  context: CommandContext,
): Promise<Result<RenderBlock[]>> {
  switch (name) {
    case "start":
      return startCommand(context);
    case "help":
      return ok(helpBlocks());
    case "status":
      return statusCommand(context);
    case "latest":
      return latestCommand(context);
    case "stop":
      return setSubscriptionCommand(context, false);
    case "resume":
      return setSubscriptionCommand(context, true);
  }
}

/** Unknown command / plain text from the owner: a short nudge, never data. */
export function unknownCommandBlocks(): RenderBlock[] {
  return [
    paragraph("I did not recognise that command. Here is what I can do:"),
    ...helpBlocks().slice(2),
  ];
}

/** A stranger's `/start`: no rows written, no data, no hint about the owner. */
export function strangerRefusalBlocks(): RenderBlock[] {
  return [
    paragraph("This is a private bot for a single owner."),
    note("No account was created and no data is available to this chat."),
  ];
}
