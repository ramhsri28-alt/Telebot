/**
 * Telegram HTML helpers.
 *
 * Telegram accepts a deliberately small tag set with `parse_mode: "HTML"`
 * (`b`, `i`, `code`, `pre`, `a`). Everything interpolated into a message is
 * escaped here, and a link is only ever produced from a validated `http(s)` URL —
 * never from a title, a scraped string or a redirect parameter.
 */

const ENTITY = /&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/;

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Returns the URL only when it is a plain `http(s)` link with no embedded
 * credentials; `null` otherwise, so the caller renders text instead of a link.
 */
export function safeHttpUrl(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.username.length > 0 || parsed.password.length > 0) return null;

  return parsed.toString();
}

/** Hostname of a validated URL, used as the source label when none is stored. */
export function hostnameOf(value: string | null | undefined): string | null {
  const safe = safeHttpUrl(value);
  if (!safe) return null;
  try {
    return new URL(safe).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

/**
 * Truncate an already-rendered HTML fragment without leaving a broken tag or a
 * half-written entity (`&am`), which Telegram rejects with
 * "can't parse entities".
 */
export function truncateHtml(html: string, maxChars: number): string {
  if (maxChars <= 1) return "";
  if (html.length <= maxChars) return html;

  let cut = html.slice(0, maxChars - 1);

  const lastAmp = cut.lastIndexOf("&");
  if (lastAmp !== -1 && !ENTITY.test(cut.slice(lastAmp))) {
    cut = cut.slice(0, lastAmp);
  }

  const lastOpen = cut.lastIndexOf("<");
  if (lastOpen > cut.lastIndexOf(">")) {
    cut = cut.slice(0, lastOpen);
  }

  return `${cut.trimEnd()}…`;
}
