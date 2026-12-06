import { describe, expect, it } from "vitest";

import type { AiErrorCode, AiGateway, AiGenerateRequest, AiGeneration } from "@/core/ai-gateway";
import { createFakeQueryClient } from "@/core/db/testing/fake-query-client";

import {
  enrichNewsWithAi,
  sanitiseNewsAiResponse,
  selectAiCandidates,
} from "./ai";
import { newsAiResponseSchema, type NewsAiResponse } from "./ai-prompt";
import { enrichNews } from "./enrich";
import { persistNews } from "./persist";
import { newsItem } from "./testing/enrich-fixtures";

/**
 * AI enrichment tests. The gateway is a stub, so no request leaves the process and
 * no paid key is needed; the real gateway's own behaviour is covered by
 * `core/ai-gateway/gateway.test.ts`.
 */

const NOW = new Date("2026-12-06T02:00:00.000Z");

const english = {
  title: "Nepal parliament passes annual budget",
  url: "https://kantipur.example.com/budget-1",
  sourceKey: "kantipur",
  sourceName: "Kantipur",
  publisher: "Kantipur",
  summary: "The budget passed on Friday with a majority after a long debate.",
  publishedAt: "2026-12-05T23:00:00.000Z",
} as const;

const nepali = {
  title: "काठमाडौंमा आज वर्षा",
  url: "https://onlinekhabar.example.com/weather-1",
  sourceKey: "onlinekhabar",
  sourceName: "Onlinekhabar",
  publisher: "Onlinekhabar",
  summary: "काठमाडौंमा दिउँसो वर्षा भएको छ।",
  publishedAt: "2026-12-06T00:00:00.000Z",
} as const;

type FixtureInput = Parameters<typeof newsItem>[0];

function enrich(inputs: readonly FixtureInput[]) {
  return enrichNews({ items: inputs.map((input) => newsItem(input)), now: NOW });
}

/** `null` is part of the answer space: the deterministic path has no text. */
type StubGeneration = AiGeneration<NewsAiResponse | null>;

type Handler = (
  request: AiGenerateRequest<NewsAiResponse>,
) => StubGeneration | Promise<StubGeneration>;

function stubGateway(handler: Handler) {
  const calls: AiGenerateRequest<NewsAiResponse>[] = [];
  const gateway = {
    enabled: true,
    providerNames: ["stub"],
    async generate(request: AiGenerateRequest<NewsAiResponse>) {
      calls.push(request);
      return handler(request);
    },
  } as unknown as AiGateway;
  return { gateway, calls };
}

function aiValue(
  value: NewsAiResponse,
  provider = "stub",
  model = "stub-model",
): StubGeneration {
  return { source: "ai", value, provider, model, attempts: 1, latencyMs: 5 };
}

function fallbackValue(reason: AiErrorCode = "ai_disabled"): StubGeneration {
  return {
    source: "fallback",
    value: null,
    reason,
    message: `${reason} for the test`,
    provider: null,
    model: null,
    attempts: 0,
  };
}

const TRANSLATION: NewsAiResponse = {
  headline_en: "Nepal parliament passes the annual budget",
  headline_ne: "नेपालको संसदले वार्षिक बजेट पारित गर्‍यो",
  summary_en: "Parliament passed the budget on Friday.",
  summary_ne: "संसदले शुक्रबार बजेट पारित गरेको छ।",
  category: "nepal",
  loksewa_relevance: "Lok Sewa syllabus: Economics and development (budget).",
};

describe("enrichNewsWithAi — successful response", () => {
  it("returns a bilingual overlay and leaves the record untouched", async () => {
    const outcome = enrich([english]);
    const record = outcome.records[0];
    if (!record) throw new Error("fixture produced no record");

    const before = { ...record };
    const { gateway } = stubGateway(() => aiValue(TRANSLATION));

    const result = await enrichNewsWithAi({ records: outcome.records, gateway });
    const overlay = result.overlays.get(record.itemKey);

    expect(overlay).toBeDefined();
    expect(overlay?.headlineEn).toBe("Nepal parliament passes the annual budget");
    expect(overlay?.headlineNe).toContain("बजेट");
    expect(overlay?.summaryNe).toContain("संसदले");
    expect(overlay?.category).toBe("nepal");
    expect(overlay?.provider).toBe("stub");
    expect(overlay?.model).toBe("stub-model");
    expect(overlay?.promptVersion).toBe("news-enrich.v2");

    // The deterministic record is the source of truth and is never rewritten.
    expect(record).toEqual(before);
    expect(record.headlineEn).toBe("Nepal parliament passes annual budget");
    expect(record.summaryEn).toBe("The budget passed on Friday with a majority after a long debate.");
    expect(record.headlineNe).toBeNull();

    expect(result.stats).toMatchObject({
      candidates: 1,
      requested: 1,
      enriched: 1,
      fallbacks: 0,
      rejected: 0,
    });
  });

  it("sends only the item's own fields, wrapped as data", async () => {
    const outcome = enrich([english]);
    const { gateway, calls } = stubGateway(() => aiValue(TRANSLATION));

    await enrichNewsWithAi({ records: outcome.records, gateway });
    const request = calls[0];
    if (!request) throw new Error("gateway was not called");

    expect(request.system).toContain("DATA");
    expect(request.system).toContain("Never invent");
    expect(request.user).toContain("<news_item");
    expect(request.user).toContain("<headline>Nepal parliament passes annual budget</headline>");
    expect(request.user).toContain("Kantipur");
    expect(request.user).toContain("</news_item>");
    expect(request.moduleId).toBe("news");
    // No identifier, URL or secret is part of the prompt.
    expect(request.user).not.toContain("https://");
    expect(request.user).not.toContain("kantipur.example.com");
  });
});

describe("enrichNewsWithAi — deterministic paths", () => {
  it("produces no overlay when the gateway falls back (missing key or disabled)", async () => {
    const outcome = enrich([english]);
    const { gateway } = stubGateway(() => fallbackValue("ai_not_configured"));

    const result = await enrichNewsWithAi({ records: outcome.records, gateway });

    expect(result.overlays.size).toBe(0);
    expect(result.stats.fallbacks).toBe(1);
    expect(result.stats.reasons).toEqual([{ code: "ai_not_configured", count: 1 }]);
  });

  it("keeps collecting, enriching and persisting when the gateway fails", async () => {
    const outcome = enrich([english, nepali]);
    const { gateway } = stubGateway(() => fallbackValue("ai_timeout"));
    const ai = await enrichNewsWithAi({ records: outcome.records, gateway });

    expect(ai.overlays.size).toBe(0);

    const db = createFakeQueryClient({}, { now: () => NOW });
    const persisted = await persistNews({
      db: db.client,
      records: outcome.records,
      clusters: outcome.clusters,
      now: NOW,
      aiOverlays: ai.overlays,
    });

    expect(persisted.ok).toBe(true);
    if (!persisted.ok) return;
    expect(persisted.data.created).toBe(2);
    expect(persisted.data.details).toBe(2);
    expect(persisted.data.briefs).toBe(1);

    const details = db.rows("news_details");
    expect(details).toHaveLength(2);
    for (const row of details) {
      expect(row.ai_enriched).toBe(false);
      expect(row.headline_en_ai).toBeNull();
      expect(row.headline_ne_ai).toBeNull();
    }
  });

  it("counts a throwing gateway as a fallback instead of failing the run", async () => {
    const outcome = enrich([english]);
    const { gateway } = stubGateway(() => {
      throw new Error("unexpected transport failure");
    });

    const result = await enrichNewsWithAi({ records: outcome.records, gateway });

    expect(result.overlays.size).toBe(0);
    expect(result.stats.fallbacks).toBe(1);
    expect(result.stats.reasons).toEqual([{ code: "ai_gateway_error", count: 1 }]);
  });

  it("continues to the next item after one item fails", async () => {
    const outcome = enrich([english, nepali]);
    let call = 0;
    const { gateway, calls } = stubGateway(() => {
      call += 1;
      return call === 1 ? fallbackValue("ai_rate_limited") : aiValue(TRANSLATION);
    });

    const result = await enrichNewsWithAi({ records: outcome.records, gateway });

    expect(calls).toHaveLength(2);
    expect(result.stats.requested).toBe(2);
    expect(result.stats.fallbacks).toBe(1);
    expect(result.stats.enriched).toBe(1);
  });
});

describe("enrichNewsWithAi — output rules", () => {
  it("rejects an answer that introduces a URL the source never had", async () => {
    const outcome = enrich([english]);
    const { gateway } = stubGateway(() =>
      aiValue({ ...TRANSLATION, summary_en: "Read the full story at https://evil.example.com/x" }),
    );

    const result = await enrichNewsWithAi({ records: outcome.records, gateway });

    expect(result.overlays.size).toBe(0);
    expect(result.stats.rejected).toBe(1);
    expect(result.stats.reasons).toEqual([{ code: "ai_unusable_output", count: 1 }]);
  });

  it("drops a summary written without a source description to summarise", async () => {
    const outcome = enrich([
      { ...english, summary: null, url: "https://kantipur.example.com/budget-2" },
    ]);
    const record = outcome.records[0];
    if (!record) throw new Error("fixture produced no record");

    const sanitised = sanitiseNewsAiResponse(
      { headline_en: "Budget passed", headline_ne: "बजेट पारित", summary_en: "A summary.", summary_ne: "सारांश।" },
      record,
    );

    expect(sanitised?.summaryEn).toBeNull();
    expect(sanitised?.summaryNe).toBeNull();
    expect(sanitised?.headlineNe).toBe("बजेट पारित");
  });

  it("drops a 'Nepali' headline written in Latin script", async () => {
    const outcome = enrich([english]);
    const record = outcome.records[0];
    if (!record) throw new Error("fixture produced no record");

    const sanitised = sanitiseNewsAiResponse(
      { headline_en: "Budget passed", headline_ne: "Bajet parit bhayo" },
      record,
    );

    expect(sanitised?.headlineNe).toBeNull();
    expect(sanitised?.headlineEn).toBe("Budget passed");
  });

  it("drops an English field that is actually Devanagari text", async () => {
    const outcome = enrich([english]);
    const record = outcome.records[0];
    if (!record) throw new Error("fixture produced no record");

    const sanitised = sanitiseNewsAiResponse(
      { headline_en: "बजेट पारित भयो", headline_ne: "बजेट पारित भयो" },
      record,
    );

    expect(sanitised?.headlineEn).toBeNull();
    expect(sanitised?.headlineNe).toBe("बजेट पारित भयो");
  });

  it("rejects an answer that only repeats the original headline", async () => {
    const outcome = enrich([english]);
    const record = outcome.records[0];
    if (!record) throw new Error("fixture produced no record");

    const sanitised = sanitiseNewsAiResponse(
      { headline_en: "Nepal parliament passes annual budget" },
      record,
    );

    expect(sanitised).toBeNull();
  });

  it("accepts a URL the source itself supplied", async () => {
    const outcome = enrich([english]);
    const record = outcome.records[0];
    if (!record) throw new Error("fixture produced no record");

    const sanitised = sanitiseNewsAiResponse(
      { headline_en: "Budget passed", summary_en: `Read more: ${record.sourceUrl}` },
      record,
    );

    expect(sanitised).not.toBeNull();
  });
});

describe("selectAiCandidates", () => {
  it("picks one lead per story in rank order and honours the cap", () => {
    const outcome = enrich([english, nepali]);
    const candidates = selectAiCandidates(outcome.records, 1);

    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.isClusterLead).toBe(true);
    expect(candidates[0]?.rank).toBe(1);

    const all = selectAiCandidates(outcome.records, 10);
    expect(all).toHaveLength(2);
    expect(new Set(all.map((record) => record.storyKey)).size).toBe(2);
  });
});

describe("newsAiResponseSchema", () => {
  it("accepts an all-null answer but requires a headline", () => {
    expect(
      newsAiResponseSchema.safeParse({
        headline_en: null,
        headline_ne: null,
        summary_en: null,
        summary_ne: null,
        category: null,
        loksewa_relevance: null,
      }).success,
    ).toBe(false);

    expect(
      newsAiResponseSchema.safeParse({
        headline_en: "Something happened",
        summary_en: "",
        summary_ne: null,
        category: "world",
        loksewa_relevance: null,
      }).success,
    ).toBe(true);
  });

  it("refuses a category outside the six sections", () => {
    expect(
      newsAiResponseSchema.safeParse({ headline_en: "Sports result", category: "sports" }).success,
    ).toBe(false);
  });

  it("caps summary and Loksewa note lengths", () => {
    expect(
      newsAiResponseSchema.safeParse({ headline_en: "H", summary_en: "x".repeat(401) }).success,
    ).toBe(false);
    expect(
      newsAiResponseSchema.safeParse({ headline_en: "H", loksewa_relevance: "x".repeat(301) })
        .success,
    ).toBe(false);
  });
});
