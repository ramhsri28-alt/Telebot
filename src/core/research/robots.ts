import { err, fail, ok, type Result } from "@/shared/types/result";
import { USER_AGENT, type HttpClient } from "./http/client";

/**
 * robots.txt support (AGENTS.md §3.9). The parser is pure and tested; the fetch
 * helper is small and fails closed on an unreadable robots.txt, because "the
 * rules could not be read" is not permission to scrape.
 *
 * Rules chosen: longest matching path wins, `Allow` wins a tie, an empty
 * `Disallow` means allow-all. Only `*` and `$` wildcards are interpreted.
 */

type Rule = { type: "allow" | "disallow"; pattern: string };

type Group = { agents: string[]; rules: Rule[]; crawlDelayMs: number | null };

export type RobotsRules = {
  allows(path: string): boolean;
  crawlDelayMs: number | null;
  /** True when no group matched, which means everything is allowed. */
  permissiveFallback: boolean;
};

function normaliseAgent(value: string): string {
  return value.trim().toLowerCase();
}

function patternToRegExp(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*");
  const anchored = escaped.endsWith("\\$") ? escaped.slice(0, -2) + "$" : escaped;
  return new RegExp(`^${anchored}`);
}

function ruleMatches(rule: Rule, path: string): boolean {
  if (rule.pattern.length === 0) return false;
  return patternToRegExp(rule.pattern).test(path);
}

export function parseRobotsTxt(content: string, userAgent: string = USER_AGENT): RobotsRules {
  const groups: Group[] = [];
  let current: Group | null = null;
  let expectingAgents = false;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.split("#")[0]?.trim() ?? "";
    if (line.length === 0) continue;

    const separator = line.indexOf(":");
    if (separator === -1) continue;

    const field = line.slice(0, separator).trim().toLowerCase();
    const value = line.slice(separator + 1).trim();

    if (field === "user-agent") {
      if (!current || !expectingAgents) {
        current = { agents: [], rules: [], crawlDelayMs: null };
        groups.push(current);
        expectingAgents = true;
      }
      current.agents.push(normaliseAgent(value));
      continue;
    }

    if (!current) continue;
    expectingAgents = false;

    if (field === "allow" || field === "disallow") {
      current.rules.push({ type: field, pattern: value });
    } else if (field === "crawl-delay") {
      const seconds = Number(value);
      if (Number.isFinite(seconds) && seconds >= 0) {
        current.crawlDelayMs = Math.round(seconds * 1000);
      }
    }
  }

  const agentToken = (userAgent || USER_AGENT).toLowerCase();
  const productToken = agentToken.split("/")[0] ?? agentToken;

  // A group naming our product wins over `*` (RFC 9309 group precedence).
  const specific = groups.filter((group) =>
    group.agents.some(
      (agent) =>
        agent !== "*" &&
        agent.length > 0 &&
        (agentToken.includes(agent) || (productToken.length > 0 && agent.includes(productToken))),
    ),
  );
  const wildcard = groups.filter((group) => group.agents.includes("*"));
  const selected = specific.length > 0 ? specific : wildcard;

  return {
    permissiveFallback: selected.length === 0,
    crawlDelayMs: selected.find((group) => group.crawlDelayMs !== null)?.crawlDelayMs ?? null,
    allows(path: string) {
      if (selected.length === 0) return true;
      const normalizedPath = path.startsWith("/") ? path : `/${path}`;

      let best: { rule: Rule; length: number } | null = null;
      for (const group of selected) {
        for (const rule of group.rules) {
          if (!ruleMatches(rule, normalizedPath)) continue;
          const length = rule.pattern.length;
          if (
            !best ||
            length > best.length ||
            (length === best.length && rule.type === "allow")
          ) {
            best = { rule, length };
          }
        }
      }

      if (!best) return true;
      return best.rule.type === "allow";
    },
  };
}

export type RobotsFetchResult = {
  rules: RobotsRules | null;
  status: "ok" | "absent";
};

/** Reads `/robots.txt` for the URL's origin. Absent (404/410) means allow-all. */
export async function fetchRobotsRules(
  client: HttpClient,
  target: URL,
): Promise<Result<RobotsFetchResult>> {
  const robotsUrl = new URL("/robots.txt", target.origin).toString();

  const response = await client.get(robotsUrl, { accept: ["text/plain"] });
  if (!response.ok) {
    if (
      response.error.code === "http_status" &&
      (response.error.status === 404 || response.error.status === 410)
    ) {
      return ok({ rules: null, status: "absent" });
    }
    return err(
      fail("robots_unavailable", "robots.txt could not be read; refusing to fetch the page", {
        stage: "fetch",
        retryable: true,
        cause: response.error,
      }),
    );
  }

  return ok({ rules: parseRobotsTxt(response.data.body), status: "ok" });
}

/** Convenience check: fetch the rules once, then ask about one path. */
export async function isUrlAllowedByRobots(
  client: HttpClient,
  target: URL,
): Promise<Result<{ allowed: boolean; reason: string | null }>> {
  const robots = await fetchRobotsRules(client, target);
  if (!robots.ok) return robots;

  if (robots.data.status === "absent" || !robots.data.rules) {
    return ok({ allowed: true, reason: null });
  }

  const allowed = robots.data.rules.allows(target.pathname + target.search);
  return ok({
    allowed,
    reason: allowed ? null : "disallowed_by_robots_txt",
  });
}
