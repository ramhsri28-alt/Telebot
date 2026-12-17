import type { SourceRow } from "@/core/db";

import type { CareerSource } from "./contract";

/**
 * Declarative career sources. Every URL is an official feed/API or a public
 * opportunities feed published for syndication. HTML is used only where no feed
 * exists, and the shared parser extracts anchors only — it never invents a date,
 * organisation or eligibility rule.
 *
 * A source's own platform age rule is recorded only when documented; silence is
 * `null`, which the age gate reports as unknown.
 */
export const CAREER_SOURCES: readonly CareerSource[] = [
  {
    key: "opportunitiesforyouth",
    name: "Opportunities for Youth",
    url: "https://opportunitiesforyouth.org/feed/",
    kind: "rss",
    parserKey: "opportunitiesforyouth.rss",
    language: "en",
    trust: 75,
    fetchOrder: 10,
    isEnabled: true,
    platformMinAge: null,
    platformRequiresAdult: null,
    notes: "Public WordPress RSS feed of international scholarships, fellowships, conferences and internships.",
  },
  {
    key: "opportunitiescorners",
    name: "Opportunities Corners",
    url: "https://opportunitiescorners.com/feed/",
    kind: "rss",
    parserKey: "opportunitiescorners.rss",
    language: "en",
    trust: 68,
    fetchOrder: 20,
    isEnabled: true,
    platformMinAge: null,
    platformRequiresAdult: null,
    notes: "Public RSS feed for scholarships, fellowships, conferences and exchange programmes.",
  },
  {
    key: "scholarshippositions",
    name: "Scholarship Positions",
    url: "https://scholarshippositions.com/feed/",
    kind: "rss",
    parserKey: "scholarshippositions.rss",
    language: "en",
    trust: 65,
    fetchOrder: 30,
    isEnabled: true,
    platformMinAge: null,
    platformRequiresAdult: null,
    notes:
      "Public scholarship and fellowship feed. Deadlines are used only when the feed states one. Still enabled, but it timed out (20 s) from this network on 2026-12-08; the failure is recorded per source and shown in the dashboard.",
  },
  {
    key: "reliefweb-jobs",
    name: "ReliefWeb — Jobs",
    url: "https://reliefweb.int/jobs/rss.xml",
    kind: "rss",
    parserKey: "reliefweb.rss",
    language: "en",
    trust: 82,
    fetchOrder: 40,
    isEnabled: true,
    platformMinAge: null,
    platformRequiresAdult: null,
    notes:
      "Official humanitarian-sector job and internship feed published by ReliefWeb (OCHA). Still enabled, but https://reliefweb.int/jobs/rss.xml answered HTTP 444 to this client on 2026-12-08 and the v2 API requires a pre-approved appname, so it is reported as failing rather than claimed to work.",
  },
  {
    key: "ngojobsnepal",
    name: "NGO Jobs Nepal",
    url: "https://www.ngojobsnepal.com/feed/",
    kind: "rss",
    parserKey: "ngojobsnepal.rss",
    language: "en",
    trust: 60,
    fetchOrder: 50,
    // Disabled 2026-12-08: the domain does not resolve ("Could not resolve
    // host") for www and the apex, so no request can ever succeed. A replacement
    // Nepal NGO feed was not identified; none is invented here.
    isEnabled: false,
    platformMinAge: null,
    platformRequiresAdult: null,
    notes:
      "Domain does not resolve as of 2026-12-08; disabled. Re-enable if the site returns with a public feed.",
  },
  {
    key: "remotive-internships",
    name: "Remotive — Internships",
    url: "https://remotive.com/api/remote-jobs?search=internship",
    kind: "json",
    parserKey: "remotive.json",
    language: "en",
    trust: 70,
    fetchOrder: 60,
    // Disabled 2026-12-17: remotive.com/robots.txt disallows /api/*; the hosted
    // run recorded disallowed_by_robots_txt. The API is not used against the rules.
    isEnabled: false,
    platformMinAge: null,
    platformRequiresAdult: null,
    notes:
      "Disabled 2026-12-17: remotive.com/robots.txt disallows /api/*, so the collector refuses the request. Re-enable only if the publisher allows API access.",
  },
  {
    key: "remoteok-internships",
    name: "Remote OK — Internships",
    url: "https://remoteok.com/api?tag=internship",
    kind: "json",
    parserKey: "remoteok.json",
    language: "en",
    trust: 65,
    fetchOrder: 70,
    isEnabled: true,
    platformMinAge: null,
    platformRequiresAdult: null,
    notes: "Public JSON API using the site's internship tag. One request per run, with attribution and original links preserved.",
  },
  {
    key: "psc-vacancies",
    name: "Public Service Commission — Vacancies",
    url: "https://psc.gov.np/",
    kind: "html_list",
    parserKey: "psc.html_list",
    language: "ne",
    trust: 85,
    fetchOrder: 80,
    // Disabled 2026-12-08: the page answers HTTP 200 but with a ~2.8 KB
    // JavaScript shell and no anchors, so the html_list parser can only yield
    // zero items while the run would still look healthy. A source that cannot be
    // read is switched off rather than reported as working.
    isEnabled: false,
    platformMinAge: null,
    platformRequiresAdult: null,
    notes:
      "Serves a JavaScript shell with no extractable anchors (2026-12-08). Disabled until a server-rendered listing or an official feed exists.",
  },
];

export const CAREER_SOURCE_BY_KEY: ReadonlyMap<string, CareerSource> = new Map(
  CAREER_SOURCES.map((source) => [source.key, source]),
);

export function resolveCareerSources(rows: readonly SourceRow[]): CareerSource[] {
  const rowsByUrl = new Map(rows.map((row) => [row.url, row]));
  const resolved: CareerSource[] = [];
  const seen = new Set<string>();

  for (const source of CAREER_SOURCES) {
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

  return resolved.filter((source) => source.isEnabled).sort((a, b) => a.fetchOrder - b.fetchOrder);
}

export type CareerSourceSeed = {
  module: "career";
  name: string;
  url: string;
  kind: "rss" | "json" | "html_list" | "manual";
  parserKey: string | null;
  language: "ne" | "en" | "other";
  trust: number;
  fetchOrder: number;
  isEnabled: boolean;
  platform: string;
  notes: string;
};

export function careerSourceSeeds(): CareerSourceSeed[] {
  return CAREER_SOURCES.map((source) => ({
    module: "career",
    name: source.name,
    url: source.url,
    kind: source.kind,
    parserKey: source.parserKey,
    language: source.language,
    trust: source.trust,
    fetchOrder: source.fetchOrder,
    isEnabled: source.isEnabled,
    platform: source.name.split("—")[0]?.trim() ?? source.name,
    notes: source.notes,
  }));
}
