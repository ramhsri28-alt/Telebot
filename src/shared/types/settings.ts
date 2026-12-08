import type { ModuleId } from "./modules";

/**
 * Settings shapes shared by the server (schema, scheduler, cron routes) and the
 * dashboard form. Types only — no database, no env, no `node:` imports — so the
 * browser bundle can import this file safely.
 */

/**
 * Display names for the payout routes the payment gate knows about. Shared by the
 * settings form and the dashboard profile summary so the two never disagree.
 */
export const PAYOUT_METHOD_LABELS: Record<string, string> = {
  bank_np: "Nepali bank account",
  esewa: "eSewa",
  khalti: "Khalti",
  ime_pay: "IME Pay",
  connect_ips: "Connect IPS",
  bank_transfer_np: "Bank transfer (Nepal)",
  gift_card: "Gift card",
  wise_np: "Wise",
  payoneer_np: "Payoneer",
};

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
