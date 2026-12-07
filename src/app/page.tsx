import { getConfigResult } from "@/core/config/env";
import { nepalDate } from "@/shared/utils/nepal-time";
import { MODULE_IDS, MODULE_LABELS } from "@/shared/types/modules";

export const dynamic = "force-dynamic";

const CAPABILITY_LABELS: Array<{ key: "database" | "cron" | "telegram" | "dashboard" | "ai"; label: string }> = [
  { key: "cron", label: "Cron endpoints (CRON_SECRET)" },
  { key: "database", label: "Database (Supabase)" },
  { key: "telegram", label: "Telegram bot" },
  { key: "dashboard", label: "Dashboard login" },
  { key: "ai", label: "AI enrichment (optional)" },
];

const IMPLEMENTATION_NOTES = {
  earning: "Collects paid work, applies the age/country/payout gates and delivers qualified listings.",
  career:
    "Collects internships, scholarships, fellowships, training, conferences, volunteering and public-service vacancies with eligibility and deadlines.",
  news: "Clusters RSS/Atom stories into a daily digest with original source links.",
} as const;

export default function HomePage() {
  const configResult = getConfigResult();
  const capabilities = configResult.ok ? configResult.capabilities : null;

  return (
    <main className="page">
      <header>
        <p className="eyebrow">Personal opportunity finder</p>
        <h1>One private daily digest</h1>
        <p className="lede">
          Paid work you are eligible for, career-building opportunities, and the news that matters —
          delivered over Telegram with original source links.
        </p>
      </header>

      <section aria-labelledby="modules">
        <h2 id="modules">Modules</h2>
        <ul className="list">
          {MODULE_IDS.map((id) => {
            const meta = MODULE_LABELS[id];
            return (
              <li key={id}>
                <div className="row">
                  <strong>{meta.en}</strong>
                  <span className="badge">implemented</span>
                </div>
                <p className="muted">{meta.ne}</p>
                <p>{meta.purpose}</p>
                <p className="muted">{IMPLEMENTATION_NOTES[id]}</p>
              </li>
            );
          })}
        </ul>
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
          Nepal date today: <time dateTime={nepalDate(new Date())}>{nepalDate(new Date())}</time> ·{" "}
          health: <a href="/api/health">/api/health</a>
        </p>
        <p className="muted">
          Collection and delivery require the configured database, cron secret and Telegram bot.
          AI enrichment is optional; every module has a deterministic path.
        </p>
      </footer>
    </main>
  );
}
