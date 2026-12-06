import type { NewsCategory } from "@/core/db";
import { canonicalizeUrl, urlIdentity } from "@/core/research";
import { normalizeTitle } from "@/shared/utils/text";

import { detectLanguage, type RawNewsItem } from "../contract";

/**
 * Item fixtures for the enrichment tests.
 *
 * `newsItem` builds a `RawNewsItem` the same way `collect` does — canonical URL,
 * identity hash, script-detected language — so a test can state only the parts it
 * is actually about (headline, date, source trust) and leave the plumbing alone.
 */

export type NewsItemInput = {
  title: string;
  url?: string;
  summary?: string | null;
  publishedAt?: string | null;
  sourceKey?: string;
  sourceName?: string;
  publisher?: string;
  trust?: number;
  language?: "en" | "ne" | "other";
  categoryHint?: NewsCategory | null;
  externalId?: string | null;
};

export function newsItem(input: NewsItemInput): RawNewsItem {
  const title = input.title;
  const url = input.url ?? `https://news.example.com/${urlIdentity(title).slice(0, 16)}`;
  const canonical = canonicalizeUrl(url);
  if (!canonical.ok) throw new Error(`fixture URL is not canonicalisable: ${url}`);

  const sourceName = input.sourceName ?? "Example News";
  const language = input.language ?? detectLanguage(title, "en");

  return {
    sourceKey: input.sourceKey ?? "example-news",
    sourceName,
    sourceFeedUrl: "https://news.example.com/feed",
    publisher: input.publisher ?? sourceName,
    trust: input.trust ?? 70,
    url: canonical.data.url,
    canonicalUrl: canonical.data.canonicalUrl,
    urlHash: urlIdentity(canonical.data.canonicalUrl),
    title,
    titleNorm: normalizeTitle(title),
    summary: input.summary ?? null,
    language,
    publishedAt: input.publishedAt ?? null,
    externalId: input.externalId ?? null,
    tags: [],
    categoryHint: input.categoryHint ?? null,
  };
}

/** A fixed clock for the deterministic tests: 2026-12-04T12:00:00Z. */
export const ENRICH_NOW = new Date("2026-12-04T12:00:00.000Z");
