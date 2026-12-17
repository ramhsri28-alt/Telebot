import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { getConfigResult } from "@/core/config/env";
import {
  getQueryClient,
  itemFeedbackRepo,
  itemModulesRepo,
  type ItemFeedbackRow,
  type ModuleItem,
} from "@/core/db";
import { SESSION_COOKIE, guardDashboardToken } from "@/core/dashboard";
import { parseOwnerChatId } from "@/core/telegram/verify";

import { FeedbackPanel, type FeedbackItem } from "./feedback-panel";

export const dynamic = "force-dynamic";

export default async function FeedbackPage() {
  const cookieStore = await cookies();
  const guard = guardDashboardToken(cookieStore.get(SESSION_COOKIE)?.value ?? null);
  if (!guard.ok) {
    if (guard.status === 401) redirect("/login");
    return (
      <main className="page">
        <h1>Feedback unavailable</h1>
        <div className="notice error">The dashboard is not configured.</div>
      </main>
    );
  }

  const db = getQueryClient();
  if (!db.ok) {
    return (
      <main className="page">
        <h1>Feedback unavailable</h1>
        <div className="notice warn">The database is not configured.</div>
      </main>
    );
  }

  const config = getConfigResult();
  const ownerChatId = config.ok ? parseOwnerChatId(config.config.TELEGRAM_OWNER_CHAT_ID) : null;

  const [earning, news, feedback] = await Promise.all([
    itemModulesRepo.listModuleItems(db.data, { module: "earning", status: "active", limit: 30 }),
    itemModulesRepo.listModuleItems(db.data, { module: "news", status: "active", limit: 30 }),
    itemFeedbackRepo.listRecent(db.data, { limit: 30 }),
  ]);

  const entries: ModuleItem[] = [
    ...(earning.ok ? earning.data : []),
    ...(news.ok ? news.data : []),
  ]
    .sort((a, b) => b.item.created_at.localeCompare(a.item.created_at))
    .slice(0, 40);

  const items: FeedbackItem[] = entries.map((entry) => ({
    itemId: entry.item.id,
    module: entry.membership.module === "news" ? "news" : entry.membership.module === "career" ? "career" : "earning",
    title: entry.item.title,
    url: entry.item.canonical_url || entry.item.url,
    createdAt: entry.item.created_at,
  }));

  const latest: ItemFeedbackRow[] = feedback.ok ? feedback.data : [];

  return (
    <main className="page">
      <header>
        <p className="eyebrow">Private · Owner feedback</p>
        <h1>Feedback</h1>
        <p className="lede">
          Mark recent Earning and News items as Useful, Not interested, Wrong or Expired. Useful
          gives a small boost; Not interested downranks similar items for 14 days; Wrong and
          Expired hide the item. Eligibility is never changed by feedback.
        </p>
        <p>
          <Link href="/dashboard">Back to settings</Link>
        </p>
      </header>
      <FeedbackPanel
        items={items}
        initialFeedback={latest}
        ownerChatConfigured={ownerChatId !== null}
      />
    </main>
  );
}
