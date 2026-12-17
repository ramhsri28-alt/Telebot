import { describe, expect, it } from "vitest";

import { createFakeQueryClient } from "@/core/db/testing/fake-query-client";
import { makeItem, makeMembership, TEST_NOW } from "@/core/telegram/testing";

import { loadBriefingEntries } from "./queries";

function seedItems() {
  const useful = makeItem({ title: "Paid React bug fix" });
  const similar = makeItem({ title: "Paid React bug fix urgent" });
  const plain = makeItem({ title: "Write a Python script" });
  const wrong = makeItem({ title: "Scam listing" });
  const expired = makeItem({ title: "Old gig" });
  const ineligible = makeItem({ title: "Ineligible but useful" });

  const items = [useful, similar, plain, wrong, expired, ineligible];
  const memberships = [
    makeMembership({ item_id: useful.id, score: 70 }),
    makeMembership({ item_id: similar.id, score: 70 }),
    makeMembership({ item_id: plain.id, score: 69 }),
    makeMembership({ item_id: wrong.id, score: 95 }),
    makeMembership({ item_id: expired.id, score: 95 }),
    makeMembership({ item_id: ineligible.id, score: 99, eligibility_status: "ineligible" }),
  ];
  const nowIso = TEST_NOW.toISOString();
  const feedback = [
    { chat_id: 42, item_id: useful.id, module: "earning", verdict: "useful", updated_at: nowIso },
    { chat_id: 42, item_id: similar.id, module: "earning", verdict: "not_interested", updated_at: nowIso },
    { chat_id: 42, item_id: wrong.id, module: "earning", verdict: "wrong", updated_at: nowIso },
    { chat_id: 42, item_id: expired.id, module: "earning", verdict: "expired", updated_at: nowIso },
    { chat_id: 42, item_id: ineligible.id, module: "earning", verdict: "useful", updated_at: nowIso },
  ].map((row, index) => ({
    ...row,
    id: `00000000-0000-4000-8000-${String(index + 100).padStart(12, "0")}`,
    note: null,
    created_at: nowIso,
    updated_at: nowIso,
  }));
  const fake = createFakeQueryClient(
    {
      items: items.map((item) => ({ ...item })),
      item_modules: memberships.map((row) => ({ ...row })),
      item_feedback: feedback,
      sources: [],
    },
    { now: () => TEST_NOW },
  );
  return { fake, items, memberships };
}

describe("feedback-aware briefing ranking", () => {
  it("boosts useful, downranks not-interested, suppresses wrong/expired, and never shows ineligible", async () => {
    const { fake, items } = seedItems();
    const loaded = await loadBriefingEntries(fake.client, { module: "earning", limit: 10 });
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;

    const titles = loaded.data.entries.map((entry) => entry.item.title);
    expect(titles).not.toContain("Scam listing");
    expect(titles).not.toContain("Old gig");
    expect(titles).not.toContain("Ineligible but useful");
    expect(loaded.data.entries[0]?.item.title).toBe("Paid React bug fix");
    expect(loaded.data.feedback).toMatchObject({
      usefulBoosted: 1,
      suppressed: 2,
    });
    expect(titles.indexOf("Paid React bug fix")).toBeLessThan(
      titles.indexOf("Write a Python script"),
    );
    expect(items.find((item) => item.title === "Ineligible but useful")).toBeDefined();
  });
});
