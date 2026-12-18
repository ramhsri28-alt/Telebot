import { z } from "zod";

import {
  NEWS_CATEGORIES,
  newsCategorySchema,
  newsGroupSchema,
  newsTopicSchema,
  type Language,
  type NewsCategory,
} from "@/core/db";
import { NEWS_GROUPS, NEWS_TOPICS } from "@/shared/types/news-topics";
import type { ModuleId } from "@/shared/types/modules";

/**
 * The daily-news contract for the collection stage.
 *
 * Everything here is factual and source-derived. Two rules are visible in the
 * types:
 *   - `publishedAt` is `null` when the feed stated no usable date. It is never
 *     estimated from the fetch time or from another item.
 *   - `summary` is the source's own description (trimmed), never a generated or
 *     translated one. Collection does not summarise, translate or classify; it
 *     only normalises what the outlet published.
 */

export const NEWS_MODULE = "news" as const satisfies ModuleId;
export const NEWS_LABEL = "Daily news";

export { NEWS_CATEGORIES, NEWS_GROUPS, NEWS_TOPICS };
export { newsCategorySchema, newsGroupSchema, newsTopicSchema };

/** Section order the digest will use once the module renders entries. */
export const NEWS_CATEGORY_ORDER: readonly NewsCategory[] = [
  "nepal",
  "world",
  "technology",
  "ai",
  "science",
  "business",
];

export const NEWS_LANGUAGES = ["ne", "en", "other"] as const;
export const newsLanguageSchema = z.enum(NEWS_LANGUAGES);

export const MAX_HEADLINE_LENGTH = 500;
export const MAX_SUMMARY_LENGTH = 400;
export const MAX_SOURCE_URL_LENGTH = 2_048;

/** Absolute http(s) only. The same rule the SSRF guard and the SQL check use. */
export function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value.trim());
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export const httpUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(MAX_SOURCE_URL_LENGTH)
  .refine(isHttpUrl, { message: "must be an absolute http(s) URL" });

/**
 * Sources are feed-only in this stage: RSS 2.0, RSS 1.0 (RDF) and Atom are all
 * parsed by the shared `rss` parser. A site without a feed is left out rather
 * than scraped.
 */
export const newsSourceKindSchema = z.literal("rss");

export const newsSourceSchema = z.object({
  key: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]*$/, "expected a lowercase kebab-case key")
    .min(3)
    .max(64),
  name: z.string().trim().min(1).max(200),
  url: httpUrlSchema,
  kind: newsSourceKindSchema,
  parserKey: z.string().trim().min(1).max(120).nullable(),
  language: newsLanguageSchema,
  /** 0–100 prior used later by the scorer. */
  trust: z.number().int().min(0).max(100),
  fetchOrder: z.number().int().min(0).max(10_000),
  isEnabled: z.boolean(),
  /**
   * The outlet's own section, used only as a tie-break hint. `null` for a source
   * added in the `sources` table by the owner, whose section is unknown.
   */
  categoryHint: newsCategorySchema.nullable(),
  notes: z.string().trim().min(1).max(600),
});

export type NewsSource = z.infer<typeof newsSourceSchema>;

const DEVANAGARI_LETTER = /[\u0900-\u097F]/;

/**
 * The language a headline is written in, from its script. This is labelling, not
 * translation: Devanagari text is Nepali, Latin text is English, and a source
 * declared `other` keeps `other` when it is not Devanagari.
 */
export function detectLanguage(value: string, declared: Language = "en"): Language {
  if (DEVANAGARI_LETTER.test(value)) return "ne";
  return declared === "other" ? "other" : "en";
}

const isoInstantSchema = z.string().refine(
  (value) => {
    const timestamp = Date.parse(value);
    return Number.isFinite(timestamp) && value.includes("T");
  },
  { message: "must be an ISO-8601 instant" },
);

/**
 * One feed entry after normalisation. `url` is the link the outlet published;
 * `canonicalUrl` / `urlHash` are its identity for upserts and de-duplication, so
 * the original link is preserved for the reader.
 */
export const rawNewsItemSchema = z.object({
  sourceKey: z.string().min(1).max(64),
  sourceName: z.string().min(1).max(200),
  sourceFeedUrl: httpUrlSchema,
  publisher: z.string().min(1).max(200),
  trust: z.number().int().min(0).max(100),
  url: httpUrlSchema,
  canonicalUrl: httpUrlSchema,
  urlHash: z.string().regex(/^[a-f0-9]{64}$/),
  title: z.string().trim().min(1).max(MAX_HEADLINE_LENGTH),
  titleNorm: z.string().trim().min(1),
  summary: z.string().trim().max(MAX_SUMMARY_LENGTH).nullable(),
  language: newsLanguageSchema,
  publishedAt: isoInstantSchema.nullable(),
  externalId: z.string().max(500).nullable(),
  tags: z.array(z.string().min(1).max(60)).max(8),
  categoryHint: newsCategorySchema.nullable(),
});

export type RawNewsItem = z.infer<typeof rawNewsItemSchema>;

export const NEWS_SOURCE_STATUSES = [
  "ok",
  "not_modified",
  "failed",
  "skipped",
] as const;
export const newsSourceStatusSchema = z.enum(NEWS_SOURCE_STATUSES);
export type NewsSourceStatus = z.infer<typeof newsSourceStatusSchema>;

/**
 * Per-source health. `error` is a local code (or `code:detail`), never remote
 * content, so it is safe to store in `sources.last_error` and to log.
 */
export const newsSourceReportSchema = z.object({
  key: z.string().min(1).max(64),
  name: z.string().min(1).max(200),
  url: httpUrlSchema,
  status: newsSourceStatusSchema,
  httpStatus: z.number().int().min(100).max(599).nullable(),
  items: z.number().int().nonnegative(),
  duplicates: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  error: z.string().max(200).nullable(),
  warnings: z.array(z.string().max(80)).max(10),
  etag: z.string().max(500).nullable(),
  lastModified: z.string().max(200).nullable(),
  durationMs: z.number().int().nonnegative(),
});

export type NewsSourceReport = z.infer<typeof newsSourceReportSchema>;

export const NEWS_COLLECTION_STATUSES = ["ok", "partial", "failed"] as const;
export const newsCollectionStatusSchema = z.enum(NEWS_COLLECTION_STATUSES);
export type NewsCollectionStatus = z.infer<typeof newsCollectionStatusSchema>;

/**
 * The run-level health summary. `partial` means at least one source succeeded
 * and at least one failed or could not be attempted; a run only `failed` when no
 * source produced a usable answer.
 */
export const newsCollectHealthSchema = z.object({
  status: newsCollectionStatusSchema,
  sourcesOk: z.number().int().nonnegative(),
  sourcesNotModified: z.number().int().nonnegative(),
  sourcesFailed: z.number().int().nonnegative(),
  sourcesSkipped: z.number().int().nonnegative(),
  items: z.number().int().nonnegative(),
  duplicates: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
});

export type NewsCollectHealth = z.infer<typeof newsCollectHealthSchema>;

export type NewsCollectOutcome = {
  items: RawNewsItem[];
  sources: NewsSourceReport[];
  health: NewsCollectHealth;
};
