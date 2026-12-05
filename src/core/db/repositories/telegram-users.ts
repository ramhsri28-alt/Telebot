import { dbFailInvalid, dbOk, type DbResult, type QueryClient } from "../query-client";
import {
  parseFirstRow,
  telegramUserRowSchema,
  type TelegramUserRow,
} from "../schema";

/**
 * `telegram_users` bookkeeping.
 *
 * Only two things are stored here: who a chat is (role/language/active) and when
 * it was last seen. Authorisation itself never comes from this table — the owner
 * is `TELEGRAM_OWNER_CHAT_ID`, full stop. `last_seen_at` doubles as the persisted
 * rate-limit clock, so a cold start cannot reset it.
 */

const USER_COLUMNS =
  "id,chat_id,username,first_name,role,language,is_active,quiet_hours_start,quiet_hours_end,last_seen_at,created_at,updated_at";

async function get(db: QueryClient, chatId: number): Promise<DbResult<TelegramUserRow | null>> {
  if (!Number.isSafeInteger(chatId)) return dbFailInvalid("chat_id");

  const result = await db.table<unknown>("telegram_users").select({
    columns: USER_COLUMNS,
    filters: [{ column: "chat_id", op: "eq", value: chatId }],
    limit: 1,
  });
  if (!result.ok) return result;
  return parseFirstRow(telegramUserRowSchema, result.data);
}

/** Idempotent registration: repeating `/start` updates the row, never duplicates it. */
async function register(
  db: QueryClient,
  input: {
    chatId: number;
    role?: "owner" | "subscriber";
    language?: "ne" | "en";
    username?: string | null;
    firstName?: string | null;
    now?: Date;
  },
): Promise<DbResult<TelegramUserRow | null>> {
  if (!Number.isSafeInteger(input.chatId)) return dbFailInvalid("chat_id");

  const now = (input.now ?? new Date()).toISOString();
  const result = await db.table<unknown>("telegram_users").upsert(
    [
      {
        chat_id: input.chatId,
        role: input.role ?? "subscriber",
        language: input.language ?? "en",
        is_active: true,
        username: input.username ?? null,
        first_name: input.firstName ?? null,
        last_seen_at: now,
      },
    ],
    { onConflict: "chat_id", select: USER_COLUMNS },
  );
  if (!result.ok) return result;
  return parseFirstRow(telegramUserRowSchema, result.data);
}

async function touch(
  db: QueryClient,
  input: { chatId: number; now?: Date },
): Promise<DbResult<TelegramUserRow[]>> {
  if (!Number.isSafeInteger(input.chatId)) return dbFailInvalid("chat_id");

  const result = await db.table<unknown>("telegram_users").update(
    { last_seen_at: (input.now ?? new Date()).toISOString() },
    [{ column: "chat_id", op: "eq", value: input.chatId }],
  );
  if (!result.ok) return result;
  const parsed = parseFirstRow(telegramUserRowSchema, result.data);
  if (!parsed.ok) return parsed;
  return dbOk(parsed.data ? [parsed.data] : []);
}

/** A `403` from Telegram means the chat blocked the bot: stop trying. */
async function setActive(
  db: QueryClient,
  input: { chatId: number; isActive: boolean; now?: Date },
): Promise<DbResult<TelegramUserRow[]>> {
  if (!Number.isSafeInteger(input.chatId)) return dbFailInvalid("chat_id");

  const result = await db.table<unknown>("telegram_users").update(
    { is_active: input.isActive, last_seen_at: (input.now ?? new Date()).toISOString() },
    [{ column: "chat_id", op: "eq", value: input.chatId }],
  );
  if (!result.ok) return result;
  const parsed = parseFirstRow(telegramUserRowSchema, result.data);
  if (!parsed.ok) return parsed;
  return dbOk(parsed.data ? [parsed.data] : []);
}

export const telegramUsersRepo = { get, register, touch, setActive };
