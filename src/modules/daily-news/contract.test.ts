import { describe, expect, it } from "vitest";

import { NEWS_CATEGORIES, type SourceRow } from "@/core/db";
import type { NewsSource } from "./contract";

import {
  NEWS_CATEGORY_ORDER,
  NEWS_LANGUAGES,
  detectLanguage,
  newsSourceSchema,
  rawNewsItemSchema,
} from "./contract";
import {
  NEWS_SOURCES,
  NEWS_SOURCE_BY_KEY,
  newsSourceSeeds,
  resolveNewsSources,
} from "./sources";

/**
 * The contract tests pin the two rules the digest depends on: a source is a
 * public RSS feed with a declared language, and an item is only valid when its
 * category, language and URL are within the shared allow-lists.
 */

const VALID_ITEM = {
  sourceKey: "test-world",
  sourceName: "Example World",
  sourceFeedUrl: "https://example.com/feed",
  publisher: "Example World",
  trust: 80,
  url: "https://example.com/world/story?utm_source=rss",
  canonicalUrl: "https://example.com/world/story",
  urlHash: "a".repeat(64),
  title: "Nepal and India sign a power trade agreement",
  titleNorm: "nepal and india sign a power trade agreement",
  summary: "The two governments signed the deal on Friday.",
  language: "en",
  publishedAt: "2026-12-04T06:00:00.000Z",
  externalId: "world-101",
  tags: ["World"],
  categoryHint: "world",
};

function firstSource(): NewsSource {
  const source = NEWS_SOURCES[0];
  if (!source) throw new Error("NEWS_SOURCES must not be empty");
  return source;
}

const baseRow: SourceRow = {
  id: "00000000-0000-4000-8000-000000000001",
  module: "news",
  name: "Owner source",
  url: "https://owner.example/feed",
  kind: "rss",
  parser_key: null,
  language: "ne",
  trust: 55,
  is_enabled: true,
  fetch_order: 5,
  last_fetched_at: null,
  last_status: null,
  last_error: null,
  failure_count: 0,
      etag: null,
    last_modified: null,
    platform: "",
    notes: "",
    category_hint: null,
    settings: {},
    archived_at: null,
    last_success_at: null,
    last_item_count: 0,
    is_owner_added: false,
    created_at: "2026-12-01T00:00:00.000Z",
  updated_at: "2026-12-01T00:00:00.000Z",
};

describe("news sources", () => {
  it("are all valid declarative RSS sources with unique keys and URLs", () => {
    expect(NEWS_SOURCES.length).toBeGreaterThan(0);

    for (const source of NEWS_SOURCES) {
      const parsed = newsSourceSchema.safeParse(source);
      expect(parsed.success, `${source.key}: ${parsed.success ? "" : parsed.error.message}`).toBe(true);
      expect(source.kind).toBe("rss");
      expect(source.url.startsWith("https://")).toBe(true);
    }

    expect(new Set(NEWS_SOURCES.map((source) => source.key)).size).toBe(NEWS_SOURCES.length);
    expect(new Set(NEWS_SOURCES.map((source) => source.url)).size).toBe(NEWS_SOURCES.length);
    expect(NEWS_SOURCE_BY_KEY.size).toBe(NEWS_SOURCES.length);
  });

  it("cover every requested category and both Nepali and English", () => {
    const categories = new Set(NEWS_SOURCES.map((source) => source.categoryHint));
    for (const category of NEWS_CATEGORIES) {
      expect(categories.has(category), `missing category ${category}`).toBe(true);
    }

    const languages = new Set(NEWS_SOURCES.map((source) => source.language));
    expect(languages.has("ne")).toBe(true);
    expect(languages.has("en")).toBe(true);
  });

  it("reject an invalid language or category", () => {
    const source = firstSource();
    expect(newsSourceSchema.safeParse({ ...source, language: "np" }).success).toBe(false);
    expect(newsSourceSchema.safeParse({ ...source, categoryHint: "sports" }).success).toBe(false);
    expect(newsSourceSchema.safeParse({ ...source, url: "javascript:alert(1)" }).success).toBe(
      false,
    );
  });

  it("seed the sources table as module news, RSS only", () => {
    const seeds = newsSourceSeeds();
    expect(seeds).toHaveLength(NEWS_SOURCES.length);
    for (const seed of seeds) {
      expect(seed.module).toBe("news");
      expect(seed.kind).toBe("rss");
      expect(NEWS_LANGUAGES).toContain(seed.language);
    }
  });
});

describe("resolveNewsSources", () => {
  it("lets the sources table disable or re-rank a declarative source", () => {
    const source = firstSource();
    const disabled = { ...baseRow, url: source.url, is_enabled: false };

    const resolved = resolveNewsSources([disabled]);
    expect(resolved.some((candidate) => candidate.url === source.url)).toBe(false);
  });

  it("keeps an owner-added feed, with no declared category", () => {
    const resolved = resolveNewsSources([baseRow]);
    const added = resolved.find((source) => source.url === baseRow.url);

    expect(added).toBeDefined();
    expect(added?.categoryHint).toBeNull();
    expect(added?.language).toBe("ne");
    expect(added?.isEnabled).toBe(true);
  });

  it("ignores a non-RSS row and sorts by fetch order", () => {
    const htmlRow: SourceRow = { ...baseRow, url: "https://owner.example/page", kind: "html_list" };
    const resolved = resolveNewsSources([baseRow, htmlRow]);

    expect(resolved.some((source) => source.url === htmlRow.url)).toBe(false);
    const orders = resolved.map((source) => source.fetchOrder);
    expect([...orders].sort((a, b) => a - b)).toEqual(orders);
  });
});

describe("detectLanguage", () => {
  it("labels Devanagari text as Nepali, whatever the source declared", () => {
    expect(detectLanguage("सरकारले नयाँ बजेट ल्याउने तयारी गरेको छ", "en")).toBe("ne");
  });

  it("does not mislabel a Latin-script headline as Nepali", () => {
    expect(detectLanguage("Nepal signs a power deal", "ne")).toBe("en");
  });

  it("keeps a declared other language only for non-Devanagari text", () => {
    expect(detectLanguage("Un article en français", "other")).toBe("other");
    expect(detectLanguage("नेपाली शीर्षक", "other")).toBe("ne");
  });
});

describe("rawNewsItemSchema", () => {
  it("accepts a normalised item", () => {
    expect(rawNewsItemSchema.safeParse(VALID_ITEM).success).toBe(true);
    expect(rawNewsItemSchema.safeParse({ ...VALID_ITEM, summary: null }).success).toBe(true);
    expect(rawNewsItemSchema.safeParse({ ...VALID_ITEM, publishedAt: null }).success).toBe(true);
  });

  it("rejects an unknown category, an unknown language and a non-http URL", () => {
    expect(rawNewsItemSchema.safeParse({ ...VALID_ITEM, categoryHint: "sports" }).success).toBe(false);
    expect(rawNewsItemSchema.safeParse({ ...VALID_ITEM, language: "np" }).success).toBe(false);
    expect(rawNewsItemSchema.safeParse({ ...VALID_ITEM, url: "file:///etc/passwd" }).success).toBe(false);
    expect(
      rawNewsItemSchema.safeParse({ ...VALID_ITEM, canonicalUrl: "http://127.0.0.1/a" }).success,
    ).toBe(true); // shape only; reachability is the SSRF guard's job
  });

  it("rejects a missing headline, an empty normalised title and a bad date", () => {
    expect(rawNewsItemSchema.safeParse({ ...VALID_ITEM, title: "" }).success).toBe(false);
    expect(rawNewsItemSchema.safeParse({ ...VALID_ITEM, titleNorm: "" }).success).toBe(false);
    expect(rawNewsItemSchema.safeParse({ ...VALID_ITEM, publishedAt: "last Friday" }).success).toBe(false);
  });
});

describe("category order", () => {
  it("matches the shared allow-list exactly", () => {
    expect([...NEWS_CATEGORY_ORDER].sort()).toEqual([...NEWS_CATEGORIES].sort());
  });
});
