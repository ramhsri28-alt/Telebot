import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { getQueryClient, sourceManagementRepo } from "@/core/db";
import { SESSION_COOKIE, guardDashboardToken } from "@/core/dashboard";

import { SourcesManager } from "./sources-manager";

export const dynamic = "force-dynamic";

export default async function SourcesPage() {
  const cookieStore = await cookies();
  const guard = guardDashboardToken(cookieStore.get(SESSION_COOKIE)?.value ?? null);
  if (!guard.ok) {
    if (guard.status === 401) redirect("/login");
    return (
      <main className="page">
        <h1>Sources unavailable</h1>
        <div className="notice error">The dashboard is not configured.</div>
      </main>
    );
  }

  const db = getQueryClient();
  if (!db.ok) {
    return (
      <main className="page">
        <h1>Sources unavailable</h1>
        <div className="notice warn">The database is not configured.</div>
      </main>
    );
  }

  const listed = await sourceManagementRepo.listManaged(db.data);
  if (!listed.ok) {
    return (
      <main className="page">
        <h1>Sources unavailable</h1>
        <div className="notice error">
          Sources could not be read ({listed.error.code ?? "db_error"}). Apply the migrations first.
        </div>
      </main>
    );
  }

  return (
    <main className="page">
      <header>
        <p className="eyebrow">Private · Source management</p>
        <h1>Sources</h1>
        <p className="lede">
          Manage the feeds that Earning opportunities and Daily news collect from. Changes apply to
          the next collection run. A test records health only and never enables a source.
        </p>
        <p>
          <Link href="/dashboard">Back to settings</Link>
        </p>
      </header>
      <SourcesManager initialSources={listed.data} />
    </main>
  );
}
