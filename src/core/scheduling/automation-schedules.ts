import { effectiveDeliveryTimes } from "./delivery-plan";

/**
 * Owner-controlled automation schedules, applied to the real Vercel Schedules
 * service at save time so no redeployment is needed. Two kinds of schedule:
 *
 *  - collection: one per enabled module (`telebot-*-collection`), which enqueues
 *    the module's collection route through the automation queue;
 *  - delivery: one per configured delivery slot (`telebot-delivery-slot-N`),
 *    which enqueues the delivery sweeper at that Nepal wall-clock time.
 *
 * Delivery slots matter because a static Vercel Cron expression cannot follow a
 * time the owner edits in the dashboard: Hobby cron fires a fixed expression once
 * a day. The saved `owner_settings.delivery_times` therefore *is* the schedule,
 * and this module makes the production scheduler match it.
 *
 * The names are stable, so a change updates the existing schedule in place
 * (Hobby teams have a monthly cap on dynamic schedule creations) and shrinking
 * the schedule deletes the slot that no longer exists.
 */

export type AutomationModule = "earning" | "career" | "news";

export type AutomationSchedule = {
  enabled: boolean;
  time: string;
};

export type AutomationScheduleSettings = {
  earning: AutomationSchedule;
  career: AutomationSchedule;
  news: AutomationSchedule;
};

export type DeliveryScheduleSettings = {
  notificationsEnabled: boolean;
  deliveriesPerDay: 1 | 2;
  /** Wall-clock `HH:MM` in Asia/Kathmandu, as saved in `owner_settings`. */
  deliveryTimes: readonly string[];
};

export type AutomationSyncResult = {
  ok: boolean;
  synced: boolean;
  warnings: string[];
};

type SchedulesClient = typeof import("@vercel/schedules").Schedules;

const SCHEDULE_NAMES: Record<AutomationModule, string> = {
  earning: "telebot-earning-collection",
  career: "telebot-career-collection",
  news: "telebot-news-collection",
};

const AUTOMATION_TOPIC = "telebot-automation";
const DELIVERY_TOPIC = "telebot-delivery";

/** One schedule per delivery slot; the index is the slot (`0` and `1`). */
const DELIVERY_SCHEDULE_NAMES = ["telebot-delivery-slot-1", "telebot-delivery-slot-2"] as const;

/** Nepal wall-clock `HH:MM` → UTC cron expression (NPT is UTC+05:45, no DST). */
function nptTimeToUtcCron(time: string): string {
  const [hours = "0", minutes = "0"] = time.split(":");
  const nptMinutes = Number(hours) * 60 + Number(minutes);
  const utcMinutes = ((nptMinutes - 345) % 1440 + 1440) % 1440;
  const utcHour = Math.floor(utcMinutes / 60);
  const utcMinute = utcMinutes % 60;
  return `${utcMinute} ${utcHour} * * *`;
}

function errorCodeOf(error: unknown): string | undefined {
  return (error as { code?: string } | null)?.code;
}

/**
 * Creates the schedule, or updates the existing one of the same name in place.
 * The SDK also enables a schedule that exists but is disabled, so a previously
 * disabled slot does not silently stay off.
 */
async function ensureSchedule(
  client: SchedulesClient,
  input: { name: string; cron: string; topic: string; payload: unknown },
): Promise<void> {
  let exists = false;
  try {
    const current = await client.get({ name: input.name });
    exists = true;
    if (current.state !== "active") {
      await client.enable({ name: input.name });
    }
  } catch (error) {
    if (errorCodeOf(error) !== "not_found") throw error;
  }

  const params = {
    name: input.name,
    expression: { type: "cron" as const, cron: input.cron },
    timezone: "UTC",
    target: { topic: input.topic },
    payload: input.payload,
  };

  if (exists) {
    await client.update(params);
    return;
  }

  try {
    await client.create(params);
  } catch (error) {
    if (errorCodeOf(error) !== "schedule_already_exists") throw error;
    await client.update(params);
  }
}

/** Removes a schedule that is no longer wanted; a missing one is already correct. */
async function removeSchedule(client: SchedulesClient, name: string): Promise<void> {
  try {
    await client.delete({ name });
  } catch (error) {
    if (errorCodeOf(error) !== "not_found") throw error;
  }
}

/**
 * Where this process runs, as far as the scheduler is concerned.
 *
 * Vercel sets `VERCEL` on every deployment and `VERCEL_ENV` to `production`,
 * `preview` or `development`. The SDK always acts on the environment of the
 * deployment that runs the code, so a preview can never reach the production
 * schedules; this gate makes that explicit instead of relying on the SDK alone.
 */
type SchedulerScope = "production" | "preview" | "off-vercel";

function schedulerScope(): SchedulerScope {
  if (!process.env.VERCEL) return "off-vercel";
  return process.env.VERCEL_ENV === "production" ? "production" : "preview";
}

/**
 * Opens the scheduler client, or returns the result the caller must report.
 *
 * The decision is "where am I running", not "is a particular env var set":
 *  - off Vercel there is no scheduler to talk to, so the sync is a clean no-op;
 *  - on a preview deployment the sync is skipped with a warning, so a preview
 *    save can neither create nor move a production schedule;
 *  - in production a missing or rejected credential must surface as a warning
 *    rather than a silent no-op that lets a save look applied when nothing was
 *    scheduled. The SDK resolves its own OIDC token.
 */
async function openScheduler(): Promise<{ client: SchedulesClient } | { result: AutomationSyncResult }> {
  const scope = schedulerScope();

  if (scope === "off-vercel") {
    return { result: { ok: true, synced: false, warnings: [] } };
  }

  if (scope === "preview") {
    return { result: { ok: true, synced: false, warnings: ["scheduler_preview_not_synced"] } };
  }

  try {
    const { Schedules } = await import("@vercel/schedules");
    return { client: Schedules };
  } catch {
    return { result: { ok: false, synced: false, warnings: ["automation_scheduler_unavailable"] } };
  }
}

export async function syncAutomationSchedules(
  settings: AutomationScheduleSettings,
): Promise<AutomationSyncResult> {
  const warnings: string[] = [];
  const opened = await openScheduler();
  if ("result" in opened) return opened.result;
  const client = opened.client;

  const entries: Array<[AutomationModule, AutomationSchedule]> = [
    ["earning", settings.earning],
    ["career", settings.career],
    ["news", settings.news],
  ];

  let allOk = true;
  for (const [module, schedule] of entries) {
    const name = SCHEDULE_NAMES[module];
    try {
      if (schedule.enabled) {
        await ensureSchedule(client, {
          name,
          cron: nptTimeToUtcCron(schedule.time),
          topic: AUTOMATION_TOPIC,
          payload: { module, kind: "collection" },
        });
      } else {
        await removeSchedule(client, name);
      }
    } catch {
      allOk = false;
      warnings.push(`automation_schedule_sync_failed:${module}`);
    }
  }

  return { ok: allOk, synced: true, warnings };
}

/**
 * Mirrors the saved delivery schedule onto Vercel Schedules: one daily schedule
 * per configured slot, at exactly the Nepal time the owner saved.
 *
 * Consequences of a change are part of the contract:
 *  - a new time updates the same schedule name, so no duplicate job is created;
 *  - `deliveriesPerDay` going 2 → 1 deletes the second slot;
 *  - notifications off deletes every slot.
 *
 * The delivery route still re-checks the saved time, so an early or late fire can
 * only deliver a slot that is actually due.
 */
export async function syncDeliverySchedules(
  settings: DeliveryScheduleSettings,
): Promise<AutomationSyncResult> {
  const warnings: string[] = [];
  const opened = await openScheduler();
  if ("result" in opened) return opened.result;
  const client = opened.client;

  const times = settings.notificationsEnabled
    ? effectiveDeliveryTimes({
        notificationsEnabled: true,
        deliveriesPerDay: settings.deliveriesPerDay,
        deliveryTimes: settings.deliveryTimes,
      })
    : [];

  let allOk = true;
  for (const [slot, name] of DELIVERY_SCHEDULE_NAMES.entries()) {
    const time = times[slot];
    try {
      if (time === undefined) {
        await removeSchedule(client, name);
        continue;
      }
      await ensureSchedule(client, {
        name,
        cron: nptTimeToUtcCron(time),
        topic: DELIVERY_TOPIC,
        payload: { kind: "delivery", slot },
      });
    } catch {
      allOk = false;
      warnings.push(`delivery_schedule_sync_failed:slot-${slot + 1}`);
    }
  }

  return { ok: allOk, synced: true, warnings };
}
