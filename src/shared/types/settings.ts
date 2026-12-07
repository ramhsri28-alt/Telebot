import type { ModuleId } from "./modules";

/**
 * Settings shapes shared by the server (schema, scheduler, cron routes) and the
 * dashboard form. Types only — no database, no env, no `node:` imports — so the
 * browser bundle can import this file safely.
 */

export const NEPAL_TIMEZONE = "Asia/Kathmandu" as const;

export type OwnerSettings = {
  age: number;
  country: string;
  /** Empty means "use the default Nepal-usable payout list". */
  payoutMethods: string[];
  notificationsEnabled: boolean;
  deliveriesPerDay: 1 | 2;
  /** Wall-clock `HH:MM` in Asia/Kathmandu, ascending, one per delivery. */
  deliveryTimes: string[];
  timezone: typeof NEPAL_TIMEZONE;
  /** Automation collection schedules controlled from the dashboard. */
  earningCollectionEnabled: boolean;
  earningCollectionTime: string;
  careerCollectionEnabled: boolean;
  careerCollectionTime: string;
  newsCollectionEnabled: boolean;
  newsCollectionTime: string;
};

export type SettingsDefaults = { age: number; country: string };

export type ModulePreferences = Partial<Record<ModuleId, boolean>>;

export type ModulePreferenceMap = Record<ModuleId, boolean>;
