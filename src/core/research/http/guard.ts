import { err, fail, ok, type Result } from "@/shared/types/result";
import { isIP } from "node:net";

/**
 * SSRF guard for every outbound fetch.
 *
 * Blocks: non-http(s) schemes, embedded credentials, disallowed ports, loopback,
 * private/link-local/ULA/multicast/reserved ranges, cloud metadata hostnames, and
 * single-label intranet names. Both literal addresses and resolved addresses are
 * checked, so `http://2130706433/` (which the URL parser normalises to
 * `127.0.0.1`) is rejected too.
 *
 * Residual risk, stated honestly: the resolved address is validated immediately
 * before `fetch` connects, so a DNS-rebinding attacker who changes the answer
 * between the check and the connection is not fully excluded without connect-time
 * address pinning (which needs a custom dispatcher). Documented in
 * `docs/ARCHITECTURE.md` and re-checked at Stage 4.
 */

export const DEFAULT_ALLOWED_PORTS: readonly number[] = [80, 443];
export const MAX_REDIRECTS = 3;

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata",
  "metadata.google.internal",
  "instance-data",
  "169.254.169.254",
]);

const BLOCKED_HOST_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa", ".intranet"];

/** CIDR ranges that must never be fetched. */
const BLOCKED_V4_RANGES: readonly { base: number; maskBits: number }[] = [
  { base: ipv4ToInt([0, 0, 0, 0]), maskBits: 8 },
  { base: ipv4ToInt([10, 0, 0, 0]), maskBits: 8 },
  { base: ipv4ToInt([100, 64, 0, 0]), maskBits: 10 },
  { base: ipv4ToInt([127, 0, 0, 0]), maskBits: 8 },
  { base: ipv4ToInt([169, 254, 0, 0]), maskBits: 16 },
  { base: ipv4ToInt([172, 16, 0, 0]), maskBits: 12 },
  { base: ipv4ToInt([192, 0, 0, 0]), maskBits: 24 },
  { base: ipv4ToInt([192, 0, 2, 0]), maskBits: 24 },
  { base: ipv4ToInt([192, 168, 0, 0]), maskBits: 16 },
  { base: ipv4ToInt([198, 18, 0, 0]), maskBits: 15 },
  { base: ipv4ToInt([198, 51, 100, 0]), maskBits: 24 },
  { base: ipv4ToInt([203, 0, 113, 0]), maskBits: 24 },
  { base: ipv4ToInt([224, 0, 0, 0]), maskBits: 4 },
  { base: ipv4ToInt([240, 0, 0, 0]), maskBits: 4 },
];

function ipv4ToInt(octets: readonly [number, number, number, number]): number {
  return (
    ((octets[0] << 24) >>> 0) +
    (octets[1] << 16) +
    (octets[2] << 8) +
    octets[3]
  );
}

function parseIpv4(ip: string): [number, number, number, number] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    if (value < 0 || value > 255) return null;
    octets.push(value);
  }
  return [octets[0] ?? 0, octets[1] ?? 0, octets[2] ?? 0, octets[3] ?? 0];
}

export function isBlockedIpv4(ip: string): boolean {
  const octets = parseIpv4(ip);
  if (!octets) return true; // unparseable means "do not fetch"
  const value = ipv4ToInt(octets);
  return BLOCKED_V4_RANGES.some((range) => {
    const mask = range.maskBits === 0 ? 0 : (0xffffffff << (32 - range.maskBits)) >>> 0;
    return (value & mask) === (range.base & mask);
  });
}

export function isBlockedIpv6(ip: string): boolean {
  const address = ip.toLowerCase().split("%")[0] ?? ""; // strip zone id
  if (address === "::" || address === "::1") return true;

  // IPv4-mapped (::ffff:127.0.0.1) — validate the embedded address.
  const mapped = address.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (mapped?.[1]) return isBlockedIpv4(mapped[1]);
  if (address.startsWith("::ffff:")) return true; // hex form: be conservative

  if (address.startsWith("fc") || address.startsWith("fd")) return true; // unique local
  if (/^fe[89ab]/.test(address)) return true; // link-local
  if (address.startsWith("ff")) return true; // multicast
  if (address.startsWith("2001:db8")) return true; // documentation
  if (address.startsWith("100::")) return true; // discard-only
  return false;
}

export function isBlockedIp(ip: string): boolean {
  const version = isIP(ip);
  if (version === 4) return isBlockedIpv4(ip);
  if (version === 6) return isBlockedIpv6(ip);
  return true;
}

/** Loopback that the test-only hook may permit. Never permitted in production. */
export function isLoopbackIp(ip: string): boolean {
  return ip === "::1" || ip.startsWith("127.");
}

export function isBlockedHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (host.length === 0) return true;
  if (BLOCKED_HOSTNAMES.has(host)) return true;
  if (BLOCKED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true;
  if (host.endsWith(".onion")) return true;
  // Single-label hostnames are intranet names, not public sites.
  if (!host.includes(".")) return true;
  return false;
}

export type UrlGuardOptions = {
  /** Tests only: allow loopback and non-standard ports. Never enabled in production. */
  allowLoopback?: boolean;
  allowedPorts?: readonly number[];
};

function blocked(code: string, message: string): Result<never> {
  return err(fail(code, message, { stage: "fetch", retryable: false }));
}

export function assertFetchableUrl(
  input: string | URL,
  options: UrlGuardOptions = {},
): Result<URL> {
  let url: URL;
  try {
    url = typeof input === "string" ? new URL(input) : new URL(input.toString());
  } catch {
    return blocked("url_invalid", "URL could not be parsed");
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return blocked("url_scheme_not_allowed", "Only http(s) URLs may be fetched");
  }
  if (url.username || url.password) {
    return blocked("url_has_credentials", "URLs with embedded credentials are not fetched");
  }

  const hostname = url.hostname.toLowerCase();
  const literal = hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
  const loopbackAllowed = options.allowLoopback === true;

  // Address and hostname checks come first: a private address is refused whatever
  // port it is on, so the report is about the real problem.
  if (isIP(literal) !== 0) {
    const loopback = isLoopbackIp(literal);
    if (isBlockedIp(literal) && !(loopbackAllowed && loopback)) {
      return blocked("blocked_address", "Address is not publicly routable");
    }
  } else {
    const isLocalhost = hostname === "localhost" || hostname.endsWith(".localhost");
    if (isBlockedHostname(hostname) && !(loopbackAllowed && isLocalhost)) {
      return blocked("blocked_hostname", "Hostname is not allowed");
    }
  }

  const allowedPorts = options.allowedPorts ?? DEFAULT_ALLOWED_PORTS;
  const port = url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port);
  if (!loopbackAllowed && !allowedPorts.includes(port)) {
    return blocked("url_port_not_allowed", `Port ${port} is not an allowed fetch port`);
  }

  return ok(url);
}

export type AddressLookup = (hostname: string) => Promise<readonly string[]>;

export async function assertResolvedAddressesPublic(
  addresses: readonly string[],
): Promise<Result<readonly string[]>> {
  if (addresses.length === 0) {
    return blocked("dns_no_addresses", "Hostname did not resolve to any address");
  }
  const unsafe = addresses.filter((address) => isBlockedIp(address));
  if (unsafe.length > 0) {
    return blocked("blocked_address", "Hostname resolves to a non-public address");
  }
  return ok(addresses);
}
