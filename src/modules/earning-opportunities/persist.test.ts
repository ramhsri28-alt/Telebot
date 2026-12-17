import { describe, expect, it } from "vitest";

import { createFakeQueryClient } from "@/core/db/testing/fake-query-client";
import { TEST_NOW } from "@/core/telegram/testing";

import type { OwnerProfile } from "@/core/eligibility";
import type { RawEarningItem } from "./contract";
import { enrichCollected } from "./enrich";
import { persistEarning } from "./persist";

const OWNER: OwnerProfile = { age: 17, country: "NP" };
const RUN_KEY = "2026-12-05";

let sequence = 0;

function raw(overrides: Partial<RawEarningItem> = {}): RawEarningItem {
  sequence += 1;
  return {
    sourceKey: "test-source",
    sourceName: "Test source",
    sourceUrl: "https://example.com/feed",
    trust: 70,
    url: `https://example.com/jobs/${sequence}`,
    title: `Small bug fix in a React form (${sequence})`,
    summary: "Remote worldwide. Pays Rs 5,000 per project by bank transfer.",
    publishedAt: "2026-12-04T00:00:00.000Z",
    externalId: null,
    tags: [],
    language: "en",
    platformMinAge: 16,
    platformRequiresAdult: null,
    ...overrides,
  };
}

function prepared(items: readonly RawEarningItem[]) {
  const enriched = enrichCollected({ items, owner: OWNER, now: TEST_NOW });
  if (!enriched.ok) throw new Error("enrichment failed");
  return enriched.data.items;
}

describe("persistEarning", () => {
  it("writes one item, one detail row and one membership per opportunity", async () => {
    const fake = createFakeQueryClient({});
    const items = prepared([
      raw({ title: "Small bug fix in a React form" }),
      raw({ title: "Build a small landing page" }),
    ]);

    const outcome = await persistEarning({
      db: fake.client,
      items,
      runKey: RUN_KEY,
      now: TEST_NOW,
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.data).toMatchObject({ created: 2, updated: 0, details: 2, memberships: 2 });

    expect(fake.rows("items")).toHaveLength(2);
    expect(fake.rows("earning_opportunities")).toHaveLength(2);
    expect(fake.rows("item_modules")).toHaveLength(2);
  });

  it("is idempotent: a second run updates instead of duplicating", async () => {
    const fake = createFakeQueryClient({});
    const items = prepared([
      raw({ title: "Small bug fix in a React form" }),
      raw({ title: "Build a small landing page" }),
    ]);

    await persistEarning({ db: fake.client, items, runKey: RUN_KEY, now: TEST_NOW });
    const second = await persistEarning({
      db: fake.client,
      items,
      runKey: RUN_KEY,
      now: new Date(TEST_NOW.getTime() + 60_000),
    });

    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.data).toMatchObject({ created: 0, updated: 2 });
    expect(fake.rows("items")).toHaveLength(2);
    expect(fake.rows("earning_opportunities")).toHaveLength(2);
    expect(fake.rows("item_modules")).toHaveLength(2);
  });

  it("stores the three gate verdicts and the classification that follows from them", async () => {
    const fake = createFakeQueryClient({});
    const items = prepared([raw()]);
    await persistEarning({ db: fake.client, items, runKey: RUN_KEY, now: TEST_NOW });

    const membership = fake.rows("item_modules")[0];
    expect(membership?.eligibility_status).toBe("directly_eligible");
    const verdicts = membership?.eligibility_verdicts as { gate: string; verdict: string }[];
    expect(verdicts.map((verdict) => verdict.gate)).toEqual(["age", "country", "payment"]);
    expect(verdicts.every((verdict) => verdict.verdict === "pass")).toBe(true);
    expect(membership?.priority_class).toBe("coding_micro");
    expect(items).toHaveLength(1);
    expect(membership?.status).toBe("active");
    expect(membership?.first_seen_run).toBe(RUN_KEY);

    const detail = fake.rows("earning_opportunities")[0];
    expect(detail?.pay_min).toBe(5_000);
    expect(detail?.pay_max).toBe(5_000);
    expect(detail?.currency).toBe("NPR");
    expect(detail?.pay_period).toBe("project");
    expect(detail?.min_age).toBe(16);
    expect(detail?.country_scope).toBe("worldwide");
    expect(detail?.payment_methods).toContain("bank_transfer");
  });

  it("keeps an expired listing with its status instead of deleting it", async () => {
    const fake = createFakeQueryClient({});
    const items = prepared([
      raw({
        summary:
          "Remote worldwide. Pays Rs 5,000 per project by bank transfer. Deadline: 2026-12-01",
      }),
    ]);

    await persistEarning({ db: fake.client, items, runKey: RUN_KEY, now: TEST_NOW });

    expect(fake.rows("item_modules")[0]?.status).toBe("expired");
    expect(fake.rows("earning_opportunities")).toHaveLength(1);
  });

  it("keeps a needs_confirmation item out of the actionable set but stores the reason", async () => {
    const fake = createFakeQueryClient({});
    const items = prepared([
      raw({ summary: "Junior developer. Rs 8,000 per project by bank transfer." }),
    ]);

    await persistEarning({ db: fake.client, items, runKey: RUN_KEY, now: TEST_NOW });

    const membership = fake.rows("item_modules")[0];
    expect(membership?.eligibility_status).toBe("needs_confirmation");
    const verdicts = membership?.eligibility_verdicts as { gate: string; verdict: string }[];
    expect(verdicts.find((verdict) => verdict.gate === "country")?.verdict).toBe("unknown");
  });

  it("never writes a compensation value the source did not state", async () => {
    const fake = createFakeQueryClient({});
    const items = prepared([
      raw({ summary: "Remote worldwide. Small paid task, payment by bank transfer." }),
    ]);

    await persistEarning({ db: fake.client, items, runKey: RUN_KEY, now: TEST_NOW });

    const detail = fake.rows("earning_opportunities")[0];
    expect(detail?.pay_min).toBeNull();
    expect(detail?.pay_max).toBeNull();
    expect(detail?.currency).toBeNull();
  });

  it("links the item to its source row when one is known", async () => {
    const fake = createFakeQueryClient({});
    const items = prepared([raw()]);

    await persistEarning({
      db: fake.client,
      items,
      runKey: RUN_KEY,
      now: TEST_NOW,
      sourceIdByKey: new Map([["test-source", "11111111-1111-4111-8111-111111111111"]]),
    });

    expect(fake.rows("items")[0]?.source_id).toBe("11111111-1111-4111-8111-111111111111");
  });

  it("records a repost under a new URL as an alias and keeps one item", async () => {
    const fake = createFakeQueryClient({});
    const first = prepared([raw({ title: "Fix a small React form bug today" })]);
    await persistEarning({ db: fake.client, items: first, runKey: RUN_KEY, now: TEST_NOW });

    const repost = prepared([
      raw({
        url: "https://example.com/jobs/reposted-copy",
        title: "Fix a small React form bug today (reposted)",
        publishedAt: "2026-12-04T06:00:00.000Z",
      }),
    ]);
    const second = await persistEarning({
      db: fake.client,
      items: repost,
      runKey: "2026-12-06",
      now: new Date("2026-12-06T02:00:00.000Z"),
    });

    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.data).toMatchObject({ created: 0, skipped: 1 });
    expect(fake.rows("items")).toHaveLength(1);
    expect(fake.rows("item_modules")).toHaveLength(1);
    expect(fake.rows("item_aliases")).toHaveLength(2);
    expect(fake.rows("item_events").map((event) => event.event_type)).toContain("duplicate_seen");
  });

  it("matches a different URL by the source external ID", async () => {
    const fake = createFakeQueryClient({});
    const sourceIds = new Map([["test-source", "11111111-1111-4111-8111-111111111111"]]);
    const first = prepared([raw({ externalId: "EXT-42", title: "Build a small Webflow site" })]);
    await persistEarning({ db: fake.client, items: first, runKey: RUN_KEY, now: TEST_NOW, sourceIdByKey: sourceIds });

    const changed = prepared([
      raw({
        url: "https://example.com/jobs/new-link",
        externalId: "EXT-42",
        title: "A completely different title for the same listing",
      }),
    ]);
    const outcome = await persistEarning({
      db: fake.client,
      items: changed,
      runKey: "2026-12-06",
      now: new Date("2026-12-06T02:00:00.000Z"),
      sourceIdByKey: sourceIds,
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.data.created).toBe(0);
    expect(fake.rows("items")).toHaveLength(1);
    expect(fake.rows("item_aliases")).toHaveLength(2);
  });
});
