/**
 * `core/research` public surface: fetching, parsing, canonical identity and
 * deduplication. Modules import from here, never from the files inside.
 */

export {
  DEFAULT_MAX_BYTES,
  DEFAULT_TIMEOUT_MS,
  USER_AGENT,
  createHttpClient,
  createNodeTransport,
  type HttpClient,
  type HttpClientOptions,
  type HttpGetOptions,
  type HttpResponse,
  type HttpTransport,
  type HttpTransportInput,
} from "./http/client";

export {
  DEFAULT_ALLOWED_PORTS,
  MAX_REDIRECTS,
  addressRecord,
  assertFetchableUrl,
  assertResolvedAddressesPublic,
  createPinnedLookup,
  isBlockedHostname,
  isBlockedIp,
  isBlockedIpv4,
  isBlockedIpv6,
  type AddressLookup,
  type AddressRecord,
  type PinnedLookup,
  type UrlGuardOptions,
} from "./http/guard";

export {
  DEFAULT_MAX_REQUESTS_PER_WINDOW,
  DEFAULT_WINDOW_MS,
  createDomainRateLimiter,
  type DomainRateLimiter,
  type RateLimitDecision,
} from "./http/rate-limit";

export {
  fetchRobotsRules,
  isUrlAllowedByRobots,
  parseRobotsTxt,
  type RobotsRules,
} from "./robots";

export {
  TRACKING_PARAMS,
  canonicalizeUrl,
  contentIdentity,
  summaryFrom,
  urlIdentity,
  type CanonicalUrl,
} from "./url";

export {
  DEFAULT_MAX_DAY_GAP_MS,
  DEFAULT_SIMILARITY_THRESHOLD,
  dedupeCandidates,
  mergedCandidateCount,
  type DedupeCandidate,
  type DedupeGroup,
} from "./dedupe";

export {
  parseFeed,
  parseHtmlList,
  parseJsonFeed,
  parseSourceBody,
  type ParseOptions,
  type ParseOutcome,
  type ParserKind,
  type RawSourceItem,
} from "./parsers";

export {
  ADAPTER_IDS,
  isAdapterId,
  parseWithAdapter,
  type AdapterId,
} from "./adapters";
