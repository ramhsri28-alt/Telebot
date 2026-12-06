import {
  earningRepo,
  itemModulesRepo,
  ownerSettingsRepo,
  subscriptionsRepo,
  type DbResult,
  type OwnerSettingsRow,
  type QueryClient,
} from "@/core/db";
import { eligibilityStatus, evaluateEligibility, type OwnerProfile } from "@/core/eligibility";
import { syncAutomationSchedules } from "@/core/scheduling/automation-schedules";
import { err, fail, ok, type Result } from "@/shared/types/result";
import { MODULE_IDS, type ModuleId } from "@/shared/types/modules";
import {
  NEPAL_TIMEZONE,
  type ModulePreferenceMap,
  type ModulePreferences,
  type OwnerSettings,
  type SettingsDefaults,
} from "@/shared/types/settings";
import { z } from "zod";

/**
 * Owner settings: the eligibility profile and the Nepal-time delivery schedule.
 *
 * This module is the single place that decides what the owner's settings *mean*.
 * Every consumer — the earning route, the delivery cron, the dashboard page — asks
 * for `OwnerSettings` here instead of reading `OWNER_AGE` / `OWNER_COUNTRY` or
 * hardcoding a delivery hour.
 *
 * Precedence: a saved `owner_settings` row wins; the environment values
 * (`OWNER_AGE`, `OWNER_COUNTRY`) are only the fallback used before the owner has
 * saved anything. Nothing about the owner is compiled in.
 */

export { NEPAL_TIMEZONE };
export type { ModulePreferences, OwnerSettings, SettingsDefaults };

export const DEFAULT_AGE = 17;
export const DEFAULT_COUNTRY = "NP";
export const DEFAULT_DELIVERY_TIME = "06:00";
export const DEFAULT_DELIVERIES_PER_DAY = 1;

/** Payout routes the payment gate accepts by default (mirrors core/eligibility). */
export { NEPAL_USABLE_PAYOUTS } from "@/core/eligibility";

const TIME_PATTERN = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

export function settingsDefaultsFromConfig(config: {
  OWNER_AGE: number;
  OWNER_COUNTRY: string;
}): SettingsDefaults {
  return { age: config.OWNER_AGE, country: config.OWNER_COUNTRY };
}

export function defaultSettings(defaults: SettingsDefaults): OwnerSettings {
  return {
    age: defaults.age,
    country: defaults.country,
    payoutMethods: [],
    notificationsEnabled: true,
    deliveriesPerDay: DEFAULT_DELIVERIES_PER_DAY,
    deliveryTimes: [DEFAULT_DELIVERY_TIME],
    timezone: NEPAL_TIMEZONE,
    earningCollectionEnabled: true,
    earningCollectionTime: "07:00",
    newsCollectionEnabled: true,
    newsCollectionTime: "07:15",
  };
}

const timeSchema = z.string().regex(TIME_PATTERN, "Use 24-hour HH:MM, e.g. 06:00");

/**
 * Validated settings input. This is the only accepted shape from the dashboard:
 * an invalid age, country, hour or slot count is rejected with the offending path
 * rather than silently coerced.
 */
export const settingsInputSchema = z
  .object({
    age: z.number().int().min(13, "Age must be at least 13").max(120, "Age must be 120 or less"),
    country: z
      .string()
      .regex(/^[A-Z]{2}$/, "Country must be a two-letter ISO code, e.g. NP"),
    payoutMethods: z.array(z.string().min(1).max(40)).max(20).default([]),
    notificationsEnabled: z.boolean(),
    deliveriesPerDay: z.union([z.literal(1), z.literal(2)]),
    deliveryTimes: z.array(timeSchema).min(1).max(2),
    earningCollectionEnabled: z.boolean().default(true),
    earningCollectionTime: timeSchema.default("07:00"),
    newsCollectionEnabled: z.boolean().default(true),
    newsCollectionTime: timeSchema.default("07:15"),
  })
  .superRefine((value, ctx) => {
    if (value.deliveryTimes.length !== value.deliveriesPerDay) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["deliveryTimes"],
        message: `Exactly ${value.deliveriesPerDay} delivery time${value.deliveriesPerDay === 1 ? "" : "s"} are required`,
      });
    }

    const unique = new Set(value.deliveryTimes);
    if (unique.size !== value.deliveryTimes.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["deliveryTimes"],
        message: "Delivery times must be different from each other",
      });
    }

    const sorted = [...value.deliveryTimes].sort();
    if (sorted.join(",") !== value.deliveryTimes.join(",")) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["deliveryTimes"],
        message: "Delivery times must be in ascending order",
      });
    }
  });

export type SettingsInput = z.infer<typeof settingsInputSchema>;

export const modulePreferencesSchema = z
  .object({
    earning: z.boolean(),
    career: z.boolean(),
    news: z.boolean(),
    loksewa: z.boolean(),
  })
  .partial();

function fromRow(row: OwnerSettingsRow): OwnerSettings {
  const deliveriesPerDay: 1 | 2 = row.deliveries_per_day === 2 ? 2 : 1;
  const times = row.delivery_times.length > 0 ? row.delivery_times : [DEFAULT_DELIVERY_TIME];

  return {
    age: row.age,
    country: row.country,
    payoutMethods: [...row.payout_methods],
    notificationsEnabled: row.notifications_enabled,
    deliveriesPerDay,
    deliveryTimes: times.slice(0, deliveriesPerDay),
    timezone: NEPAL_TIMEZONE,
    earningCollectionEnabled: row.earning_collection_enabled ?? true,
    earningCollectionTime: row.earning_collection_time ?? "07:00",
    newsCollectionEnabled: row.news_collection_enabled ?? true,
    newsCollectionTime: row.news_collection_time ?? "07:15",
  };
}

/** The paid-work gates' view of the owner. */
export function ownerProfileOf(settings: OwnerSettings): OwnerProfile {
  return {
    age: settings.age,
    country: settings.country,
    payoutMethods: settings.payoutMethods,
  };
}

function fromDb<T>(result: DbResult<T>, code: string): Result<T> {
  if (result.ok) return ok(result.data);
  return err(fail(result.error.code ?? code, result.error.message, { stage: "persist" }));
}

/**
 * Reads the saved settings, falling back to the environment defaults when the row
 * is absent (a fresh database). A stored row always wins.
 */
export async function loadOwnerSettings(
  db: QueryClient,
  defaults: SettingsDefaults,
): Promise<Result<OwnerSettings>> {
  const stored = await ownerSettingsRepo.get(db);
  if (!stored.ok) return fromDb(stored, "settings_read_failed");
  if (!stored.data) return ok(defaultSettings(defaults));
  return ok(fromRow(stored.data));
}

export type SaveSettingsOutcome = {
  settings: OwnerSettings;
  eligibility: { checked: number; changed: number };
  modules: ModulePreferences;
  warnings: string[];
};

/**
 * Validates and persists settings, then re-evaluates stored earning memberships so
 * an age or country change reaches what the next briefing will actually show.
 */
export async function saveOwnerSettings(
  db: QueryClient,
  input: { settings: unknown; modules?: unknown; ownerChatId: number | null },
): Promise<Result<SaveSettingsOutcome>> {
  const parsed = settingsInputSchema.safeParse(input.settings);
  if (!parsed.success) {
    return err(
      fail("invalid_settings", parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "), {
        stage: "persist",
      }),
    );
  }

  const modulesParsed = modulePreferencesSchema.safeParse(input.modules ?? {});
  if (!modulesParsed.success) {
    return err(fail("invalid_module_preferences", "Module preferences must be booleans", { stage: "persist" }));
  }

  const previousRow = await ownerSettingsRepo.get(db);
  const previousSettings =
    previousRow.ok && previousRow.data ? fromRow(previousRow.data) : null;

  // Sync the real scheduler before persisting, so a failed schedule update does
  // not leave the database and Vercel schedules out of step. This is a no-op
  // when the Vercel Schedules runtime is unavailable (local/test).
  const syncResult = await syncAutomationSchedules({
    earning: {
      enabled: parsed.data.earningCollectionEnabled,
      time: parsed.data.earningCollectionTime,
    },
    news: {
      enabled: parsed.data.newsCollectionEnabled,
      time: parsed.data.newsCollectionTime,
    },
  });
  if (!syncResult.ok) {
    return err(
      fail(
        "automation_schedule_sync_failed",
        syncResult.warnings.join("; ") || "automation schedule sync failed",
        { stage: "schedule" },
      ),
    );
  }

  const written = await ownerSettingsRepo.upsert(db, {
    age: parsed.data.age,
    country: parsed.data.country,
    payoutMethods: parsed.data.payoutMethods,
    notificationsEnabled: parsed.data.notificationsEnabled,
    deliveriesPerDay: parsed.data.deliveriesPerDay,
    deliveryTimes: parsed.data.deliveryTimes,
    earningCollectionEnabled: parsed.data.earningCollectionEnabled,
    earningCollectionTime: parsed.data.earningCollectionTime,
    newsCollectionEnabled: parsed.data.newsCollectionEnabled,
    newsCollectionTime: parsed.data.newsCollectionTime,
  });
  if (!written.ok) {
    // Best-effort revert of the scheduler to the previously saved state.
    if (previousSettings) {
      await syncAutomationSchedules({
        earning: {
          enabled: previousSettings.earningCollectionEnabled,
          time: previousSettings.earningCollectionTime,
        },
        news: {
          enabled: previousSettings.newsCollectionEnabled,
          time: previousSettings.newsCollectionTime,
        },
      }).catch(() => undefined);
    }
    return fromDb(written, "settings_write_failed");
  }
  if (!written.ok) return fromDb(written, "settings_write_failed");
  if (!written.data) return err(fail("settings_write_failed", "The settings row was not returned", { stage: "persist" }));

  const settings = fromRow(written.data);
  const warnings: string[] = [...syncResult.warnings];
  const modules: ModulePreferences = {};

  const requestedModules = modulesParsed.data;
  const hasModuleChanges = Object.keys(requestedModules).length > 0;

  if (hasModuleChanges && input.ownerChatId === null) {
    // Without a chat id there is nowhere to persist a subscription: say so instead
    // of pretending the preference was saved.
    warnings.push("module_preferences_not_saved_telegram_owner_chat_id_missing");
  } else if (input.ownerChatId !== null) {
    for (const moduleId of MODULE_IDS) {
      const value = requestedModules[moduleId];
      if (value === undefined) continue;
      const saved = await subscriptionsRepo.upsert(db, {
        chatId: input.ownerChatId,
        module: moduleId,
        isEnabled: value,
        deliveryMode: value ? "push" : "off",
      });
      if (!saved.ok) return fromDb(saved, "module_preference_write_failed");
      modules[moduleId] = value;
    }
  }

  const recomputed = await recomputeEarningEligibility(db, ownerProfileOf(settings));
  if (!recomputed.ok) return recomputed;

  return ok({ settings, eligibility: recomputed.data, modules, warnings });
}

export type EligibilityRecompute = { checked: number; changed: number };

/**
 * Re-applies the three gates to stored earning memberships using the eligibility
 * facts already persisted with each opportunity (`min_age`, `country_scope`,
 * `payment_methods`). This is what makes an age change 17 → 18 affect delivery
 * immediately, not only the next collection.
 *
 * `payoutRequiresAdult` is not stored per item, so a payout-age restriction is
 * re-derived on the next collection; everything the owner can edit here (age,
 * country, payout routes) is recomputed now.
 */
export async function recomputeEarningEligibility(
  db: QueryClient,
  owner: OwnerProfile,
): Promise<Result<EligibilityRecompute>> {
  const memberships = await itemModulesRepo.list(db, { module: "earning", limit: 200 });
  if (!memberships.ok) return fromDb(memberships, "membership_read_failed");
  if (memberships.data.length === 0) return ok({ checked: 0, changed: 0 });

  const details = await earningRepo.findDetailsByIds(
    db,
    memberships.data.map((row) => row.item_id),
  );
  if (!details.ok) return fromDb(details, "earning_detail_read_failed");

  const detailByItem = new Map(details.data.map((detail) => [detail.item_id, detail]));
  let checked = 0;
  let changed = 0;

  for (const membership of memberships.data) {
    const detail = detailByItem.get(membership.item_id);
    if (!detail) continue;
    checked += 1;

    const guardianHeld = membership.eligibility_status === "guardian_permitted";
    const facts = {
      minAge: detail.min_age,
      requiresAge18: detail.min_age !== null && detail.min_age >= 18 ? true : null,
      countryScope: detail.country_scope,
      paymentMethods: detail.payment_methods,
      guardianAllowed: guardianHeld ? true : null,
      guardianRequired: guardianHeld ? true : null,
      payoutRequiresAdult: null,
      manualReview: false,
    };

    const verdicts = evaluateEligibility(facts, owner);
    const status = eligibilityStatus(verdicts, { facts, owner });

    if (status === membership.eligibility_status) continue;

    const updated = await itemModulesRepo.upsertMany(db, [
      {
        itemId: membership.item_id,
        module: "earning",
        eligibilityStatus: status,
        eligibilityVerdicts: verdicts,
      },
    ]);
    if (!updated.ok) return fromDb(updated, "membership_update_failed");

    const detailUpdate = await earningRepo.upsertMany(db, [
      { itemId: membership.item_id, eligibilityVerdicts: verdicts },
    ]);
    if (!detailUpdate.ok) return fromDb(detailUpdate, "earning_detail_update_failed");

    changed += 1;
  }

  return ok({ checked, changed });
}

export type SettingsView = {
  settings: OwnerSettings;
  modules: ModulePreferenceMap;
  ownerChatConfigured: boolean;
  timezone: typeof NEPAL_TIMEZONE;
};

/** Settings plus the per-module delivery preferences the dashboard renders. */
export async function loadSettingsView(
  db: QueryClient,
  input: { defaults: SettingsDefaults; ownerChatId: number | null },
): Promise<Result<SettingsView>> {
  const settings = await loadOwnerSettings(db, input.defaults);
  if (!settings.ok) return settings;

  const modules = {} as Record<ModuleId, boolean>;
  for (const moduleId of MODULE_IDS) {
    // No row means the owner receives the module: that is how delivery already
    // treats an absent subscription.
    modules[moduleId] = true;
    if (input.ownerChatId === null) continue;

    const subscription = await subscriptionsRepo.get(db, {
      chatId: input.ownerChatId,
      module: moduleId,
    });
    if (!subscription.ok) return fromDb(subscription, "module_preference_read_failed");
    if (subscription.data) {
      modules[moduleId] =
        subscription.data.is_enabled && subscription.data.delivery_mode !== "off";
    }
  }

  return ok({
    settings: settings.data,
    modules,
    ownerChatConfigured: input.ownerChatId !== null,
    timezone: NEPAL_TIMEZONE,
  });
}
