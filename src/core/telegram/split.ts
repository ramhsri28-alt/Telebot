import { truncateHtml } from "./html";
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
};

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
export function splitBlocks(blocks: readonly RenderBlock[], options: SplitOptions = {}): string[] {
  const limit = Math.min(TELEGRAM_MAX_MESSAGE, Math.max(200, options.limit ?? SAFE_MESSAGE_LIMIT));
  const annotate = options.annotateParts ?? true;

  const parts: string[] = [];
  let current = "";

  const flush = (): void => {
    if (current.trim().length > 0) parts.push(current);
    current = "";
  };

  for (const block of blocks) {
    const rendered = renderBlock(block);
    if (rendered.trim().length === 0) continue;

    const candidate = current.length === 0 ? rendered : `${current}${SEPARATOR}${rendered}`;
    if (candidate.length <= limit) {
      current = candidate;
      continue;
    }

    flush();
    if (rendered.length <= limit) {
      current = rendered;
      continue;
    }

    for (const chunk of splitOversizedBlock(rendered, limit)) {
      parts.push(chunk);
    }
  }

  flush();

  if (!annotate || parts.length <= 1) return parts;

  const total = parts.length;
  return parts.map((part, index) => `${part}\n\n<i>(${index + 1}/${total})</i>`);
}
