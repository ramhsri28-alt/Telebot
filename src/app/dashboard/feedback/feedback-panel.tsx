"use client";

import { useState } from "react";

import type { FeedbackVerdict, ItemFeedbackRow } from "@/core/db";

export type FeedbackItem = {
  itemId: string;
  module: "earning" | "career" | "news";
  title: string;
  url: string;
  createdAt: string;
};

const VERDICTS: { id: FeedbackVerdict; label: string }[] = [
  { id: "useful", label: "Useful" },
  { id: "not_interested", label: "Not interested" },
  { id: "wrong", label: "Wrong" },
  { id: "expired", label: "Expired" },
];

const VERDICT_LABELS: Record<FeedbackVerdict, string> = {
  useful: "Useful",
  not_interested: "Not interested",
  wrong: "Wrong",
  expired: "Expired",
};

export function FeedbackPanel({
  items,
  initialFeedback,
  ownerChatConfigured,
}: {
  items: FeedbackItem[];
  initialFeedback: ItemFeedbackRow[];
  ownerChatConfigured: boolean;
}) {
  const [feedback, setFeedback] = useState<ItemFeedbackRow[]>(initialFeedback);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const byItem = new Map(
    feedback
      .filter((row) => row.chat_id !== undefined)
      .map((row) => [`${row.module}|${row.item_id}`, row]),
  );

  async function submit(item: FeedbackItem, verdict: FeedbackVerdict) {
    setBusyKey(`${item.itemId}|${verdict}`);
    setMessage(null);
    const response = await fetch("/api/dashboard/feedback", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ itemId: item.itemId, module: item.module, verdict }),
    }).catch(() => null);
    setBusyKey(null);
    if (!response) {
      setMessage({ kind: "error", text: "Could not reach the server. Check your connection." });
      return;
    }
    const body = (await response.json().catch(() => null)) as
      | { ok?: boolean; feedback?: ItemFeedbackRow; message?: string; error?: string }
      | null;
    if (!response.ok || !body?.ok || !body.feedback) {
      setMessage({ kind: "error", text: body?.message ?? `Feedback failed (${response.status}).` });
      return;
    }
    const saved = body.feedback;
    setFeedback((current) => [
      saved,
      ...current.filter(
        (row) =>
          !(row.item_id === saved.item_id && row.module === saved.module && row.chat_id === saved.chat_id),
      ),
    ]);
    setMessage({ kind: "ok", text: `Saved: ${VERDICT_LABELS[verdict]} for “${item.title}”.` });
  }

  return (
    <section className="card form" aria-labelledby="recent-items-heading">
      <h2 id="recent-items-heading">Recent items</h2>
      {!ownerChatConfigured && (
        <div className="notice warn">
          Set <code>TELEGRAM_OWNER_CHAT_ID</code> to save dashboard feedback. The owner chat is the
          only chat accepted.
        </div>
      )}
      {message && (
        <div className={`notice ${message.kind}`} role={message.kind === "error" ? "alert" : "status"}>
          {message.text}
        </div>
      )}
      {items.length === 0 ? (
        <p className="muted">No recent Earning or News items are stored yet.</p>
      ) : (
        <ul className="list" data-testid="feedback-items">
          {items.map((item) => {
            const existing = byItem.get(`${item.module}|${item.itemId}`);
            return (
              <li key={`${item.module}|${item.itemId}`}>
                <div className="row">
                  <strong>{item.title}</strong>
                  <span className="badge">{item.module}</span>
                </div>
                <p className="muted">
                  <a href={item.url} target="_blank" rel="noreferrer">
                    Open original posting
                  </a>
                  {existing ? ` · Current feedback: ${VERDICT_LABELS[existing.verdict]}` : ""}
                </p>
                <div className="source-actions">
                  {VERDICTS.map((verdict) => (
                    <button
                      key={verdict.id}
                      type="button"
                      className="secondary"
                      disabled={!ownerChatConfigured || busyKey !== null}
                      aria-pressed={existing?.verdict === verdict.id}
                      onClick={() => void submit(item, verdict.id)}
                    >
                      {busyKey === `${item.itemId}|${verdict.id}` ? "Saving…" : verdict.label}
                    </button>
                  ))}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <h2 id="latest-feedback-heading">Latest feedback</h2>
      {feedback.length === 0 ? (
        <p className="muted">No feedback has been recorded yet.</p>
      ) : (
        <ul className="list compact" data-testid="latest-feedback">
          {feedback.map((row) => (
            <li key={row.id}>
              <div className="row">
                <span>{row.module}</span>
                <strong>{VERDICT_LABELS[row.verdict]}</strong>
              </div>
              <p className="muted">
                Item {row.item_id} · {row.updated_at.slice(0, 16).replace("T", " ")} UTC
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
