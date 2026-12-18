import { describe, expect, it } from "vitest";

import { buildNewsBlocks, buildNewsDigest } from "./news-briefing";
import { renderBlocks } from "./render";

/**
 * News digest rendering: two big groups with subtopics, linked headline,
 * summary, source line, per-subtopic cap, same-day story suppression, and the
 * legacy v1 layout kept for old briefs.
 */

function cluster(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const base: Record<string, unknown> = {
    storyKey: "story-1",
    rank: 1,
    topic: "business",
    topicGroup: "nepali",
    headline: "Nepal budget passes parliament",
    headlineEn: "Nepal budget passes parliament",
    headlineNe: null,
    summaryEn: "Parliament passed the budget on Thursday.",
    summaryNe: null,
    publisher: "Kantipur",
    sourceUrl: "https://example.com/news/1",
    sources: ["Kantipur"],
    leadItemId: "11111111-1111-4111-8111-111111111111",
    itemIds: ["11111111-1111-4111-8111-111111111111"],
  };
  const merged = { ...base, ...overrides };
  if (overrides.headline !== undefined && overrides.headlineEn === undefined) {
    merged.headlineEn = overrides.headline;
  }
  return merged;
}

describe("buildNewsDigest v2", () => {
  it("renders group title, subtopic title, linked headline, summary, then source line", () => {
    const html = renderBlocks(
      buildNewsBlocks({ version: 2, clusters: [cluster()] }),
    );

    const groupIndex = html.indexOf("NEPALI NEWS");
    const topicIndex = html.indexOf("Business");
    const linkIndex = html.indexOf('<a href="https://example.com/news/1">Nepal budget passes parliament</a>');
    const summaryIndex = html.indexOf("Parliament passed the budget on Thursday.");
    const sourceIndex = html.indexOf("Source: Kantipur");

    expect(groupIndex).toBeGreaterThanOrEqual(0);
    expect(topicIndex).toBeGreaterThan(groupIndex);
    expect(linkIndex).toBeGreaterThan(topicIndex);
    expect(summaryIndex).toBeGreaterThan(linkIndex);
    expect(sourceIndex).toBeGreaterThan(summaryIndex);
  });

  it("puts NEPALI NEWS first, INTERNATIONAL NEWS next, and skips empty groups and topics", () => {
    const blocks = buildNewsBlocks({
      version: 2,
      clusters: [
        cluster({ storyKey: "int-war", rank: 1, topic: "war", topicGroup: "international", headline: "Ceasefire holds", sources: ["BBC", "Al Jazeera"] }),
        cluster({ storyKey: "np-biz", rank: 2, topic: "business", topicGroup: "nepali", headline: "Budget passed" }),
      ],
    });
    const html = renderBlocks(blocks);

    expect(html.indexOf("NEPALI NEWS")).toBeGreaterThanOrEqual(0);
    expect(html.indexOf("NEPALI NEWS")).toBeLessThan(html.indexOf("INTERNATIONAL NEWS"));
    expect(html.indexOf("Budget passed")).toBeLessThan(html.indexOf("Ceasefire holds"));
    expect(html).toContain("Source: BBC, Al Jazeera");
    // No empty Sports topic or empty other headings.
    expect(html).not.toContain("Sports");
    expect(html).not.toContain("Other");
  });

  it("caps each subtopic at 5 stories and keeps the highest-ranked ones", () => {
    const clusters = Array.from({ length: 7 }, (_, index) =>
      cluster({
        storyKey: `story-${index + 1}`,
        rank: index + 1,
        headline: `Budget story ${index + 1}`,
      }),
    );
    const digest = buildNewsDigest({ version: 2, clusters });

    expect(digest.storyCount).toBe(5);
    expect(digest.itemIds).toHaveLength(5);
    const html = renderBlocks(digest.blocks);
    expect(html).toContain("Budget story 1");
    expect(html).toContain("Budget story 5");
    expect(html).not.toContain("Budget story 6");
    expect(html).not.toContain("Budget story 7");
  });

  it("skips every story whose item was already sent earlier today", () => {
    const clusters = [
      cluster({ storyKey: "a", itemIds: ["item-a"], leadItemId: "item-a", headline: "Story A" }),
      cluster({ storyKey: "b", itemIds: ["item-b"], leadItemId: "item-b", headline: "Story B" }),
    ];

    const digest = buildNewsDigest(
      { version: 2, clusters },
      { excludeItemIds: ["item-a"] },
    );

    expect(digest.storyCount).toBe(1);
    expect(digest.itemIds).toEqual(["item-b"]);
    const html = renderBlocks(digest.blocks);
    expect(html).not.toContain("Story A");
    expect(html).toContain("Story B");
  });

  it("says so when no new stories remain", () => {
    const digest = buildNewsDigest(
      { version: 2, clusters: [cluster({ itemIds: ["item-a"], leadItemId: "item-a" })] },
      { excludeItemIds: ["item-a"] },
    );
    expect(digest.storyCount).toBe(0);
    expect(renderBlocks(digest.blocks)).toContain("No new stories for this digest.");
  });

  it("sends a story with an unknown subtopic to Other instead of dropping it", () => {
    const html = renderBlocks(
      buildNewsBlocks({
        version: 2,
        clusters: [cluster({ topic: "education", topicGroup: "international", headline: "School result" })],
      }),
    );
    expect(html).toContain("INTERNATIONAL NEWS");
    expect(html).toContain("Other");
    expect(html).toContain("School result");
  });
});

describe("buildNewsDigest v1 compatibility", () => {
  it("keeps rendering an old flat brief without topic fields", () => {
    const html = renderBlocks(
      buildNewsBlocks({
        clusters: [
          {
            headline: "Old brief story",
            summaryEn: "Old summary.",
            publisher: "Kantipur",
            sourceUrl: "https://example.com/old",
          },
        ],
      }),
    );

    expect(html).toContain("Daily news digest");
    expect(html).toContain("Old brief story");
    expect(html).toContain("Old summary.");
    expect(html).toContain("Kantipur");
    expect(html).not.toContain("NEPALI NEWS");
  });
});
