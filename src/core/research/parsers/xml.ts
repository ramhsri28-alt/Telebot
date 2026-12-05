import { collapseWhitespace, stripTags } from "@/shared/utils/text";

/**
 * Tolerant, dependency-free XML helpers for feeds.
 *
 * Not a general XML parser: it targets the shapes RSS 2.0 and Atom actually use
 * (CDATA, namespace prefixes, attributes on `<link>`), and it fails soft — a
 * malformed entry yields null rather than throwing, so one broken item cannot
 * discard a whole feed.
 */

const PREFIX = "(?:[\\w.-]+:)?";

function escapeForRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function pairedPattern(name: string, flags: string): RegExp {
  const tag = escapeForRegExp(name);
  return new RegExp(`<${PREFIX}${tag}\\b[^>]*>([\\s\\S]*?)<\\/${PREFIX}${tag}>`, flags);
}

/** Extracts `<name>…</name>` blocks, tolerating a namespace prefix. */
export function extractBlocks(xml: string, name: string): string[] {
  const blocks: string[] = [];
  for (const match of xml.matchAll(pairedPattern(name, "gi"))) {
    const block = match[1];
    if (typeof block === "string") blocks.push(block);
  }
  return blocks;
}

/** Feed description/content content as plain text, CDATA wrappers removed first. */
export function contentText(raw: string): string {
  return collapseWhitespace(stripTags(raw.replace(/<!\[CDATA\[|\]\]>/g, " ")));
}

export function decodeXmlText(value: string): string {
  const trimmed = value.trim();
  const cdata = trimmed.match(/^<!\[CDATA\[([\s\S]*?)\]\]>$/);
  if (cdata?.[1] !== undefined) return cdata[1].trim();

  const withoutCdata = trimmed.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  return stripTags(withoutCdata).trim();
}

/** First non-empty text of any of `names`, in priority order. */
export function extractTagText(block: string, names: readonly string[]): string | null {
  for (const name of names) {
    const match = block.match(pairedPattern(name, "i"));
    if (!match?.[1]) continue;
    const text = decodeXmlText(match[1]);
    if (text.length > 0) return text;
  }
  return null;
}

/** Raw (unstripped) content, for callers that need to strip it themselves. */
export function extractRawTag(block: string, names: readonly string[]): string | null {
  for (const name of names) {
    const match = block.match(pairedPattern(name, "i"));
    if (match?.[1]) return match[1];
  }
  return null;
}

function attribute(attributes: string, name: string): string | null {
  const pattern = new RegExp(`\\b${escapeForRegExp(name)}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i");
  const match = attributes.match(pattern);
  if (!match) return null;
  const value = match[2] ?? match[3] ?? "";
  const decoded = collapseWhitespace(decodeXmlText(value));
  return decoded.length > 0 ? decoded : null;
}

export type FeedLink = { href: string; rel: string; type: string | null };

/**
 * Collects `<link>` values from both RSS (`<link>url</link>`) and Atom
 * (`<link rel="alternate" href="…" />`).
 */
export function extractLinks(block: string): FeedLink[] {
  const pattern = new RegExp(
    `<${PREFIX}link\\b([^>]*?)(?:\\/>|>([\\s\\S]*?)<\\/${PREFIX}link>)`,
    "gi",
  );
  const links: FeedLink[] = [];

  for (const match of block.matchAll(pattern)) {
    const attributes = match[1] ?? "";
    const inner = match[2];
    const href = (attribute(attributes, "href") ?? (inner ? decodeXmlText(inner) : "")).trim();
    if (href.length === 0) continue;

    const rel = (attribute(attributes, "rel") ?? "alternate").toLowerCase();
    const type = attribute(attributes, "type");
    links.push({ href, rel: rel.length > 0 ? rel : "alternate", type });
  }

  return links;
}

export function pickAlternateLink(links: readonly FeedLink[]): string | null {
  const alternate = links.find((link) => link.rel === "alternate" && link.href.length > 0);
  if (alternate) return alternate.href;
  return links.find((link) => link.href.length > 0)?.href ?? null;
}

/** RFC 822 / ISO 8601 → ISO string, or null when the value is not a real date. */
export function parseFeedDate(value: string | null): string | null {
  if (!value) return null;
  const trimmed = collapseWhitespace(value);
  if (trimmed.length === 0) return null;

  const timestamp = Date.parse(trimmed);
  if (Number.isNaN(timestamp)) return null;

  // Reject absurd values (year < 1990 or > 2100) that usually mean a bad parse.
  const year = new Date(timestamp).getUTCFullYear();
  if (year < 1990 || year > 2100) return null;

  return new Date(timestamp).toISOString();
}
