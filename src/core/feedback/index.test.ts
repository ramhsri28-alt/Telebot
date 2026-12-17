import { describe, expect, it } from "vitest";

import { createFakeQueryClient } from "@/core/db/testing/fake-query-client";
import { makeItem, makeMembership, TEST_NOW } from "@/core/telegram/testing";

import {
  feedbackCallbackData,
  parseFeedbackCallback,
  recordFeedback,
} from "./index";

function setup() {
  const item = makeItem({ title: "Paid React bug fix", source_id: "00000000-0000-4000-8000-0000000000aa" });
  const fake = createFakeQueryClient(
    {
      items: [{ ...item }],
      item_modules: [{ ...makeMembership({ item_id: item.id, module: "earning" }) }],
      sources: [
        {
          id: item.source_id,
          module: "earning",
          name: "Example",
          url: "https://example.com/feed",
          kind: "rss",
          is_enabled: true,
          fetch_order: 1,
          is_owner_added: false,
        },
      ],
    },
    { now: () => TEST_NOW },
  );
  return { fake, item };
}

describe("feedback callbacks", () => {
  it("round-trips only valid module, verdict and item ids", () => {
    const itemId = "00000000-0000-4000-8000-000000000001";
    expect(parseFeedbackCallback(feedbackCallbackData({ module: "earning", verdict: "useful", itemId }))).toEqual({
      module: "earning",
      verdict: "useful",
      itemId,
    });
    expect(parseFeedbackCallback("fb|career|bad|" + itemId)).toBeNull();
    expect(parseFeedbackCallback("fb|earning|useful|not-a-uuid")).toBeNull();
    expect(parseFeedbackCallback("other")).toBeNull();
  });
});

describe("recordFeedback", () => {
  it("keeps one current row per chat, item and module on repeated presses", async () => {
    const { fake, item } = setup();
    const first = await recordFeedback(fake.client, {
      chatId: 42,
      itemId: item.id,
      module: "earning",
      verdict: "useful",
      now: TEST_NOW,
    });
    expect(first.ok).toBe(true);
    const second = await recordFeedback(fake.client, {
      chatId: 42,
      itemId: item.id,
      module: "earning",
      verdict: "not_interested",
      now: new Date(TEST_NOW.getTime() + 1000),
    });
    expect(second.ok).toBe(true);
    expect(fake.rows("item_feedback")).toHaveLength(1);
    expect(fake.rows("item_feedback")[0]).toMatchObject({ verdict: "not_interested", chat_id: 42 });
  });

  it("flags the source on a wrong report without disabling it", async () => {
    const { fake, item } = setup();
    const recorded = await recordFeedback(fake.client, {
      chatId: 42,
      itemId: item.id,
      module: "earning",
      verdict: "wrong",
      note: "posting removed",
      now: TEST_NOW,
    });
    expect(recorded).toMatchObject({ ok: true, data: { flaggedSourceId: item.source_id } });
    expect(fake.rows("source_changes")).toEqual([
      expect.objectContaining({
        source_id: item.source_id,
        module: "earning",
        action: "flag",
        changes: expect.objectContaining({ item_id: item.id, verdict: "wrong" }),
      }),
    ]);
    expect(fake.rows("sources")[0]?.is_enabled).toBe(true);
  });

  it("rejects unknown items, wrong modules and bad verdicts", async () => {
    const { fake, item } = setup();
    expect(
      await recordFeedback(fake.client, {
        chatId: 42,
        itemId: "00000000-0000-4000-8000-000000000999",
        module: "earning",
        verdict: "useful",
      }),
    ).toMatchObject({ ok: false, error: { code: "item_not_found" } });
    expect(
      await recordFeedback(fake.client, {
        chatId: 42,
        itemId: item.id,
        module: "news",
        verdict: "useful",
      }),
    ).toMatchObject({ ok: false, error: { code: "item_not_in_module" } });
    expect(
      await recordFeedback(fake.client, {
        chatId: 42,
        itemId: item.id,
        module: "earning",
        verdict: "bad" as "useful",
      }),
    ).toMatchObject({ ok: false, error: { code: "invalid_verdict" } });
  });
});
