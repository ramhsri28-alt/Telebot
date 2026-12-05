import { dbFailInvalid, type DbResult, type QueryClient } from "../query-client";
import { ownerSettingsRowSchema, parseFirstRow, type OwnerSettingsRow } from "../schema";

/**
 * `owner_settings` access. One row, id = 'owner' (see the 20261205090000
 * migration). Writes are an upsert on that fixed key, so saving twice can never
 * create a second settings row.
 */

const SETTINGS_COLUMNS =
  "id,age,country,payout_methods,notifications_enabled,deliveries_per_day,delivery_times,timezone,created_at,updated_at";

export type OwnerSettingsWrite = {
  age: number;
  country: string;
  payoutMethods: readonly string[];
  notificationsEnabled: boolean;
  deliveriesPerDay: number;
  deliveryTimes: readonly string[];
};

async function get(db: QueryClient): Promise<DbResult<OwnerSettingsRow | null>> {
  const result = await db.table<unknown>("owner_settings").select({
    columns: SETTINGS_COLUMNS,
    filters: [{ column: "id", op: "eq", value: "owner" }],
    limit: 1,
  });
  if (!result.ok) return result;
  return parseFirstRow(ownerSettingsRowSchema, result.data);
}

async function upsert(
  db: QueryClient,
  settings: OwnerSettingsWrite,
): Promise<DbResult<OwnerSettingsRow | null>> {
  if (!Number.isInteger(settings.age)) return dbFailInvalid("age");
  if (!/^[A-Z]{2}$/.test(settings.country)) return dbFailInvalid("country");

  const result = await db.table<unknown>("owner_settings").upsert(
    [
      {
        id: "owner",
        age: settings.age,
        country: settings.country,
        payout_methods: [...settings.payoutMethods],
        notifications_enabled: settings.notificationsEnabled,
        deliveries_per_day: settings.deliveriesPerDay,
        delivery_times: [...settings.deliveryTimes],
        timezone: "Asia/Kathmandu",
      },
    ],
    { onConflict: "id", select: SETTINGS_COLUMNS },
  );
  if (!result.ok) return result;
  return parseFirstRow(ownerSettingsRowSchema, result.data);
}

export const ownerSettingsRepo = { get, upsert };
