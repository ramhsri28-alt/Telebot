import type { SourceRow } from "@/core/db";

import type { NewsSource } from "./contract";

/**
 * Declarative news sources — data, not code.
 *
 * Every entry is a public RSS/Atom feed the outlet itself publishes. Nothing is
 * scraped behind a login, a paywall or a CAPTCHA, and robots.txt is checked
 * before each fetch. `categoryHint` is the outlet's own section, used only to
 * break a classification tie later; it is not a claim about any single story.
 *
 * Sections covered: Nepal, World, Technology, AI, Science, Business. Nepali
 * (Devanagari) and English outlets are both present. Outlets that publish no
 * public feed — Reuters and AP among them — are deliberately absent rather than
 * scraped; a missing source never blocks the others.
 *
 * Fetch order follows the digest's section order. Disable any source in the
 * `sources` table without a deploy.
 */

export const NEWS_SOURCES: readonly NewsSource[] = [
  {
    key: "bbc-nepali",
    name: "BBC News नेपाली",
    url: "https://feeds.bbci.co.uk/nepali/rss.xml",
    kind: "rss",
    parserKey: null,
    language: "ne",
    trust: 85,
    fetchOrder: 10,
    isEnabled: true,
    categoryHint: "nepal",
    notes: "Official BBC Nepali RSS feed. Sentences use the Devanagari danda, which the parser keeps.",
  },
  {
    key: "onlinekhabar-ne",
    name: "Onlinekhabar (नेपाली)",
    url: "https://www.onlinekhabar.com/feed",
    kind: "rss",
    parserKey: null,
    language: "ne",
    trust: 80,
    fetchOrder: 20,
    isEnabled: true,
    categoryHint: "nepal",
    notes: "Nepali-language feed published by the outlet; headlines and descriptions are stored verbatim.",
  },
  {
    key: "kantipur",
    name: "Kantipur",
    url: "https://ekantipur.com/rss",
    kind: "rss",
    parserKey: null,
    language: "ne",
    trust: 80,
    fetchOrder: 30,
    // Disabled 2026-12-08: https://ekantipur.com/rss answers HTTP 403 to a
    // non-browser client for every request tried (with and without a trailing
    // slash). Bypassing that is out of scope, so the source is switched off and
    // Setopati covers Nepali headlines instead. Re-enable only if Kantipur
    // publishes a feed that answers normally.
    isEnabled: false,
    categoryHint: "nepal",
    notes:
      "Kantipur's public RSS feed returned HTTP 403 to this client on 2026-12-08; disabled rather than worked around.",
  },
  {
    key: "setopati",
    name: "Setopati",
    url: "https://www.setopati.com/feed",
    kind: "rss",
    parserKey: null,
    language: "ne",
    trust: 70,
    fetchOrder: 35,
    isEnabled: true,
    categoryHint: "nepal",
    notes:
      "Replacement Nepali-language source: Setopati's public RSS feed answered HTTP 200 with items on 2026-12-08. Headlines and descriptions are stored verbatim with their original links.",
  },
  {
    key: "himalayan-times",
    name: "The Himalayan Times",
    url: "https://thehimalayantimes.com/feed/",
    kind: "rss",
    parserKey: null,
    language: "en",
    trust: 75,
    fetchOrder: 40,
    // Disabled 2026-12-08: the feed URL (with and without a trailing slash)
    // returns HTTP 404 with an HTML page, so the outlet has retired the feed.
    isEnabled: false,
    categoryHint: "nepal",
    notes:
      "Feed retired by the publisher: /feed/ and /feed both returned HTTP 404 on 2026-12-08. Disabled until a working feed URL is published.",
  },
  {
    key: "khabarhub-en",
    name: "Khabarhub (English)",
    url: "https://english.khabarhub.com/feed/",
    kind: "rss",
    parserKey: null,
    language: "en",
    trust: 65,
    fetchOrder: 50,
    isEnabled: true,
    categoryHint: "nepal",
    notes: "English edition of a Nepali news site; public RSS feed.",
  },
  {
    key: "bbc-world",
    name: "BBC News — World",
    url: "https://feeds.bbci.co.uk/news/world/rss.xml",
    kind: "rss",
    parserKey: null,
    language: "en",
    trust: 90,
    fetchOrder: 60,
    isEnabled: true,
    categoryHint: "world",
    notes: "Official BBC World RSS feed.",
  },
  {
    key: "aljazeera-all",
    name: "Al Jazeera",
    url: "https://www.aljazeera.com/xml/rss/all.xml",
    kind: "rss",
    parserKey: null,
    language: "en",
    trust: 75,
    fetchOrder: 70,
    isEnabled: true,
    categoryHint: "world",
    notes: "Al Jazeera's published all-sections RSS feed.",
  },
  {
    key: "guardian-world",
    name: "The Guardian — World",
    url: "https://www.theguardian.com/world/rss",
    kind: "rss",
    parserKey: null,
    language: "en",
    trust: 80,
    fetchOrder: 80,
    isEnabled: true,
    categoryHint: "world",
    notes: "Guardian World section RSS.",
  },
  {
    key: "npr-world",
    name: "NPR — World",
    url: "https://feeds.npr.org/1004/rss.xml",
    kind: "rss",
    parserKey: null,
    language: "en",
    trust: 70,
    fetchOrder: 90,
    isEnabled: true,
    categoryHint: "world",
    notes: "NPR's published World RSS feed.",
  },
  {
    key: "the-verge",
    name: "The Verge",
    url: "https://www.theverge.com/rss/index.xml",
    kind: "rss",
    parserKey: null,
    language: "en",
    trust: 75,
    fetchOrder: 100,
    isEnabled: true,
    categoryHint: "technology",
    notes: "The Verge's public Atom feed; the shared parser handles Atom entries and alternate links.",
  },
  {
    key: "ars-technica",
    name: "Ars Technica",
    url: "https://feeds.arstechnica.com/arstechnica/index",
    kind: "rss",
    parserKey: null,
    language: "en",
    trust: 80,
    fetchOrder: 110,
    isEnabled: true,
    categoryHint: "technology",
    notes: "Ars Technica's published RSS feed.",
  },
  {
    key: "techcrunch",
    name: "TechCrunch",
    url: "https://techcrunch.com/feed/",
    kind: "rss",
    parserKey: null,
    language: "en",
    trust: 70,
    fetchOrder: 120,
    isEnabled: true,
    categoryHint: "technology",
    notes: "TechCrunch's public WordPress RSS feed.",
  },
  {
    key: "mit-technology-review-ai",
    name: "MIT Technology Review — AI",
    url: "https://www.technologyreview.com/topic/artificial-intelligence/feed",
    kind: "rss",
    parserKey: null,
    language: "en",
    trust: 85,
    fetchOrder: 130,
    isEnabled: true,
    categoryHint: "ai",
    notes: "MIT Technology Review's AI topic feed.",
  },
  {
    key: "venturebeat-ai",
    name: "VentureBeat — AI",
    url: "https://venturebeat.com/category/ai/feed/",
    kind: "rss",
    parserKey: null,
    language: "en",
    trust: 65,
    fetchOrder: 140,
    // Still enabled: HTTP 429 on 2026-12-08 is a rate limit, not a retired feed,
    // and it may not trigger from the deployment network. The run records the
    // real outcome per source; nothing is retried aggressively.
    isEnabled: true,
    categoryHint: "ai",
    notes: "VentureBeat's AI category RSS feed.",
  },
  {
    key: "google-ai-blog",
    name: "Google — AI blog",
    url: "https://blog.google/technology/ai/rss/",
    kind: "rss",
    parserKey: null,
    language: "en",
    trust: 80,
    fetchOrder: 150,
    isEnabled: true,
    categoryHint: "ai",
    notes: "Google's own AI announcement feed.",
  },
  {
    key: "nature",
    name: "Nature — News",
    url: "https://www.nature.com/nature.rss",
    kind: "rss",
    parserKey: null,
    language: "en",
    trust: 90,
    fetchOrder: 160,
    isEnabled: true,
    categoryHint: "science",
    notes: "Nature's published journal RSS feed.",
  },
  {
    key: "science-news",
    name: "Science News",
    url: "https://www.sciencenews.org/feed",
    kind: "rss",
    parserKey: null,
    language: "en",
    trust: 75,
    fetchOrder: 170,
    isEnabled: true,
    categoryHint: "science",
    notes: "Science News' public RSS feed.",
  },
  {
    key: "nasa",
    name: "NASA",
    url: "https://www.nasa.gov/feed/",
    kind: "rss",
    parserKey: null,
    language: "en",
    trust: 80,
    fetchOrder: 180,
    isEnabled: true,
    categoryHint: "science",
    notes: "NASA's public news feed.",
  },
  {
    key: "nikkei-asia",
    name: "Nikkei Asia",
    url: "https://asia.nikkei.com/rss/feed/nar",
    kind: "rss",
    parserKey: null,
    language: "en",
    trust: 75,
    fetchOrder: 190,
    isEnabled: true,
    categoryHint: "business",
    notes: "Nikkei Asia's published RSS feed. Paywalled articles are linked, never fetched.",
  },
  {
    key: "guardian-business",
    name: "The Guardian — Business",
    url: "https://www.theguardian.com/uk/business/rss",
    kind: "rss",
    parserKey: null,
    language: "en",
    trust: 70,
    fetchOrder: 200,
    isEnabled: true,
    categoryHint: "business",
    notes: "Guardian Business section RSS.",
  },
  {
    key: "cnbc-business",
    name: "CNBC — Business",
    url: "https://www.cnbc.com/id/10001147/device/rss/rss.html",
    kind: "rss",
    parserKey: null,
    language: "en",
    trust: 65,
    fetchOrder: 210,
    isEnabled: true,
    categoryHint: "business",
    notes: "CNBC's published Business RSS feed.",
  },
];

export const NEWS_SOURCE_BY_KEY: ReadonlyMap<string, NewsSource> = new Map(
  NEWS_SOURCES.map((source) => [source.key, source]),
);

/**
 * Declarative list merged with the `sources` table.
 *
 * The database row wins on `is_enabled` and `trust`, so the owner can pause or
 * re-rank a source without a deploy. Rows the owner added that are not in this
 * file are used too; their section is unknown, so `categoryHint` stays `null`
 * and classification happens later rather than being guessed here.
 */
export function resolveNewsSources(rows: readonly SourceRow[]): NewsSource[] {
  const rowsByUrl = new Map(rows.map((row) => [row.url, row]));
  const resolved: NewsSource[] = [];
  const seen = new Set<string>();

  for (const source of NEWS_SOURCES) {
    const row = rowsByUrl.get(source.url);
    seen.add(source.url);
    resolved.push({
      ...source,
      isEnabled: row ? row.is_enabled : source.isEnabled,
      trust: row && Number.isFinite(row.trust) ? row.trust : source.trust,
      fetchOrder: row && Number.isFinite(row.fetch_order) ? row.fetch_order : source.fetchOrder,
    });
  }

  for (const row of rows) {
    if (seen.has(row.url)) continue;
    if (row.kind !== "rss") continue;
    resolved.push({
      key: row.parser_key ?? row.url,
      name: row.name,
      url: row.url,
      kind: "rss",
      parserKey: row.parser_key,
      language: row.language,
      trust: row.trust,
      fetchOrder: row.fetch_order,
      isEnabled: row.is_enabled,
      categoryHint: null,
      notes: "Added in the sources table by the owner; section not declared.",
    });
  }

  return resolved
    .filter((source) => source.isEnabled)
    .sort((a, b) => a.fetchOrder - b.fetchOrder);
}

export type NewsSourceSeed = {
  module: "news";
  name: string;
  url: string;
  kind: "rss";
  parserKey: string | null;
  language: "ne" | "en" | "other";
  trust: number;
  fetchOrder: number;
};

/** Rows to seed so per-source health can be recorded in `sources`. */
export function newsSourceSeeds(): NewsSourceSeed[] {
  return NEWS_SOURCES.map((source) => ({
    module: "news",
    name: source.name,
    url: source.url,
    kind: "rss",
    parserKey: source.parserKey,
    language: source.language,
    trust: source.trust,
    fetchOrder: source.fetchOrder,
  }));
}
