import { isIP } from "node:net";

import type { HttpClient } from "@/core/research/http/client";
import { DEFAULT_MAX_BYTES, DEFAULT_TIMEOUT_MS } from "@/core/research/http/client";
import { assertFetchableUrl, assertResolvedAddressesPublic } from "@/core/research/http/guard";
import { adapterKindOf, isAdapterId, parseWithAdapter } from "@/core/research/adapters";
import { fetchRobotsRules } from "@/core/research/robots";
import type { SourceRow } from "@/core/db";
import { NEWS_CATEGORIES } from "@/core/db/schema";
import { err, fail, ok, type Result } from "@/shared/types/result";

export type ManagedModule = "earning" | "news";
export type ManagedKind = "rss" | "json";
export type SourceAddressResolver = (hostname: string) => Promise<readonly string[]>;

export type ValidatedSourceInput = {
  module: ManagedModule;
  name: string;
  url: string;
  kind: ManagedKind;
  parserKey: string;
  language: "ne" | "en" | "other";
  trust: number;
  fetchOrder: number;
  platform: string;
  notes: string;
  categoryHint: "nepal" | "world" | "technology" | "ai" | "science" | "business" | null;
  settings: Record<string, unknown>;
};

function invalid(code: string, message: string): Result<never> {
  return err(fail(code, message, { stage: "validate", retryable: false }));
}

function textField(value: unknown, field: string, max: number): Result<string> {
  if (typeof value !== "string") return invalid("invalid_source", `${field} must be text`);
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > max) {
    return invalid("invalid_source", `${field} must be between 1 and ${max} characters`);
  }
  return ok(trimmed);
}

function integerField(
  value: unknown,
  field: string,
  min: number,
  max: number,
  fallback: number,
): Result<number> {
  if (value === undefined || value === null || value === "") return ok(fallback);
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    return invalid("invalid_source", `${field} must be an integer from ${min} to ${max}`);
  }
  return ok(parsed);
}

/** Validates a new owner source. Server-side; the browser form is only a convenience. */
export function validateNewSource(raw: unknown): Result<ValidatedSourceInput> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return invalid("invalid_body", "Request body must be an object");
  }
  const body = raw as Record<string, unknown>;

  if (body.module !== "earning" && body.module !== "news") {
    return invalid("invalid_module", "Sources can be managed for earning and news only");
  }

  const name = textField(body.name, "name", 120);
  if (!name.ok) return name;
  if (typeof body.url !== "string") return invalid("invalid_url", "url must be text");
  const urlChecked = assertFetchableUrl(body.url.trim());
  if (!urlChecked.ok) return err(urlChecked.error);
  const url = urlChecked.data.toString();

  if (body.kind !== "rss" && body.kind !== "json") {
    return invalid("invalid_kind", "New sources must be rss or json");
  }
  const kind = body.kind;
  const rawAdapter = body.adapterId ?? body.parserKey;
  const adapterId =
    rawAdapter === undefined || rawAdapter === null || rawAdapter === ""
      ? kind === "rss"
        ? "generic.rss"
        : "generic.json"
      : String(rawAdapter);
  if (!isAdapterId(adapterId) || adapterKindOf(adapterId) !== kind) {
    return invalid("invalid_adapter", "Adapter is not registered for this response kind");
  }

  const language =
    body.language === undefined || body.language === null || body.language === ""
      ? "en"
      : body.language;
  if (language !== "ne" && language !== "en" && language !== "other") {
    return invalid("invalid_source", "language must be ne, en or other");
  }

  const trust = integerField(body.trust, "trust", 0, 100, 50);
  if (!trust.ok) return trust;
  const fetchOrder = integerField(body.fetchOrder, "fetchOrder", 1, 10_000, 100);
  if (!fetchOrder.ok) return fetchOrder;

  let platform = "";
  if (body.platform !== undefined && body.platform !== null) {
    const platformChecked = textField(body.platform, "platform", 80);
    if (!platformChecked.ok) return platformChecked;
    platform = platformChecked.data;
  }
  let notes = "";
  if (body.notes !== undefined && body.notes !== null && body.notes !== "") {
    const notesChecked = textField(body.notes, "notes", 2_000);
    if (!notesChecked.ok) return notesChecked;
    notes = notesChecked.data;
  }

  let categoryHint: ValidatedSourceInput["categoryHint"] = null;
  if (kind === "rss" && body.module === "news" && body.categoryHint !== undefined && body.categoryHint !== null && body.categoryHint !== "") {
    if (
      typeof body.categoryHint !== "string" ||
      !(NEWS_CATEGORIES as readonly string[]).includes(body.categoryHint)
    ) {
      return invalid("invalid_category", "categoryHint is not a supported news section");
    }
    categoryHint = body.categoryHint as ValidatedSourceInput["categoryHint"];
  }

  let settings: Record<string, unknown> = {};
  if (body.settings !== undefined && body.settings !== null) {
    if (typeof body.settings !== "object" || Array.isArray(body.settings)) {
      return invalid("invalid_settings", "settings must be a JSON object");
    }
    const serialised = JSON.stringify(body.settings);
    if (serialised.length > 2_000) {
      return invalid("invalid_settings", "settings is too large");
    }
    settings = body.settings as Record<string, unknown>;
  }

  return ok({
    module: body.module,
    name: name.data,
    url,
    kind,
    parserKey: adapterId,
    language,
    trust: trust.data,
    fetchOrder: fetchOrder.data,
    platform,
    notes,
    categoryHint,
    settings,
  });
}

export type ValidatedSourcePatch = {
  sourceId: string;
  patch: {
    isEnabled?: boolean;
    name?: string;
    trust?: number;
    fetchOrder?: number;
    platform?: string;
    notes?: string;
    categoryHint?: "nepal" | "world" | "technology" | "ai" | "science" | "business" | null;
    settings?: Record<string, unknown>;
    archive?: boolean;
  };
};

export function validateSourcePatch(raw: unknown): Result<ValidatedSourcePatch> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return invalid("invalid_body", "Request body must be an object");
  }
  const body = raw as Record<string, unknown>;
  const sourceId = typeof body.id === "string" && body.id.trim().length > 0 ? body.id.trim() : null;
  if (!sourceId) return invalid("invalid_source_id", "Source id is required");

  const patch: ValidatedSourcePatch["patch"] = {};
  if (body.name !== undefined) {
    const checked = textField(body.name, "name", 120);
    if (!checked.ok) return checked;
    patch.name = checked.data;
  }
  if (body.trust !== undefined) {
    const checked = integerField(body.trust, "trust", 0, 100, 50);
    if (!checked.ok) return checked;
    patch.trust = checked.data;
  }
  if (body.fetchOrder !== undefined) {
    const checked = integerField(body.fetchOrder, "fetchOrder", 1, 10_000, 100);
    if (!checked.ok) return checked;
    patch.fetchOrder = checked.data;
  }
  if (body.platform !== undefined) {
    if (body.platform === null) patch.platform = "";
    else {
      if (typeof body.platform !== "string" || body.platform.trim().length > 80) {
        return invalid("invalid_source", "platform must be at most 80 characters");
      }
      patch.platform = body.platform.trim();
    }
  }
  if (body.notes !== undefined) {
    if (body.notes === null) patch.notes = "";
    else {
      if (typeof body.notes !== "string" || body.notes.trim().length > 2_000) {
        return invalid("invalid_source", "notes must be at most 2000 characters");
      }
      patch.notes = body.notes.trim();
    }
  }
  if (body.categoryHint !== undefined) {
    if (body.categoryHint === null || body.categoryHint === "") patch.categoryHint = null;
    else if (
      typeof body.categoryHint !== "string" ||
      !(NEWS_CATEGORIES as readonly string[]).includes(body.categoryHint)
    ) {
      return invalid("invalid_category", "categoryHint is not a supported news section");
    } else {
      patch.categoryHint = body.categoryHint as NonNullable<ValidatedSourcePatch["patch"]["categoryHint"]>;
    }
  }
  if (body.settings !== undefined) {
    if (
      typeof body.settings !== "object" ||
      body.settings === null ||
      Array.isArray(body.settings) ||
      JSON.stringify(body.settings).length > 2_000
    ) {
      return invalid("invalid_settings", "settings must be a small JSON object");
    }
    patch.settings = body.settings as Record<string, unknown>;
  }
  if (body.isEnabled !== undefined) {
    if (typeof body.isEnabled !== "boolean") {
      return invalid("invalid_source", "isEnabled must be true or false");
    }
    patch.isEnabled = body.isEnabled;
  }
  if (body.archive !== undefined) {
    if (typeof body.archive !== "boolean") {
      return invalid("invalid_source", "archive must be true or false");
    }
    patch.archive = body.archive;
  }
  if (Object.keys(patch).length === 0) {
    return invalid("no_changes", "No source fields were supplied");
  }
  return ok({ sourceId, patch });
}

export async function resolvePublicAddresses(hostname: string): Promise<readonly string[]> {
  const { lookup } = await import("node:dns/promises");
  const records = await lookup(hostname, { all: true, verbatim: true });
  return records.map((record) => record.address);
}

/** Rejects a hostname that resolves to a private, loopback or link-local address. */
export async function validateSourceUrl(
  input: string,
  resolve: SourceAddressResolver = resolvePublicAddresses,
): Promise<Result<string>> {
  const checked = assertFetchableUrl(input);
  if (!checked.ok) return checked;
  const host = checked.data.hostname.toLowerCase();
  const literal = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  if (isIP(literal) !== 0) return ok(checked.data.toString());
  let addresses: readonly string[];
  try {
    addresses = await resolve(literal);
  } catch {
    return err(
      fail("dns_lookup_failed", "Source hostname could not be resolved", {
        stage: "validate",
        retryable: false,
      }),
    );
  }
  const publicCheck = await assertResolvedAddressesPublic(addresses);
  if (!publicCheck.ok) return err(publicCheck.error);
  return ok(checked.data.toString());
}

export type SourceCheckOutcome = {
  ok: boolean;
  httpStatus: number | null;
  error: string | null;
  itemCount: number;
  durationMs: number;
};

/**
 * One source test using the existing HTTP client (private-address block, pinned
 * DNS, timeout and 2 MB cap) and robots check. It never changes enabled state.
 */
export async function checkSource(
  source: Pick<SourceRow, "url" | "kind" | "parser_key" | "language">,
  http: HttpClient,
  options: { now?: () => number; timeoutMs?: number; maxBytes?: number } = {},
): Promise<Result<SourceCheckOutcome>> {
  const now = options.now ?? (() => Date.now());
  const started = now();
  const finish = (outcome: Omit<SourceCheckOutcome, "durationMs">): Result<SourceCheckOutcome> =>
    ok({ ...outcome, durationMs: Math.max(0, now() - started) });

  const target = assertFetchableUrl(source.url);
  if (!target.ok) {
    return finish({ ok: false, httpStatus: null, error: target.error.code ?? "url_invalid", itemCount: 0 });
  }

  const robots = await fetchRobotsRules(http, target.data);
  if (!robots.ok) {
    return finish({ ok: false, httpStatus: null, error: robots.error.code ?? "robots_unavailable", itemCount: 0 });
  }
  if (robots.data.status === "ok" && robots.data.rules) {
    const allowed = robots.data.rules.allows(target.data.pathname + target.data.search);
    if (!allowed) {
      return finish({ ok: false, httpStatus: null, error: "disallowed_by_robots_txt", itemCount: 0 });
    }
  }

  const fetched = await http.get(target.data.toString(), {
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxBytes: options.maxBytes ?? DEFAULT_MAX_BYTES,
  });
  if (!fetched.ok) {
    const status =
      fetched.error.code === "http_status" && typeof fetched.error.status === "number"
        ? fetched.error.status
        : null;
    return finish({ ok: false, httpStatus: status, error: fetched.error.code ?? "fetch_failed", itemCount: 0 });
  }

  const parsed = parseWithAdapter({
    kind: source.kind === "json" ? "json" : source.kind === "html_list" ? "html_list" : "rss",
    body: fetched.data.body,
    language: source.language,
    baseUrl: fetched.data.finalUrl,
    adapterId: source.parser_key,
  });
  if (!parsed.ok) {
    return finish({
      ok: false,
      httpStatus: fetched.data.status,
      error: parsed.error.code ?? "parse_failed",
      itemCount: 0,
    });
  }

  return finish({
    ok: true,
    httpStatus: fetched.data.status,
    error: null,
    itemCount: parsed.data.items.length,
  });
}
