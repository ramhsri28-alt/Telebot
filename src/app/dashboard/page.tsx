import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { getConfigResult } from "@/core/config/env";
import { getQueryClient } from "@/core/db";
import { SESSION_COOKIE, guardDashboardToken } from "@/core/dashboard";
import { loadOperationalStatus } from "@/core/operations";
import { planDelivery } from "@/core/scheduling";
import { loadSettingsView, settingsDefaultsFromConfig } from "@/core/settings";
import { parseOwnerChatId } from "@/core/telegram/verify";
import { nepalDate, nepalRunKey } from "@/shared/utils/nepal-time";

import { declaredSources } from "../_lib/status";
import { SettingsForm } from "./settings-form";
import { OperationalSections } from "./status-section";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const cookieStore = await cookies();
  const guard = guardDashboardToken(cookieStore.get(SESSION_COOKIE)?.value ?? null);

  if (!guard.ok && guard.status === 401) redirect("/login");
  if (!guard.ok) {
    return (
      <main className="page">
        <header>
          <p className="eyebrow">Settings</p>
          <h1>Dashboard unavailable</h1>
        </header>
        <div className="notice error">
          <strong>Not configured</strong>
          <p>
            Set <code>DASHBOARD_PASSWORD</code> and <code>DASHBOARD_SESSION_SECRET</code>, plus the
            Supabase variables, then redeploy. Nothing is exposed while these are missing.
          </p>
        </div>
      </main>
    );
  }

  const config = getConfigResult();
  if (!config.ok) {
    return (
      <main className="page">
        <h1>Dashboard unavailable</h1>
        <div className="notice error">
          The environment is invalid. Variable names only: {config.issues.join(", ")}
        </div>
      </main>
    );
  }

  const db = getQueryClient();
  if (!db.ok) {
    return (
      <main className="page">
        <h1>Dashboard unavailable</h1>
        <div className="notice warn">
          The database is not configured yet, so there is nowhere to store settings. Set{" "}
          <code>SUPABASE_URL</code> and <code>SUPABASE_SERVICE_ROLE_KEY</code>.
        </div>
      </main>
    );
  }

  const ownerChatId = parseOwnerChatId(config.config.TELEGRAM_OWNER_CHAT_ID);
  const view = await loadSettingsView(db.data, {
    defaults: settingsDefaultsFromConfig(config.config),
    ownerChatId,
  });

  if (!view.ok) {
    return (
      <main className="page">
        <h1>Dashboard unavailable</h1>
        <div className="notice error">
          Settings could not be read ({view.error.code ?? "db_error"}). Check that the migrations
          have been applied.
        </div>
      </main>
    );
  }

  const now = new Date();
  const plan = planDelivery(now, {
    notificationsEnabled: view.data.settings.notificationsEnabled,
    deliveriesPerDay: view.data.settings.deliveriesPerDay,
    deliveryTimes: view.data.settings.deliveryTimes,
  });

  const status = await loadOperationalStatus(db.data, {
    now,
    declaredSources: declaredSources(),
    telegramConfigured: Boolean(config.config.TELEGRAM_BOT_TOKEN),
  });

  const scheduleNote =
    plan.action === "disabled"
      ? "Notifications are off: nothing will be sent until you turn them back on."
      : plan.action === "send"
        ? `The ${plan.scheduledTime} slot is due now (slot ${plan.slot + 1} of ${view.data.settings.deliveriesPerDay}).`
        : plan.nextTime
          ? `Next delivery at ${plan.nextTime} Nepal time (in ${plan.waitMinutes} minutes).`
          : "No valid delivery time is configured.";

  return (
    <main className="page">
      <header>
        <p className="eyebrow">Private · Asia/Kathmandu</p>
        <h1>Your settings</h1>
        <p className="lede">
          These values drive eligibility and delivery for every module. Nepal date today:{" "}
          <time dateTime={nepalDate(now)}>{nepalDate(now)}</time> (run key {nepalRunKey(now)}).
        </p>
      </header>

      <p className="muted" data-testid="schedule-note">
        {scheduleNote}
      </p>
      <p>
        <Link href="/dashboard/sources">Manage Earning and News sources</Link> ·{" "}
        <Link href="/dashboard/feedback">Give feedback on recent items</Link>
      </p>

      {status.ok ? (
        <OperationalSections status={status.data} settings={view.data.settings} />
      ) : (
        <div className="notice warn">
          The operational history could not be read ({status.error.code ?? "db_error"}), so
          collection, delivery and source health are unknown.
        </div>
      )}

      <SettingsForm
        initialSettings={view.data.settings}
        initialModules={view.data.modules}
        ownerChatConfigured={view.data.ownerChatConfigured}
      />

      <form action="/api/dashboard/logout" method="post" className="signout">
        <button type="submit" className="secondary">
          Sign out
        </button>
      </form>

      <footer>
        <p className="muted">
          Times are Asia/Kathmandu (UTC+05:45, no daylight saving). Changes apply to the next
          collection run and, for age and country, to stored opportunities immediately.
        </p>
      </footer>
    </main>
  );
}
