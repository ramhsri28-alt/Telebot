import { isIP } from "node:net";
import { err, fail, ok, type Result } from "@/shared/types/result";
import {
  MAX_REDIRECTS,
  assertFetchableUrl,
  assertResolvedAddressesPublic,
  type AddressLookup,
  type UrlGuardOptions,
} from "./guard";
import {
  createDomainRateLimiter,
  type DomainRateLimiter,
} from "./rate-limit";

/**
 * The only HTTP client in the project.
 *
 * Every hop is validated before it is requested:
 *   1. scheme/port/credentials/hostname checks (`assertFetchableUrl`),
 *   2. DNS resolution checked for private addresses,
 *   3. a per-domain rate-limit slot is taken.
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

const EXTRA_XML_JSON_TYPES = ["application/xhtml+xml", "application/feed+json"];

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

export type HttpClientOptions = {
  /** Tests only: permits loopback hosts and non-default ports. */
  allowLoopback?: boolean;
  fetchImpl?: typeof fetch;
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

export function createHttpClient(options: HttpClientOptions = {}): HttpClient {
  const fetchImpl = options.fetchImpl ?? fetch;
  const lookup = options.lookup ?? defaultLookup();
  const limiter = options.limiter ?? createDomainRateLimiter();
  const guardOptions: UrlGuardOptions = {
    allowLoopback: options.allowLoopback === true,
    allowedPorts: options.allowedPorts,
  };
  const defaultTimeout = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const defaultMaxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;

  async function validateTarget(target: URL): Promise<Result<URL>> {
    const guarded = assertFetchableUrl(target, guardOptions);
    if (!guarded.ok) return guarded;

    const hostname = guarded.data.hostname.replace(/^\[|\]$/g, "");
    if (isIP(hostname) !== 0) return guarded; // literal address already checked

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

    const resolved = await assertResolvedAddressesPublic(addresses);
    if (!resolved.ok) return resolved;
    return guarded;
  }

  return {
    async get(url: string, getOptions: HttpGetOptions = {}): Promise<Result<HttpResponse>> {
      const timeoutMs = getOptions.timeoutMs ?? defaultTimeout;
      const maxBytes = getOptions.maxBytes ?? defaultMaxBytes;

      // Literal-IP rate limiting happens inside validateTarget; do the initial
      // guard first so an invalid URL never consumes a slot.
      const initial = assertFetchableUrl(url, guardOptions);
      if (!initial.ok) return initial;
      if (isIP(initial.data.hostname.replace(/^\[|\]$/g, "")) !== 0) {
        const slot = limiter.check(initial.data.hostname);
        if (!slot.allowed) {
          return err(
            fail("domain_rate_limited", "Per-domain request budget for this run is spent", {
              stage: "fetch",
              retryable: true,
              retryAfterMs: slot.retryAfterMs,
            }),
          );
        }
      }

      let current: URL = initial.data;
      const redirects: string[] = [];

      for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
        const validated = await validateTarget(current);
        if (!validated.ok) return validated;
        current = validated.data;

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
          response = await fetchImpl(current.toString(), {
            method: "GET",
            redirect: "manual",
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
            ...fail(
              "http_status",
              `Source responded with HTTP ${response.status}`,
              {
                stage: "fetch",
                retryable: RETRYABLE_STATUSES.has(response.status),
              },
            ),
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
