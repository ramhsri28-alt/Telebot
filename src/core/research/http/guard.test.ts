import { describe, expect, it } from "vitest";
import {
  addressRecord,
  assertFetchableUrl,
  assertResolvedAddressesPublic,
  createPinnedLookup,
  isBlockedHostname,
  isBlockedIp,
  type PinnedLookupCallback,
} from "./guard";

function rejection(raw: string, options?: Parameters<typeof assertFetchableUrl>[1]): string {
  const result = assertFetchableUrl(raw, options);
  return result.ok ? "allowed" : result.error.code;
}

describe("assertFetchableUrl — malicious targets", () => {
  it.each([
    ["http://127.0.0.1/"],
    ["http://127.0.0.2:80/admin"],
    ["http://10.0.0.5/"],
    ["http://172.16.4.4/"],
    ["http://192.168.1.1/"],
    ["http://169.254.169.254/latest/meta-data/"],
    ["http://0.0.0.0/"],
    ["http://[::1]/"],
    ["http://[fd00::1]/"],
    ["http://[fe80::1]/"],
    ["http://[::ffff:127.0.0.1]/"],
  ])("blocks %s", (url) => {
    expect(rejection(url)).toBe("blocked_address");
  });

  it("blocks decimal and octal IPv4 forms the URL parser normalises", () => {
    expect(rejection("http://2130706433/")).toBe("blocked_address");
    expect(rejection("http://0x7f000001/")).toBe("blocked_address");
  });

  it("blocks localhost, metadata and intranet hostnames", () => {
    expect(rejection("http://localhost/")).toBe("blocked_hostname");
    expect(rejection("http://api.localhost/")).toBe("blocked_hostname");
    expect(rejection("http://printer.local/")).toBe("blocked_hostname");
    expect(rejection("http://metadata.google.internal/computeMetadata/v1/")).toBe("blocked_hostname");
    expect(rejection("http://intranet/")).toBe("blocked_hostname");
  });

  it("rejects non-http schemes, credentials and unusual ports", () => {
    expect(rejection("ftp://example.com/feed.xml")).toBe("url_scheme_not_allowed");
    expect(rejection("javascript:alert(1)")).toBe("url_scheme_not_allowed");
    expect(rejection("https://user:secret@example.com/")).toBe("url_has_credentials");
    expect(rejection("http://example.com:8080/feed")).toBe("url_port_not_allowed");
  });

  it("allows normal public https URLs", () => {
    expect(rejection("https://example.com/jobs?page=2")).toBe("allowed");
    expect(rejection("http://rss.nytimes.com/services/xml/rss/nyt/World.xml")).toBe("allowed");
  });

  it("permits loopback only for the explicit test hook, never private metadata", () => {
    expect(rejection("http://127.0.0.1:4321/feed", { allowLoopback: true })).toBe("allowed");
    expect(rejection("http://169.254.169.254/latest/meta-data/", { allowLoopback: true })).toBe(
      "blocked_address",
    );
    expect(rejection("http://10.1.2.3/", { allowLoopback: true })).toBe("blocked_address");
  });

  it("honours an explicit port allow-list", () => {
    expect(rejection("http://example.com:8080/feed", { allowedPorts: [80, 443, 8080] })).toBe(
      "allowed",
    );
  });
});

describe("address checks", () => {
  it("classifies blocked and public addresses", () => {
    expect(isBlockedIp("10.1.1.1")).toBe(true);
    expect(isBlockedIp("100.64.0.1")).toBe(true);
    expect(isBlockedIp("198.18.0.1")).toBe(true);
    expect(isBlockedIp("203.0.113.9")).toBe(true);
    expect(isBlockedIp("8.8.8.8")).toBe(false);
    expect(isBlockedIp("1.1.1.1")).toBe(false);
    expect(isBlockedIp("not-an-ip")).toBe(true);
  });

  it("treats malformed hostnames as blocked", () => {
    expect(isBlockedHostname("localhost")).toBe(true);
    expect(isBlockedHostname("example.com")).toBe(false);
  });

  it("refuses a host that resolves to any private address", async () => {
    const mixed = await assertResolvedAddressesPublic(["93.184.216.34", "127.0.0.1"]);
    expect(mixed.ok).toBe(false);
    if (mixed.ok) return;
    expect(mixed.error.code).toBe("blocked_address");

    const empty = await assertResolvedAddressesPublic([]);
    expect(empty.ok).toBe(false);

    const good = await assertResolvedAddressesPublic(["93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946"]);
    expect(good.ok).toBe(true);
  });

  it("admits loopback results only through the explicit test hook", async () => {
    const strict = await assertResolvedAddressesPublic(["127.0.0.1"]);
    expect(strict.ok).toBe(false);

    const testOnly = await assertResolvedAddressesPublic(["127.0.0.1"], { allowLoopback: true });
    expect(testOnly.ok).toBe(true);

    // A private address is never admitted, hook or not.
    const privateRange = await assertResolvedAddressesPublic(["10.0.0.5"], { allowLoopback: true });
    expect(privateRange.ok).toBe(false);
  });
});

describe("connection-time address pinning", () => {
  function resolve(
    lookup: ReturnType<typeof createPinnedLookup>,
    options: { all?: boolean } = {},
  ): { address: unknown; family?: number; error: unknown } {
    let captured: { address: unknown; family?: number; error: unknown } = {
      address: null,
      error: null,
    };
    const callback: PinnedLookupCallback = (error, address, family) => {
      captured = { address, family, error };
    };
    lookup("example.com", options, callback);
    return captured;
  }

  it("classifies addresses", () => {
    expect(addressRecord("93.184.216.34")).toEqual({ address: "93.184.216.34", family: 4 });
    expect(addressRecord("2606:2800:220:1:248:1893:25c8:1946")).toMatchObject({ family: 6 });
    expect(addressRecord("example.com")).toBeNull();
  });

  it("answers with the validated address and never resolves the name again", () => {
    const lookup = createPinnedLookup([{ address: "93.184.216.34", family: 4 }]);

    const first = resolve(lookup);
    const second = resolve(lookup);

    expect(first.error).toBeNull();
    expect(first).toMatchObject({ address: "93.184.216.34", family: 4 });
    // A rebinding resolver would answer differently the second time; a pinned
    // lookup cannot, because it holds no resolver at all.
    expect(second).toMatchObject({ address: "93.184.216.34", family: 4 });
  });

  it("returns the whole validated list when Node asks for every address", () => {
    const lookup = createPinnedLookup([
      { address: "93.184.216.34", family: 4 },
      { address: "2606:2800:220:1:248:1893:25c8:1946", family: 6 },
    ]);

    const all = resolve(lookup, { all: true });
    expect(Array.isArray(all.address)).toBe(true);
    expect(all.address).toHaveLength(2);
  });

  it("drops any non-public address before pinning", () => {
    const lookup = createPinnedLookup([
      { address: "10.0.0.5", family: 4 },
      { address: "93.184.216.34", family: 4 },
    ]);
    expect(resolve(lookup)).toMatchObject({ address: "93.184.216.34" });
  });

  it("refuses to connect when nothing was validated", () => {
    const lookup = createPinnedLookup([]);
    const result = resolve(lookup);
    expect(result.error).toBeInstanceOf(Error);
    expect((result.error as { code?: string }).code).toBe("ENOTFOUND");
  });
});
