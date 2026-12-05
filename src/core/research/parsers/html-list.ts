import { collapseWhitespace, stripTags } from "@/shared/utils/text";
import { err, fail, ok, type Result } from "@/shared/types/result";
import type { Language } from "@/core/db/schema";
import type { ParseOutcome, ParseOptions, RawSourceItem } from "./types";

/**
 * HTML list parser for sources that only publish a page of links.
 *
 * Intentionally conservative: it extracts anchors the page already provides and
 * nothing else — no guessing at dates, titles or summaries, no following links.
 * Anchors with short labels, fragments, `javascript:`, `mailto:` and off-site
 * schemes are dropped. If the page has no usable anchors the result is empty with
 * a warning, which the module treats as a source failure rather than "no news".
 */

const MAX_ITEMS = 40;
const MIN_TITLE_LENGTH = 15;

export function parseHtmlList(html: string, options: ParseOptions = {}): Result<ParseOutcome> {
  if (options.baseUrl === undefined) {
    return err(
      fail("html_list_base_url_required", "HTML list parsing needs a base URL", {
        stage: "parse",
        retryable: false,
      }),
    );
  }

  let base: URL;
  try {
    base = new URL(options.baseUrl);
  } catch (cause) {
    return err(
      fail("html_list_base_url_invalid", "Base URL could not be parsed", {
        stage: "parse",
        retryable: false,
        cause,
      }),
    );
  }

  const language: Language = options.language ?? "en";
  const warnings: string[] = [];
  const items: RawSourceItem[] = [];
  const seen = new Set<string>();

  const anchorPattern = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;

  for (const match of html.matchAll(anchorPattern)) {
    const attributes = match[1] ?? "";
    const inner = match[2] ?? "";

    const hrefMatch = attributes.match(/\bhref\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const href = (hrefMatch?.[2] ?? hrefMatch?.[3] ?? hrefMatch?.[4] ?? "").trim();
    if (href.length === 0) continue;
    if (/^(#|javascript:|mailto:|tel:|data:)/i.test(href)) continue;

    let resolved: URL;
    try {
      resolved = new URL(href, base);
    } catch {
      warnings.push("anchor_url_invalid");
      continue;
    }
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") continue;

    const title = collapseWhitespace(stripTags(inner));
    if (title.length < MIN_TITLE_LENGTH) continue;

    const url = resolved.toString();
    if (seen.has(url)) continue;
    seen.add(url);

    items.push({
      externalId: null,
      url,
      title,
      summary: "",
      publishedAt: null,
      language,
      tags: [],
    });

    if (items.length >= MAX_ITEMS) break;
  }

  if (items.length === 0) warnings.push("no_links_found");
  return ok({ items, warnings });
}
