/**
 * Text helpers used by the parsers, deduplication and scoring. Pure functions
 * only: no clock, no I/O, no environment.
 *
 * Devanagari is treated as letters, never transliterated or stripped.
 */

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  hellip: "…",
  middot: "·",
  bull: "•",
  copy: "©",
};

export function decodeEntities(value: string): string {
  return value.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, entity: string) => {
    if (entity.startsWith("#x") || entity.startsWith("#X")) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match;
    }
    if (entity.startsWith("#")) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match;
    }
    const named = NAMED_ENTITIES[entity.toLowerCase()];
    return named ?? match;
  });
}

/** Removes script/style bodies and tags; block-level tags become spaces. */
export function stripTags(value: string): string {
  const withoutBodies = value
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");
  const withBreaks = withoutBodies.replace(/<\/(p|div|li|br|h[1-6]|tr)>|<br\s*\/?>/gi, " ");
  return decodeEntities(withBreaks.replace(/<[^>]+>/g, " "));
}

export function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/**
 * Normalised title for near-duplicate comparison: case-folded, punctuation
 * removed, Unicode letters and numbers kept (Devanagari survives).
 */
export function normalizeTitle(value: string): string {
  return collapseWhitespace(
    stripTags(value)
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " "),
  );
}

export function tokenize(value: string): string[] {
  const normalized = normalizeTitle(value);
  if (normalized.length === 0) return [];
  return normalized.split(" ");
}

/** Jaccard similarity over token sets. Deterministic and order-independent. */
export function jaccardSimilarity(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 && b.length === 0) return 1;
  if (a.length === 0 || b.length === 0) return 0;

  const left = new Set(a);
  const right = new Set(b);
  let intersection = 0;
  for (const token of left) {
    if (right.has(token)) intersection += 1;
  }
  const union = left.size + right.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

/** Split into sentences and keep the first `maxSentences` inside a character cap. */
export function firstSentences(text: string, maxSentences = 2, maxChars = 320): string {
  const clean = collapseWhitespace(stripTags(text));
  if (clean.length === 0) return "";

  const sentences = clean.split(/(?<=[.!?।])\s+/u).filter((part) => part.length > 0);
  const picked: string[] = [];
  for (const sentence of sentences.slice(0, Math.max(1, maxSentences))) {
    if (picked.join(" ").length + sentence.length > maxChars && picked.length > 0) break;
    picked.push(sentence);
  }
  const joined = picked.join(" ").trim();
  return joined.length > maxChars ? `${joined.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…` : joined;
}

/** Truncates on a character boundary without inventing content. */
export function truncate(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}
