import { telegramUsersRepo, type QueryClient } from "@/core/db";
import { parseFeedbackCallback, recordFeedback, FEEDBACK_LABELS } from "@/core/feedback";
import { silentLogger, type Logger } from "@/core/scheduling/logger";
import { ok, type AppError, type Result } from "@/shared/types/result";
import { nepalRunKey } from "@/shared/utils/nepal-time";

import type { TelegramClient } from "./client";
import {
  COMMANDS,
  isOwnerOnlyCommand,
  parseCommand,
  runCommand,
  strangerRefusalBlocks,
  unknownCommandBlocks,
  type CommandName,
} from "./commands";
import type { RenderBlock } from "./render";
import { splitBlocks } from "./split";
import { MIN_COMMAND_INTERVAL_MS, isOwnerChat, type ParsedUpdate } from "./verify";

/**
 * Declarative-ish dispatcher for one inbound update.
 *
 * Authorisation happens here, once:
 *   - a chat that is not `TELEGRAM_OWNER_CHAT_ID` may only `/start`, and that
 *     answer contains no data and writes no row;
 *   - every data-bearing command is owner-only, and the check uses the chat id
 *     from the update, never a name or a message body.
 *
 * Rate limiting is persisted (`telegram_users.last_seen_at`), so a cold start
 * cannot reset the throttle. A throttled command is dropped silently — the bot
 * does not talk back to itself.
 */

export type RouterDeps = {
  db: QueryClient | null;
  ownerChatId: number | null;
  now: Date;
  telegram: TelegramClient;
  logger?: Logger;
};

export type RouterIgnoredReason =
  | "from_bot"
  | "not_owner"
  | "not_a_command"
  | "rate_limited";

export type RouterOutcome = {
  handled: boolean;
  command: string | null;
  messagesSent: number;
  ignoredReason: RouterIgnoredReason | null;
};

type SendOutcome = { sent: number; error: AppError | null };

async function sendBlocks(
  telegram: TelegramClient,
  chatId: number,
  blocks: readonly RenderBlock[],
): Promise<SendOutcome> {
  const parts = splitBlocks(blocks);
  let sent = 0;

  for (const part of parts) {
    const result = await telegram.sendMessage({ chatId, text: part });
    if (!result.ok) return { sent, error: result.error };
    sent += 1;
  }

  return { sent, error: null };
}

export async function handleUpdate(
  update: ParsedUpdate,
  deps: RouterDeps,
): Promise<Result<RouterOutcome>> {
  const logger = deps.logger ?? silentLogger;

  if (update.fromBot) {
    return ok({ handled: false, command: null, messagesSent: 0, ignoredReason: "from_bot" });
  }

  const parsed = parseCommand(update.text);
  const owner = isOwnerChat(update.chatId, deps.ownerChatId);

  if (!owner) {
    // A stranger gets one short refusal on `/start` and silence otherwise. No
    // database write, no subscription, no mention of the owner.
    if (parsed?.name === "start") {
      const send = await sendBlocks(deps.telegram, update.chatId, strangerRefusalBlocks());
      logger.warn({ chat: update.chatId, sent: send.sent }, "telegram_stranger_start_refused");
      return ok({
        handled: true,
        command: "start",
        messagesSent: send.sent,
        ignoredReason: null,
      });
    }

    logger.warn({ chat: update.chatId }, "telegram_non_owner_ignored");
    return ok({ handled: false, command: null, messagesSent: 0, ignoredReason: "not_owner" });
  }

  const commandText = parsed?.name ?? null;
  const isKnown = parsed !== null && (COMMANDS as readonly string[]).includes(parsed.name);
  const command: CommandName | null = isKnown ? (parsed.name as CommandName) : null;

  let knownUser = false;

  if (deps.db) {
    const user = await telegramUsersRepo.get(deps.db, update.chatId);
    knownUser = user.ok && user.data !== null;

    if (user.ok && user.data?.last_seen_at) {
      const elapsed = deps.now.getTime() - Date.parse(user.data.last_seen_at);
      if (Number.isFinite(elapsed) && elapsed >= 0 && elapsed < MIN_COMMAND_INTERVAL_MS) {
        logger.info({ chat: update.chatId, command: commandText }, "telegram_command_rate_limited");
        return ok({
          handled: false,
          command: commandText,
          messagesSent: 0,
          ignoredReason: "rate_limited",
        });
      }
    }
  }

  if (update.callbackQuery) {
    const callback = update.callbackQuery;
    const parsedFeedback = parseFeedbackCallback(callback.data);
    if (!parsedFeedback || !deps.db) {
      await deps.telegram.answerCallbackQuery?.({
        callbackQueryId: callback.id,
        text: "Feedback is unavailable for this button.",
      });
      return ok({ handled: false, command: null, messagesSent: 0, ignoredReason: "not_a_command" });
    }
    const recorded = await recordFeedback(deps.db, {
      chatId: update.chatId,
      itemId: parsedFeedback.itemId,
      module: parsedFeedback.module,
      verdict: parsedFeedback.verdict,
      now: deps.now,
    });
    await deps.telegram.answerCallbackQuery?.({
      callbackQueryId: callback.id,
      text: recorded.ok
        ? `Saved: ${FEEDBACK_LABELS[parsedFeedback.verdict]}`
        : "Could not save feedback.",
    });
    if (!recorded.ok) {
      logger.warn({ chat: update.chatId, code: recorded.error.code }, "telegram_feedback_failed");
    } else {
      logger.info({ chat: update.chatId, module: parsedFeedback.module }, "telegram_feedback_saved");
    }
    return ok({ handled: true, command: "feedback", messagesSent: 0, ignoredReason: null });
  }

  if (command === null) {
    const send = await sendBlocks(deps.telegram, update.chatId, unknownCommandBlocks());
    logger.info({ command: commandText }, "telegram_unknown_command");
    return ok({
      handled: true,
      command: commandText,
      messagesSent: send.sent,
      ignoredReason: parsed === null ? "not_a_command" : null,
    });
  }

  const result = await runCommand(
    command,
    {
      db: deps.db,
      chatId: update.chatId,
      now: deps.now,
      runKey: nepalRunKey(deps.now),
    },
    parsed?.args ?? "",
  );

  if (!result.ok) {
    logger.error({ command, code: result.error.code }, "telegram_command_failed");
    const send = await sendBlocks(deps.telegram, update.chatId, [
      { kind: "paragraph", text: `That command could not be completed: ${result.error.message}` },
    ]);
    return ok({ handled: true, command, messagesSent: send.sent, ignoredReason: null });
  }

  const send = await sendBlocks(deps.telegram, update.chatId, result.data);

  if (send.error) {
    logger.error({ command, code: send.error.code }, "telegram_reply_failed");
  } else {
    logger.info({ command, parts: send.sent, owner_only: isOwnerOnlyCommand(command) }, "telegram_command_ok");
  }

  if (deps.db) {
    // The first owner command registers the chat; later ones only move the
    // throttle clock. Both are best effort: a reply already went out.
    const updated = knownUser
      ? await telegramUsersRepo.touch(deps.db, { chatId: update.chatId, now: deps.now })
      : await telegramUsersRepo.register(deps.db, {
          chatId: update.chatId,
          role: "owner",
          now: deps.now,
        });

    if (!updated.ok) logger.warn({ code: updated.error.code }, "telegram_last_seen_update_failed");
  }

  return ok({ handled: true, command, messagesSent: send.sent, ignoredReason: null });
}
