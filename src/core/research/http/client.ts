import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import type { LookupFunction } from "node:net";
import { Readable } from "node:stream";

import { err, fail, ok, type Result } from "@/shared/types/result";
import {
  MAX_REDIRECTS,
  addressRecord,
  assertFetchableUrl,
  assertResolvedAddressesPublic,
  createPinnedLookup,
  type AddressLookup,
  type AddressRecord,
  type UrlGuardOptions,
} from "./guard";
import { createDomainRateLimiter, type DomainRateLimiter } from "./rate-limit";

/**
 * The only HTTP client in the project.
 *
 * Every hop is validated before it is requested:
 *   1. scheme/port/credentials/hostname checks (`assertFetchableUrl`),
 *   2. DNS resolution checked for private addresses,
 *   3. a per-domain rate-limit slot is taken,
 *   4. the response is read through a connection **pinned to the validated
 *      address**.
 *
 * Step 4 is what closes the DNS-rebinding hole. Checking a name and then letting
 * `fetch` resolve it again leaves a window in which the answer can change to
 * `127.0.0.1`. The default transport therefore uses `node:http(s)` with a
 * `lookup` that only ever returns an address that was already validated
 * (`createPinnedLookup`); TLS still validates the certificate against the
 * hostname (`servername`), so pinning never weakens certificate checks.
 *
 * Responses are capped by byte count while streaming (not after the fact), must
 * declare a textual content type, and redirects are followed manually so a
 * redirect to `169.254.169.254` is refused exactly like a direct request to it.
 */

export const USER_AGENT =
  "PersonalOpportunityFinder/0.1 (+personal daily digest; single owner; no crawling)";

export const DEFAULT_TIMEOUT_MS = 10_000;
export const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;

const DEFAULT_ACCEPT = [
  "application/rss+xml",
  "application/atom+xml",
  "application/xml",
  "application/json",
  "text/xml",
  "text/html",
  "text/plain",
];

const EXTRA_XML_JSON_TYPES = [
  "application/xhtml+xml",
  "application/feed+json",
  "application/json",
  "application/xml",
];

export type HttpResponse = {
  status: number;
  finalUrl: string;
  contentType: string;
  charset: string | null;
  body: string;
  bytes: number;
  etag: string | null;
  lastModified: string | null;
  notModified: boolean;
  redirects: readonly string[];
};

export type HttpGetOptions = {
  accept?: readonly string[];
  timeoutMs?: number;
  maxBytes?: number;
  headers?: Record<string, string>;
  conditional?: { etag?: string | null; lastModified?: string | null };
  signal?: AbortSignal;
};

export type HttpClient = {
  get(url: string, options?: HttpGetOptions): Promise<Result<HttpResponse>>;
};

/**
 * A transport receives the resolved, validated addresses and must connect to one
 * of them without performing its own DNS resolution. Tests inject a transport;
 * nothing else needs to.
 */
export type HttpTransportInput = {
  target: URL;
  addresses: readonly AddressRecord[];
  headers: Record<string, string>;
  signal: AbortSignal;
};

export type HttpTransport = (input: HttpTransportInput) => Promise<Response>;

export type HttpClientOptions = {
  /** Tests only: permits loopback hosts and non-default ports. */
  allowLoopback?: boolean;
  transport?: HttpTransport;
  lookup?: AddressLookup;
  limiter?: DomainRateLimiter;
  timeoutMs?: number;
  maxBytes?: number;
  allowedPorts?: readonly number[];
};

function defaultLookup(): AddressLookup {
  return async (hostname: string) => {
    const { lookup } = await import("node:dns/promises");
    const records = await lookup(hostname, { all: true, verbatim: true });
    return records.map((record) => record.address);
  };
}

/**
 * Single request against one pinned address. The `lookup` option is replaced, so
 * the hostname is never resolved a second time: the socket connects to exactly
 * the address that was validated.
 */
function requestToPinnedAddress(
  target: URL,
  pinned: AddressRecord,
  headers: Record<string, string>,
  signal: AbortSignal,
  allowLoopback: boolean,
): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    const secure = target.protocol === "https:";
    const lookup = createPinnedLookup([pinned], { allowLoopback }) as unknown as LookupFunction;

    const onResponse = (incoming: IncomingMessage) => {
      const responseHeaders = new Headers();
      for (const [name, value] of Object.entries(incoming.headers)) {
        if (value === undefined) continue;
        responseHeaders.set(name, Array.isArray(value) ? value.join(", ") : value);
      }

      const status = incoming.statusCode ?? 502;
      // 204/205/304 are body-less by definition; a Response may not carry one.
      const bodyless = status === 204 || status === 205 || status === 304;
      const body = bodyless
        ? null
        : (Readable.toWeb(incoming) as unknown as ReadableStream<Uint8Array>);

      try {
        resolve(new Response(body, { status, headers: responseHeaders }));
      } catch (cause) {
        incoming.destroy();
        reject(cause);
      }
    };

    const common = { method: "GET" as const, headers, lookup, signal, agent: false };
    const request = secure
      ? httpsRequest(target, { ...common, servername: target.hostname }, onResponse)
      : httpRequest(target, common, onResponse);

    request.on("error", reject);
    request.end();
  });
}

/**
 * Default transport: pinned connections, with one retry per additional validated
 * address when a connection is refused before any response is received.
 */
export function createNodeTransport(options: { allowLoopback?: boolean } = {}): HttpTransport {
  const allowLoopback = options.allowLoopback === true;

  return async ({ target, addresses, headers, signal }) => {
    let lastError: unknown = null;

    for (const pinned of addresses) {
      if (signal.aborted) break;
      try {
        return await requestToPinnedAddress(target, pinned, headers, signal, allowLoopback);
      } catch (cause) {
        lastError = cause;
        if (signal.aborted) break;
      }
    }

    throw lastError instanceof Error ? lastError : new Error("pinned_connection_failed");
  };
}

function parseContentType(header: string | null): { type: string; charset: string | null } {
  if (!header) return { type: "", charset: null };
  const [rawType, ...parameters] = header.split(";");
  const type = (rawType ?? "").trim().toLowerCase();
  let charset: string | null = null;
  for (const parameter of parameters) {
    const [key, value] = parameter.split("=");
    if ((key ?? "").trim().toLowerCase() === "charset" && value) {
      charset = value.trim().replace(/^"|"$/g, "").toLowerCase();
    }
  }
  return { type, charset };
}

function isTextualContentType(type: string): boolean {
  if (type.length === 0) return false;
  if (type.startsWith("text/")) return true;
  if (EXTRA_XML_JSON_TYPES.includes(type)) return true;
  return type.endsWith("+xml") || type.endsWith("+json");
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const RETRYABLE_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);

function parseRetryAfter(header: string | null): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  const date = Date.parse(header);
  if (Number.isNaN(date)) return undefined;
  return Math.max(0, date - Date.now());
}

async function readCappedBody(
  response: Response,
  maxBytes: number,
): Promise<Result<{ text: string; bytes: number }>> {
  const declared = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) {
    return err(
      fail("response_too_large", "Response declares more bytes than the allowed cap", {
        stage: "fetch",
        retryable: false,
      }),
    );
  }

  const body = response.body;
  if (!body) {
    const text = await response.text();
    const bytes = Buffer.byteLength(text, "utf8");
    if (bytes > maxBytes) {
      return err(
        fail("response_too_large", "Response exceeded the allowed cap", {
          stage: "fetch",
          retryable: false,
        }),
      );
    }
    return ok({ text, bytes });
  }

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return err(
        fail("response_too_large", "Response exceeded the allowed cap", {
          stage: "fetch",
          retryable: false,
        }),
      );
    }
    chunks.push(value);
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return ok({ text: new TextDecoder("utf-8").decode(merged), bytes: total });
}

type ResolvedTarget = { url: URL; addresses: AddressRecord[] };

export function createHttpClient(options: HttpClientOptions = {}): HttpClient {
  const transport = options.transport ?? createNodeTransport({ allowLoopback: options.allowLoopback === true });
  const lookup = options.lookup ?? defaultLookup();
  const limiter = options.limiter ?? createDomainRateLimiter();
  const allowLoopback = options.allowLoopback === true;
  const guardOptions: UrlGuardOptions = {
    allowLoopback,
    allowedPorts: options.allowedPorts,
  };
  const defaultTimeout = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const defaultMaxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;

  async function resolveTarget(target: URL): Promise<Result<ResolvedTarget>> {
    const guarded = assertFetchableUrl(target, guardOptions);
    if (!guarded.ok) return guarded;

    const hostname = guarded.data.hostname.replace(/^\[|\]$/g, "");

    const limit = limiter.check(guarded.data.hostname);
    if (!limit.allowed) {
      return err(
        fail("domain_rate_limited", "Per-domain request budget for this run is spent", {
          stage: "fetch",
          retryable: true,
          retryAfterMs: limit.retryAfterMs,
        }),
      );
    }

    // A literal address was already validated by `assertFetchableUrl`; there is
    // nothing to resolve, so it is pinned as-is.
    const literal = addressRecord(hostname);
    if (literal) return ok({ url: guarded.data, addresses: [literal] });

    let addresses: readonly string[];
    try {
      addresses = await lookup(guarded.data.hostname);
    } catch (cause) {
      return err(
        fail("dns_lookup_failed", "Hostname could not be resolved", {
          stage: "fetch",
          retryable: true,
          cause,
        }),
      );
    }

    const resolved = await assertResolvedAddressesPublic(addresses, { allowLoopback });
    if (!resolved.ok) return resolved;

    const records: AddressRecord[] = [];
    for (const address of resolved.data) {
      const record = addressRecord(address);
      if (record) records.push(record);
    }

    if (records.length === 0) {
      return err(
        fail("dns_no_addresses", "Hostname did not resolve to any usable address", {
          stage: "fetch",
          retryable: true,
        }),
      );
    }

    // The connection is pinned to these exact addresses (see the header).
    return ok({ url: guarded.data, addresses: records });
  }

  return {
    async get(url: string, getOptions: HttpGetOptions = {}): Promise<Result<HttpResponse>> {
      const timeoutMs = getOptions.timeoutMs ?? defaultTimeout;
      const maxBytes = getOptions.maxBytes ?? defaultMaxBytes;

      let current: URL;
      try {
        current = new URL(url);
      } catch (cause) {
        return err(
          fail("url_invalid", "URL could not be parsed", {
            stage: "fetch",
            retryable: false,
            cause,
          }),
        );
      }

      const redirects: string[] = [];

      for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
        const resolved = await resolveTarget(current);
        if (!resolved.ok) return resolved;
        current = resolved.data.url;

        const headers: Record<string, string> = {
          "user-agent": USER_AGENT,
          accept: (getOptions.accept ?? DEFAULT_ACCEPT).join(", "),
          "accept-language": "ne, en;q=0.8",
          ...getOptions.headers,
        };
        if (getOptions.conditional?.etag) headers["if-none-match"] = getOptions.conditional.etag;
        if (getOptions.conditional?.lastModified) {
          headers["if-modified-since"] = getOptions.conditional.lastModified;
        }

        const timeoutSignal = AbortSignal.timeout(timeoutMs);
        const signal = getOptions.signal
          ? AbortSignal.any([getOptions.signal, timeoutSignal])
          : timeoutSignal;

        let response: Response;
        try {
          response = await transport({
            target: current,
            addresses: resolved.data.addresses,
            headers,
            signal,
          });
        } catch (cause) {
          if (getOptions.signal?.aborted) {
            return err(
              fail("aborted", "Request aborted by the run deadline", {
                stage: "fetch",
                retryable: true,
                cause,
              }),
            );
          }
          if (timeoutSignal.aborted) {
            return err(
              fail("timeout", `Request exceeded ${timeoutMs} ms`, {
                stage: "fetch",
                retryable: true,
                cause,
              }),
            );
          }
          return err(
            fail("network_error", "Request failed before a response was received", {
              stage: "fetch",
              retryable: true,
              cause,
            }),
          );
        }

        if (REDIRECT_STATUSES.has(response.status)) {
          const location = response.headers.get("location");
          await response.body?.cancel().catch(() => undefined);

          if (!location) {
            return err(
              fail("redirect_without_location", "Redirect response had no Location header", {
                stage: "fetch",
                retryable: false,
              }),
            );
          }
          if (redirects.length >= MAX_REDIRECTS) {
            return err(
              fail("too_many_redirects", `More than ${MAX_REDIRECTS} redirects`, {
                stage: "fetch",
                retryable: false,
              }),
            );
          }

          let next: URL;
          try {
            next = new URL(location, current);
          } catch (cause) {
            return err(
              fail("redirect_invalid", "Redirect target could not be parsed", {
                stage: "fetch",
                retryable: false,
                cause,
              }),
            );
          }

          redirects.push(next.toString());
          current = next;
          continue;
        }

        const contentTypeHeader = response.headers.get("content-type");
        const { type, charset } = parseContentType(contentTypeHeader);

        if (response.status === 304) {
          await response.body?.cancel().catch(() => undefined);
          return ok({
            status: 304,
            finalUrl: current.toString(),
            contentType: type,
            charset,
            body: "",
            bytes: 0,
            etag: response.headers.get("etag"),
            lastModified: response.headers.get("last-modified"),
            notModified: true,
            redirects,
          });
        }

        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined);
          return err({
            ...fail("http_status", `Source responded with HTTP ${response.status}`, {
              stage: "fetch",
              retryable: RETRYABLE_STATUSES.has(response.status),
            }),
            status: response.status,
            retryAfterMs: parseRetryAfter(response.headers.get("retry-after")),
          });
        }

        if (!isTextualContentType(type)) {
          await response.body?.cancel().catch(() => undefined);
          return err(
            fail(
              "unsupported_content_type",
              `Response content type is not textual${type ? ` (${type})` : ""}`,
              { stage: "fetch", retryable: false, status: response.status },
            ),
          );
        }

        const body = await readCappedBody(response, maxBytes);
        if (!body.ok) return body;

        return ok({
          status: response.status,
          finalUrl: current.toString(),
          contentType: type,
          charset,
          body: body.data.text,
          bytes: body.data.bytes,
          etag: response.headers.get("etag"),
          lastModified: response.headers.get("last-modified"),
          notModified: false,
          redirects,
        });
      }

      return err(
        fail("too_many_redirects", `More than ${MAX_REDIRECTS} redirects`, {
          stage: "fetch",
          retryable: false,
        }),
      );
    },
  };
}
