import { cookies } from "next/headers";

import { getQueryClient } from "@/core/db";
import { newsRepo } from "@/core/db/repositories/news";
import { guardDashboardToken } from "@/core/dashboard";

export const dynamic = "force-dynamic";

export default async function NewsPage() {
  const token = (await cookies()).get("oc_session")?.value ?? null;
  const guard = guardDashboardToken(token);
  if (!guard.ok) {
    return <main className="p-6">Unauthorized</main>;
  }

  const db = getQueryClient();
  if (!db.ok) return <main className="p-6">Database not configured</main>;

  const briefs = await newsRepo.listBriefs(db.data, { limit: 1 });
  const brief = briefs.ok ? briefs.data[0] : null;
  const payload = (brief?.payload ?? {}) as { clusters?: Array<{ headline?: string; headlineEn?: string | null; headlineNe?: string | null; publisher?: string | null; sourceUrl?: string | null }> };

  return (
    <main className="mx-auto max-w-3xl p-6 space-y-4">
      <h1 className="text-2xl font-semibold">Daily news</h1>
      {brief ? (
        <p className="text-sm text-muted-foreground">Digest date: {brief.digest_date}</p>
      ) : (
        <p className="text-sm text-muted-foreground">No digest available yet.</p>
      )}
      <ul className="space-y-3">
        {(payload.clusters ?? []).map((cluster, index) => (
          <li key={index} className="rounded border p-3">
            <div className="font-medium">{cluster.headlineEn ?? cluster.headlineNe ?? cluster.headline ?? "Untitled"}</div>
            {cluster.publisher ? <div className="text-xs text-muted-foreground">{cluster.publisher}</div> : null}
            {cluster.sourceUrl ? (
              <a className="text-xs underline" href={cluster.sourceUrl} target="_blank" rel="noreferrer">
                Source
              </a>
            ) : null}
          </li>
        ))}
      </ul>
    </main>
  );
}
