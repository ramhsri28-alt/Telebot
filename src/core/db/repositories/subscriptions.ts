import type { ModuleId } from "@/shared/types/modules";
import { dbFailInvalid, type DbResult, type QueryClient } from "../query-client";
import { parseRows, subscriptionRowSchema, type SubscriptionRow } from "../schema";

const SUBSCRIPTION_COLUMNS =
  "id,chat_id,module,is_enabled,delivery_mode,created_at,updated_at";

async function listEnabledForModule(
  db: QueryClient,
  module: ModuleId,
): Promise<DbResult<SubscriptionRow[]>> {
  const result = await db.table<unknown>("subscriptions").select({
    columns: SUBSCRIPTION_COLUMNS,
    filters: [
      { column: "module", op: "eq", value: module },
      { column: "is_enabled", op: "eq", value: true },
    ],
    order: [{ column: "chat_id", ascending: true }],
    limit: 100,
  });
  if (!result.ok) return result;
  return parseRows(subscriptionRowSchema, result.data);
}

async function upsert(
  db: QueryClient,
  input: {
    chatId: number;
    module: ModuleId;
    isEnabled: boolean;
    deliveryMode?: "push" | "digest" | "off";
  },
): Promise<DbResult<SubscriptionRow[]>> {
  if (!Number.isInteger(input.chatId)) return dbFailInvalid("chat_id");

  const result = await db.table<unknown>("subscriptions").upsert(
    [
      {
        chat_id: input.chatId,
        module: input.module,
        is_enabled: input.isEnabled,
        ...(input.deliveryMode ? { delivery_mode: input.deliveryMode } : {}),
      },
    ],
    { onConflict: "chat_id,module", select: SUBSCRIPTION_COLUMNS },
  );
  if (!result.ok) return result;
  return parseRows(subscriptionRowSchema, result.data);
}

export const subscriptionsRepo = {
  listEnabledForModule,
  upsert,
};
