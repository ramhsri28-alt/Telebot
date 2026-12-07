import { cookies } from "next/headers";

import { getQueryClient } from "@/core/db";
import { newsRepo } from "@/core/db/repositories/news";
import { guardDashboardToken } from "@/core/dashboard";

export const dynamic = "force-dynamic";

export default async function NewsPage() {
  const token = (await cookies()).get("oc_session")?.value ?? null;
  const guard = guardDashboardToken(token);
  if (!guard.ok) {
    return <main className="page">Unauthorized</main>;
  }

  const db = getQueryClient();
  if (!db.ok) return <main className="page">Database not configured</main>;

  const briefs = await newsRepo.listBriefs(db.data, { limit: 1 });
  const brief = briefs.ok ? briefs.data[0] : null;
  const payload = (brief?.payload ?? {}) as {
    clusters?: Array<{
      headline?: string;
      headlineEn?: string | null;
      headlineNe?: string | null;
      publisher?: string | null;
      sourceUrl?: string | null;
    }>;
  };

  return (
    <main className="page">
      <h1>Daily news</h1>
      {brief ? (
        <p className="muted">Digest date: {brief.digest_date}</p>
      ) : (
        <p className="muted">No digest available yet.</p>
      )}
      <ul className="list">
        {(payload.clusters ?? []).map((cluster, index) => (
          <li key={index} className="card">
            <strong>
              {cluster.headlineEn ?? cluster.headlineNe ?? cluster.headline ?? "Untitled"}
            </strong>
            {cluster.publisher ? <div className="muted">{cluster.publisher}</div> : null}
            {cluster.sourceUrl ? (
              <a href={cluster.sourceUrl} target="_blank" rel="noreferrer">
                Source
              </a>
            ) : null}
          </li>
        ))}
      </ul>
    </main>
  );
}
