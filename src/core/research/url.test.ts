import { describe, expect, it } from "vitest";
import { canonicalizeUrl, contentIdentity, summaryFrom, urlIdentity } from "./url";

function canonical(raw: string): string {
  const result = canonicalizeUrl(raw);
  if (!result.ok) throw new Error(`expected ${raw} to canonicalise: ${result.error.code}`);
  return result.data.canonicalUrl;
}

describe("canonicalizeUrl", () => {
  it("normalises host case, default ports, fragments and trailing slashes", () => {
    expect(canonical("HTTPS://Example.COM:443/Jobs/Apply/?b=2#top")).toBe(
      "https://example.com/Jobs/Apply?b=2",
    );
    expect(canonical("http://example.com:80")).toBe("http://example.com/");
  });

  it("drops tracking parameters and keeps meaningful ones", () => {
    const url = canonical(
      "https://example.com/gig?utm_source=telegram&utm_campaign=x&fbclid=abc&gclid=1&role=backend&ref=friend",
    );
    expect(url).toContain("role=backend");
    expect(url).toContain("ref=friend");
    expect(url).not.toContain("utm_");
    expect(url).not.toContain("fbclid");
  });

  it("sorts query parameters so order does not create a second identity", () => {
    expect(canonical("https://example.com/x?b=2&a=1")).toBe(
      canonical("https://example.com/x?a=1&b=2"),
    );
    expect(urlIdentity(canonical("https://example.com/x?b=2&a=1"))).toBe(
      urlIdentity(canonical("https://example.com/x?a=1&b=2")),
    );
  });

  it("treats the same posting with different campaign tags as one identity", () => {
    const a = canonicalizeUrl("https://example.com/job/42");
    const b = canonicalizeUrl("https://example.com/job/42?utm_source=facebook&utm_medium=social");
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(urlIdentity(a.data.canonicalUrl)).toBe(urlIdentity(b.data.canonicalUrl));
    expect(urlIdentity(a.data.canonicalUrl)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("rejects empty, relative, non-http and credential-bearing URLs", () => {
    expect(canonicalizeUrl("").ok).toBe(false);
    expect(canonicalizeUrl("/relative/path").ok).toBe(false);
    expect(canonicalizeUrl("javascript:alert(1)").ok).toBe(false);
    expect(canonicalizeUrl("ftp://example.com/file").ok).toBe(false);
    expect(canonicalizeUrl("https://user:pass@example.com/").ok).toBe(false);
    expect(canonicalizeUrl("not a url").ok).toBe(false);
  });

  it("keeps distinct paths distinct", () => {
    expect(urlIdentity(canonical("https://example.com/job/1"))).not.toBe(
      urlIdentity(canonical("https://example.com/job/2")),
    );
  });
});

describe("contentIdentity", () => {
  it("is stable for the same title, summary and date", () => {
    const first = contentIdentity({ title: "Bug fix", summary: "Small fix", publishedAt: "2026-12-01T00:00:00.000Z" });
    const second = contentIdentity({
      title: "  Bug   fix ",
      summary: "Small fix",
      publishedAt: "2026-12-01T00:00:00.000Z",
    });
    expect(first).toBe(second);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
  });

  it("differs when the content differs", () => {
    expect(contentIdentity({ title: "A" })).not.toBe(contentIdentity({ title: "B" }));
  });

  it("preserves Devanagari in the identity source", () => {
    const a = contentIdentity({ title: "नायब सुब्बा प्रश्न" });
    const b = contentIdentity({ title: "नायब सुब्बा प्रश्न" });
    expect(a).toBe(b);
  });
});

describe("summaryFrom", () => {
  it("uses the source summary and never invents text", () => {
    expect(summaryFrom({ summary: "First line. Second line.", content: null, fallbackTitle: "T" })).toBe(
      "First line. Second line.",
    );
    expect(summaryFrom({ summary: null, content: null, fallbackTitle: "Only title" })).toBe(
      "Only title",
    );
    expect(summaryFrom({ summary: "", content: "Body copy here.", fallbackTitle: "T" })).toBe(
      "Body copy here.",
    );
  });
});
