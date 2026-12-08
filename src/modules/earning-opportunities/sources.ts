import type { SourceRow } from "@/core/db";

import type { EarningSource } from "./contract";

/**
 * Declarative earning sources — data, not code (ARCHITECTURE.md §1.3).
 *
 * Every entry is a documented public feed/API. Nothing here is scraped behind a
 * login, a paywall or a CAPTCHA, and no source is invented: if one disappears the
 * run records the failure and the module keeps working with the rest.
 *
 * `fetchOrder` follows the requirements' priority list: small coding work first,
 * then website builds, automation, scraping, testing, competitions and finally
 * general paid freelance. Order is only a fetch preference — the ranker decides
 * what the owner sees.
 *
 * `platformMinAge` / `platformRequiresAdult` are only set where the platform's own
 * terms state the requirement. Silence stays `null`, so the age gate reports
 * `unknown` instead of a guess.
 */

export const EARNING_SOURCES: readonly EarningSource[] = [
  {
    key: "weworkremotely-programming",
    name: "We Work Remotely — Programming",
    url: "https://weworkremotely.com/categories/remote-programming-jobs.rss",
    kind: "rss",
    parserKey: "weworkremotely.rss",
    language: "en",
    trust: 80,
    fetchOrder: 10,
    isEnabled: true,
    platformMinAge: null,
    platformRequiresAdult: null,
    notes:
      "Official RSS feed published for readers; postings are employer-submitted remote roles. Robots.txt is honoured before every fetch.",
  },
  {
    key: "remoteok",
    name: "Remote OK",
    url: "https://remoteok.com/api",
    kind: "json",
    parserKey: "remoteok.json",
    language: "en",
    trust: 70,
    fetchOrder: 20,
    isEnabled: true,
    platformMinAge: null,
    platformRequiresAdult: null,
    notes:
      "Public JSON API the site documents for developers (attribution + link back required). One request per day, no crawling.",
  },
  {
    key: "remotive-software-dev",
    name: "Remotive — Software Development",
    url: "https://remotive.com/api/remote-jobs?category=software-dev",
    kind: "json",
    parserKey: "remotive.json",
    language: "en",
    trust: 75,
    fetchOrder: 30,
    isEnabled: true,
    platformMinAge: null,
    platformRequiresAdult: null,
    notes:
      "Documented public API for the software-development category. Listings are employer-submitted and link to the original posting.",
  },
  {
    key: "jobicy",
    name: "Jobicy — Remote jobs",
    url: "https://jobicy.com/api/v2/remote-jobs?count=50",
    kind: "json",
    parserKey: "jobicy.json",
    language: "en",
    trust: 65,
    fetchOrder: 40,
    isEnabled: true,
    platformMinAge: null,
    platformRequiresAdult: null,
    notes:
      "Published JSON API (v2) used by the site's own job board. Capped at 50 entries per day, one request.",
  },
  {
    key: "arbeitnow",
    name: "Arbeitnow — Job board API",
    url: "https://www.arbeitnow.com/api/job-board-api",
    kind: "json",
    parserKey: "arbeitnow.json",
    language: "en",
    trust: 60,
    fetchOrder: 50,
    isEnabled: true,
    platformMinAge: null,
    platformRequiresAdult: null,
    notes:
      "Public job-board API (documented, paginated JSON). European-heavy, so the country gate usually reports unknown — that is the honest outcome, not a reason to skip the check.",
  },
  {
    key: "devpost-hackathons",
    name: "Devpost — Hackathons",
    url: "https://devpost.com/hackathons",
    kind: "html_list",
    parserKey: "devpost.html_list",
    language: "en",
    trust: 55,
    fetchOrder: 60,
    isEnabled: true,
    platformMinAge: null,
    platformRequiresAdult: null,
    notes:
      "HTML is used only because Devpost publishes no feed for open hackathons. The parser extracts anchors only (no dates, prizes or summaries are guessed); robots.txt is checked first and the page is fetched once per day. Still enabled, but it answered HTTP 403 to this client on 2026-12-08 (bot protection); the run records the failure per source and the dashboard shows it as failing. No feed alternative exists, and the block is not worked around.",
  },
];

export const EARNING_SOURCE_BY_KEY: ReadonlyMap<string, EarningSource> = new Map(
  EARNING_SOURCES.map((source) => [source.key, source]),
);

/**
 * Declarative list merged with the `sources` table.
 *
 * A row in the database for the same URL wins on `is_enabled` and `trust`, so the
 * owner can disable a source without a deploy. Rows the owner added that are not
 * in the declarative list are used too — the table is not a mirror of this file.
 */
export function resolveEarningSources(rows: readonly SourceRow[]): EarningSource[] {
  const rowsByUrl = new Map(rows.map((row) => [row.url, row]));
  const resolved: EarningSource[] = [];
  const seen = new Set<string>();

  for (const source of EARNING_SOURCES) {
    const row = rowsByUrl.get(source.url);
    seen.add(source.url);
    resolved.push({
      ...source,
      isEnabled: row ? row.is_enabled : source.isEnabled,
      trust: row && Number.isFinite(row.trust) ? row.trust : source.trust,
      fetchOrder: row && Number.isFinite(row.fetch_order) ? row.fetch_order : source.fetchOrder,
    });
  }

  for (const row of rows) {
    if (seen.has(row.url)) continue;
    if (row.kind !== "rss" && row.kind !== "json" && row.kind !== "html_list") continue;
    resolved.push({
      key: row.parser_key ?? row.url,
      name: row.name,
      url: row.url,
      kind: row.kind,
      parserKey: row.parser_key,
      language: row.language,
      trust: row.trust,
      fetchOrder: row.fetch_order,
      isEnabled: row.is_enabled,
      platformMinAge: null,
      platformRequiresAdult: null,
      notes: "Added in the sources table by the owner.",
    });
  }

  return resolved
    .filter((source) => source.isEnabled)
    .sort((a, b) => a.fetchOrder - b.fetchOrder);
}

export type EarningSourceSeed = {
  module: "earning";
  name: string;
  url: string;
  kind: "rss" | "json" | "html_list" | "manual";
  parserKey: string | null;
  language: "ne" | "en" | "other";
  trust: number;
  fetchOrder: number;
};

/** Rows to seed so per-source health can be recorded. */
export function earningSourceSeeds(): EarningSourceSeed[] {
  return EARNING_SOURCES.map((source) => ({
    module: "earning",
    name: source.name,
    url: source.url,
    kind: source.kind,
    parserKey: source.parserKey,
    language: source.language,
    trust: source.trust,
    fetchOrder: source.fetchOrder,
  }));
}
