import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHttpClient, type HttpClient } from "./client";
import { createDomainRateLimiter } from "./rate-limit";

/**
 * Integration tests against a local HTTP server. Loopback is enabled only via the
 * explicit test hook; the default client must still refuse it.
 */

let server: ReturnType<typeof createServer>;
let port = 0;
let client: HttpClient;

const FEED = '<?xml version="1.0"?><rss version="2.0"><channel><item><title>Hello</title></item></channel></rss>';

function handler(request: IncomingMessage, response: ServerResponse): void {
  const url = new URL(request.url ?? "/", `http://127.0.0.1:${port}`);

  switch (url.pathname) {
    case "/feed":
      response.writeHead(200, { "content-type": "text/xml; charset=utf-8", etag: '"v1"' });
      response.end(FEED);
      return;
    case "/json":
      response.writeHead(200, { "content-type": "application/json" });
      response.end('{"items":[]}');
      return;
    case "/redirect":
      response.writeHead(302, { location: "/feed" });
      response.end();
      return;
    case "/redirect-private":
      response.writeHead(302, { location: "http://169.254.169.254/latest/meta-data/" });
      response.end();
      return;
    case "/loop1":
      response.writeHead(302, { location: "/loop2" });
      response.end();
      return;
    case "/loop2":
      response.writeHead(302, { location: "/loop3" });
      response.end();
      return;
    case "/loop3":
      response.writeHead(302, { location: "/loop4" });
      response.end();
      return;
    case "/loop4":
      response.writeHead(302, { location: "/feed" });
      response.end();
      return;
    case "/big":
      response.writeHead(200, { "content-type": "text/plain" });
      response.end("x".repeat(5_000));
      return;
    case "/binary":
      response.writeHead(200, { "content-type": "application/octet-stream" });
      response.end("binary");
      return;
    case "/error":
      response.writeHead(503, { "content-type": "text/plain", "retry-after": "2" });
      response.end("unavailable");
      return;
    case "/conditional":
      if (request.headers["if-none-match"] === '"v1"') {
        response.writeHead(304);
        response.end();
        return;
      }
      response.writeHead(200, { "content-type": "text/plain", etag: '"v1"' });
      response.end("body");
      return;
    case "/slow":
      // Intentionally never responds; the client timeout must fire.
      return;
    default:
      response.writeHead(404, { "content-type": "text/plain" });
      response.end("not found");
  }
}

beforeAll(async () => {
  server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (typeof address === "object" && address) port = address.port;
  client = createHttpClient({
    allowLoopback: true,
    limiter: createDomainRateLimiter({ maxRequests: 100, windowMs: 1_000 }),
    timeoutMs: 2_000,
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("createHttpClient", () => {
  it("fetches a feed and reports metadata", async () => {
    const response = await client.get(`http://127.0.0.1:${port}/feed`);
    expect(response.ok).toBe(true);
    if (!response.ok) return;
    expect(response.data.status).toBe(200);
    expect(response.data.body).toContain("<title>Hello</title>");
    expect(response.data.contentType).toBe("text/xml");
    expect(response.data.etag).toBe('"v1"');
    expect(response.data.bytes).toBeGreaterThan(0);
    expect(response.data.notModified).toBe(false);
  });

  it("accepts a plain application/json response", async () => {
    const response = await client.get(`http://127.0.0.1:${port}/json`);
    expect(response.ok).toBe(true);
    if (!response.ok) return;
    expect(response.data.contentType).toBe("application/json");
    expect(response.data.body).toBe('{"items":[]}');
  });

  it("refuses a loopback target unless the test hook is on", async () => {
    const strict = createHttpClient();
    const response = await strict.get(`http://127.0.0.1:${port}/feed`);
    expect(response.ok).toBe(false);
    if (response.ok) return;
    expect(response.error.code).toBe("blocked_address");
  });

  it("follows a redirect to a public-equivalent target and records it", async () => {
    const response = await client.get(`http://127.0.0.1:${port}/redirect`);
    expect(response.ok).toBe(true);
    if (!response.ok) return;
    expect(response.data.redirects).toHaveLength(1);
    expect(response.data.finalUrl).toContain("/feed");
  });

  it("refuses a redirect that points at a private address", async () => {
    const response = await client.get(`http://127.0.0.1:${port}/redirect-private`);
    expect(response.ok).toBe(false);
    if (response.ok) return;
    expect(response.error.code).toBe("blocked_address");
  });

  it("stops after three redirects", async () => {
    const response = await client.get(`http://127.0.0.1:${port}/loop1`);
    expect(response.ok).toBe(false);
    if (response.ok) return;
    expect(response.error.code).toBe("too_many_redirects");
  });

  it("enforces the response size cap while streaming", async () => {
    const response = await client.get(`http://127.0.0.1:${port}/big`, { maxBytes: 1_024 });
    expect(response.ok).toBe(false);
    if (response.ok) return;
    expect(response.error.code).toBe("response_too_large");
  });

  it("rejects a non-textual content type", async () => {
    const response = await client.get(`http://127.0.0.1:${port}/binary`);
    expect(response.ok).toBe(false);
    if (response.ok) return;
    expect(response.error.code).toBe("unsupported_content_type");
  });

  it("reports retryable HTTP failures with status and Retry-After", async () => {
    const response = await client.get(`http://127.0.0.1:${port}/error`);
    expect(response.ok).toBe(false);
    if (response.ok) return;
    expect(response.error.code).toBe("http_status");
    expect(response.error.status).toBe(503);
    expect(response.error.retryable).toBe(true);
    expect(response.error.retryAfterMs).toBe(2_000);
  });

  it("does not treat a missing page as a success", async () => {
    const response = await client.get(`http://127.0.0.1:${port}/missing`);
    expect(response.ok).toBe(false);
    if (response.ok) return;
    expect(response.error.status).toBe(404);
    expect(response.error.retryable).toBe(false);
  });

  it("honours conditional requests", async () => {
    const first = await client.get(`http://127.0.0.1:${port}/conditional`);
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    const second = await client.get(`http://127.0.0.1:${port}/conditional`, {
      conditional: { etag: first.data.etag },
    });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.data.notModified).toBe(true);
    expect(second.data.body).toBe("");
  });

  it("times out an unresponsive server without hanging the run", async () => {
    const response = await client.get(`http://127.0.0.1:${port}/slow`, { timeoutMs: 150 });
    expect(response.ok).toBe(false);
    if (response.ok) return;
    expect(response.error.code).toBe("timeout");
    expect(response.error.retryable).toBe(true);
  });

  it("enforces the per-domain request budget", async () => {
    const limited = createHttpClient({
      allowLoopback: true,
      limiter: createDomainRateLimiter({ maxRequests: 2, windowMs: 60_000 }),
    });

    const first = await limited.get(`http://127.0.0.1:${port}/feed`);
    const second = await limited.get(`http://127.0.0.1:${port}/feed`);
    const third = await limited.get(`http://127.0.0.1:${port}/feed`);

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(third.ok).toBe(false);
    if (third.ok) return;
    expect(third.error.code).toBe("domain_rate_limited");
    expect(third.error.retryAfterMs).toBeGreaterThan(0);
  });

  it("aborts on the caller's signal", async () => {
    const controller = new AbortController();
    const pending = client.get(`http://127.0.0.1:${port}/slow`, {
      timeoutMs: 5_000,
      signal: controller.signal,
    });
    controller.abort();
    const response = await pending;
    expect(response.ok).toBe(false);
    if (response.ok) return;
    expect(response.error.code).toBe("aborted");
  });
});

describe("DNS-rebinding resistance", () => {
  it("connects to the validated address even when the resolver changes its answer", async () => {
    let lookups = 0;
    const answers = [["127.0.0.1"], ["10.0.0.1"]];

    const rebinding = createHttpClient({
      allowLoopback: true,
      timeoutMs: 2_000,
      lookup: async () => {
        const answer = answers[Math.min(lookups, answers.length - 1)] ?? [];
        lookups += 1;
        return answer;
      },
    });

    // The name resolved to a validated (test-hook) loopback address. The socket
    // is pinned to it, so the second answer — a private address — never matters
    // for this request.
    const first = await rebinding.get(`http://tunnel.test:${port}/feed`);
    expect(first.ok).toBe(true);
    if (first.ok) expect(first.data.body).toContain("<title>Hello</title>");
    expect(lookups).toBe(1);

    // A later request re-validates and refuses the rebound private answer.
    const second = await rebinding.get(`http://tunnel.test:${port}/feed`);
    expect(second.ok).toBe(false);
    if (second.ok) return;
    expect(second.error.code).toBe("blocked_address");
    expect(lookups).toBe(2);
  });

  it("does not resolve the hostname again between validation and connection", async () => {
    let lookups = 0;
    const counting = createHttpClient({
      allowLoopback: true,
      timeoutMs: 2_000,
      lookup: async () => {
        lookups += 1;
        return ["127.0.0.1"];
      },
    });

    const response = await counting.get(`http://pinned.test:${port}/feed`);
    expect(response.ok).toBe(true);
    // Exactly one resolution: the connection itself is pinned, so a second DNS
    // answer can never be substituted after the check.
    expect(lookups).toBe(1);
  });
});
