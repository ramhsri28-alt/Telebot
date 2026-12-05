import { describe, expect, it } from "vitest";

import {
  ELIGIBILITY_LABELS,
  buildBriefingBlocks,
  buildNoDataBlocks,
  parseVerdicts,
} from "./briefing";
import { itemBlock, paragraph, renderBlock, renderBlocks } from "./render";
import { makeEntry, makeVerdicts, TEST_NOW } from "./testing";

function briefingText(entries: Parameters<typeof buildBriefingBlocks>[0]["entries"]): string {
  return renderBlocks(buildBriefingBlocks({ module: "earning", now: TEST_NOW, entries }));
}

describe("HTML rendering", () => {
  it("escapes every interpolated value", () => {
    const rendered = renderBlock(itemBlock({
      title: "<b>free money</b> & prizes",
      lines: ["a < b & c > d", 'quote "x"'],
    }));

    expect(rendered).toContain("&lt;b&gt;free money&lt;/b&gt; &amp; prizes");
    expect(rendered).toContain("a &lt; b &amp; c &gt; d");
    expect(rendered).toContain("&quot;x&quot;");
    expect(rendered).not.toContain("<b>free money</b>");
  });

  it("only links http(s) URLs and refuses javascript:, data: and credentials", () => {
    expect(renderBlock(itemBlock({ title: "ok", url: "https://example.com/a" }))).toContain(
      '<a href="https://example.com/a">',
    );
    expect(renderBlock(itemBlock({ title: "ok", url: "http://example.com/a" }))).toContain("<a href=");

    for (const bad of [
      "javascript:alert(1)",
      "data:text/html,<b>x</b>",
      "file:///etc/passwd",
      "https://user:pass@example.com/",
    ]) {
      const rendered = renderBlock(itemBlock({ title: "no link", url: bad }));
      expect(rendered).not.toContain("<a href=");
      expect(rendered).toContain("<b>no link</b>");
    }
  });

  it("keeps Devanagari intact through rendering", () => {
    const rendered = renderBlock(paragraph("पाइथन डेभलपर — रु २५,०००"));
    expect(rendered).toContain("पाइथन डेभलपर — रु २५,०००");
  });
});

describe("daily briefing", () => {
  it("shows all nine required fields for an opportunity", () => {
    const text = briefingText([
      makeEntry({
        item: {
          title: "Junior web developer",
          summary: "Build a small marketing site.",
          url: "https://jobs.example.com/1",
          canonical_url: "https://jobs.example.com/1",
          deadline: "2026-12-20",
        },
        detail: {
          pay_min: 25000,
          pay_max: 40000,
          currency: "NPR",
          pay_period: "project",
          deadline: "2026-12-20",
        },
      }),
    ]);

    expect(text).toContain("1. Junior web developer"); // 1 title
    expect(text).toContain("Build a small marketing site."); // 2 description
    expect(text).toContain("Pay: NPR 25,000–40,000 / project (as stated)"); // 3 pay
    expect(text).toContain("Age: pass"); // 4 age
    expect(text).toContain("Nepal: pass"); // 5 country
    expect(text).toContain("Payout: pass"); // 6 payout
    expect(text).toContain("Deadline: 2026-12-20"); // 7 deadline
    expect(text).toContain("Apply: https://jobs.example.com/1"); // 8 URL
    expect(text).toContain("Source: Example Jobs"); // 9 source
    expect(text).toContain("verification:"); // 9 verification status
  });

  it("labels eligibility with the four required classifications", () => {
    const text = briefingText([
      makeEntry({ membership: { eligibility_status: "directly_eligible" } }),
      makeEntry({ membership: { eligibility_status: "guardian_permitted" } }),
    ]);

    expect(text).toContain(`Eligibility: ${ELIGIBILITY_LABELS.directly_eligible}`);
    expect(text).toContain("Eligibility: Guardian involvement permitted");
  });

  it("never claims eligibility when a gate was not recorded", () => {
    const text = briefingText([
      makeEntry({
        membership: {
          eligibility_status: "needs_confirmation",
          eligibility_verdicts: [{ gate: "country", verdict: "unknown", reason: "No country scope stated" }],
        },
      }),
    ]);

    expect(text).toContain("Eligibility: Needs confirmation");
    expect(text).toContain("Age: not recorded — needs confirmation");
    expect(text).toContain("Payout: not recorded — needs confirmation");
    expect(text).not.toContain("Directly eligible");
  });

  it("says when pay is not stated instead of showing a number", () => {
    const text = briefingText([
      makeEntry({ detail: { pay_min: null, pay_max: null, currency: null, pay_period: null } }),
    ]);
    expect(text).toContain("Pay: not stated by the source (unverified)");
  });

  it("produces a clear, complete message when nothing qualified", () => {
    const text = briefingText([]);

    expect(text).toContain("No qualified opportunities today.");
    expect(text).toContain("nothing is invented or padded");
    expect(text).toContain("2026-12-05");
  });

  it("explains a short list instead of padding it", () => {
    const text = briefingText([makeEntry({}), makeEntry({})]);

    expect(text).toContain("2 qualified opportunities");
    expect(text).toContain("Only 2 met every requirement today");
    expect(text).toContain("Nothing was added to reach the target");
  });

  it("marks a partial run inside the briefing", () => {
    const text = renderBlocks(
      buildBriefingBlocks({
        module: "earning",
        now: TEST_NOW,
        entries: [makeEntry({})],
        degraded: "1 of 4 sources failed.",
      }),
    );
    expect(text).toContain("Partial data — 1 of 4 sources failed.");
  });

  it("explains that nothing is stored yet rather than inventing a list", () => {
    const text = renderBlocks(buildNoDataBlocks({ now: TEST_NOW, module: "earning" }));
    expect(text).toContain("No opportunities are stored yet.");
    expect(text).toContain("never invents an opportunity");
  });
});

describe("verdict parsing", () => {
  it("drops malformed entries instead of trusting them", () => {
    const parsed = parseVerdicts([
      { gate: "age", verdict: "pass", reason: "ok" },
      { gate: "salary", verdict: "pass", reason: "not a gate" },
      { gate: "country", verdict: "maybe", reason: "not a verdict" },
      null,
      "nonsense",
      { gate: "payment", verdict: "unknown", reason: 42 },
    ]);

    expect(parsed).toHaveLength(2);
    expect(parsed.map((verdict) => verdict.gate)).toEqual(["age", "payment"]);
    expect(parsed[1]?.reason).toBe("");
  });

  it("accepts the verdict shape the eligibility kernel produces", () => {
    expect(parseVerdicts(makeVerdicts())).toHaveLength(3);
  });
});
