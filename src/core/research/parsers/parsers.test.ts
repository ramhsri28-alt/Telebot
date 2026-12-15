import { describe, expect, it } from "vitest";
import { parseHtmlList } from "./html-list";
import { parseJsonFeed } from "./json";
import { parseFeed } from "./rss";

const RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>Example jobs</title>
    <item>
      <title><![CDATA[Remote coding job in Nepal]]></title>
      <link>https://example.com/jobs/1</link>
      <description><![CDATA[<p>Fix small bugs. Paid weekly.</p>]]></description>
      <pubDate>Tue, 01 Dec 2026 06:00:00 +0545</pubDate>
      <guid isPermaLink="false">job-1</guid>
      <category>remote</category>
      <category>react</category>
    </item>
    <item>
      <title>नायब सुब्बा प्रश्नपत्र</title>
      <link>https://example.com/ne/2</link>
      <dc:date>2026-12-02T10:00:00Z</dc:date>
    </item>
    <item>
      <link>https://example.com/no-title</link>
      <description>Entry with no title</description>
    </item>
  </channel>
</rss>`;

const ATOM = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Example feed</title>
  <entry>
    <title type="html">Paid &amp; remote internship</title>
    <link rel="self" href="https://example.com/api/entry/1"/>
    <link rel="alternate" href="https://example.com/a/1"/>
    <id>tag:example.com,2026:1</id>
    <published>2026-12-03T05:00:00Z</published>
    <summary>Short summary of the internship.</summary>
  </entry>
</feed>`;

describe("parseFeed (RSS)", () => {
  it("parses items, CDATA, categories, dates and Devanagari titles", () => {
    const result = parseFeed(RSS, { language: "en" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.data.items).toHaveLength(2);

    const [first, second] = result.data.items;
    expect(first?.title).toBe("Remote coding job in Nepal");
    expect(first?.url).toBe("https://example.com/jobs/1");
    expect(first?.summary).toBe("Fix small bugs. Paid weekly.");
    expect(first?.publishedAt).toBe("2026-12-01T00:15:00.000Z");
    expect(first?.externalId).toBe("job-1");
    expect(first?.tags).toEqual(["remote", "react"]);

    expect(second?.title).toBe("नायब सुब्बा प्रश्नपत्र");
    expect(second?.language).toBe("en");
    expect(second?.publishedAt).toBe("2026-12-02T10:00:00.000Z");
  });

  it("skips an entry with no title without discarding the feed", () => {
    const result = parseFeed(RSS);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.warnings).toContain("item_skipped_missing_title");
    expect(result.data.items.some((item) => item.url === "https://example.com/no-title")).toBe(false);
  });

  it("rejects a document that is not a feed", () => {
    const result = parseFeed("<html><body><h1>Just a page</h1></body></html>");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("feed_not_recognised");
  });

  it("reports an empty feed instead of inventing content", () => {
    const result = parseFeed('<rss version="2.0"><channel><title>Empty</title></channel></rss>');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.items).toEqual([]);
    expect(result.data.warnings).toContain("feed_empty");
  });

  it("keeps an unparseable date null and warns", () => {
    const result = parseFeed(
      `<rss><channel><item><title>Job</title><link>https://example.com/x</link><pubDate>not a date</pubDate></item></channel></rss>`,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.items[0]?.publishedAt).toBeNull();
    expect(result.data.warnings).toContain("item_date_unparseable");
  });
});

describe("parseFeed (Atom)", () => {
  it("uses the alternate link, decodes entities and reads published", () => {
    const result = parseFeed(ATOM);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const entry = result.data.items[0];
    expect(entry?.title).toBe("Paid & remote internship");
    expect(entry?.url).toBe("https://example.com/a/1");
    expect(entry?.externalId).toBe("tag:example.com,2026:1");
    expect(entry?.publishedAt).toBe("2026-12-03T05:00:00.000Z");
    expect(entry?.summary).toBe("Short summary of the internship.");
  });
});

describe("parseJsonFeed", () => {
  it("parses a JSON Feed document", () => {
    const body = JSON.stringify({
      version: "https://jsonfeed.org/version/1.1",
      items: [
        {
          id: "1",
          url: "https://example.com/a",
          title: "Website build for a small shop",
          content_text: "Build a five page site.",
          date_published: "2026-12-01T00:00:00Z",
          tags: ["web"],
        },
      ],
    });

    const result = parseJsonFeed(body);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.items[0]?.url).toBe("https://example.com/a");
    expect(result.data.items[0]?.summary).toBe("Build a five page site.");
    expect(result.data.items[0]?.tags).toEqual(["web"]);
  });

  it("accepts a wrapper object with a results array", () => {
    const body = JSON.stringify({
      results: [{ link: "https://example.com/b", position: "Scraper needed" }],
    });
    const result = parseJsonFeed(body);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.items[0]?.title).toBe("Scraper needed");
  });

  it("skips an entry with no title and keeps the rest", () => {
    const body = JSON.stringify({
      items: [
        { url: "https://example.com/untitled" },
        { url: "https://example.com/ok", title: "Valid entry" },
      ],
    });
    const result = parseJsonFeed(body);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.items).toHaveLength(1);
    expect(result.data.warnings).toContain("item_skipped_missing_title");
  });

  it("reads Freelancer budgets, contest prizes and comma-separated tags", () => {
    const projects = JSON.stringify({
      result: {
        projects: [
          {
            title: "Build a small landing page",
            seo_url: "web-design/Build-a-small-landing-page",
            type: "fixed",
            currency: { code: "USD" },
            budget: { minimum: 250, maximum: 750 },
            time_submitted: 1797353778,
          },
          {
            title: "Hourly data entry help",
            seo_url: "data-entry/Hourly-data-entry-help",
            type: "hourly",
            currency: { code: "USD" },
            budget: { minimum: 3, maximum: 8 },
          },
        ],
      },
    });
    const projectResult = parseJsonFeed(projects);
    expect(projectResult.ok).toBe(true);
    if (!projectResult.ok) return;
    expect(projectResult.data.items[0]?.payHint).toEqual({
      min: 250,
      max: 750,
      currency: "USD",
      period: "project",
    });
    expect(projectResult.data.items[1]?.payHint).toEqual({
      min: 3,
      max: 8,
      currency: "USD",
      period: "hour",
    });

    const contests = JSON.stringify({
      result: {
        contests: [
          {
            title: "Logo design contest",
            seo_url: "contest/Logo-design-contest-1.html",
            prize: 500,
            currency: { code: "USD" },
            time_posted: 1797309970,
          },
        ],
      },
    });
    const contestResult = parseJsonFeed(contests);
    expect(contestResult.ok).toBe(true);
    if (!contestResult.ok) return;
    expect(contestResult.data.items[0]?.payHint).toEqual({
      min: 500,
      max: 500,
      currency: "USD",
      period: "project",
    });
    expect(contestResult.data.items[0]?.publishedAt).toBe("2026-12-15T04:46:10.000Z");

    const nomads = JSON.stringify([
      {
        title: "Junior support agent",
        url: "https://www.workingnomads.com/job/go/1/",
        description: "Remote role.",
        tags: "support, remote",
        pub_date: "2026-12-15T04:40:35-05:00",
        location: "Worldwide",
      },
    ]);
    const nomadsResult = parseJsonFeed(nomads);
    expect(nomadsResult.ok).toBe(true);
    if (!nomadsResult.ok) return;
    expect(nomadsResult.data.items[0]?.tags).toEqual(["support", "remote"]);
    expect(nomadsResult.data.items[0]?.publishedAt).toBe("2026-12-15T09:40:35.000Z");
  });

  it("fails on malformed JSON and unsupported shapes", () => {
    const invalid = parseJsonFeed("{not json");
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.error.code).toBe("json_invalid");

    const shape = parseJsonFeed(JSON.stringify({ hello: "world" }));
    expect(shape.ok).toBe(false);
    if (!shape.ok) expect(shape.error.code).toBe("json_shape_unsupported");
  });
});

describe("parseHtmlList", () => {
  const HTML = `
    <html><body>
      <ul>
        <li><a href="/jobs/1">Remote junior developer position</a></li>
        <li><a href="https://other.example/gig">Freelance data entry work from home</a></li>
        <li><a href="/jobs/1">Remote junior developer position</a></li>
        <li><a href="/short">Short</a></li>
        <li><a href="javascript:alert(1)">Malicious javascript link text</a></li>
        <li><a href="#section">Anchor to a section on this page</a></li>
      </ul>
    </body></html>`;

  it("extracts usable anchors, resolves relative URLs and removes duplicates", () => {
    const result = parseHtmlList(HTML, { baseUrl: "https://example.com/list" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.data.items).toHaveLength(2);
    expect(result.data.items[0]?.url).toBe("https://example.com/jobs/1");
    expect(result.data.items[1]?.url).toBe("https://other.example/gig");
    expect(result.data.items[0]?.publishedAt).toBeNull();
    expect(result.data.items[0]?.summary).toBe("");
  });

  it("requires a base URL", () => {
    const result = parseHtmlList(HTML);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("html_list_base_url_required");
  });

  it("warns when nothing usable was found", () => {
    const result = parseHtmlList("<p>No links</p>", { baseUrl: "https://example.com/" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.items).toEqual([]);
    expect(result.data.warnings).toContain("no_links_found");
  });
});
