import {
  assertFetchableUrl,
  canonicalizeUrl,
  fetchRobotsRules,
  parseSourceBody,
  urlIdentity,
  type HttpClient,
  type RawSourceItem,
  type RobotsRules,
} from "@/core/research";
import type { RunContext } from "@/core/scheduling";
import { collapseWhitespace, firstSentences, normalizeTitle } from "@/shared/utils/text";

import {
  MAX_HEADLINE_LENGTH,
  MAX_SUMMARY_LENGTH,
  detectLanguage,
  type NewsCollectHealth,
  type NewsCollectOutcome,
  type NewsSource,
  type NewsSourceReport,
  type RawNewsItem,
} from "./contract";

/**
 * Fetch + normalise every enabled news feed into `RawNewsItem`s.
 *
 * The rules that keep this honest:
 *   - only the feed is fetched. No article body is downloaded, and the summary
 *     is whatever description the outlet published (or `null`);
 *   - a source failure is recorded per source (`status`, `error`, HTTP status,
 *     warnings) and skipped. One broken feed never fails the run and never
 *     discards another source's items;
 *   - robots.txt is honoured per origin and fails closed: unreadable rules are
 *     not permission;
 *   - every link — feed URL and article URL — passes the SSRF guard, so a feed
 *     that points at `127.0.0.1`, `169.254.169.254` or `file://` loses that entry
 *     instead of making the run fetch something private;
 *   - a missing title, date or summary stays missing. Nothing is repaired,
 *     guessed, translated or dated from the fetch time;
 *   - the run deadline is respected; sources that no longer fit are reported as
 *     skipped, which makes the run `partial` instead of silently short.
 */

const MIN_TITLE_LENGTH = 6;
const DEFAULT_SOURCE_TIMEOUT_MS = 8_000;
const RESERVE_MS = 1_500;
const MIN_SOURCE_BUDGET_MS = 1_000;
const MAX_TAGS = 8;
const MAX_EXTERNAL_ID_LENGTH = 500;
const MAX_ERROR_LENGTH = 200;

const ACCEPT_FEED = [
  "application/rss+xml",
  "application/atom+xml",
  "application/xml",
  "text/xml",
] as const;

export type CollectNewsInput = {
  sources: readonly NewsSource[];
  http: HttpClient;
  context: RunContext;
  now: Date;
  /** Tests may disable the robots pre-flight; production always checks it. */
  checkRobots?: boolean;
  /** Per-source fetch ceiling; clamped by the remaining run budget. */
  sourceTimeoutMs?: number;
};

type RobotsEntry = { rules: RobotsRules | null } | { error: string };

type CollectState = {
  input: CollectNewsInput;
  items: RawNewsItem[];
  byUrlHash: Map<string, RawNewsItem>;
  robotsByOrigin: Map<string, RobotsEntry>;
  duplicates: number;
  skipped: number;
};

function baseReport(source: NewsSource): NewsSourceReport {
  return {
    key: source.key,
    name: source.name,
    url: source.url,
    status: "skipped",
    httpStatus: null,
    items: 0,
    duplicates: 0,
    skipped: 0,
    error: null,
    warnings: [],
    etag: null,
    lastModified: null,
    durationMs: 0,
  };
}

/**
 * Normalises a feed date to a UTC ISO instant. `null` means "the feed did not
 * give a usable date" — it is never replaced with the fetch time.
 */
function normalizePublishedAt(value: string | null): string | null {
  if (!value) return null;
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return null;
  const year = new Date(timestamp).getUTCFullYear();
  if (year < 1990 || year > 2100) return null;
  return new Date(timestamp).toISOString();
}

function errorCode(value: string): string {
  return value.slice(0, MAX_ERROR_LENGTH);
}

function toRawNewsItem(source: NewsSource, raw: RawSourceItem): RawNewsItem | null {
  const title = collapseWhitespace(raw.title);
  if (title.length < MIN_TITLE_LENGTH || title.length > MAX_HEADLINE_LENGTH) return null;

  const titleNorm = normalizeTitle(title);
  if (titleNorm.length === 0) return null;
  if (!raw.url) return null;

  const guarded = assertFetchableUrl(raw.url, { allowedPorts: [80, 443] });
  if (!guarded.ok) return null;

  // Canonicalisation is the identity step; an unparseable link is dropped at the
  // boundary rather than becoming a half-identified item downstream.
  const canonical = canonicalizeUrl(raw.url);
  if (!canonical.ok) return null;

  const summary = firstSentences(raw.summary, 2, MAX_SUMMARY_LENGTH);
  const externalId = raw.externalId
    ? collapseWhitespace(raw.externalId).slice(0, MAX_EXTERNAL_ID_LENGTH)
    : null;

  return {
    sourceKey: source.key,
    sourceName: source.name,
    sourceFeedUrl: source.url,
    publisher: collapseWhitespace(source.name),
    trust: source.trust,
    // The link as the outlet published it, so the reader always reaches the
    // original article; identity uses `canonicalUrl`.
    url: canonical.data.url,
    canonicalUrl: canonical.data.canonicalUrl,
    urlHash: urlIdentity(canonical.data.canonicalUrl),
    title,
    titleNorm,
    summary: summary.length > 0 ? summary : null,
    language: detectLanguage(title, source.language),
    publishedAt: normalizePublishedAt(raw.publishedAt),
    externalId: externalId && externalId.length > 0 ? externalId : null,
    tags: raw.tags
      .map((tag) => collapseWhitespace(tag))
      .filter((tag) => tag.length > 0)
      .slice(0, MAX_TAGS),
    categoryHint: source.categoryHint,
  };
}

async function collectSource(
  source: NewsSource,
  state: CollectState,
): Promise<NewsSourceReport> {
  const { input } = state;
  const report = baseReport(source);

  if (input.context.isRunningOut(MIN_SOURCE_BUDGET_MS + RESERVE_MS, input.now)) {
    report.status = "skipped";
    report.error = "run_deadline_reached";
    return report;
  }

  let target: URL;
  try {
    target = new URL(source.url);
  } catch {
    report.status = "failed";
    report.error = "source_url_invalid";
    return report;
  }

  const sourceGuard = assertFetchableUrl(target, { allowedPorts: [80, 443] });
  if (!sourceGuard.ok) {
    report.status = "failed";
    report.error = sourceGuard.error.code;
    return report;
  }

  if (input.checkRobots !== false) {
    let entry = state.robotsByOrigin.get(target.origin);
    if (!entry) {
      const fetched = await fetchRobotsRules(input.http, new URL("/robots.txt", target.origin));
      entry = fetched.ok
        ? { rules: fetched.data.status === "absent" ? null : fetched.data.rules }
        : { error: fetched.error.code };
      state.robotsByOrigin.set(target.origin, entry);
    }

    if ("error" in entry) {
      report.status = "failed";
      report.error = errorCode(`robots_unavailable:${entry.error}`);
      return report;
    }
    if (entry.rules && !entry.rules.allows(target.pathname + target.search)) {
      report.status = "failed";
      report.error = "disallowed_by_robots_txt";
      return report;
    }
  }

  const budget = input.context.remainingMs(input.now) - RESERVE_MS;
  const timeoutMs = Math.max(
    MIN_SOURCE_BUDGET_MS,
    Math.min(input.sourceTimeoutMs ?? DEFAULT_SOURCE_TIMEOUT_MS, budget),
  );

  const response = await input.http.get(source.url, {
    accept: ACCEPT_FEED,
    timeoutMs,
    signal: input.context.signal,
  });

  if (!response.ok) {
    report.status = "failed";
    report.error = errorCode(response.error.code);
    report.httpStatus = response.error.status ?? null;
    input.context.recordSourceResult(false, {
      source: source.key,
      code: response.error.code,
      status: response.error.status ?? null,
    });
    return report;
  }

  report.httpStatus = response.data.status;
  report.etag = response.data.etag;
  report.lastModified = response.data.lastModified;

  if (response.data.notModified) {
    report.status = "not_modified";
    input.context.recordSourceResult(true, { source: source.key, not_modified: true });
    return report;
  }

  const parsed = parseSourceBody({
    kind: "rss",
    body: response.data.body,
    language: source.language,
    baseUrl: source.url,
    adapterId: source.parserKey,
  });

  if (!parsed.ok) {
    report.status = "failed";
    report.error = errorCode(parsed.error.code);
    input.context.recordSourceResult(false, {
      source: source.key,
      code: parsed.error.code,
    });
    return report;
  }

  report.warnings = [...new Set(parsed.data.warnings)].slice(0, 10);

  for (const raw of parsed.data.items) {
    const item = toRawNewsItem(source, raw);
    if (!item) {
      state.skipped += 1;
      report.skipped += 1;
      continue;
    }

    // Exact identity is collapsed here so the same link syndicated into two
    // feeds is stored once. Near-duplicate titles are the enrich stage's job.
    if (state.byUrlHash.has(item.urlHash)) {
      state.duplicates += 1;
      report.duplicates += 1;
      continue;
    }

    state.byUrlHash.set(item.urlHash, item);
    state.items.push(item);
    report.items += 1;
  }

  report.status = "ok";
  input.context.recordSourceResult(true, { source: source.key, items: report.items });
  return report;
}

function summarize(
  sources: readonly NewsSourceReport[],
  items: number,
  duplicates: number,
  skipped: number,
): NewsCollectHealth {
  const count = (status: NewsSourceReport["status"]): number =>
    sources.filter((report) => report.status === status).length;

  const sourcesOk = count("ok");
  const sourcesNotModified = count("not_modified");
  const sourcesFailed = count("failed");
  const sourcesSkipped = count("skipped");
  const healthy = sourcesOk + sourcesNotModified;

  const status: NewsCollectHealth["status"] =
    healthy === 0 ? "failed" : sourcesFailed > 0 || sourcesSkipped > 0 ? "partial" : "ok";

  return {
    status,
    sourcesOk,
    sourcesNotModified,
    sourcesFailed,
    sourcesSkipped,
    items,
    duplicates,
    skipped,
  };
}

export async function collectNews(input: CollectNewsInput): Promise<NewsCollectOutcome> {
  const state: CollectState = {
    input,
    items: [],
    byUrlHash: new Map(),
    robotsByOrigin: new Map(),
    duplicates: 0,
    skipped: 0,
  };
  const reports: NewsSourceReport[] = [];

  for (const source of input.sources) {
    const startedAt = Date.now();
    let report: NewsSourceReport;

    try {
      report = await collectSource(source, state);
    } catch {
      // A parser or transport bug is contained to its source: recorded, counted
      // and skipped. The run continues with the remaining feeds.
      report = baseReport(source);
      report.status = "failed";
      report.error = "unexpected_collect_error";
      input.context.recordSourceResult(false, {
        source: source.key,
        code: report.error,
      });
    }

    report.durationMs = Math.max(0, Date.now() - startedAt);
    reports.push(report);
  }

  return {
    items: state.items,
    sources: reports,
    health: summarize(reports, state.items.length, state.duplicates, state.skipped),
  };
}
