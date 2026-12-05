import Link from "next/link";

import { getConfigResult } from "@/core/config/env";

export const dynamic = "force-dynamic";

const ERROR_MESSAGES: Record<string, string> = {
  invalid: "That password was not accepted. Try again.",
  throttled: "Too many failed attempts. Wait 15 minutes, then try again.",
  not_configured:
    "The dashboard is not configured on this deployment. Set DASHBOARD_PASSWORD and DASHBOARD_SESSION_SECRET.",
  unavailable: "The login could not be checked right now. Try again in a moment.",
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;
  const config = getConfigResult();
  const configured =
    config.ok && Boolean(config.config.DASHBOARD_PASSWORD && config.config.DASHBOARD_SESSION_SECRET);

  return (
    <main className="page narrow">
      <header>
        <p className="eyebrow">Private area</p>
        <h1>Owner sign in</h1>
        <p className="lede">
          The settings page is protected by a single owner password. Nothing on it is public.
        </p>
      </header>

      {!configured && (
        <div className="notice error">
          <strong>Dashboard disabled</strong>
          <p>
            This deployment has no <code>DASHBOARD_PASSWORD</code> or{" "}
            <code>DASHBOARD_SESSION_SECRET</code>, so sign-in is refused rather than left open.
          </p>
        </div>
      )}

      {error && ERROR_MESSAGES[error] && (
        <div className="notice error" role="alert">
          {ERROR_MESSAGES[error]}
        </div>
      )}

      <form className="card form" action="/api/dashboard/login" method="post">
        <label htmlFor="password">
          Password
          <input
            id="password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
            minLength={8}
            disabled={!configured}
          />
        </label>
        <button type="submit" disabled={!configured}>
          Sign in
        </button>
      </form>

      <footer>
        <p className="muted">
          Sessions last 7 days and are stored in an HttpOnly, signed cookie. Returning to{" "}
          <Link href="/">the status page</Link> does not sign you in.
        </p>
      </footer>
    </main>
  );
}
