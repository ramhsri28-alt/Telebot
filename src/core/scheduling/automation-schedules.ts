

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

export type AutomationSyncResult = {
  ok: boolean;
  synced: boolean;
  warnings: string[];
};

const SCHEDULE_NAMES: Record<AutomationModule, string> = {
  earning: "telebot-earning-collection",
  career: "telebot-career-collection",
  news: "telebot-news-collection",
};

const TOPIC = "telebot-automation";

function nptTimeToUtcCron(time: string): string {
  const [hours = "0", minutes = "0"] = time.split(":");
  const nptMinutes = Number(hours) * 60 + Number(minutes);
  const utcMinutes = ((nptMinutes - 345) % 1440 + 1440) % 1440;
  const utcHour = Math.floor(utcMinutes / 60);
  const utcMinute = utcMinutes % 60;
  return `${utcMinute} ${utcHour} * * *`;
}

export async function syncAutomationSchedules(
  settings: AutomationScheduleSettings,
): Promise<AutomationSyncResult> {
  const warnings: string[] = [];

  // The Vercel Schedules SDK authenticates with the deployment OIDC token. Outside
  // Vercel (local development and tests) there is nothing to sync; the saved
  // settings remain the source of truth and are applied on the next deployment
  // save that runs inside Vercel.
  if (!process.env.VERCEL_OIDC_TOKEN) {
    return { ok: true, synced: false, warnings };
  }

  let Schedules: typeof import("@vercel/schedules").Schedules;
  try {
    ({ Schedules } = await import("@vercel/schedules"));
  } catch {
    warnings.push("automation_scheduler_unavailable");
    return { ok: false, synced: false, warnings };
  }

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
        const cron = nptTimeToUtcCron(schedule.time);
        let exists = false;
        try {
          const current = await Schedules.get({ name });
          exists = true;
          if (current.state !== "active") {
            await Schedules.enable({ name });
          }
        } catch (error) {
          const code = (error as { code?: string }).code;
          if (code !== "not_found") throw error;
        }

        if (exists) {
          await Schedules.update({
            name,
            expression: { type: "cron", cron },
            timezone: "UTC",
            target: { topic: TOPIC },
            payload: { module, kind: "collection" },
          });
        } else {
          try {
            await Schedules.create({
              name,
              target: { topic: TOPIC },
              expression: { type: "cron", cron },
              timezone: "UTC",
              payload: { module, kind: "collection" },
            });
          } catch (error) {
            const code = (error as { code?: string }).code;
            if (code === "schedule_already_exists") {
              await Schedules.update({
                name,
                expression: { type: "cron", cron },
                timezone: "UTC",
                target: { topic: TOPIC },
                payload: { module, kind: "collection" },
              });
            } else {
              throw error;
            }
          }
        }
      } else {
        try {
          await Schedules.delete({ name });
        } catch (error) {
          const code = (error as { code?: string }).code;
          if (code !== "not_found") throw error;
        }
      }
    } catch {
      allOk = false;
      warnings.push(`automation_schedule_sync_failed:${module}`);
    }
  }

  return { ok: allOk, synced: true, warnings };
}
