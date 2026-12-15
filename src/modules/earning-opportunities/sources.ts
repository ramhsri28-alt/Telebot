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
    key: "weworkremotely-all",
    name: "We Work Remotely — All jobs",
    url: "https://weworkremotely.com/remote-jobs.rss",
    kind: "rss",
    parserKey: "weworkremotely.rss",
    language: "en",
    trust: 80,
    fetchOrder: 5,
    isEnabled: true,
    platformMinAge: null,
    platformRequiresAdult: null,
    notes:
      "Official RSS feed for every remote category (programming, design, support, marketing and more). Robots.txt is honoured before every fetch.",
  },
  {
    key: "freelancer-fixed-projects",
    name: "Freelancer — Fixed-price projects",
    url: "https://www.freelancer.com/api/projects/0.1/projects/active/?limit=50&project_types[]=fixed",
    kind: "json",
    parserKey: "freelancer.json",
    language: "en",
    trust: 60,
    fetchOrder: 15,
    isEnabled: true,
    platformMinAge: null,
    platformRequiresAdult: null,
    urlBase: "https://www.freelancer.com/projects/",
    notes:
      "Public Freelancer.com API for active fixed-price projects. The API returns a relative project path, which is resolved against the site's documented /projects/ URL. One request per day.",
  },
  {
    key: "freelancer-hourly-projects",
    name: "Freelancer — Hourly projects",
    url: "https://www.freelancer.com/api/projects/0.1/projects/active/?limit=50&project_types[]=hourly",
    kind: "json",
    parserKey: "freelancer.json",
    language: "en",
    trust: 60,
    fetchOrder: 16,
    isEnabled: true,
    platformMinAge: null,
    platformRequiresAdult: null,
    urlBase: "https://www.freelancer.com/projects/",
    notes:
      "Public Freelancer.com API for active hourly projects. Robots.txt allows the API path and the relative project path resolves under the site's documented /projects/ URL. One request per day.",
  },
  {
    key: "freelancer-contests",
    name: "Freelancer — Contests",
    url: "https://www.freelancer.com/api/contests/0.1/contests/active/?limit=50",
    kind: "json",
    parserKey: "freelancer.json",
    language: "en",
    trust: 55,
    fetchOrder: 57,
    isEnabled: true,
    platformMinAge: null,
    platformRequiresAdult: null,
    urlBase: "https://www.freelancer.com/",
    notes:
      "Public Freelancer.com API for active design and writing contests. Contests pay a stated prize, so they fit the competition class. One request per day.",
  },
  {
    key: "himalayas-jobs",
    name: "Himalayas — Remote jobs",
    url: "https://himalayas.app/jobs/api?limit=100",
    kind: "json",
    parserKey: "himalayas.json",
    language: "en",
    trust: 75,
    fetchOrder: 25,
    isEnabled: true,
    platformMinAge: null,
    platformRequiresAdult: null,
    locationIsRestriction: true,
    notes:
      "Public JSON API published by Himalayas for remote job listings. Its locationRestrictions field is treated as an eligibility restriction, not an office address.",
  },
  {
    key: "workingnomads-jobs",
    name: "Working Nomads — Remote jobs",
    url: "https://www.workingnomads.com/api/exposed_jobs/",
    kind: "json",
    parserKey: "workingnomads.json",
    language: "en",
    trust: 60,
    fetchOrder: 26,
    isEnabled: true,
    platformMinAge: null,
    platformRequiresAdult: null,
    notes:
      "Public JSON feed used by Working Nomads' own job board. workingnomads.com/robots.txt allows all paths. One request per day.",
  },
  {
    key: "weworkremotely-design",
    name: "We Work Remotely — Design",
    url: "https://weworkremotely.com/categories/remote-design-jobs.rss",
    kind: "rss",
    parserKey: "weworkremotely.rss",
    language: "en",
    trust: 80,
    fetchOrder: 12,
    isEnabled: true,
    platformMinAge: null,
    platformRequiresAdult: null,
    notes:
      "Official RSS feed for the design category (design, video and creative work). Robots.txt allows the feed and the body stays under the 2 MB fetch cap.",
  },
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
    // Disabled 2026-12-15: remotive.com/robots.txt disallows /api/*, so the
    // collector refuses the request (disallowed_by_robots_txt). The API is not
    // used against the publisher's rules.
    isEnabled: false,
    platformMinAge: null,
    platformRequiresAdult: null,
    notes:
      "Disabled 2026-12-15: remotive.com/robots.txt disallows /api/*, so the collector refuses the request. Re-enable only if the publisher allows API access.",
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
    // Disabled 2026-12-15: the API answers with a ~2.4 MB body, above the
    // 2 MB fetch cap, so every request fails with response_too_large.
    isEnabled: false,
    platformMinAge: null,
    platformRequiresAdult: null,
    notes:
      "Disabled 2026-12-15: the API returns ~2.4 MB, above the 2 MB fetch cap, so every request fails with response_too_large. Re-enable if a smaller endpoint is published.",
  },
  {
    key: "devfolio-hackathons",
    name: "Devfolio — Hackathons",
    url: "https://api.devfolio.co/api/hackathons?page=1",
    kind: "json",
    parserKey: "devfolio.json",
    language: "en",
    trust: 60,
    fetchOrder: 55,
    isEnabled: true,
    platformMinAge: null,
    platformRequiresAdult: null,
    urlTemplate: "https://{slug}.devfolio.co/",
    notes:
      "Public Devfolio API for open hackathons. The API returns a slug but no link, so the link is built from Devfolio's own event subdomain pattern (verified HTTP 200 on 2026-12-15).",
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
