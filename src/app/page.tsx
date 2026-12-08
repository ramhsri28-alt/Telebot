import Link from "next/link";

import { getConfigResult } from "@/core/config/env";
import {
  COLLECTION_STATE_LABELS,
  DELIVERY_STATE_LABELS,
  formatNepalTime,
  publicModuleStatuses,
} from "@/core/operations";
import { MODULE_IDS, MODULE_LABELS } from "@/shared/types/modules";
import { nepalDate } from "@/shared/utils/nepal-time";

import { loadSiteStatus } from "./_lib/status";

export const dynamic = "force-dynamic";

const CAPABILITY_LABELS: Array<{ key: "database" | "cron" | "telegram" | "dashboard" | "ai"; label: string }> = [
  { key: "cron", label: "Cron endpoints (CRON_SECRET)" },
  { key: "database", label: "Database (Supabase)" },
  { key: "telegram", label: "Telegram bot" },
  { key: "dashboard", label: "Dashboard login" },
  { key: "ai", label: "AI enrichment (optional)" },
];

const MODULE_NOTES = {
  earning: "Collects paid work, applies the age/country/payout gates and delivers qualified listings.",
  career:
    "Collects internships, scholarships, fellowships, training, conferences, volunteering and public-service vacancies with eligibility and deadlines.",
  news: "Clusters RSS/Atom stories into a daily digest with original source links.",
} as const;

const STATE_CLASS: Record<string, string> = {
  ok: "state on",
  sent: "state on",
  working: "state on",
  partial: "state warn",
  running: "state warn",
  pending: "state warn",
  sending: "state warn",
  failing: "state warn",
  failed: "state off",
  unknown: "state idle",
  never_run: "state idle",
  never_delivered: "state idle",
  not_checked: "state idle",
  unusable: "state off",
};

export default async function HomePage() {
  const configResult = getConfigResult();
  const capabilities = configResult.ok ? configResult.capabilities : null;
  const now = new Date();
  const status = await loadSiteStatus(now);
  const modules = status ? publicModuleStatuses(status) : null;

  return (
    <main className="page">
      <header>
        <p className="eyebrow">Personal opportunity finder</p>
        <h1>One private daily digest</h1>
        <p className="lede">
          Paid work you are eligible for, career-building opportunities, and the news that matters —
          delivered over Telegram with original source links.
        </p>
        <p className="muted">
          <Link href="/dashboard">Owner settings and schedules</Link> — the private area where
          collection times, delivery times and eligibility are set. It always asks for the owner
          password first.
        </p>
      </header>

      <section aria-labelledby="modules">
        <h2 id="modules">Modules</h2>
        <p className="muted">
          The state below comes from the recorded collection history in the database. A module that
          has never been run says so; it is not marked as working because its code exists.
        </p>
        <ul className="list">
          {MODULE_IDS.map((id) => {
            const meta = MODULE_LABELS[id];
            const entry = modules?.find((module) => module.id === id);
            const collection = entry?.collection ?? "unknown";
            const delivery = entry?.delivery ?? "unknown";
            const lastCollected = formatNepalTime(entry?.lastCollectedAt ?? null);

            return (
              <li key={id}>
                <div className="row">
                  <strong>{meta.en}</strong>
                  <span className={STATE_CLASS[collection] ?? "state idle"} data-testid={`module-status-${id}`}>
                    {COLLECTION_STATE_LABELS[collection]}
                  </span>
                </div>
                <p className="muted">{meta.ne}</p>
                <p>{meta.purpose}</p>
                <p className="muted">{MODULE_NOTES[id]}</p>
                <p className="muted">
                  Last collection: {lastCollected ?? "never"} · delivery:{" "}
                  {DELIVERY_STATE_LABELS[delivery]}
                </p>
              </li>
            );
          })}
        </ul>
        {modules === null && (
          <div className="notice warn">
            The collection history is not readable from here (the database is not configured), so
            every module is reported as <strong>unknown</strong>.
          </div>
        )}
      </section>

      <section aria-labelledby="capabilities">
        <h2 id="capabilities">Configuration</h2>
        <p className="muted">
          {configResult.ok
            ? "Capabilities are derived from environment variables. No value is ever displayed."
            : "The environment is invalid. Variable names are listed; values are not."}
        </p>
        <ul className="list compact">
          {CAPABILITY_LABELS.map(({ key, label }) => {
            const enabled = capabilities?.[key] ?? false;
            return (
              <li key={key} className="row">
                <span>{label}</span>
                <span className={enabled ? "state on" : "state off"}>
                  {enabled ? "configured" : "not configured"}
                </span>
              </li>
            );
          })}
        </ul>
        {!configResult.ok && (
          <div className="notice error">
            <strong>Invalid environment</strong>
            <ul className="list compact">
              {configResult.issues.map((issue) => (
                <li key={issue}>{issue}</li>
              ))}
            </ul>
          </div>
        )}
        {configResult.warnings.length > 0 && (
          <div className="notice warn">
            {configResult.warnings.map((warning) => (
              <p key={warning}>{warning}</p>
            ))}
          </div>
        )}
      </section>

      <footer>
        <p className="muted">
          Nepal date today: <time dateTime={nepalDate(now)}>{nepalDate(now)}</time> · health:{" "}
          <a href="/api/health">/api/health</a>
        </p>
        <p className="muted">
          Collection and delivery require the configured database, cron secret and Telegram bot.
          AI enrichment is optional; every module has a deterministic path.
        </p>
      </footer>
    </main>
  );
}
