import { escapeHtml, safeHttpUrl } from "./html";

/**
 * Message blocks.
 *
 * A module (or a command handler) produces blocks; only `core/telegram` turns
 * them into Telegram HTML. That keeps escaping and link validation in one place
 * and makes every message unit-testable without a network.
 *
 * Every block renders to a self-contained, balanced HTML fragment, which is what
 * lets the splitter cut between blocks without ever breaking a tag.
 */

export type RenderBlock =
  | { kind: "heading"; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "note"; text: string }
  | { kind: "item"; title: string; url: string | null; lines: readonly string[] }
  | { kind: "footer"; text: string }
  | { kind: "groupHeading"; text: string }
  | { kind: "topicHeading"; text: string };

export function heading(text: string): RenderBlock {
  return { kind: "heading", text };
}

export function paragraph(text: string): RenderBlock {
  return { kind: "paragraph", text };
}

export function note(text: string): RenderBlock {
  return { kind: "note", text };
}

export function footer(text: string): RenderBlock {
  return { kind: "footer", text };
}

/** Big digest group title (for example NEPALI NEWS). */
export function groupHeading(text: string): RenderBlock {
  return { kind: "groupHeading", text };
}

/** Subtopic title inside a digest group (for example Business). */
export function topicHeading(text: string): RenderBlock {
  return { kind: "topicHeading", text };
}

/**
 * One opportunity. `url` is validated here: a non-http(s) value (or a URL with
 * embedded credentials) degrades to plain bold text instead of a link.
 */
export function itemBlock(input: {
  title: string;
  url?: string | null;
  lines?: readonly string[];
}): RenderBlock {
  return {
    kind: "item",
    title: input.title,
    url: safeHttpUrl(input.url),
    lines: input.lines ?? [],
  };
}

export function renderBlock(block: RenderBlock): string {
  switch (block.kind) {
    case "heading":
    case "groupHeading":
    case "topicHeading":
      return `<b>${escapeHtml(block.text)}</b>`;
    case "paragraph":
      return escapeHtml(block.text);
    case "note":
      return `<i>${escapeHtml(block.text)}</i>`;
    case "footer":
      return `<i>${escapeHtml(block.text)}</i>`;
    case "item": {
      const title = escapeHtml(block.title);
      const head = block.url === null ? `<b>${title}</b>` : `<b><a href="${escapeHtml(block.url)}">${title}</a></b>`;
      const body = block.lines
        .filter((line) => line.trim().length > 0)
        .map((line) => escapeHtml(line))
        .join("\n");
      return body.length > 0 ? `${head}\n${body}` : head;
    }
  }
}

export function renderBlocks(blocks: readonly RenderBlock[]): string {
  return blocks
    .map(renderBlock)
    .filter((rendered) => rendered.length > 0)
    .join("\n\n");
}
