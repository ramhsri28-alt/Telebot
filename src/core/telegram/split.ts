import { escapeHtml, truncateHtml } from "./html";
import { renderBlock, type RenderBlock } from "./render";

/**
 * Deterministic message splitting.
 *
 * Telegram rejects a message longer than 4096 characters, and it rejects a
 * message with unbalanced tags or a half-written entity. Splitting therefore
 * happens **on block boundaries** — every block renders to a balanced fragment —
 * and a single oversized block is shrunk line by line before anything is cut.
 *
 * The budget leaves room for the `(1/3)` marker, so a part can never cross 4096.
 */

export const TELEGRAM_MAX_MESSAGE = 4096;
/** Deliberately below 4096: room for part markers and the separator. */
export const SAFE_MESSAGE_LIMIT = 3600;
const SEPARATOR = "\n\n";

export type SplitOptions = {
  limit?: number;
  /** Adds `(1/3)` to every part when the message needs more than one message. */
  annotateParts?: boolean;
  /** Adds a short heading to the top of every part; used to label multi-part digests. */
  partHeader?: (index: number, total: number) => string;
};

/** Room kept back for the repeated part header so it cannot push a part over the limit. */
const PART_HEADER_RESERVE = 160;

function splitOversizedBlock(rendered: string, limit: number): string[] {
  const lines = rendered.split("\n");
  const chunks: string[] = [];
  let current = "";

  const push = (): void => {
    if (current.length > 0) chunks.push(current);
    current = "";
  };

  for (const line of lines) {
    if (line.length > limit) {
      push();
      // A single line cannot be split on a newline: cut it safely.
      let rest = line;
      while (rest.length > limit) {
        chunks.push(truncateHtml(rest, limit));
        rest = rest.slice(limit);
      }
      if (rest.length > 0) chunks.push(rest);
      continue;
    }

    const candidate = current.length === 0 ? line : `${current}\n${line}`;
    if (candidate.length > limit) {
      push();
      current = line;
    } else {
      current = candidate;
    }
  }

  push();
  return chunks;
}

/**
 * Blocks → one or more message bodies, each within the limit. Order is never
 * changed and nothing is dropped: an opportunity is never silently trimmed away.
 */
type SectionState = { group: string | null; topic: string | null };

function applySectionHeading(block: RenderBlock, state: SectionState): void {
  if (block.kind === "groupHeading") {
    state.group = `<b>${escapeHtml(block.text)}</b>`;
    state.topic = null;
  } else if (block.kind === "topicHeading") {
    state.topic = `<b>${escapeHtml(block.text)}</b>`;
  }
}

/**
 * Headings to repeat at the start of a new part when the current part is cut in
 * the middle of a group/subtopic. A part that starts with a fresh group heading
 * needs no repeat; a part that starts with a new subtopic repeats its group.
 */
function repeatedSectionPrefix(block: RenderBlock, state: SectionState): string {
  const lines: string[] = [];
  if (block.kind !== "groupHeading" && state.group) lines.push(state.group);
  if (block.kind !== "groupHeading" && block.kind !== "topicHeading" && state.topic) {
    lines.push(state.topic);
  }
  return lines.join("\n");
}

export function splitBlocks(blocks: readonly RenderBlock[], options: SplitOptions = {}): string[] {
  const requestedLimit = Math.min(
    TELEGRAM_MAX_MESSAGE,
    Math.max(200, options.limit ?? SAFE_MESSAGE_LIMIT),
  );
  const limit = options.partHeader
    ? Math.max(200, requestedLimit - PART_HEADER_RESERVE)
    : requestedLimit;
  const annotate = options.annotateParts ?? true;

  const parts: string[] = [];
  let current = "";
  const section: SectionState = { group: null, topic: null };

  const flush = (): void => {
    if (current.trim().length > 0) parts.push(current);
    current = "";
  };

  for (const block of blocks) {
    const rendered = renderBlock(block);
    if (rendered.trim().length === 0) {
      applySectionHeading(block, section);
      continue;
    }

    const candidate = current.length === 0 ? rendered : `${current}${SEPARATOR}${rendered}`;
    if (candidate.length <= limit) {
      current = candidate;
      applySectionHeading(block, section);
      continue;
    }

    flush();
    applySectionHeading(block, section);
    const prefix = repeatedSectionPrefix(block, section);
    const combined = prefix.length > 0 ? `${prefix}${SEPARATOR}${rendered}` : rendered;

    if (combined.length <= limit) {
      current = combined;
      continue;
    }

    const chunks = splitOversizedBlock(combined, limit);
    for (const chunk of chunks.slice(0, -1)) parts.push(chunk);
    current = chunks[chunks.length - 1] ?? "";
  }

  flush();

  if (parts.length <= 1) return parts;

  const total = parts.length;
  return parts.map((part, index) => {
    const header = options.partHeader
      ? `<i>${escapeHtml(options.partHeader(index, total))}</i>\n\n`
      : "";
    const marker = annotate ? `\n\n<i>(${index + 1}/${total})</i>` : "";
    return `${header}${part}${marker}`;
  });
}
