import { describe, expect, it } from "vitest";
import { err, ok } from "@/shared/types/result";
import type { HttpResponse } from "./http/client";
import { fetchRobotsRules, isUrlAllowedByRobots, parseRobotsTxt } from "./robots";

const ROBOTS = `
# comment
User-agent: *
Disallow: /private/
Allow: /private/public/
Disallow: /*.json$
Crawl-delay: 2
`;

function response(body: string): HttpResponse {
  return {
    status: 200,
    finalUrl: "https://example.com/robots.txt",
    contentType: "text/plain",
    charset: null,
    body,
    bytes: body.length,
    etag: null,
    lastModified: null,
    notModified: false,
    redirects: [],
  };
}

describe("parseRobotsTxt", () => {
  it("uses longest match and lets Allow win a tie", () => {
    const rules = parseRobotsTxt(ROBOTS);
    expect(rules.allows("/jobs")).toBe(true);
    expect(rules.allows("/private/secret")).toBe(false);
    expect(rules.allows("/private/public/page")).toBe(true);
    expect(rules.allows("/data.json")).toBe(false);
    expect(rules.allows("/data.xml")).toBe(true);
    expect(rules.crawlDelayMs).toBe(2_000);
  });

  it("treats an empty Disallow as allow-all", () => {
    const rules = parseRobotsTxt("User-agent: *\nDisallow:\n");
    expect(rules.allows("/anything")).toBe(true);
  });

  it("prefers a group naming our product over the wildcard group", () => {
    const content = `
User-agent: *
Disallow: /

User-agent: PersonalOpportunityFinder
Allow: /jobs
Disallow: /
`;
    const rules = parseRobotsTxt(content);
    expect(rules.allows("/jobs/1")).toBe(true);
    expect(rules.allows("/admin")).toBe(false);
  });

  it("defaults to permissive when no group matches", () => {
    const rules = parseRobotsTxt("User-agent: SomeOtherBot\nDisallow: /\n");
    expect(rules.permissiveFallback).toBe(true);
    expect(rules.allows("/jobs")).toBe(true);
  });
});

describe("fetchRobotsRules", () => {
  it("treats 404 as absent (allow all)", async () => {
    const client = {
      get: async () =>
        err({ code: "http_status", message: "Source responded with HTTP 404", status: 404 }),
    };
    const result = await fetchRobotsRules(client, new URL("https://example.com/jobs"));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.status).toBe("absent");
    expect(result.data.rules).toBeNull();
  });

  it("fails closed when robots.txt cannot be read", async () => {
    const client = {
      get: async () => err({ code: "network_error", message: "boom", retryable: true }),
    };
    const result = await fetchRobotsRules(client, new URL("https://example.com/jobs"));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("robots_unavailable");
  });

  it("reports a disallowed path from a readable robots.txt", async () => {
    const client = { get: async () => ok(response("User-agent: *\nDisallow: /jobs/\n")) };
    const denied = await isUrlAllowedByRobots(client, new URL("https://example.com/jobs/1"));
    expect(denied.ok && denied.data.allowed).toBe(false);

    const allowed = await isUrlAllowedByRobots(client, new URL("https://example.com/news/1"));
    expect(allowed.ok && allowed.data.allowed).toBe(true);
  });
});
