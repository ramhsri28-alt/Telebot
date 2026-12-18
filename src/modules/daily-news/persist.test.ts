import { describe, expect, it } from "vitest";

import { dbFail, type QueryClient } from "@/core/db";
import { createFakeQueryClient, type FakeDatabase } from "@/core/db/testing/fake-query-client";
import { nepalDate } from "@/shared/utils/nepal-time";

import type { AiNewsOverlay } from "./ai";
import { enrichNews, type EnrichNewsOutcome } from "./enrich";
import { persistNews } from "./persist";
import { newsItem } from "./testing/enrich-fixtures";

/**
 * Persistence tests against the database port double. They cover what only the
 * module can get wrong: the write order, the natural keys, idempotency across
 * runs, and isolation from the earning module. SQL constraints are proven by
 * `migrations.test.ts`; repository wiring by `news.repository.test`.
 */

const NOW = new Date("2026-12-06T00:30:00.000Z");

function enrich(items: Parameters<typeof enrichNews>[0]["items"]): EnrichNewsOutcome {
  return enrichNews({ items, now: NOW });
}

function persist(
  db: QueryClient,
  outcome: EnrichNewsOutcome,
  extra: Partial<Parameters<typeof persistNews>[0]> = {},
) {
  return persistNews({
    db,
    records: outcome.records,
    clusters: outcome.clusters,
    now: NOW,
    ...extra,
  });
}

/** A client where exactly one table fails, to prove partial-failure handling. */
function failingTable(db: FakeDatabase, tableName: string): QueryClient {
  const client = db.client;
  const wrapped = {
    ...client,
    table<T>(name: string) {
      if (name !== tableName) return client.table<T>(name);
      const fail = async () => dbFail({ message: `${name}_unavailable`, code: "db_error" });
      return { select: fail, count: fail, insert: fail, upsert: fail, update: fail };
    },
  };
  return wrapped as unknown as QueryClient;
}

/** A client where every query fails. */
function allFailingClient(): QueryClient {
  const fail = async () => dbFail({ message: "database_unavailable", code: "db_error" });
  const query = { select: fail, count: fail, insert: fail, upsert: fail, update: fail };
  return { table: () => query, call: fail } as unknown as QueryClient;
}

const nepali = {
  title: "काठमाडौंमा आज वर्षा",
  url: "https://onlinekhabar.example.com/weather-1",
  sourceKey: "onlinekhabar",
  sourceName: "Onlinekhabar",
  publisher: "Onlinekhabar",
  summary: "काठमाडौंमा दिउँसो वर्षा भएको छ।",
  publishedAt: "2026-12-06T00:00:00.000Z",
} as const;

const english = {
  title: "Nepal parliament passes annual budget",
  url: "https://kantipur.example.com/budget-1",
  sourceKey: "kantipur",
  sourceName: "Kantipur",
  publisher: "Kantipur",
  summary: "The budget passed on Friday with a majority.",
  publishedAt: "2026-12-05T23:00:00.000Z",
} as const;

describe("persistNews — new insertion", () => {
  it("writes items, news details, memberships, clusters and one brief", async () => {
    const db = createFakeQueryClient({}, { now: () => NOW });
    const outcome = enrich([newsItem(english), newsItem(nepali)]);

    const result = await persist(db.client, outcome);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.data).toMatchObject({
      digestDate: "2026-12-06",
      created: 2,
      updated: 0,
      duplicates: 0,
      skipped: 0,
      details: 2,
      memberships: 2,
      clusters: 2,
      briefs: 1,
      partial: false,
      failedStages: [],
    });

    expect(db.rows("items")).toHaveLength(2);
    expect(db.rows("news_details")).toHaveLength(2);
    expect(db.rows("news_clusters")).toHaveLength(2);
    expect(db.rows("news_briefs")).toHaveLength(1);
    expect(db.rows("item_modules")).toHaveLength(2);
    expect(db.rows("item_modules").every((row) => row.module === "news")).toBe(true);
  });

  it("preserves the publisher, original URL and the source language slot", async () => {
    const db = createFakeQueryClient({}, { now: () => NOW });
    await persist(db.client, enrich([newsItem(nepali)]));

    const detail = db.rows("news_details")[0];
    expect(detail?.publisher).toBe("Onlinekhabar");
    expect(detail?.source_url).toBe("https://onlinekhabar.example.com/weather-1");
    expect(detail?.headline_ne).toBe("काठमाडौंमा आज वर्षा");
    expect(detail?.headline_en).toBeNull();
    expect(detail?.summary_en).toBeNull();
    expect(detail?.summary_ne).toContain("वर्षा");

    const item = db.rows("items")[0];
    expect(item?.url).toBe("https://onlinekhabar.example.com/weather-1");
    expect(item?.title).toBe("काठमाडौंमा आज वर्षा");
    expect(item?.language).toBe("ne");
  });

  it("keeps a missing publication date as null and never invents one", async () => {
    const db = createFakeQueryClient({}, { now: () => NOW });
    const outcome = enrich([
      newsItem({ ...english, publishedAt: null }),
    ]);

    await persist(db.client, outcome);

    expect(db.rows("items")[0]?.published_at).toBeNull();
    expect(db.rows("news_details")[0]?.published_at).toBeNull();
    const brief = db.rows("news_briefs")[0];
    const payload = brief?.payload as { clusters: { publishedAt: string | null }[] };
    expect(payload.clusters[0]?.publishedAt).toBeNull();
  });
});

describe("persistNews — duplicates", () => {
  it("collapses repeated records inside one run to a single row", async () => {
    const db = createFakeQueryClient({}, { now: () => NOW });
    const outcome = enrich([newsItem(english), newsItem(nepali)]);

    const result = await persistNews({
      db: db.client,
      records: [...outcome.records, ...outcome.records],
      clusters: outcome.clusters,
      now: NOW,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.duplicates).toBe(2);
    expect(result.data.created).toBe(2);
    expect(db.rows("items")).toHaveLength(2);
    expect(db.rows("news_details")).toHaveLength(2);
  });
});

describe("persistNews — idempotency", () => {
  it("re-running the same day updates rows instead of duplicating them", async () => {
    const db = createFakeQueryClient({}, { now: () => NOW });
    const outcome = enrich([newsItem(english), newsItem(nepali)]);

    const first = await persist(db.client, outcome);
    expect(first.ok).toBe(true);
    const idsAfterFirst = db.rows("items").map((row) => row.id);
    const briefIdAfterFirst = db.rows("news_briefs")[0]?.id;

    const second = await persist(db.client, outcome);
    expect(second.ok).toBe(true);
    if (!second.ok) return;

    expect(second.data.created).toBe(0);
    expect(second.data.updated).toBe(2);
    expect(db.rows("items")).toHaveLength(2);
    expect(db.rows("news_details")).toHaveLength(2);
    expect(db.rows("item_modules")).toHaveLength(2);
    expect(db.rows("news_clusters")).toHaveLength(2);
    expect(db.rows("news_briefs")).toHaveLength(1);
    expect(db.rows("items").map((row) => row.id).sort()).toEqual([...idsAfterFirst].sort());
    expect(db.rows("news_briefs")[0]?.id).toBe(briefIdAfterFirst);
  });

  it("does not move a cluster's first_seen_at on a later run", async () => {
    const db = createFakeQueryClient({}, { now: () => NOW });
    const outcome = enrich([newsItem(english)]);
    await persist(db.client, outcome);
    const firstSeen = db.rows("news_clusters")[0]?.first_seen_at;

    const later = new Date(NOW.getTime() + 6 * 60 * 60 * 1000);
    await persistNews({
      db: db.client,
      records: outcome.records,
      clusters: outcome.clusters,
      now: later,
    });

    expect(db.rows("news_clusters")[0]?.first_seen_at).toBe(firstSeen);
  });
});

describe("persistNews — clusters", () => {
  it("persists one cluster for two outlets, links the items and records the lead", async () => {
    const db = createFakeQueryClient({}, { now: () => NOW });
    const outcome = enrich([
      newsItem(english),
      newsItem({
        ...english,
        url: "https://thehimalayan.example.com/budget-passed",
        sourceKey: "the-himalayan-times",
        sourceName: "The Himalayan Times",
        publisher: "The Himalayan Times",
        trust: 70,
      }),
    ]);

    expect(outcome.clusters).toHaveLength(1);
    const cluster = outcome.clusters[0];
    expect(cluster?.itemKeys).toHaveLength(2);

    const result = await persist(db.client, outcome);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.data.clusters).toBe(1);
    expect(result.data.linked).toBe(2);

    const row = db.rows("news_clusters")[0];
    expect(row?.story_key).toBe(cluster?.storyKey);
    expect(row?.item_count).toBe(2);
    expect(row?.lead_item_id).toBeTruthy();

    const leadItem = db.rows("items").find((item) => item.id === row?.lead_item_id);
    expect(leadItem?.source_id ?? null).toBeNull();
    expect(leadItem?.title).toBe(english.title);

    expect(db.rows("items").every((item) => item.cluster_id === row?.id)).toBe(true);

    const brief = db.rows("news_briefs")[0];
    const payload = brief?.payload as {
      counts: { clusters: number; items: number; publishers: number };
      clusters: {
        itemCount: number;
        publishers: string[];
        itemIds: string[];
        headline: string;
        headlineEn: string | null;
        headlineNe: string | null;
      }[];
    };
    expect(payload.counts.clusters).toBe(1);
    expect(payload.counts.items).toBe(2);
    expect(payload.clusters[0]?.itemCount).toBe(2);
    expect(payload.clusters[0]?.headline).toBe(english.title);
    expect(payload.clusters[0]?.headlineEn).toBe(english.title);
    expect(payload.clusters[0]?.headlineNe).toBeNull();
    expect(payload.clusters[0]?.publishers.sort()).toEqual(
      ["Kantipur", "The Himalayan Times"].sort(),
    );
    expect(payload.clusters[0]?.itemIds).toHaveLength(2);
  });
});

describe("persistNews — briefs", () => {
  it("uses the Nepali day as the digest date and ranks clusters in order", async () => {
    const db = createFakeQueryClient({}, { now: () => NOW });
    const outcome = enrich([newsItem(english), newsItem(nepali)]);

    await persist(db.client, outcome);

    const brief = db.rows("news_briefs")[0];
    expect(brief?.digest_date).toBe(nepalDate(NOW));
    expect(brief?.module).toBe("news");
    expect(brief?.item_ids).toHaveLength(2);

    const payload = brief?.payload as {
      digestDate: string;
      clusters: { rank: number; storyKey: string }[];
    };
    expect(payload.digestDate).toBe(nepalDate(NOW));
    expect(payload.clusters.map((cluster) => cluster.rank)).toEqual([1, 2]);
  });

  it("honours an explicit digest date and rejects a malformed one", async () => {
    const db = createFakeQueryClient({}, { now: () => NOW });
    const outcome = enrich([newsItem(english)]);

    const explicit = await persist(db.client, outcome, { digestDate: "2026-12-07" });
    expect(explicit.ok).toBe(true);
    expect(db.rows("news_briefs")[0]?.digest_date).toBe("2026-12-07");

    const bad = await persist(db.client, outcome, { digestDate: "07-12-2026" });
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    expect(bad.error.code).toBe("invalid_digest_date");
  });
});

describe("persistNews — failures", () => {
  it("keeps the items and reports the stage when only the brief fails", async () => {
    const db = createFakeQueryClient({}, { now: () => NOW });
    const outcome = enrich([newsItem(english), newsItem(nepali)]);

    const result = await persist(failingTable(db, "news_briefs"), outcome);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.data.partial).toBe(true);
    expect(result.data.failedStages).toEqual(["brief"]);
    expect(result.data.briefs).toBe(0);
    expect(result.data.details).toBe(2);
    expect(db.rows("items")).toHaveLength(2);
    expect(db.rows("news_details")).toHaveLength(2);
  });

  it("reports a failed membership write without losing the details", async () => {
    const db = createFakeQueryClient({}, { now: () => NOW });
    const outcome = enrich([newsItem(english)]);

    const result = await persist(failingTable(db, "item_modules"), outcome);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.data.failedStages).toEqual(["memberships"]);
    expect(result.data.memberships).toBe(0);
    expect(result.data.details).toBe(1);
  });

  it("aborts with the database error when the item write itself fails", async () => {
    const outcome = enrich([newsItem(english)]);

    const result = await persist(allFailingClient(), outcome);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("db_error");
    expect(result.error.stage).toBe("persist");
    expect(result.error.retryable).toBe(true);
  });

  it("skips invalid records and refuses a batch where none is valid", async () => {
    const db = createFakeQueryClient({}, { now: () => NOW });
    const outcome = enrich([newsItem(english), newsItem(nepali)]);

    const valid = outcome.records[0];
    const second = outcome.records[1];
    expect(valid).toBeTruthy();
    expect(second).toBeTruthy();
    if (!valid || !second) return;

    const badCategory = { ...valid, category: "sports" } as unknown as typeof valid;
    const badUrl = { ...second, sourceUrl: "ftp://example.com/x" } as unknown as typeof second;

    const mixed = await persistNews({
      db: db.client,
      records: [badCategory, badUrl, valid],
      clusters: [],
      now: NOW,
    });

    expect(mixed.ok).toBe(true);
    if (!mixed.ok) return;
    expect(mixed.data.skipped).toBe(2);
    expect(mixed.data.created).toBe(1);

    const noneValid = await persistNews({
      db: db.client,
      records: [badCategory, badUrl],
      clusters: [],
      now: NOW,
    });
    expect(noneValid.ok).toBe(false);
    if (noneValid.ok) return;
    expect(noneValid.error.code).toBe("invalid_news_records");
  });

  it("returns a zero outcome for an empty day without writing a brief", async () => {
    const db = createFakeQueryClient({}, { now: () => NOW });

    const result = await persistNews({ db: db.client, records: [], clusters: [], now: NOW });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data).toMatchObject({ created: 0, details: 0, briefs: 0, partial: false });
    expect(db.rows("news_briefs")).toHaveLength(0);
  });
});

describe("persistNews — isolation", () => {
  it("does not touch an existing earning item or membership", async () => {
    const earningHash = "a".repeat(64);
    const db = createFakeQueryClient(
      {
        items: [
          {
            id: "99999999-9999-4999-8999-999999999999",
            url: "https://jobs.example.com/gig",
            canonical_url: "https://jobs.example.com/gig",
            url_hash: earningHash,
            identity_key: earningHash,
            title: "Build a landing page",
            title_norm: "build a landing page",
            language: "en",
            category: "website_build",
            tags: [],
            published_at: "2026-12-01T00:00:00.000Z",
            fetched_at: "2026-12-01T00:00:00.000Z",
            created_at: "2026-12-01T00:00:00.000Z",
            updated_at: "2026-12-01T00:00:00.000Z",
          },
        ],
        item_modules: [
          {
            id: "88888888-8888-4888-8888-888888888888",
            item_id: "99999999-9999-4999-8999-999999999999",
            module: "earning",
            score: 91,
            eligibility_status: "directly_eligible",
            status: "active",
            created_at: "2026-12-01T00:00:00.000Z",
            updated_at: "2026-12-01T00:00:00.000Z",
          },
        ],
      },
      { now: () => NOW },
    );

    const outcome = enrich([newsItem(english), newsItem(nepali)]);
    const result = await persist(db.client, outcome);
    expect(result.ok).toBe(true);

    const earningItems = db.rows("items").filter((row) => row.url_hash === earningHash);
    expect(earningItems).toHaveLength(1);
    expect(earningItems[0]?.title).toBe("Build a landing page");
    expect(earningItems[0]?.category).toBe("website_build");
    expect(earningItems[0]?.updated_at).toBe("2026-12-01T00:00:00.000Z");

    const memberships = db
      .rows("item_modules")
      .filter((row) => row.item_id === "99999999-9999-4999-8999-999999999999");
    expect(memberships).toHaveLength(1);
    expect(memberships[0]?.module).toBe("earning");
    expect(memberships[0]?.score).toBe(91);
    expect(db.rows("item_modules").filter((row) => row.module === "news")).toHaveLength(2);
  });

  it("never deletes an existing news row that is absent from today's run", async () => {
    const db = createFakeQueryClient({}, { now: () => NOW });
    const old = enrich([
      newsItem({
        ...english,
        title: "Yesterday's story",
        url: "https://kantipur.example.com/yesterday",
        publishedAt: "2026-12-05T01:00:00.000Z",
      }),
    ]);
    await persist(db.client, old, { digestDate: "2026-12-05" });
    const oldItemId = db.rows("items")[0]?.id;

    const today = enrich([newsItem(english)]);
    await persist(db.client, today);

    expect(db.rows("items")).toHaveLength(2);
    expect(db.rows("items").some((row) => row.id === oldItemId)).toBe(true);
    expect(db.rows("news_briefs")).toHaveLength(2);
  });

  it("applies a resolved source id only when the caller supplies one", async () => {
    const db = createFakeQueryClient({}, { now: () => NOW });
    const outcome = enrich([newsItem(english)]);
    const sourceId = "77777777-7777-4777-8777-777777777777";

    await persist(db.client, outcome, {
      sourceIdByKey: new Map([[english.sourceKey, sourceId]]),
    });

    expect(db.rows("items")[0]?.source_id).toBe(sourceId);
  });
});

describe("persistNews — language labelling", () => {
  it("stores an 'other'-language headline in the English slot without claiming a translation", async () => {
    const db = createFakeQueryClient({}, { now: () => NOW });
    const outcome = enrich([
      newsItem({
        title: "Madrid summit ends without agreement",
        url: "https://example.org/madrid-summit",
        language: "other",
      }),
    ]);

    await persist(db.client, outcome);

    expect(db.rows("items")[0]?.language).toBe("other");
    const detail = db.rows("news_details")[0];
    expect(detail?.headline_en).toBe("Madrid summit ends without agreement");
    expect(detail?.headline_ne).toBeNull();
  });
});

describe("persistNews — optional AI overlay", () => {
  const aiOverlay: Omit<AiNewsOverlay, "provider" | "model" | "promptVersion"> = {
    headlineEn: "Nepal's parliament passes the annual budget",
    headlineNe: "नेपालको संसदले वार्षिक बजेट पारित गर्‍यो",
    summaryEn: "Parliament passed the budget on Friday.",
    summaryNe: "संसदले शुक्रबार बजेट पारित गरेको छ।",
    category: "nepal",
  };

  it("writes AI text to its own columns and leaves the source columns verbatim", async () => {
    const db = createFakeQueryClient({}, { now: () => NOW });
    const outcome = enrich([newsItem(english)]);
    const record = outcome.records[0];
    if (!record) throw new Error("fixture produced no record");

    const overlays = new Map<string, AiNewsOverlay>([
      [
        record.urlHash,
        { ...aiOverlay, provider: "openai-compatible", model: "some-model", promptVersion: "news-enrich.v1" },
      ],
    ]);

    const result = await persist(db.client, outcome, { aiOverlays: overlays });
    expect(result.ok).toBe(true);

    const detail = db.rows("news_details")[0];
    expect(detail?.headline_en).toBe("Nepal parliament passes annual budget");
    expect(detail?.headline_ne).toBeNull();
    // Byte-for-byte the deterministic summary, not the model's rewording.
    expect(detail?.summary_en).toBe(record.summaryEn);
    expect(detail?.headline_ne_ai).toContain("बजेट");
    expect(detail?.headline_en_ai).toBe("Nepal's parliament passes the annual budget");
    expect(detail?.summary_en_ai).toBe("Parliament passed the budget on Friday.");
    expect(detail?.category).toBe(record.category);
    expect(detail?.category_ai).toBe("nepal");
    expect(detail?.ai_enriched).toBe(true);
    expect(detail?.ai_provider).toBe("openai-compatible");
    expect(detail?.ai_model).toBe("some-model");
    expect(detail?.ai_prompt_version).toBe("news-enrich.v1");

    const payload = db.rows("news_briefs")[0]?.payload as {
      ai?: { overlays: number; promptVersion: string | null };
      clusters?: { ai?: { provider?: string } | null }[];
    };
    expect(payload.ai?.overlays).toBe(1);
    expect(payload.ai?.promptVersion).toBe("news-enrich.v1");
    expect(payload.clusters?.[0]?.ai?.provider).toBe("openai-compatible");
  });

  it("writes an honest empty overlay when no AI output exists", async () => {
    const db = createFakeQueryClient({}, { now: () => NOW });
    await persist(db.client, enrich([newsItem(english)]));

    const detail = db.rows("news_details")[0];
    expect(detail?.ai_enriched).toBe(false);
    expect(detail?.headline_ne_ai).toBeNull();
    expect(detail?.summary_en_ai).toBeNull();
    expect(detail?.ai_provider).toBeNull();

    const payload = db.rows("news_briefs")[0]?.payload as {
      ai?: { overlays: number; promptVersion: string | null };
      clusters?: { ai?: unknown }[];
    };
    expect(payload.ai).toEqual({ overlays: 0, promptVersion: null });
    expect(payload.clusters?.[0]?.ai).toBeNull();
  });

  it("clears a previous overlay on a re-run that has no AI output", async () => {
    const db = createFakeQueryClient({}, { now: () => NOW });
    const outcome = enrich([newsItem(english)]);
    const record = outcome.records[0];
    if (!record) throw new Error("fixture produced no record");

    await persist(db.client, outcome, {
      aiOverlays: new Map([
        [record.urlHash, { ...aiOverlay, provider: "p", model: "m", promptVersion: "v" }],
      ]),
    });
    expect(db.rows("news_details")[0]?.ai_enriched).toBe(true);

    await persist(db.client, outcome);
    const detail = db.rows("news_details")[0];
    expect(detail?.ai_enriched).toBe(false);
    expect(detail?.headline_ne_ai).toBeNull();
    expect(db.rows("news_details")).toHaveLength(1);
  });
});

describe("persistNews — cross-run story reuse and history", () => {
  it("reuses the story_key across days when the same URL appears again", async () => {
    const db = createFakeQueryClient({}, { now: () => NOW });
    await persist(db.client, enrich([newsItem(english)]));
    const firstCluster = db.rows("news_clusters")[0];
    const firstKey = firstCluster?.story_key;
    const firstId = firstCluster?.id;

    const nextDay = new Date(NOW.getTime() + 24 * 60 * 60 * 1000);
    const outcome = enrich([newsItem(english)]);
    const second = await persistNews({
      db: db.client,
      records: outcome.records,
      clusters: outcome.clusters,
      now: nextDay,
      digestDate: "2026-12-07",
    });
    expect(second.ok).toBe(true);

    expect(db.rows("news_clusters")).toHaveLength(1);
    expect(db.rows("news_clusters")[0]?.story_key).toBe(firstKey);
    expect(db.rows("news_clusters")[0]?.id).toBe(firstId);

    const payload = db.rows("news_briefs").find((row) => row.digest_date === "2026-12-07")
      ?.payload as {
      version: number;
      clusters: {
        storyKey: string;
        topic: string;
        topicGroup: string;
        sources: string[];
        leadItemId: string | null;
      }[];
    };
    expect(payload.version).toBe(2);
    expect(payload.clusters[0]?.storyKey).toBe(firstKey);
    expect(payload.clusters[0]?.topicGroup).toBe("nepali");
    expect(payload.clusters[0]?.topic).toBe("business");
    expect(payload.clusters[0]?.sources).toEqual(["Kantipur"]);
    expect(payload.clusters[0]?.leadItemId).toBeTruthy();
  });

  it("reuses a story by similar title with a close publish time and a new link", async () => {
    const db = createFakeQueryClient({}, { now: () => NOW });
    await persist(db.client, enrich([newsItem(english)]));
    const firstKey = db.rows("news_clusters")[0]?.story_key;

    const later = new Date(NOW.getTime() + 24 * 60 * 60 * 1000);
    const day2 = enrichNews({
      items: [
        newsItem({
          ...english,
          url: "https://onlinekhabar.example.com/budget-passed",
          sourceKey: "onlinekhabar-ne",
          sourceName: "Onlinekhabar",
          publisher: "Onlinekhabar",
          publishedAt: "2026-12-06T23:00:00.000Z",
        }),
      ],
      now: later,
    });
    const second = await persistNews({
      db: db.client,
      records: day2.records,
      clusters: day2.clusters,
      now: later,
      digestDate: "2026-12-07",
    });
    expect(second.ok).toBe(true);

    expect(db.rows("news_clusters")).toHaveLength(1);
    expect(db.rows("news_clusters")[0]?.story_key).toBe(firstKey);
    expect(db.rows("news_clusters")[0]?.item_count).toBe(2);
    const items = db.rows("items");
    expect(items).toHaveLength(2);
    expect(new Set(items.map((row) => row.cluster_id)).size).toBe(1);
  });

  it("records seen and duplicate_seen events once per item and run", async () => {
    const db = createFakeQueryClient({}, { now: () => NOW });
    const outcome = enrich([
      newsItem(english),
      newsItem({
        ...english,
        url: "https://other.example.com/budget-passed",
        sourceKey: "khabarhub-en",
        sourceName: "Khabarhub",
        publisher: "Khabarhub",
        trust: 60,
      }),
    ]);
    expect(outcome.clusters).toHaveLength(1);

    const first = await persist(db.client, outcome);
    expect(first.ok).toBe(true);
    const events = db.rows("item_events");
    expect(events.filter((event) => event.event_type === "seen")).toHaveLength(2);
    expect(events.filter((event) => event.event_type === "duplicate_seen")).toHaveLength(1);

    await persist(db.client, outcome);
    expect(db.rows("item_events")).toHaveLength(3);
  });
});
