import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";

import { err, fail, ok, type Result } from "@/shared/types/result";

/**
 * Webhook authentication and update parsing.
 *
 * Two independent checks protect the bot:
 *   1. `X-Telegram-Bot-Api-Secret-Token` must equal `TELEGRAM_WEBHOOK_SECRET`
 *      (constant-time, fail closed — no secret configured means no caller).
 *   2. The chat id must equal `TELEGRAM_OWNER_CHAT_ID`. Ownership is never taken
 *      from the message body: a chat is the owner only because configuration says
 *      so, never because a message claims it.
 */

export const WEBHOOK_SECRET_HEADER = "x-telegram-bot-api-secret-token";
/** Commands from one chat are throttled; persisted, so a cold start cannot reset it. */
export const MIN_COMMAND_INTERVAL_MS = 1_000;

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

/** Constant-time comparison of the Telegram secret header. Fails closed. */
export function verifyWebhookSecret(
  header: string | null | undefined,
  secret: string | undefined,
): boolean {
  if (typeof secret !== "string" || secret.length === 0) return false;
  if (typeof header !== "string" || header.length === 0) return false;
  return timingSafeEqual(digest(header), digest(secret));
}

/** Configuration holds the owner chat id as a string (Telegram ids exceed int32). */
export function parseOwnerChatId(value: string | undefined): number | null {
  if (typeof value !== "string" || !/^-?\d+$/.test(value.trim())) return null;
  const parsed = Number(value.trim());
  return Number.isSafeInteger(parsed) ? parsed : null;
}

/**
 * Owner check. Deliberately strict about types: `"123"` must never authorise
 * chat `123` by accident, because the owner id comes from configuration.
 */
export function isOwnerChat(chatId: number, ownerChatId: number | null): boolean {
  if (ownerChatId === null) return false;
  return Number.isSafeInteger(chatId) && chatId === ownerChatId;
}

const updateSchema = z
  .object({
    update_id: z.number().optional(),
    message: z
      .object({
        message_id: z.number().optional(),
        chat: z.object({
          id: z.number(),
          type: z.string().optional(),
        }),
        from: z
          .object({
            id: z.number().optional(),
            is_bot: z.boolean().optional(),
          })
          .optional(),
        text: z.string().optional(),
      })
      .optional(),
    callback_query: z
      .object({
        id: z.string(),
        from: z
          .object({
            id: z.number().optional(),
            is_bot: z.boolean().optional(),
          })
          .optional(),
        data: z.string().optional(),
        message: z
          .object({
            chat: z.object({ id: z.number(), type: z.string().optional() }),
          })
          .optional(),
      })
      .optional(),
  })
  .passthrough();

export type ParsedUpdate = {
  chatId: number;
  chatType: string;
  isPrivate: boolean;
  text: string | null;
  fromId: number | null;
  fromBot: boolean;
  callbackQuery?: { id: string; data: string | null } | null;
};

/**
 * Parse a Telegram update. Unknown update types (edited messages, callbacks,
 * channel posts) return `ok(null)` so the route can answer `200` and ignore them
 * instead of erroring.
 */
export function parseUpdate(raw: unknown): Result<ParsedUpdate | null> {
  const parsed = updateSchema.safeParse(raw);
  if (!parsed.success) {
    return err(fail("telegram_update_invalid", "Update does not match the Telegram schema", {
      stage: "deliver",
    }));
  }

  const callback = parsed.data.callback_query;
  if (callback) {
    const chat = callback.message?.chat;
    if (!chat) return ok(null);
    return ok({
      chatId: chat.id,
      chatType: chat.type ?? "private",
      isPrivate: (chat.type ?? "private") === "private",
      text: null,
      fromId: callback.from?.id ?? null,
      fromBot: callback.from?.is_bot === true,
      callbackQuery: {
        id: callback.id,
        data: typeof callback.data === "string" ? callback.data : null,
      },
    });
  }

  const message = parsed.data.message;
  if (!message) return ok(null);

  return ok({
    chatId: message.chat.id,
    chatType: message.chat.type ?? "private",
    isPrivate: (message.chat.type ?? "private") === "private",
    text: typeof message.text === "string" ? message.text : null,
    fromId: message.from?.id ?? null,
    fromBot: message.from?.is_bot === true,
    callbackQuery: null,
  });
}
