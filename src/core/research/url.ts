import { sha256Hex } from "@/shared/utils/hash";
import { collapseWhitespace, firstSentences, normalizeTitle } from "@/shared/utils/text";
import { err, fail, ok, type Result } from "@/shared/types/result";

/**
 * URL canonicalisation and item identity.
 *
 * One canonical URL → one `url_hash` → one row in `items`, whichever module
 * found it. Tracking parameters are removed so the same posting syndicated with
 * different campaign tags does not become two opportunities.
 *
 * Rules are conservative: an unparseable or non-http(s) URL is rejected rather
 * than guessed at.
 */

export const TRACKING_PARAM_PREFIXES = ["utm_", "mc_", "pk_", "hsa_"] as const;

export const TRACKING_PARAMS = new Set([
  "fbclid",
  "gclid",
  "dclid",
  "msclkid",
  "yclid",
  "igshid",
  "twclid",
  "ttclid",
  "mkt_tok",
  "vero_id",
  "vero_conv",
  "_hsenc",
  "_hsmi",
  "hsctatracking",
  "ref_src",
  "ref_url",
  "spm",
  "sc_cid",
  "trk",
  "trkCampaign",
]);

function isTrackingParam(name: string): boolean {
  const lower = name.toLowerCase();
  if (TRACKING_PARAMS.has(lower)) return true;
  return TRACKING_PARAM_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

export type CanonicalUrl = {
  /** The URL as supplied, trimmed (what the source published). */
  url: string;
  /** Stable identity: lowercased host, no fragment, no tracking params, sorted query. */
  canonicalUrl: string;
};

export function canonicalizeUrl(raw: string): Result<CanonicalUrl> {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return err(fail("url_empty", "URL is empty", { stage: "dedupe" }));
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return err(
      fail("url_invalid", "URL could not be parsed", { stage: "dedupe", retryable: false }),
    );
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return err(
      fail("url_scheme_not_allowed", "Only http(s) URLs are accepted", { stage: "dedupe" }),
    );
  }

  if (parsed.username || parsed.password) {
    return err(
      fail("url_has_credentials", "URLs with embedded credentials are rejected", {
        stage: "dedupe",
      }),
    );
  }

  parsed.hash = "";

  if (
    (parsed.protocol === "http:" && parsed.port === "80") ||
    (parsed.protocol === "https:" && parsed.port === "443")
  ) {
    parsed.port = "";
  }

  const keptParams = [...parsed.searchParams.entries()]
    .filter(([name, value]) => !isTrackingParam(name) && value !== "")
    .sort(([aName, aValue], [bName, bValue]) =>
      aName === bName ? aValue.localeCompare(bValue) : aName.localeCompare(bName),
    );

  parsed.search = "";
  for (const [name, value] of keptParams) {
    parsed.searchParams.append(name, value);
  }

  if (parsed.pathname.length > 1 && parsed.pathname.endsWith("/")) {
    parsed.pathname = parsed.pathname.replace(/\/+$/, "");
  }

  const canonicalUrl = parsed.toString();
  return ok({ url: trimmed, canonicalUrl });
}

/** sha256 of the canonical URL — the value written to `items.url_hash`. */
export function urlIdentity(canonicalUrl: string): string {
  return sha256Hex(canonicalUrl);
}

export type ContentIdentityInput = {
  title: string;
  summary?: string | null;
  publishedAt?: string | null;
};

/**
 * Identity for a feed entry that has no usable URL. Content-based and stable:
 * same title + summary + date publish → same `identity_key`.
 */
export function contentIdentity(input: ContentIdentityInput): string {
  const title = normalizeTitle(input.title);
  const summary = collapseWhitespace(input.summary ?? "").toLowerCase();
  const published = input.publishedAt ?? "";
  return sha256Hex(`${title}\u0000${summary}\u0000${published}`);
}

/** Preferred display summary: exactly what the source said, trimmed, never invented. */
export function summaryFrom(input: {
  summary?: string | null;
  content?: string | null;
  fallbackTitle: string;
}): string {
  const source = firstSentences(input.summary ?? "", 2, 320);
  if (source.length > 0) return source;
  const fromContent = firstSentences(input.content ?? "", 2, 320);
  if (fromContent.length > 0) return fromContent;
  return collapseWhitespace(input.fallbackTitle);
}
