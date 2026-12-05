import { collapseWhitespace, stripTags } from "@/shared/utils/text";
import { err, fail, ok, type Result } from "@/shared/types/result";
import type { Language } from "@/core/db/schema";
import type { ParseOutcome, ParseOptions, RawSourceItem } from "./types";
import {
  contentText,
  extractBlocks,
  extractLinks,
  extractRawTag,
  extractTagText,
  parseFeedDate,
  pickAlternateLink,
} from "./xml";

/**
 * RSS 2.0 / RSS 1.0 (RDF) / Atom parser.
 *
 * Failures are per-entry, never per-feed: an item without a title is skipped with
 * a warning, an unparseable date becomes null (what the source actually said),
 * and the caller still receives every usable item. A body that is not a feed at
 * all is a typed error instead of an empty list, so the run records a real
 * failure rather than "0 items, looked fine".
 */

const MAX_ITEMS = 120;
const MAX_TAGS = 8;

function isFeedDocument(body: string): "rss" | "atom" | null {
  const head = body.slice(0, 4_000);
  if (/<(?:\w+:)?feed\b/i.test(head)) return "atom";
  if (/<(?:\w+:)?(?:rss|rdf:RDF|channel)\b/i.test(head)) return "rss";
  if (/<(?:\w+:)?item\b/i.test(head)) return "rss";
  if (/<(?:\w+:)?entry\b/i.test(head)) return "atom";
  return null;
}

function extractCategories(block: string): string[] {
  const tags: string[] = [];
  for (const match of block.matchAll(/<(?:\w+:)?category\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?category>/gi)) {
    const text = collapseWhitespace(stripTags(match[2] ?? ""));
    if (text.length > 0 && text.length <= 60) tags.push(text);
  }
  for (const match of block.matchAll(/<(?:\w+:)?category\b([^>]*)\/>/gi)) {
    const term = (match[1] ?? "").match(/\bterm\s*=\s*("([^"]*)"|'([^']*)')/i);
    const value = collapseWhitespace(term?.[2] ?? term?.[3] ?? "");
    if (value.length > 0 && value.length <= 60) tags.push(value);
  }
  return [...new Set(tags)].slice(0, MAX_TAGS);
}

function buildItem(
  block: string,
  isAtom: boolean,
  language: Language,
  warnings: string[],
): RawSourceItem | null {
  const title = extractTagText(block, ["title"]);
  if (!title) {
    warnings.push("item_skipped_missing_title");
    return null;
  }

  const links = extractLinks(block);
  const rawUrl = pickAlternateLink(links);

  const publishedAt =
    parseFeedDate(extractTagText(block, ["pubDate", "published", "updated", "date", "dc:date"])) ??
    null;
  if (!publishedAt && extractTagText(block, ["pubDate", "published", "updated", "date", "dc:date"])) {
    warnings.push("item_date_unparseable");
  }

  const summarySource =
    extractRawTag(block, isAtom ? ["summary", "content"] : ["description", "content:encoded", "summary"]) ??
    null;
  const summary = summarySource ? contentText(summarySource) : "";

  const externalId =
    extractTagText(block, ["guid", "id", "dc:identifier"]) ??
    (rawUrl ? rawUrl : null);

  return {
    externalId,
    url: rawUrl,
    title,
    summary,
    publishedAt,
    language,
    tags: extractCategories(block),
  };
}

export function parseFeed(body: string, options: ParseOptions = {}): Result<ParseOutcome> {
  const format = isFeedDocument(body);
  if (!format) {
    return err(
      fail("feed_not_recognised", "Response is not an RSS or Atom feed", {
        stage: "parse",
        retryable: false,
      }),
    );
  }

  const isAtom = format === "atom";
  const language = options.language ?? "en";
  const warnings: string[] = [];

  const blocks = isAtom ? extractBlocks(body, "entry") : extractBlocks(body, "item");
  if (blocks.length === 0) {
    return ok({ items: [], warnings: ["feed_empty"] });
  }

  const items: RawSourceItem[] = [];
  for (const block of blocks.slice(0, MAX_ITEMS)) {
    const item = buildItem(block, isAtom, language, warnings);
    if (item) items.push(item);
  }

  if (items.length === 0) warnings.push("no_usable_items");
  return ok({ items, warnings: [...new Set(warnings)] });
}
