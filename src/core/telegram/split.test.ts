import { describe, expect, it } from "vitest";

import { buildBriefingBlocks } from "./briefing";
import type { RenderBlock } from "./render";
import { SAFE_MESSAGE_LIMIT, TELEGRAM_MAX_MESSAGE, splitBlocks } from "./split";
import { makeEntry, TEST_NOW } from "./testing";

function balanced(html: string): boolean {
  const opens = html.match(/<b>/g)?.length ?? 0;
  const closes = html.match(/<\/b>/g)?.length ?? 0;
  return opens === closes;
}

describe("message splitting", () => {
  it("keeps a short message as one part without a marker", () => {
    const parts = splitBlocks([{ kind: "paragraph", text: "hello" }]);
    expect(parts).toEqual(["hello"]);
  });

  it("splits a long briefing into parts that are all within Telegram's limit", () => {
    const entries = Array.from({ length: 6 }, (_, index) =>
      makeEntry({
        item: {
          title: `Opportunity ${index + 1}`,
          summary: "A description that is long enough to matter. ".repeat(12),
        },
      }),
    );

    const blocks = buildBriefingBlocks({ module: "earning", now: TEST_NOW, entries });
    const parts = splitBlocks(blocks);

    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) {
      expect(part.length).toBeLessThanOrEqual(TELEGRAM_MAX_MESSAGE);
      expect(balanced(part)).toBe(true);
    }
  });

  it("annotates every part with its position when there is more than one", () => {
    const entries = Array.from({ length: 6 }, (_, index) =>
      makeEntry({ item: { title: `Opportunity ${index + 1}`, summary: "word ".repeat(120) } }),
    );

    const parts = splitBlocks(buildBriefingBlocks({ module: "earning", now: TEST_NOW, entries }));
    const total = parts.length;

    parts.forEach((part, index) => {
      expect(part).toContain(`<i>(${index + 1}/${total})</i>`);
    });
  });

  it("never breaks a tag when one block alone exceeds the limit", () => {
    const huge: RenderBlock = {
      kind: "item",
      title: "Huge item",
      url: "https://example.com/huge",
      lines: Array.from({ length: 200 }, () => "line of escaped text & more"),
    };

    const parts = splitBlocks([huge], { limit: 300 });

    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) {
      expect(part.length).toBeLessThanOrEqual(TELEGRAM_MAX_MESSAGE);
      expect(balanced(part)).toBe(true);
      expect(part).not.toMatch(/&[a-z]*(?![a-z]*;)/);
    }
  });

  it("hard-cuts a single line that is longer than the limit", () => {
    const parts = splitBlocks(
      [{ kind: "paragraph", text: `${"x".repeat(1_000)}` }],
      { limit: 200, annotateParts: false },
    );

    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) expect(part.length).toBeLessThanOrEqual(200);
  });

  it("preserves item order across parts", () => {
    const entries = ["Alpha", "Beta", "Gamma", "Delta", "Epsilon"].map((name) =>
      makeEntry({ item: { title: name, summary: "filler ".repeat(80) } }),
    );

    const parts = splitBlocks(
      buildBriefingBlocks({ module: "earning", now: TEST_NOW, entries }),
    );
    const joined = parts.join("\n");

    const positions = ["Alpha", "Beta", "Gamma", "Delta", "Epsilon"].map((name) =>
      joined.indexOf(name),
    );
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });

  it("labels every part with a repeated digest header within the limit", () => {
    const entries = Array.from({ length: 12 }, (_, index) =>
      makeEntry({ item: { title: `Opportunity ${index + 1}`, summary: "word ".repeat(120) } }),
    );
    const parts = splitBlocks(buildBriefingBlocks({ module: "earning", now: TEST_NOW, entries }), {
      partHeader: (index, total) => `Earning opportunities — part ${index + 1} of ${total}`,
    });

    expect(parts.length).toBeGreaterThan(1);
    parts.forEach((part, index) => {
      expect(part).toContain(
        `<i>Earning opportunities — part ${index + 1} of ${parts.length}</i>`,
      );
      expect(part.length).toBeLessThanOrEqual(TELEGRAM_MAX_MESSAGE);
      expect(balanced(part)).toBe(true);
    });
  });

  it("uses a budget below Telegram's hard limit by default", () => {
    expect(SAFE_MESSAGE_LIMIT).toBeLessThan(TELEGRAM_MAX_MESSAGE);
  });

  it("repeats the group and subtopic title when a subtopic crosses into a new part", () => {
    const blocks: RenderBlock[] = [
      { kind: "groupHeading", text: "NEPALI NEWS" },
      { kind: "topicHeading", text: "Business" },
      ...Array.from({ length: 4 }, (_, index) => ({
        kind: "item" as const,
        title: `Story ${index + 1}`,
        url: null,
        lines: ["word ".repeat(60)],
      })),
    ];

    const parts = splitBlocks(blocks, { limit: 400 });

    expect(parts.length).toBeGreaterThan(1);
    expect(parts[0]).toContain("<b>NEPALI NEWS</b>");
    for (const part of parts.slice(1)) {
      expect(part).toContain("<b>NEPALI NEWS</b>\n<b>Business</b>");
      expect(part.length).toBeLessThanOrEqual(TELEGRAM_MAX_MESSAGE);
    }
  });
});
