import { describe, expect, it } from "vitest";

import { createFakeQueryClient } from "@/core/db/testing/fake-query-client";
import type { ItemRow } from "@/core/db";

import { deliverBriefing, selectRecipients } from "./deliver";
import type { SendMessageOutcome } from "./client";
import {
  TEST_NOW,
  makeItem,
  makeMembership,
  scriptedTelegram,
  sendFailure,
  uuid,
} from "./testing";
import type { Result } from "@/shared/types/result";

const OWNER = 42;
const RUN_KEY = "2026-12-05";

function runRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: uuid(),
    module: "earning",
    run_key: RUN_KEY,
    status: "ok",
    started_at: "2026-12-05T01:15:00.000Z",
    heartbeat_at: "2026-12-05T01:20:00.000Z",
    finished_at: "2026-12-05T01:20:00.000Z",
    sources_ok: 3,
    sources_failed: 0,
    items_new: 2,
    items_updated: 0,
    items_skipped: 0,
    catchup_days: 0,
    ai_calls: 0,
    ai_fallbacks: 0,
    degradation_notice: null,
    error: null,
    stats: {},
    created_at: "2026-12-05T01:15:00.000Z",
    updated_at: "2026-12-05T01:20:00.000Z",
    ...overrides,
  };
}

function deliveryRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: uuid(),
    chat_id: OWNER,
    module: "earning",
    run_key: RUN_KEY,
    status: "sending",
    item_ids: [],
    message_ids: [],
    attempt: 1,
    lease_owner: "previous-invocation",
    lease_expires_at: "2026-12-05T01:00:00.000Z",
    claimed_at: "2026-12-05T00:58:00.000Z",
    sent_at: null,
    failed_at: null,
    unknown_at: null,
    resolved_at: null,
    error: null,
    degradation_notice: null,
    created_at: "2026-12-05T00:58:00.000Z",
    updated_at: "2026-12-05T00:58:00.000Z",
    ...overrides,
  };
}

function opportunities(count: number, summary = "A short description."): {
  items: Record<string, unknown>[];
  memberships: Record<string, unknown>[];
} {
  const items: Record<string, unknown>[] = [];
  const memberships: Record<string, unknown>[] = [];

  for (let index = 0; index < count; index += 1) {
    const item: ItemRow = makeItem({ title: `Opportunity ${index + 1}`, summary });
    items.push({ ...item });
    memberships.push({ ...makeMembership({ item_id: item.id }) });
  }

  return { items, memberships };
}

type Scenario = {
  run?: Record<string, unknown> | null;
  deliveries?: Record<string, unknown>[];
  content?: { items: Record<string, unknown>[]; memberships: Record<string, unknown>[] };
  subscriptions?: Record<string, unknown>[];
  telegramUsers?: Record<string, unknown>[];
  script?: readonly Result<SendMessageOutcome>[];
  recipients?: readonly number[];
};

function setup(scenario: Scenario = {}) {
  const content = scenario.content ?? opportunities(2);

  const fake = createFakeQueryClient(
    {
      runs: scenario.run === null ? [] : [scenario.run ?? runRow()],
      items: content.items,
      item_modules: content.memberships,
      deliveries: scenario.deliveries ?? [],
      subscriptions: scenario.subscriptions ?? [],
      telegram_users: scenario.telegramUsers ?? [],
    },
    { now: () => TEST_NOW },
  );

  const telegram = scriptedTelegram(scenario.script ?? []);
  const recipients = scenario.recipients ?? [OWNER];

  const run = (now: Date = TEST_NOW) =>
    deliverBriefing({
      db: fake.client,
      telegram: telegram.client,
      module: "earning",
      runKey: RUN_KEY,
      now,
      recipients,
      leaseOwner: "test-invocation",
    });

  return { fake, telegram, run, recipients };
}

describe("feedback controls", () => {
  it("attaches feedback buttons for every delivered item to the final message", async () => {
    const { fake, telegram } = setup();
    await deliverBriefing({
      db: fake.client,
      telegram: telegram.client,
      module: "earning",
      runKey: RUN_KEY,
      now: TEST_NOW,
      recipients: [OWNER],
      leaseOwner: "feedback-test",
    });
    const last = telegram.sent[telegram.sent.length - 1];
    const buttons = last?.inlineKeyboard?.flat() ?? [];
    expect(buttons).toHaveLength(8);
    expect(buttons[0]?.text).toBe("1 Useful");
    expect(buttons[0]?.callbackData).toContain("fb|earning|useful|");
    expect(buttons[3]?.text).toBe("1 Expired");
    expect("feedback-test").toBeTruthy();
  });
});

describe("delivery idempotency", () => {
  it("sends once and records the Telegram message ids", async () => {
    const { fake, telegram, run } = setup();

    const outcome = await run();

    expect(outcome.ok).toBe(true);
    expect(outcome.ok && outcome.data.sent).toHaveLength(1);
    expect(telegram.sent).toHaveLength(1);
    expect(telegram.sent[0]?.text).toContain("Opportunity 1");

    const rows = fake.rows("deliveries");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ chat_id: OWNER, status: "sent" });
    expect((rows[0]?.message_ids as number[]).length).toBeGreaterThan(0);
    expect((rows[0]?.item_ids as string[]).length).toBe(2);
  });

  it("sends nothing on a second fire of the same Nepal day", async () => {
    const { telegram, run } = setup();

    await run();
    const second = await run(new Date(TEST_NOW.getTime() + 60_000));

    expect(second.ok && second.data.sent).toHaveLength(0);
    expect(second.ok && second.data.skipped[0]?.reason).toBe("already_delivered_or_in_flight");
    expect(telegram.sent).toHaveLength(1);
  });

  it("does not resend after an ambiguous timeout, because the message may have arrived", async () => {
    const { fake, telegram, run } = setup({ script: [sendFailure("telegram_timeout")] });

    const first = await run();
    expect(first.ok && first.data.failed[0]?.ambiguous).toBe(true);
    expect(fake.rows("deliveries")[0]).toMatchObject({ status: "unknown" });

    const second = await run(new Date(TEST_NOW.getTime() + 60_000));
    expect(second.ok && second.data.sent).toHaveLength(0);
    expect(telegram.sent).toHaveLength(1);
  });
});

describe("readiness gate", () => {
  it("holds the briefing when the day's run is missing", async () => {
    const { telegram, run } = setup({ run: null });

    const outcome = await run();

    expect(outcome.ok && outcome.data.readiness).toBe("run_missing");
    expect(outcome.ok && outcome.data.skipped[0]?.reason).toBe("run_missing");
    expect(telegram.sent).toHaveLength(0);
  });

  it("holds the briefing while the run is still running", async () => {
    const { telegram, run } = setup({ run: runRow({ status: "running", finished_at: null }) });

    const outcome = await run();

    expect(outcome.ok && outcome.data.readiness).toBe("run_running");
    expect(telegram.sent).toHaveLength(0);
  });

  it("holds the briefing after a failed run instead of sending an empty one", async () => {
    const { telegram, run } = setup({ run: runRow({ status: "failed", error: "source_timeout" }) });

    const outcome = await run();

    expect(outcome.ok && outcome.data.readiness).toBe("run_failed");
    expect(telegram.sent).toHaveLength(0);
  });

  it("refuses to deliver a partial run that carries no degradation notice", async () => {
    const { telegram, run } = setup({
      run: runRow({ status: "partial", degradation_notice: null }),
    });

    const outcome = await run();

    expect(outcome.ok && outcome.data.readiness).toBe("notice_missing");
    expect(telegram.sent).toHaveLength(0);
  });

  it("delivers a partial run with its notice included", async () => {
    const { telegram, run } = setup({
      run: runRow({ status: "partial", degradation_notice: "1 of 4 sources failed." }),
    });

    const outcome = await run();

    expect(outcome.ok && outcome.data.readiness).toBe("ready");
    expect(telegram.sent[0]?.text).toContain("Partial data — 1 of 4 sources failed.");
  });
});

describe("failure handling", () => {
  it("records a definite failure as failed and retries it on the next fire", async () => {
    const { fake, telegram, run } = setup({ script: [sendFailure("telegram_bad_request")] });

    const first = await run();
    expect(first.ok && first.data.failed[0]).toMatchObject({
      reason: "telegram_bad_request",
      ambiguous: false,
    });
    expect(fake.rows("deliveries")[0]).toMatchObject({ status: "failed", error: "simulated telegram_bad_request" });

    const second = await run(new Date(TEST_NOW.getTime() + 60_000));
    expect(second.ok && second.data.sent).toHaveLength(1);
    expect(telegram.sent).toHaveLength(2);
    expect(fake.rows("deliveries")[0]).toMatchObject({ status: "sent", attempt: 2 });
  });

  it("records a partially sent briefing as unknown rather than duplicating it", async () => {
    const content = opportunities(6, "word ".repeat(120));
    const { fake } = setup({ content });

    // The first part is confirmed, the second fails: the owner already has part of it.
    const telegram = scriptedTelegram([
      { ok: true, data: { messageId: 1 } },
      sendFailure("telegram_bad_request"),
    ]);
    const outcome = await deliverBriefing({
      db: fake.client,
      telegram: telegram.client,
      module: "earning",
      runKey: RUN_KEY,
      now: TEST_NOW,
      recipients: [OWNER],
      leaseOwner: "test-invocation",
    });

    expect(telegram.sent.length).toBeGreaterThan(1);
    expect(outcome.ok && outcome.data.failed[0]?.ambiguous).toBe(true);
    expect(fake.rows("deliveries")[0]).toMatchObject({ status: "unknown" });
    expect(String(fake.rows("deliveries")[0]?.error)).toContain("partial_delivery");
  });

  it("deactivates a chat that blocked the bot", async () => {
    const { fake, run } = setup({
      script: [sendFailure("telegram_forbidden")],
      telegramUsers: [
        {
          id: uuid(),
          chat_id: OWNER,
          role: "owner",
          language: "en",
          is_active: true,
          last_seen_at: null,
          created_at: TEST_NOW.toISOString(),
          updated_at: TEST_NOW.toISOString(),
        },
      ],
    });

    await run();

    expect(fake.rows("deliveries")[0]).toMatchObject({ status: "failed" });
    expect(fake.rows("telegram_users")[0]).toMatchObject({ is_active: false });
  });

  it("recovers an expired lease to unknown and does not resend", async () => {
    const { fake, telegram, run } = setup({ deliveries: [deliveryRow()] });

    const outcome = await run();

    expect(outcome.ok && outcome.data.recoveredLeases).toBe(1);
    expect(outcome.ok && outcome.data.sent).toHaveLength(0);
    expect(telegram.sent).toHaveLength(0);
    expect(fake.rows("deliveries")[0]).toMatchObject({ status: "unknown" });
  });
});

describe("empty and partial results", () => {
  it("still sends an honest message when nothing qualified", async () => {
    const { telegram, run } = setup({ content: { items: [], memberships: [] } });

    const outcome = await run();

    expect(outcome.ok && outcome.data.itemCount).toBe(0);
    expect(telegram.sent).toHaveLength(1);
    expect(telegram.sent[0]?.text).toContain("No qualified opportunities today.");
  });

  it("delivers an unconfirmed item with a Needs confirmation label, never as eligible", async () => {
    const item = makeItem({ title: "Needs checking" });
    const { telegram, run } = setup({
      content: {
        items: [{ ...item }],
        memberships: [
          { ...makeMembership({ item_id: item.id, eligibility_status: "needs_confirmation" }) },
        ],
      },
    });

    await run();

    expect(telegram.sent[0]?.text).toContain("Needs checking");
    expect(telegram.sent[0]?.text).toContain("Eligibility: Needs confirmation");
    expect(telegram.sent[0]?.text).not.toContain("Eligibility: Directly eligible");
  });
});

describe("daily earning limit and second slot", () => {
  it("sends only new items in slot 2 and never repeats a slot 1 item", async () => {
    const content = opportunities(5);
    const { fake, telegram } = setup({ content });
    const deliverSlot = (slot: number) =>
      deliverBriefing({
        db: fake.client,
        telegram: telegram.client,
        module: "earning",
        runKey: RUN_KEY,
        now: TEST_NOW,
        recipients: [OWNER],
        leaseOwner: `slot-${slot}`,
        slot,
      });

    const first = await deliverSlot(0);
    expect(first.ok).toBe(true);
    const firstIds = fake.rows("deliveries").find((row) => row.slot === 0)?.item_ids as string[];
    expect(firstIds).toHaveLength(5);

    for (let index = 0; index < 5; index += 1) {
      const item = makeItem({ title: `New opportunity ${index + 1}` });
      fake.rows("items").push({ ...item });
      fake.rows("item_modules").push({ ...makeMembership({ item_id: item.id }) });
    }

    const second = await deliverSlot(1);
    expect(second.ok).toBe(true);
    const secondIds = fake.rows("deliveries").find((row) => row.slot === 1)?.item_ids as string[];
    expect(secondIds).toHaveLength(5);
    expect(secondIds.some((id) => firstIds.includes(id))).toBe(false);
    expect(telegram.sent.length).toBeGreaterThan(0);
  });

  it("caps the whole day at 12 items, so slot 2 sends nothing after 12", async () => {
    const { fake, telegram } = setup({ content: opportunities(15) });
    const common = {
      db: fake.client,
      telegram: telegram.client,
      module: "earning" as const,
      runKey: RUN_KEY,
      now: TEST_NOW,
      recipients: [OWNER],
      leaseOwner: "cap-test",
    };
    await deliverBriefing({ ...common, slot: 0 });
    expect((fake.rows("deliveries")[0]?.item_ids as string[]).length).toBe(12);
    const before = telegram.sent.length;

    const second = await deliverBriefing({ ...common, slot: 1 });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.data.skipped[0]?.reason).toBe("daily_limit_reached");
    expect(fake.rows("deliveries").some((row) => row.slot === 1)).toBe(false);
    expect(telegram.sent).toHaveLength(before);
  });

  it("sends nothing for slot 2 when slot 1 covered every available item", async () => {
    const { fake, telegram } = setup({ content: opportunities(2) });
    const common = {
      db: fake.client,
      telegram: telegram.client,
      module: "earning" as const,
      runKey: RUN_KEY,
      now: TEST_NOW,
      recipients: [OWNER],
      leaseOwner: "slot-test",
    };
    await deliverBriefing({ ...common, slot: 0 });
    const before = telegram.sent.length;

    const second = await deliverBriefing({ ...common, slot: 1 });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.data.sent).toHaveLength(0);
    expect(second.data.skipped[0]?.reason).toBe("no_new_items_for_slot");
    expect(telegram.sent).toHaveLength(before);
    expect(fake.rows("deliveries").some((row) => row.slot === 1)).toBe(false);
  });
});

describe("recipient selection", () => {
  it("includes the owner without a subscription row", () => {
    expect(selectRecipients({ ownerChatId: OWNER, subscriptions: [] })).toEqual([OWNER]);
  });

  it("honours an explicit /stop for the owner", () => {
    expect(
      selectRecipients({
        ownerChatId: OWNER,
        subscriptions: [],
        ownerSubscription: {
          id: uuid(),
          chat_id: OWNER,
          module: "earning",
          is_enabled: false,
          delivery_mode: "off",
          created_at: TEST_NOW.toISOString(),
          updated_at: TEST_NOW.toISOString(),
        },
      }),
    ).toEqual([]);
  });

  it("only includes enabled subscriptions and never duplicates a chat", () => {
    const base = {
      module: "earning" as const,
      delivery_mode: "push" as const,
      created_at: TEST_NOW.toISOString(),
      updated_at: TEST_NOW.toISOString(),
    };
    const recipients = selectRecipients({
      ownerChatId: OWNER,
      subscriptions: [
        { ...base, id: uuid(), chat_id: 7, is_enabled: true },
        { ...base, id: uuid(), chat_id: 8, is_enabled: false },
        { ...base, id: uuid(), chat_id: OWNER, is_enabled: true },
      ],
    });

    expect(recipients).toEqual([7, OWNER]);
  });
});

describe("multi-module delivery", () => {
  it("delivers a news digest later in the day than its collection run", async () => {
    const itemId = uuid();
    const fake = createFakeQueryClient(
      {
        runs: [runRow({ module: "news", items_new: 1, sources_ok: 2 })],
        news_briefs: [
          {
            id: uuid(),
            module: "news",
            digest_date: RUN_KEY,
            created_at: "2026-12-05T01:20:00.000Z",
            updated_at: "2026-12-05T01:20:00.000Z",
            payload: {
              clusters: [
                {
                  headline: "Nepal parliament passes the annual budget",
                  publisher: "Kantipur",
                  sourceUrl: "https://example.com/news/budget",
                  publishedAt: "2026-12-05T06:00:00.000Z",
                },
              ],
            },
            item_ids: [itemId],
          },
        ],
        deliveries: [],
      },
      { now: () => TEST_NOW },
    );
    const telegram = scriptedTelegram();

    // Collection finished at 01:15 UTC; this delivery fire is hours later.
    const outcome = await deliverBriefing({
      db: fake.client,
      telegram: telegram.client,
      module: "news",
      runKey: RUN_KEY,
      now: new Date(TEST_NOW.getTime() + 4 * 60 * 60 * 1000),
      recipients: [OWNER],
      leaseOwner: "sweeper:news",
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.data.readiness).toBe("ready");
    expect(outcome.data.sent).toHaveLength(1);
    expect(telegram.sent[0]?.text).toContain("Nepal parliament passes the annual budget");
    expect(fake.rows("deliveries")[0]).toMatchObject({ module: "news", status: "sent" });
  });

  it("keeps modules independent: a missing news brief does not consume the earning delivery", async () => {
    const fake = createFakeQueryClient(
      {
        runs: [
          runRow({ module: "news", items_new: 1 }),
          runRow({ module: "earning", items_new: 2 }),
        ],
        items: opportunities(2).items,
        item_modules: opportunities(2).memberships,
        news_briefs: [],
        deliveries: [],
      },
      { now: () => TEST_NOW },
    );
    const telegram = scriptedTelegram();

    const news = await deliverBriefing({
      db: fake.client,
      telegram: telegram.client,
      module: "news",
      runKey: RUN_KEY,
      now: TEST_NOW,
      recipients: [OWNER],
      leaseOwner: "sweeper:news",
    });
    expect(news.ok && news.data.readiness).toBe("notice_missing");
    expect(telegram.sent).toHaveLength(0);

    const earning = await deliverBriefing({
      db: fake.client,
      telegram: telegram.client,
      module: "earning",
      runKey: RUN_KEY,
      now: TEST_NOW,
      recipients: [OWNER],
      leaseOwner: "sweeper:earning",
    });
    expect(earning.ok && earning.data.sent).toHaveLength(1);
    expect(telegram.sent).toHaveLength(1);
  });
});

describe("news digest delivery", () => {
  function v2Brief(count: number): { clusters: Record<string, unknown>[]; itemIds: string[] } {
    const clusters: Record<string, unknown>[] = [];
    const itemIds: string[] = [];
    for (let index = 1; index <= count; index += 1) {
      const itemId = uuid();
      itemIds.push(itemId);
      clusters.push({
        storyKey: `story-${index}`,
        rank: index,
        topic: "business",
        topicGroup: "nepali",
        headline: `Story ${index}`,
        summaryEn: `Summary ${index}.`,
        publisher: "Kantipur",
        sourceUrl: `https://example.com/news/${index}`,
        sources: ["Kantipur"],
        leadItemId: itemId,
        itemIds: [itemId],
      });
    }
    return { clusters, itemIds };
  }

  function setupNews(count: number) {
    const brief = v2Brief(count);
    const fake = createFakeQueryClient(
      {
        runs: [runRow({ module: "news", items_new: count, sources_ok: 2 })],
        news_briefs: [
          {
            id: uuid(),
            module: "news",
            digest_date: RUN_KEY,
            created_at: "2026-12-05T01:20:00.000Z",
            updated_at: "2026-12-05T01:20:00.000Z",
            payload: { version: 2, clusters: brief.clusters },
            item_ids: brief.itemIds,
          },
        ],
        deliveries: [],
      },
      { now: () => TEST_NOW },
    );
    const telegram = scriptedTelegram();
    const deliverSlot = (slot: number) =>
      deliverBriefing({
        db: fake.client,
        telegram: telegram.client,
        module: "news",
        runKey: RUN_KEY,
        now: TEST_NOW,
        recipients: [OWNER],
        leaseOwner: `sweeper:news:${slot}`,
        slot,
      });
    return { fake, telegram, deliverSlot, brief };
  }

  it("caps each subtopic at 5, then slot 2 sends only the unsent stories today", async () => {
    const { fake, telegram, deliverSlot } = setupNews(7);

    const first = await deliverSlot(0);
    expect(first.ok).toBe(true);
    const slot0 = fake.rows("deliveries").find((row) => row.slot === 0);
    expect((slot0?.item_ids as string[]).length).toBe(5);
    expect(telegram.sent[0]?.text).toContain("Story 1");
    expect(telegram.sent[0]?.text).toContain("Story 5");
    expect(telegram.sent[0]?.text).not.toContain("Story 6");

    const second = await deliverSlot(1);
    expect(second.ok).toBe(true);
    const slot1 = fake.rows("deliveries").find((row) => row.slot === 1);
    expect((slot1?.item_ids as string[]).length).toBe(2);
    expect(telegram.sent[1]?.text).toContain("Story 6");
    expect(telegram.sent[1]?.text).toContain("Story 7");
    expect(telegram.sent[1]?.text).not.toContain("Story 1 ");
    expect(fake.rows("item_events").filter((event) => event.event_type === "delivered")).toHaveLength(7);
  });

  it("sends nothing for slot 2 when every story was already sent today", async () => {
    const { fake, telegram, deliverSlot } = setupNews(2);

    await deliverSlot(0);
    const before = telegram.sent.length;
    const second = await deliverSlot(1);

    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.data.skipped[0]?.reason).toBe("no_new_stories");
    expect(telegram.sent).toHaveLength(before);
    expect(fake.rows("deliveries").some((row) => row.slot === 1)).toBe(false);
  });
});
