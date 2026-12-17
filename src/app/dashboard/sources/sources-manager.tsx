"use client";

import { useState, type FormEvent } from "react";

import type { SourceRow } from "@/core/db";

type ManagedModule = "earning" | "news";

const MODULE_LABELS: Record<ManagedModule, string> = {
  earning: "Earning opportunities",
  news: "Daily news",
};

const ADAPTERS_BY_KIND: Record<"rss" | "json", { id: string; label: string }[]> = {
  rss: [
    { id: "generic.rss", label: "Generic RSS / Atom" },
    { id: "weworkremotely.rss", label: "We Work Remotely RSS" },
  ],
  json: [
    { id: "generic.json", label: "Generic JSON feed" },
    { id: "freelancer.json", label: "Freelancer public API" },
    { id: "himalayas.json", label: "Himalayas public API" },
    { id: "workingnomads.json", label: "Working Nomads public API" },
    { id: "remoteok.json", label: "Remote OK public API" },
    { id: "remotive.json", label: "Remotive public API" },
    { id: "jobicy.json", label: "Jobicy public API" },
    { id: "arbeitnow.json", label: "Arbeitnow public API" },
    { id: "devfolio.json", label: "Devfolio public API" },
  ],
};

const NEWS_CATEGORIES = ["nepal", "world", "technology", "ai", "science", "business"] as const;

function restrictionNote(source: Pick<SourceRow, "url" | "parser_key" | "notes">): string | null {
  const text = `${source.url} ${source.notes}`.toLowerCase();
  if (text.includes("remotive.com")) {
    return "Restricted platform: Remotive robots.txt disallows its API. Keep disabled unless the publisher allows access.";
  }
  if (text.includes("arbeitnow.com")) {
    return "Restricted platform: Arbeitnow returns about 2.4 MB, above the 2 MB fetch cap.";
  }
  if (text.includes("devpost.com")) {
    return "Restricted platform: Devpost uses bot protection; failures are recorded, not worked around.";
  }
  return null;
}

function sourceStatus(source: SourceRow): { label: string; className: string } {
  if (source.archived_at) return { label: "archived", className: "state off" };
  if (!source.is_enabled) return { label: "paused", className: "state off" };
  if (!source.last_fetched_at) return { label: "not checked yet", className: "state idle" };
  if (source.last_error || (source.last_status !== null && source.last_status >= 400)) {
    return { label: "failing", className: "state warn" };
  }
  return { label: "working", className: "state on" };
}

function formatTime(iso: string | null): string {
  if (!iso) return "never";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "unknown";
  return `${date.toLocaleString("en-GB", { timeZone: "Asia/Kathmandu", dateStyle: "medium", timeStyle: "short" })} NPT`;
}

function replaceSource(sources: SourceRow[], saved: SourceRow): SourceRow[] {
  return sources.map((row) => (row.id === saved.id ? saved : row));
}

export function SourcesManager({ initialSources }: { initialSources: SourceRow[] }) {
  const [sources, setSources] = useState<SourceRow[]>(initialSources);
  const [module, setModule] = useState<ManagedModule>("earning");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [drafts, setDrafts] = useState<Record<string, { name: string; trust: string; fetchOrder: string }>>({});

  const [newName, setNewName] = useState("");
  const [newUrl, setNewUrl] = useState("");
  const [newKind, setNewKind] = useState<"rss" | "json">("rss");
  const [newAdapter, setNewAdapter] = useState("generic.rss");
  const [newTrust, setNewTrust] = useState("50");
  const [newFetchOrder, setNewFetchOrder] = useState("100");
  const [newCategory, setNewCategory] = useState("");
  const [newNotes, setNewNotes] = useState("");
  const [adding, setAdding] = useState(false);

  const visible = sources
    .filter((source) => source.module === module)
    .sort((a, b) => a.fetch_order - b.fetch_order || a.name.localeCompare(b.name));

  function draftFor(source: SourceRow) {
    return (
      drafts[source.id] ?? {
        name: source.name,
        trust: String(source.trust),
        fetchOrder: String(source.fetch_order),
      }
    );
  }

  function setDraft(source: SourceRow, patch: Partial<{ name: string; trust: string; fetchOrder: string }>) {
    setDrafts((current) => ({
      ...current,
      [source.id]: {
        ...(current[source.id] ?? {
          name: source.name,
          trust: String(source.trust),
          fetchOrder: String(source.fetch_order),
        }),
        ...patch,
      },
    }));
  }

  async function patchSource(id: string, patch: Record<string, unknown>, okText: string) {
    setBusyId(id);
    setMessage(null);
    const response = await fetch("/api/dashboard/sources", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id, ...patch }),
    }).catch(() => null);
    setBusyId(null);
    if (!response) {
      setMessage({ kind: "error", text: "Could not reach the server. Check your connection." });
      return;
    }
    const body = (await response.json().catch(() => null)) as
      | { ok?: boolean; source?: SourceRow; message?: string; error?: string }
      | null;
    if (!response.ok || !body?.ok || !body.source) {
      setMessage({ kind: "error", text: body?.message ?? `Request failed (${response.status}).` });
      return;
    }
    setSources((current) => replaceSource(current, body.source as SourceRow));
    setMessage({ kind: "ok", text: okText });
  }

  async function testSource(source: SourceRow) {
    setBusyId(source.id);
    setMessage(null);
    const response = await fetch("/api/dashboard/sources/test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: source.id }),
    }).catch(() => null);
    setBusyId(null);
    if (!response) {
      setMessage({ kind: "error", text: "Could not reach the server. Check your connection." });
      return;
    }
    const body = (await response.json().catch(() => null)) as
      | {
          ok?: boolean;
          message?: string;
          error?: string;
          result?: { ok: boolean; httpStatus: number | null; error: string | null; itemCount: number };
          source?: SourceRow;
        }
      | null;
    if (!response.ok || !body?.ok || !body.source) {
      setMessage({ kind: "error", text: body?.message ?? `Test failed (${response.status}).` });
      return;
    }
    setSources((current) => replaceSource(current, body.source as SourceRow));
    const result = body.result;
    setMessage({
      kind: result?.ok ? "ok" : "error",
      text: result?.ok
        ? `Test passed: HTTP ${result.httpStatus ?? "?"} with ${result.itemCount} parsed item${result.itemCount === 1 ? "" : "s"}. Enabled state was not changed.`
        : `Test failed: ${result?.error ?? "unknown error"}${result?.httpStatus ? ` (HTTP ${result.httpStatus})` : ""}. Enabled state was not changed.`,
    });
  }

  async function moveSource(source: SourceRow, direction: -1 | 1) {
    const ordered = visible.filter((row) => !row.archived_at);
    const index = ordered.findIndex((row) => row.id === source.id);
    const target = ordered[index + direction];
    if (!target) return;
    await patchSource(source.id, { fetchOrder: target.fetch_order }, "Order updated.");
    await patchSource(target.id, { fetchOrder: source.fetch_order }, "Order updated.");
  }

  async function addSource(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setAdding(true);
    setMessage(null);
    const payload: Record<string, unknown> = {
      module,
      name: newName,
      url: newUrl,
      kind: newKind,
      adapterId: newAdapter,
      trust: Number(newTrust),
      fetchOrder: Number(newFetchOrder),
      notes: newNotes,
    };
    if (module === "news" && newKind === "rss" && newCategory) payload.categoryHint = newCategory;

    const response = await fetch("/api/dashboard/sources", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }).catch(() => null);
    setAdding(false);
    if (!response) {
      setMessage({ kind: "error", text: "Could not reach the server." });
      return;
    }
    const body = (await response.json().catch(() => null)) as
      | { ok?: boolean; source?: SourceRow; message?: string; error?: string }
      | null;
    if (!response.ok || !body?.ok || !body.source) {
      setMessage({ kind: "error", text: body?.message ?? `Add failed (${response.status}).` });
      return;
    }
    setSources((current) => [...current, body.source as SourceRow]);
    setNewName("");
    setNewUrl("");
    setNewNotes("");
    setMessage({ kind: "ok", text: "Source added. Test it before relying on it." });
  }

  return (
    <section className="card form" aria-labelledby="sources-heading">
      <h2 id="sources-heading">Earning and news sources</h2>

      <div className="tabs" role="tablist" aria-label="Source module">
        {(["earning", "news"] as const).map((id) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={module === id}
            className={module === id ? "secondary active" : "secondary"}
            onClick={() => setModule(id)}
          >
            {MODULE_LABELS[id]}
          </button>
        ))}
      </div>

      {message && (
        <div className={`notice ${message.kind}`} role={message.kind === "error" ? "alert" : "status"}>
          {message.text}
        </div>
      )}

      {visible.length === 0 ? (
        <p className="muted">No sources are stored for this module yet. They are seeded by the first collection run.</p>
      ) : (
        <ul className="list" data-testid={`managed-sources-${module}`}>
          {visible.map((source) => {
            const status = sourceStatus(source);
            const draft = draftFor(source);
            const note = restrictionNote(source);
            const busy = busyId === source.id;
            return (
              <li key={source.id}>
                <div className="row">
                  <strong>{source.name}</strong>
                  <span className={status.className}>{status.label}</span>
                </div>
                <p className="muted">
                  Platform: {source.platform || "not recorded"} · Adapter: {source.parser_key ?? "none"} ·
                  Kind: {source.kind} · {source.module}
                </p>
                <p className="muted">
                  Last check: {formatTime(source.last_fetched_at)}
                  {source.last_status !== null ? ` · HTTP ${source.last_status}` : ""}
                  {` · Items: ${source.last_item_count}`}
                  {source.is_owner_added ? " · Owner-added" : " · Code-defined"}
                </p>
                {source.last_error && <p className="muted">Last error: {source.last_error}</p>}
                {note && <p className="muted">{note}</p>}

                <div className="source-edit">
                  <label>
                    Name
                    <input
                      type="text"
                      value={draft.name}
                      onChange={(event) => setDraft(source, { name: event.target.value })}
                      aria-label={`Name for ${source.name}`}
                    />
                  </label>
                  <label>
                    Trust
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={draft.trust}
                      onChange={(event) => setDraft(source, { trust: event.target.value })}
                      aria-label={`Trust for ${source.name}`}
                    />
                  </label>
                  <label>
                    Order
                    <input
                      type="number"
                      min={1}
                      max={10000}
                      value={draft.fetchOrder}
                      onChange={(event) => setDraft(source, { fetchOrder: event.target.value })}
                      aria-label={`Order for ${source.name}`}
                    />
                  </label>
                </div>

                <div className="source-actions">
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy || Boolean(source.archived_at)}
                    onClick={() =>
                      patchSource(
                        source.id,
                        {
                          name: draft.name,
                          trust: Number(draft.trust),
                          fetchOrder: Number(draft.fetchOrder),
                        },
                        "Source saved.",
                      )
                    }
                  >
                    Save edits
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy || Boolean(source.archived_at)}
                    onClick={() =>
                      patchSource(
                        source.id,
                        { isEnabled: !source.is_enabled },
                        source.is_enabled ? "Source paused." : "Source enabled.",
                      )
                    }
                  >
                    {source.is_enabled ? "Pause" : "Enable"}
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy || Boolean(source.archived_at)}
                    onClick={() => void moveSource(source, -1)}
                  >
                    Move up
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy || Boolean(source.archived_at)}
                    onClick={() => void moveSource(source, 1)}
                  >
                    Move down
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() => void testSource(source)}
                  >
                    {busy ? "Working…" : "Test source"}
                  </button>
                  {source.is_owner_added && !source.archived_at && (
                    <button
                      type="button"
                      className="secondary"
                      disabled={busy}
                      onClick={() => patchSource(source.id, { archive: true }, "Source archived. Its items and history are kept.")}
                    >
                      Archive
                    </button>
                  )}
                  {!source.is_owner_added && !source.archived_at && (
                    <span className="muted">Code-defined: pause only, no archive.</span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <form className="form" onSubmit={addSource} aria-labelledby="add-source-heading">
        <h2 id="add-source-heading">Add a {MODULE_LABELS[module]} source</h2>
        <p className="muted">
          Only public RSS/Atom or JSON feeds with a supported adapter. Blocked or private platforms
          are not offered. URLs on private or loopback addresses are rejected.
        </p>
        <label>
          Name
          <input type="text" required maxLength={120} value={newName} onChange={(event) => setNewName(event.target.value)} />
        </label>
        <label>
          Feed URL (https)
          <input type="text" required inputMode="url" value={newUrl} onChange={(event) => setNewUrl(event.target.value)} placeholder="https://example.com/feed.xml" />
        </label>
        <label>
          Response kind
          <select
            value={newKind}
            onChange={(event) => {
              const kind = event.target.value as "rss" | "json";
              setNewKind(kind);
              setNewAdapter(kind === "rss" ? "generic.rss" : "generic.json");
            }}
          >
            <option value="rss">RSS / Atom</option>
            <option value="json">JSON</option>
          </select>
        </label>
        <label>
          Adapter
          <select value={newAdapter} onChange={(event) => setNewAdapter(event.target.value)}>
            {ADAPTERS_BY_KIND[newKind].map((adapter) => (
              <option key={adapter.id} value={adapter.id}>
                {adapter.label}
              </option>
            ))}
          </select>
        </label>
        <div className="source-edit">
          <label>
            Trust (0–100)
            <input type="number" min={0} max={100} value={newTrust} onChange={(event) => setNewTrust(event.target.value)} />
          </label>
          <label>
            Fetch order
            <input type="number" min={1} max={10000} value={newFetchOrder} onChange={(event) => setNewFetchOrder(event.target.value)} />
          </label>
          {module === "news" && newKind === "rss" && (
            <label>
              News section
              <select value={newCategory} onChange={(event) => setNewCategory(event.target.value)}>
                <option value="">Not declared</option>
                {NEWS_CATEGORIES.map((category) => (
                  <option key={category} value={category}>
                    {category}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        <label>
          Notes (optional)
          <input type="text" maxLength={2000} value={newNotes} onChange={(event) => setNewNotes(event.target.value)} />
        </label>
        <div className="actions">
          <button type="submit" disabled={adding}>
            {adding ? "Adding…" : "Add source"}
          </button>
        </div>
      </form>
    </section>
  );
}
