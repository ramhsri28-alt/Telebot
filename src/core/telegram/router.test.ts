import { describe, expect, it } from "vitest";

import { createFakeQueryClient } from "@/core/db/testing/fake-query-client";

import { handleUpdate, type RouterDeps } from "./router";
import { parseUpdate, type ParsedUpdate } from "./verify";
import { TEST_NOW, makeItem, makeMembership, scriptedTelegram } from "./testing";

const OWNER = 42;
const STRANGER = 99;

function updateFrom(text: string, chatId = OWNER): ParsedUpdate {
  const parsed = parseUpdate({
    update_id: 1,
    message: { message_id: 1, chat: { id: chatId, type: "private" }, text },
  });
  if (!parsed.ok || parsed.data === null) throw new Error("fixture update did not parse");
  return parsed.data;
}

type Harness = {
  deps: RouterDeps;
  sent: { chatId: number; text: string }[];
  tables: ReturnType<typeof createFakeQueryClient>["tables"];
  rows: ReturnType<typeof createFakeQueryClient>["rows"];
};

function harness(
  seed: Parameters<typeof createFakeQueryClient>[0] = {},
  options: { now?: Date; db?: boolean } = {},
): Harness {
  const fake = createFakeQueryClient(seed, { now: () => options.now ?? TEST_NOW });
  const telegram = scriptedTelegram();

  return {
    deps: {
      db: options.db === false ? null : fake.client,
      ownerChatId: OWNER,
      now: options.now ?? TEST_NOW,
      telegram: telegram.client,
    },
    sent: telegram.sent,
    tables: fake.tables,
    rows: fake.rows,
  };
}

describe("owner commands", () => {
  it("/start registers the owner and turns the daily briefing on", async () => {
    const h = harness();

    const outcome = await handleUpdate(updateFrom("/start"), h.deps);

    expect(outcome.ok && outcome.data.handled).toBe(true);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]?.text).toContain("Registered");

    expect(h.rows("telegram_users")).toHaveLength(1);
    expect(h.rows("telegram_users")[0]).toMatchObject({ chat_id: OWNER, role: "owner", is_active: true });

    const subscriptions = h.rows("subscriptions");
    expect(subscriptions).toHaveLength(3);
    expect(subscriptions.map((row) => row.module).sort()).toEqual(["career", "earning", "news"]);
    expect(subscriptions.every((row) => row.chat_id === OWNER && row.is_enabled)).toBe(true);
  });

  it("/help lists every command and touches no data", async () => {
    const h = harness();

    await handleUpdate(updateFrom("/help"), h.deps);

    const text = h.sent[0]?.text ?? "";
    for (const command of ["/start", "/help", "/status", "/latest", "/stop", "/resume"]) {
      expect(text).toContain(command);
    }
    expect(h.rows("subscriptions")).toHaveLength(0);
  });

  it("/stop pauses notifications and /resume restores them, without duplicating rows", async () => {
    const h = harness();

    await handleUpdate(updateFrom("/stop"), h.deps);
    expect(h.rows("subscriptions")).toHaveLength(3);
    expect(h.rows("subscriptions").every((row) => !row.is_enabled)).toBe(true);
    expect(h.sent[0]?.text).toContain("paused");

    const later = new Date(TEST_NOW.getTime() + 5_000);
    h.deps.now = later;
    await handleUpdate(updateFrom("/resume"), h.deps);

    expect(h.rows("subscriptions")).toHaveLength(3);
    expect(h.rows("subscriptions").every((row) => row.is_enabled)).toBe(true);
    expect(h.sent[1]?.text).toContain("resumed");
  });

  it("/status reports the run, the delivery and the notification state", async () => {
    const h = harness({
      runs: [
        {
          id: "00000000-0000-4000-8000-000000000001",
          module: "earning",
          run_key: "2026-12-05",
          status: "ok",
          started_at: "2026-12-05T01:15:00.000Z",
          heartbeat_at: "2026-12-05T01:20:00.000Z",
          finished_at: "2026-12-05T01:20:00.000Z",
          items_new: 4,
          sources_ok: 3,
          sources_failed: 0,
          created_at: "2026-12-05T01:15:00.000Z",
          updated_at: "2026-12-05T01:20:00.000Z",
        },
      ],
      deliveries: [
        {
          id: "00000000-0000-4000-8000-000000000002",
          chat_id: OWNER,
          module: "earning",
          run_key: "2026-12-05",
          status: "sent",
          message_ids: [5],
          sent_at: "2026-12-05T01:45:00.000Z",
          attempt: 1,
          created_at: "2026-12-05T01:45:00.000Z",
          updated_at: "2026-12-05T01:45:00.000Z",
        },
      ],
    });

    await handleUpdate(updateFrom("/status"), h.deps);

    const text = h.sent[0]?.text ?? "";
    expect(text).toContain("2026-12-05");
    expect(text).toContain("ok");
    expect(text).toContain("4 new");
    expect(text).toContain("sent");
    expect(text).toContain("on (/stop to pause)");
  });

  it("/status explains a failed run instead of pretending nothing happened", async () => {
    const h = harness({
      runs: [
        {
          id: "00000000-0000-4000-8000-000000000003",
          module: "earning",
          run_key: "2026-12-05",
          status: "failed",
          started_at: "2026-12-05T01:15:00.000Z",
          heartbeat_at: "2026-12-05T01:16:00.000Z",
          finished_at: "2026-12-05T01:16:00.000Z",
          error: "source_timeout",
          created_at: "2026-12-05T01:15:00.000Z",
          updated_at: "2026-12-05T01:16:00.000Z",
        },
      ],
    });

    await handleUpdate(updateFrom("/status"), h.deps);

    const text = h.sent[0]?.text ?? "";
    expect(text).toContain("failed");
    expect(text).toContain("held back rather than sent empty");
  });

  it("/latest renders stored opportunities with their eligibility label", async () => {
    const item = makeItem({ title: "Paid microtask: fix a Python bug" });
    const h = harness({
      items: [{ ...item }],
      item_modules: [{ ...makeMembership({ item_id: item.id }) }],
    });

    await handleUpdate(updateFrom("/latest"), h.deps);

    const text = h.sent[0]?.text ?? "";
    expect(text).toContain("Paid microtask: fix a Python bug");
    expect(text).toContain("Eligibility: Directly eligible");
    expect(text).toContain("Apply:");
  });

  it("/latest says nothing is stored yet instead of inventing a list", async () => {
    const h = harness();

    await handleUpdate(updateFrom("/latest"), h.deps);

    expect(h.sent[0]?.text).toContain("No opportunities are stored yet.");
  });

  it("saves owner feedback from inline buttons and answers repeated presses safely", async () => {
    const item = makeItem({ title: "Owner feedback item" });
    const h = harness({
      items: [{ ...item }],
      item_modules: [{ ...makeMembership({ item_id: item.id, module: "earning" }) }],
    });
    const callback = (data: string, chatId = OWNER): ParsedUpdate => {
      const parsed = parseUpdate({
        update_id: 2,
        callback_query: {
          id: "cb-1",
          from: { id: chatId, is_bot: false },
          data,
          message: { chat: { id: chatId, type: "private" } },
        },
      });
      if (!parsed.ok || parsed.data === null) throw new Error("callback fixture did not parse");
      return parsed.data;
    };

    const first = await handleUpdate(callback(`fb|earning|useful|${item.id}`), h.deps);
    expect(first.ok && first.data.handled).toBe(true);
    const second = await handleUpdate(callback(`fb|earning|not_interested|${item.id}`), h.deps);
    expect(second.ok && second.data.handled).toBe(true);
    expect(h.rows("item_feedback")).toHaveLength(1);
    expect(h.rows("item_feedback")[0]).toMatchObject({ verdict: "not_interested", chat_id: OWNER });
    expect(h.sent).toHaveLength(0);
  });

  it("ignores feedback callbacks from a stranger", async () => {
    const item = makeItem({ title: "Private feedback item" });
    const h = harness({
      items: [{ ...item }],
      item_modules: [{ ...makeMembership({ item_id: item.id, module: "earning" }) }],
    });
    const parsed = parseUpdate({
      update_id: 3,
      callback_query: {
        id: "cb-2",
        from: { id: STRANGER, is_bot: false },
        data: `fb|earning|useful|${item.id}`,
        message: { chat: { id: STRANGER, type: "private" } },
      },
    });
    if (!parsed.ok || parsed.data === null) throw new Error("callback fixture did not parse");
    const outcome = await handleUpdate(parsed.data, h.deps);
    expect(outcome.ok && outcome.data.ignoredReason).toBe("not_owner");
    expect(h.rows("item_feedback")).toHaveLength(0);
  });

  it("answers an unrecognised command with the help text", async () => {
    const h = harness();

    await handleUpdate(updateFrom("/grantmeeverything"), h.deps);

    expect(h.sent[0]?.text).toContain("did not recognise");
  });

  it("still answers /help when the database is not configured", async () => {
    const h = harness({}, { db: false });

    await handleUpdate(updateFrom("/help"), h.deps);

    expect(h.sent[0]?.text).toContain("/status");
  });

  it("reports a missing database instead of failing silently", async () => {
    const h = harness({}, { db: false });

    await handleUpdate(updateFrom("/latest"), h.deps);

    expect(h.sent[0]?.text).toContain("could not be completed");
    expect(h.sent[0]?.text).toContain("database is not configured");
  });
});

describe("unauthorised chats", () => {
  it("refuses /start from a stranger and writes no row", async () => {
    const h = harness();

    const outcome = await handleUpdate(updateFrom("/start", STRANGER), h.deps);

    expect(outcome.ok && outcome.data.handled).toBe(true);
    expect(h.sent[0]?.text).toContain("private bot");
    expect(h.rows("telegram_users")).toHaveLength(0);
    expect(h.rows("subscriptions")).toHaveLength(0);
  });

  it("stays silent for any other command from a stranger", async () => {
    const item = makeItem({ title: "Secret opportunity" });
    const h = harness({
      items: [{ ...item }],
      item_modules: [{ ...makeMembership({ item_id: item.id }) }],
    });

    for (const command of ["/latest", "/status", "/stop", "/resume"]) {
      const outcome = await handleUpdate(updateFrom(command, STRANGER), h.deps);
      expect(outcome.ok && outcome.data.ignoredReason).toBe("not_owner");
      expect(outcome.ok && outcome.data.messagesSent).toBe(0);
    }

    expect(h.sent).toHaveLength(0);
    expect(h.rows("subscriptions")).toHaveLength(0);
  });
});

describe("command throttling", () => {
  it("drops a second command that arrives within the interval", async () => {
    const h = harness({
      telegram_users: [
        {
          id: "00000000-0000-4000-8000-000000000009",
          chat_id: OWNER,
          role: "owner",
          language: "en",
          is_active: true,
          last_seen_at: TEST_NOW.toISOString(),
          created_at: TEST_NOW.toISOString(),
          updated_at: TEST_NOW.toISOString(),
        },
      ],
    });

    const outcome = await handleUpdate(updateFrom("/help"), h.deps);

    expect(outcome.ok && outcome.data.ignoredReason).toBe("rate_limited");
    expect(h.sent).toHaveLength(0);
  });

  it("allows a command once the interval has passed", async () => {
    const h = harness({
      telegram_users: [
        {
          id: "00000000-0000-4000-8000-00000000000a",
          chat_id: OWNER,
          role: "owner",
          language: "en",
          is_active: true,
          last_seen_at: TEST_NOW.toISOString(),
          created_at: TEST_NOW.toISOString(),
          updated_at: TEST_NOW.toISOString(),
        },
      ],
    });

    h.deps.now = new Date(TEST_NOW.getTime() + 2_000);
    const outcome = await handleUpdate(updateFrom("/help"), h.deps);

    expect(outcome.ok && outcome.data.ignoredReason).toBeNull();
    expect(h.sent).toHaveLength(1);
  });
});
