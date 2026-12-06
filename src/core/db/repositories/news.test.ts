import { describe, expect, it } from "vitest";

import { dbFail, type QueryClient } from "../query-client";
import { createFakeQueryClient } from "../testing/fake-query-client";
import {
  newsRepo,
  type NewsBriefWrite,
  type NewsClusterWrite,
  type NewsDetailWrite,
} from "./news";

/**
 * Repository behaviour against the port double. The SQL constraints (RLS,
 * category allow-list, 1:1 key, cascade) are proven separately by
 * `migrations.test.ts` against real Postgres; these tests cover the wiring and
 * input validation the database never sees.
 */

const ITEM_A = "11111111-1111-4111-8111-111111111111";
const ITEM_B = "22222222-2222-4222-8222-222222222222";

const NOW = new Date("2026-12-06T00:15:00.000Z");

function setup() {
  return createFakeQueryClient({}, { now: () => NOW });
}

const detailA: NewsDetailWrite = {
  itemId: ITEM_A,
  category: "nepal",
  headlineEn: "Nepal budget passes parliament",
  headlineNe: "नेपालको बजेट संसदबाट पारित",
  summaryEn: "The budget was passed on Thursday.",
  summaryNe: "बजेट बिहीबार पारित भयो।",
  publisher: "Kantipur",
  sourceUrl: "https://example.com/news/1",
  publishedAt: NOW.toISOString(),
  loksewaRelevance: "Economy and public finance",
};

// A stub that fails every query, to prove errors propagate unchanged.
function failingClient(): QueryClient {
  const failResult = async () => dbFail({ message: "database_unavailable", code: "db_error" });
  const query = {
    select: failResult,
    count: failResult,
    insert: failResult,
    upsert: failResult,
    update: failResult,
  };
  return {
    table: () => query,
    call: () => failResult(),
  } as unknown as QueryClient;
}

describe("newsRepo.upsertDetails", () => {
  it("writes a detail row with the news fields", async () => {
    const db = setup();

    const written = await newsRepo.upsertDetails(db.client, [detailA]);
    expect(written.ok).toBe(true);
    if (!written.ok) return;

    expect(written.data).toHaveLength(1);
    expect(written.data[0]?.item_id).toBe(ITEM_A);
    expect(written.data[0]?.category).toBe("nepal");
    expect(written.data[0]?.headline_ne).toContain("बजेट");
    expect(written.data[0]?.loksewa_relevance).toBe("Economy and public finance");
    expect(db.rows("news_details")).toHaveLength(1);
  });

  it("upserts by item_id, so re-running a day updates instead of duplicating", async () => {
    const db = setup();

    await newsRepo.upsertDetails(db.client, [detailA]);
    const second = await newsRepo.upsertDetails(db.client, [
      { ...detailA, headlineEn: "Nepal budget passes parliament (updated)" },
    ]);

    expect(second.ok).toBe(true);
    expect(db.rows("news_details")).toHaveLength(1);
    expect(db.rows("news_details")[0]?.headline_en).toBe(
      "Nepal budget passes parliament (updated)",
    );
  });

  it("collapses duplicate item ids in one batch to the last occurrence", async () => {
    const db = setup();

    const written = await newsRepo.upsertDetails(db.client, [
      { ...detailA, headlineEn: "First headline" },
      { ...detailA, headlineEn: "Last headline" },
    ]);

    expect(written.ok).toBe(true);
    expect(db.rows("news_details")).toHaveLength(1);
    expect(db.rows("news_details")[0]?.headline_en).toBe("Last headline");
  });

  it("rejects an unknown category before a query is built", async () => {
    const db = setup();
    const bad = {
      ...detailA,
      category: "sports",
    } as unknown as NewsDetailWrite;

    const result = await newsRepo.upsertDetails(db.client, [bad]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("invalid_argument");
    expect(result.error.message).toContain("category");
    expect(db.rows("news_details")).toHaveLength(0);
  });

  it("rejects a non-http source URL", async () => {
    const db = setup();
    const result = await newsRepo.upsertDetails(db.client, [
      { ...detailA, sourceUrl: "ftp://example.com/x" },
    ]);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("invalid_argument");
  });

  it("requires at least one headline", async () => {
    const db = setup();
    const result = await newsRepo.upsertDetails(db.client, [
      {
        itemId: ITEM_A,
        category: "world",
        sourceUrl: "https://example.com/news/1",
      },
    ]);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("invalid_argument");
    expect(result.error.message).toContain("headline");
  });

  it("rejects an invalid item id", async () => {
    const db = setup();
    const bad = { ...detailA, itemId: "not-a-uuid" } as unknown as NewsDetailWrite;

    const result = await newsRepo.upsertDetails(db.client, [bad]);
    expect(result.ok).toBe(false);
  });

  it("returns an empty result for an empty batch without touching the table", async () => {
    const db = setup();
    const result = await newsRepo.upsertDetails(db.client, []);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data).toEqual([]);
  });

  it("propagates a database error unchanged", async () => {
    const result = await newsRepo.upsertDetails(failingClient(), [detailA]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("db_error");
    expect(result.error.message).toBe("database_unavailable");
  });
});

describe("newsRepo.upsertDetails — optional AI output", () => {
  const aiDetail: NewsDetailWrite = {
    ...detailA,
    headlineNeAi: "नेपालको बजेट संसदबाट पारित भयो",
    summaryEnAi: "Parliament passed the budget on Friday.",
    categoryAi: "nepal",
    aiEnriched: true,
    aiProvider: "openai-compatible",
    aiModel: "some-model",
    aiPromptVersion: "news-enrich.v1",
  };

  it("keeps the source text and stores AI text in its own columns", async () => {
    const db = setup();
    const result = await newsRepo.upsertDetails(db.client, [aiDetail]);
    expect(result.ok).toBe(true);

    const row = db.rows("news_details")[0];
    expect(row?.headline_ne).toBe(detailA.headlineNe);
    expect(row?.summary_en).toBe(detailA.summaryEn);
    expect(row?.headline_ne_ai).toBe("नेपालको बजेट संसदबाट पारित भयो");
    expect(row?.summary_en_ai).toBe("Parliament passed the budget on Friday.");
    expect(row?.category_ai).toBe("nepal");
    expect(row?.ai_enriched).toBe(true);
    expect(row?.ai_provider).toBe("openai-compatible");
    expect(row?.ai_model).toBe("some-model");
    expect(row?.ai_prompt_version).toBe("news-enrich.v1");
  });

  it("writes ai_enriched=false and null AI columns when there is no overlay", async () => {
    const db = setup();
    await newsRepo.upsertDetails(db.client, [detailA]);

    const row = db.rows("news_details")[0];
    expect(row?.ai_enriched).toBe(false);
    expect(row?.headline_ne_ai).toBeNull();
    expect(row?.ai_provider).toBeNull();
  });

  it("rejects AI output without provenance and an unknown AI category", async () => {
    const db = setup();

    const noProvenance = await newsRepo.upsertDetails(db.client, [
      { ...aiDetail, aiProvider: null, aiModel: null },
    ]);
    expect(noProvenance.ok).toBe(false);

    const badCategory = await newsRepo.upsertDetails(db.client, [
      { ...aiDetail, categoryAi: "sports" as unknown as NewsDetailWrite["categoryAi"] },
    ]);
    expect(badCategory.ok).toBe(false);

    expect(db.rows("news_details")).toHaveLength(0);
  });
});

describe("newsRepo.findDetailsByIds", () => {
  it("returns only the requested detail rows", async () => {
    const db = setup();
    await newsRepo.upsertDetails(db.client, [
      detailA,
      { ...detailA, itemId: ITEM_B, headlineEn: "Second story", sourceUrl: "https://example.com/news/2" },
    ]);

    const found = await newsRepo.findDetailsByIds(db.client, [ITEM_B]);
    expect(found.ok).toBe(true);
    if (!found.ok) return;
    expect(found.data).toHaveLength(1);
    expect(found.data[0]?.item_id).toBe(ITEM_B);
  });

  it("ignores malformed ids and returns empty for no valid ids", async () => {
    const db = setup();
    await newsRepo.upsertDetails(db.client, [detailA]);

    const found = await newsRepo.findDetailsByIds(db.client, ["not-a-uuid", ITEM_A]);
    expect(found.ok).toBe(true);
    if (!found.ok) return;
    expect(found.data).toHaveLength(1);

    const empty = await newsRepo.findDetailsByIds(db.client, ["nope"]);
    expect(empty.ok).toBe(true);
    if (!empty.ok) return;
    expect(empty.data).toEqual([]);
  });
});

describe("newsRepo clusters", () => {
  const cluster: NewsClusterWrite = {
    storyKey: "story-budget-2026-12-06",
    itemCount: 2,
    leadItemId: ITEM_A,
    firstSeenAt: NOW.toISOString(),
  };

  it("upserts a cluster by story_key and reads it back", async () => {
    const db = setup();
    const written = await newsRepo.upsertClusters(db.client, [cluster]);
    expect(written.ok).toBe(true);
    if (!written.ok) return;
    expect(written.data[0]?.story_key).toBe(cluster.storyKey);
    expect(written.data[0]?.item_count).toBe(2);

    const found = await newsRepo.findClusterByStoryKey(db.client, cluster.storyKey);
    expect(found.ok).toBe(true);
    if (!found.ok) return;
    expect(found.data?.lead_item_id).toBe(ITEM_A);
  });

  it("collapses duplicate story keys in one batch", async () => {
    const db = setup();
    const written = await newsRepo.upsertClusters(db.client, [
      { ...cluster, itemCount: 2 },
      { ...cluster, itemCount: 5 },
    ]);

    expect(written.ok).toBe(true);
    expect(db.rows("news_clusters")).toHaveLength(1);
    expect(db.rows("news_clusters")[0]?.item_count).toBe(5);
  });

  it("returns null for a missing or empty story key", async () => {
    const db = setup();
    const missing = await newsRepo.findClusterByStoryKey(db.client, "does-not-exist");
    expect(missing.ok).toBe(true);
    if (!missing.ok) return;
    expect(missing.data).toBeNull();

    const empty = await newsRepo.findClusterByStoryKey(db.client, "   ");
    expect(empty.ok).toBe(true);
  });
});

describe("newsRepo briefs", () => {
  const brief: NewsBriefWrite = {
    digestDate: "2026-12-06",
    payload: { clusters: 1, note: "ok" },
    itemIds: [ITEM_A, ITEM_B],
  };

  it("writes one brief per (digest_date, module) and updates on re-run", async () => {
    const db = setup();

    const first = await newsRepo.upsertBrief(db.client, brief);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.data.digest_date).toBe("2026-12-06");
    expect(first.data.module).toBe("news");

    const second = await newsRepo.upsertBrief(db.client, {
      ...brief,
      payload: { clusters: 2 },
    });
    expect(second.ok).toBe(true);
    expect(db.rows("news_briefs")).toHaveLength(1);
    expect(db.rows("news_briefs")[0]?.payload).toEqual({ clusters: 2 });
  });

  it("reads a brief by date and returns null for a missing one", async () => {
    const db = setup();
    await newsRepo.upsertBrief(db.client, brief);

    const found = await newsRepo.findBrief(db.client, { digestDate: "2026-12-06" });
    expect(found.ok).toBe(true);
    if (!found.ok) return;
    expect(found.data?.item_ids).toEqual([ITEM_A, ITEM_B]);

    const missing = await newsRepo.findBrief(db.client, { digestDate: "2026-12-07" });
    expect(missing.ok).toBe(true);
    if (!missing.ok) return;
    expect(missing.data).toBeNull();
  });

  it("rejects a malformed digest date", async () => {
    const db = setup();
    const result = await newsRepo.upsertBrief(db.client, {
      ...brief,
      digestDate: "06-12-2026",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("invalid_argument");
  });

  it("lists briefs newest first", async () => {
    const db = setup();
    await newsRepo.upsertBrief(db.client, brief);
    await newsRepo.upsertBrief(db.client, { ...brief, digestDate: "2026-12-07" });
    await newsRepo.upsertBrief(db.client, { ...brief, digestDate: "2026-12-05" });

    const listed = await newsRepo.listBriefs(db.client, { limit: 3 });
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    expect(listed.data.map((row) => row.digest_date)).toEqual([
      "2026-12-07",
      "2026-12-06",
      "2026-12-05",
    ]);
  });

  it("propagates a database error unchanged", async () => {
    const result = await newsRepo.upsertBrief(failingClient(), brief);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("db_error");
  });
});
