import {
  assertFetchableUrl,
  canonicalizeUrl,
  fetchRobotsRules,
  parseSourceBody,
  type HttpClient,
  type RobotsRules,
} from "@/core/research";
import type { RunContext } from "@/core/scheduling";
import { collapseWhitespace } from "@/shared/utils/text";

import type {
  CollectOutcome,
  EarningSource,
  RawEarningItem,
  SourceReport,
} from "./contract";

/**
 * Fetch + normalise every enabled source into `RawEarningItem`s.
 *
 * Rules that keep this honest:
 *   - a failing source is recorded and skipped; it never fails the run;
 *   - robots.txt is honoured per origin and fails closed (unreadable rules are
 *     not permission);
 *   - a listing without a usable public URL or a real title is dropped rather
 *     than repaired — no field is ever invented;
 *   - the run deadline is respected: sources that cannot fit are reported as
 *     skipped, which makes the run `partial` instead of silently short.
 */

const MIN_TITLE_LENGTH = 8;
const MAX_SUMMARY_LENGTH = 1_200;
const DEFAULT_SOURCE_TIMEOUT_MS = 8_000;
const RESERVE_MS = 1_500;
const MIN_SOURCE_BUDGET_MS = 1_000;

const ACCEPT_BY_KIND: Record<EarningSource["kind"], readonly string[]> = {
  rss: ["application/rss+xml", "application/atom+xml", "application/xml", "text/xml"],
  json: ["application/json", "application/feed+json"],
  html_list: ["text/html", "application/xhtml+xml"],
};

export type CollectInput = {
  sources: readonly EarningSource[];
  http: HttpClient;
  context: RunContext;
  now: Date;
  /** Tests may disable the robots pre-flight; production always checks it. */
  checkRobots?: boolean;
};

function baseReport(source: EarningSource): SourceReport {
  return {
    key: source.key,
    name: source.name,
    url: source.url,
    status: "skipped",
    httpStatus: null,
    items: 0,
    skipped: 0,
    error: null,
    warnings: [],
    etag: null,
    lastModified: null,
  };
}

type RobotsEntry = { rules: RobotsRules | null } | { error: string };

async function loadRobots(http: HttpClient, origin: string): Promise<RobotsEntry> {
  const target = new URL("/robots.txt", origin);
  const fetched = await fetchRobotsRules(http, target);
  if (!fetched.ok) return { error: fetched.error.code };
  if (fetched.data.status === "absent" || !fetched.data.rules) return { rules: null };
  return { rules: fetched.data.rules };
}

function toRawItem(
  source: EarningSource,
  raw: {
    title: string;
    summary: string;
    url: string | null;
    publishedAt: string | null;
    externalId: string | null;
    tags: string[];
    language: string;
    location?: string | null;
    payHint?: RawEarningItem["payHint"];
  },
): RawEarningItem | null {
  const title = collapseWhitespace(raw.title);
  if (title.length < MIN_TITLE_LENGTH) return null;

  // Some APIs return only a slug or a relative path. Build the link from the
  // source's documented pattern; never guess a different destination.
  let rawUrl = raw.url;
  if (!rawUrl && source.urlTemplate && raw.externalId) {
    rawUrl = source.urlTemplate.replace("{slug}", encodeURIComponent(raw.externalId));
  }
  if (!rawUrl) return null;
  if (!/^https?:\/\//i.test(rawUrl) && source.urlBase) {
    try {
      rawUrl = new URL(rawUrl, source.urlBase).toString();
    } catch {
      return null;
    }
  }

  const guarded = assertFetchableUrl(rawUrl);
  if (!guarded.ok) return null;

  // Canonicalisation happens here so an unparseable link is dropped at the
  // boundary rather than becoming a half-identified item downstream.
  const canonical = canonicalizeUrl(rawUrl);
  if (!canonical.ok) return null;

  return {
    sourceKey: source.key,
    sourceName: source.name,
    sourceUrl: source.url,
    trust: source.trust,
    url: canonical.data.url,
    title,
    summary: collapseWhitespace(raw.summary).slice(0, MAX_SUMMARY_LENGTH),
    publishedAt: raw.publishedAt,
    externalId: raw.externalId,
    tags: raw.tags.slice(0, 8),
    language: raw.language === "ne" || raw.language === "other" ? raw.language : "en",
    location: raw.location ?? null,
    locationIsRestriction: source.locationIsRestriction === true,
    payHint: raw.payHint ?? null,
    platformMinAge: source.platformMinAge,
    platformRequiresAdult: source.platformRequiresAdult,
  };
}

export async function collectEarning(input: CollectInput): Promise<CollectOutcome> {
  const items: RawEarningItem[] = [];
  const sources: SourceReport[] = [];
  const robotsByOrigin = new Map<string, RobotsEntry>();
  const checkRobots = input.checkRobots !== false;
  let skipped = 0;

  for (const source of input.sources) {
    const report = baseReport(source);

    if (input.context.isRunningOut(MIN_SOURCE_BUDGET_MS + RESERVE_MS, input.now)) {
      report.status = "skipped";
      report.error = "run_deadline_reached";
      sources.push(report);
      continue;
    }

    let target: URL;
    try {
      target = new URL(source.url);
    } catch {
      report.status = "failed";
      report.error = "source_url_invalid";
      sources.push(report);
      continue;
    }

    const sourceGuard = assertFetchableUrl(target, { allowedPorts: [80, 443] });
    if (!sourceGuard.ok) {
      report.status = "failed";
      report.error = sourceGuard.error.code;
      sources.push(report);
      continue;
    }

    if (checkRobots) {
      let entry = robotsByOrigin.get(target.origin);
      if (!entry) {
        const loaded = await loadRobots(input.http, target.origin);
        robotsByOrigin.set(target.origin, loaded);
        entry = loaded;
      }
      if ("error" in entry) {
        report.status = "failed";
        report.error = `robots_unavailable:${entry.error}`;
        sources.push(report);
        continue;
      }
      if (entry.rules && !entry.rules.allows(target.pathname + target.search)) {
        report.status = "failed";
        report.error = "disallowed_by_robots_txt";
        sources.push(report);
        continue;
      }
    }

    const budget = input.context.remainingMs(input.now) - RESERVE_MS;
    const timeoutMs = Math.max(MIN_SOURCE_BUDGET_MS, Math.min(DEFAULT_SOURCE_TIMEOUT_MS, budget));

    const response = await input.http.get(source.url, {
      accept: ACCEPT_BY_KIND[source.kind],
      timeoutMs,
      signal: input.context.signal,
    });

    if (!response.ok) {
      report.status = "failed";
      report.error = response.error.code;
      report.httpStatus = response.error.status ?? null;
      sources.push(report);
      input.context.recordSourceResult(false, {
        source: source.key,
        code: response.error.code,
        status: response.error.status ?? null,
      });
      continue;
    }

    report.httpStatus = response.data.status;
    report.etag = response.data.etag;
    report.lastModified = response.data.lastModified;

    if (response.data.notModified) {
      report.status = "not_modified";
      sources.push(report);
      input.context.recordSourceResult(true, { source: source.key, not_modified: true });
      continue;
    }

    const parsed = parseSourceBody({
      kind: source.kind,
      body: response.data.body,
      language: source.language,
      baseUrl: source.url,
      adapterId: source.parserKey,
    });

    if (!parsed.ok) {
      report.status = "failed";
      report.error = parsed.error.code;
      sources.push(report);
      input.context.recordSourceResult(false, {
        source: source.key,
        code: parsed.error.code,
      });
      continue;
    }

    report.warnings = parsed.data.warnings.slice(0, 10);

    for (const raw of parsed.data.items) {
      const mapped = toRawItem(source, raw);
      if (!mapped) {
        skipped += 1;
        report.skipped += 1;
        continue;
      }
      items.push(mapped);
      report.items += 1;
    }

    report.status = "ok";
    sources.push(report);
    input.context.recordSourceResult(true, { source: source.key, items: report.items });
  }

  return { items, sources, skipped };
}
