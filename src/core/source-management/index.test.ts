import { describe, expect, it } from "vitest";

import { sourceManagementRepo, sourcesRepo, type SourceRow } from "@/core/db";
import { createFakeQueryClient } from "@/core/db/testing/fake-query-client";
import type { HttpClient, HttpResponse } from "@/core/research/http/client";
import { ok } from "@/shared/types/result";

import {
  checkSource,
  validateNewSource,
  validateSourcePatch,
  validateSourceUrl,
} from "./index";

const BASE_INPUT = {
  module: "news",
  name: "Owner feed",
  url: "https://owner.example/feed.xml",
  kind: "rss",
  language: "en",
  trust: 60,
  fetchOrder: 20,
  categoryHint: "nepal",
};

function response(overrides: Partial<HttpResponse> = {}): HttpResponse {
  return {
    status: 200,
    finalUrl: "https://owner.example/feed.xml",
    contentType: "application/rss+xml",
    charset: "utf-8",
    body: "",
    bytes: 0,
    etag: null,
    lastModified: null,
    notModified: false,
    redirects: [],
    ...overrides,
  };
}

const RSS_BODY = `<?xml version="1.0"?><rss version="2.0"><channel><title>Feed</title>
<item><title>Story one</title><link>https://owner.example/1</link><guid>1</guid></item>
<item><title>Story two</title><link>https://owner.example/2</link><guid>2</guid></item>
</channel></rss>`;

function fakeHttp(options: { robots?: string; body?: string; fail?: boolean } = {}): HttpClient {
  return {
    async get(url: string) {
      if (url.endsWith("/robots.txt")) {
        return ok(
          response({
            contentType: "text/plain",
            body: options.robots ?? "User-agent: *\nAllow: /",
            finalUrl: url,
          }),
        );
      }
      if (options.fail) {
        return {
          ok: false as const,
          error: { code: "http_status", message: "HTTP 403", stage: "fetch" as const, retryable: false, status: 403 },
        };
      }
      return ok(response({ body: options.body ?? RSS_BODY }));
    },
  };
}

const OWNER_SOURCE = {
  url: "https://owner.example/feed.xml",
  kind: "rss" as const,
  parser_key: "generic.rss",
  language: "en" as const,
};

describe("source validation", () => {
  it("accepts a valid RSS source and defaults its adapter", () => {
    const result = validateNewSource(BASE_INPUT);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.parserKey).toBe("generic.rss");
    expect(result.data.module).toBe("news");
  });

  it("rejects unsupported modules, bad adapters and private addresses", () => {
    expect(validateNewSource({ ...BASE_INPUT, module: "career" })).toMatchObject({
      ok: false,
      error: { code: "invalid_module" },
    });
    expect(validateNewSource({ ...BASE_INPUT, module: "loksewa" })).toMatchObject({
      ok: false,
      error: { code: "invalid_module" },
    });
    expect(validateNewSource({ ...BASE_INPUT, adapterId: "unknown.adapter" })).toMatchObject({
      ok: false,
      error: { code: "invalid_adapter" },
    });
    expect(validateNewSource({ ...BASE_INPUT, kind: "json", adapterId: "generic.rss" })).toMatchObject({
      ok: false,
      error: { code: "invalid_adapter" },
    });
    expect(validateNewSource({ ...BASE_INPUT, url: "http://127.0.0.1/feed" })).toMatchObject({
      ok: false,
      error: { code: "blocked_address" },
    });
    expect(validateNewSource({ ...BASE_INPUT, url: "http://169.254.169.254/latest" })).toMatchObject({
      ok: false,
      error: { code: "blocked_address" },
    });
    expect(validateNewSource({ ...BASE_INPUT, url: "file:///etc/passwd" })).toMatchObject({
      ok: false,
      error: { code: "url_scheme_not_allowed" },
    });
  });

  it("rejects a hostname that resolves to a private address", async () => {
    const privateResult = await validateSourceUrl("https://internal.example/feed", async () => ["10.0.0.5"]);
    expect(privateResult).toMatchObject({ ok: false, error: { code: "blocked_address" } });

    const publicResult = await validateSourceUrl("https://owner.example/feed", async () => ["93.184.216.34"]);
    expect(publicResult.ok).toBe(true);
  });

  it("validates patch fields", () => {
    expect(validateSourcePatch({ id: "s1", isEnabled: false })).toMatchObject({
      ok: true,
      data: { sourceId: "s1", patch: { isEnabled: false } },
    });
    expect(validateSourcePatch({ id: "s1", trust: 200 })).toMatchObject({ ok: false });
    expect(validateSourcePatch({ id: "s1", categoryHint: "sports" })).toMatchObject({ ok: false });
    expect(validateSourcePatch({ id: "s1" })).toMatchObject({ ok: false, error: { code: "no_changes" } });
  });
});

describe("source checks", () => {
  it("uses robots, parses with the adapter, and reports the item count", async () => {
    const good = await checkSource(OWNER_SOURCE, fakeHttp());
    expect(good).toMatchObject({ ok: true, data: { ok: true, httpStatus: 200, itemCount: 2 } });

    const disallowed = await checkSource(
      OWNER_SOURCE,
      fakeHttp({ robots: "User-agent: *\nDisallow: /feed" }),
    );
    expect(disallowed).toMatchObject({
      ok: true,
      data: { ok: false, error: "disallowed_by_robots_txt", itemCount: 0 },
    });

    const forbidden = await checkSource(OWNER_SOURCE, fakeHttp({ fail: true }));
    expect(forbidden).toMatchObject({ ok: true, data: { ok: false, httpStatus: 403, error: "http_status" } });
  });

  it("records a check without changing enabled state", async () => {
    const db = createFakeQueryClient();
    const added = await sourceManagementRepo.addOwnerSource(db.client, {
      module: "news",
      name: "Owner feed",
      url: "https://owner.example/feed.xml",
      kind: "rss",
      parserKey: "generic.rss",
      language: "en",
      trust: 60,
      fetchOrder: 20,
      platform: "Owner",
      notes: "",
      categoryHint: "nepal",
      settings: {},
    });
    if (!added.ok) throw new Error(added.error.message);
    await sourceManagementRepo.updateSource(db.client, {
      sourceId: added.data.id,
      patch: { isEnabled: false },
    });

    const recorded = await sourceManagementRepo.recordCheck(db.client, {
      sourceId: added.data.id,
      ok: true,
      httpStatus: 200,
      error: null,
      itemCount: 5,
      durationMs: 80,
    });
    expect(recorded.ok).toBe(true);
    if (!recorded.ok) return;
    expect(recorded.data.source.is_enabled).toBe(false);
    expect(recorded.data.source.last_item_count).toBe(5);
    expect(recorded.data.source.last_success_at).toBeTruthy();
    expect(recorded.data.check.ok).toBe(true);
    expect(db.rows("source_checks")).toHaveLength(1);
    expect(db.rows("source_changes").map((row) => row.action)).toEqual(["add", "pause", "test"]);
  });
});

describe("source storage rules", () => {
  it("rejects duplicate URLs and archives owner sources without deleting them", async () => {
    const db = createFakeQueryClient();
    const input = {
      module: "earning" as const,
      name: "Owner feed",
      url: "https://owner.example/feed.xml",
      kind: "rss" as const,
      parserKey: "generic.rss",
      language: "en" as const,
      trust: 60,
      fetchOrder: 20,
      platform: "Owner",
      notes: "",
      categoryHint: null,
      settings: {},
    };
    const first = await sourceManagementRepo.addOwnerSource(db.client, input);
    expect(first.ok).toBe(true);
    const duplicate = await sourceManagementRepo.addOwnerSource(db.client, input);
    expect(duplicate).toMatchObject({ ok: false, error: { code: "duplicate_source_url" } });

    const codeDefined = db.rows("sources");
    codeDefined.push({
      id: "00000000-0000-4000-8000-000000000999",
      module: "earning",
      name: "Code source",
      url: "https://code.example/feed",
      kind: "rss",
      parser_key: "generic.rss",
      language: "en",
      trust: 80,
      is_enabled: true,
      fetch_order: 10,
      platform: "",
      notes: "",
      category_hint: null,
      settings: {},
      archived_at: null,
      last_success_at: null,
      last_item_count: 0,
      is_owner_added: false,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    const blocked = await sourceManagementRepo.updateSource(db.client, {
      sourceId: "00000000-0000-4000-8000-000000000999",
      patch: { archive: true },
    });
    expect(blocked).toMatchObject({ ok: false, error: { code: "code_defined_source_cannot_be_archived" } });

    if (!first.ok) return;
    const archived = await sourceManagementRepo.updateSource(db.client, {
      sourceId: first.data.id,
      patch: { archive: true },
    });
    expect(archived.ok).toBe(true);
    if (!archived.ok) return;
    expect(archived.data.archived_at).toBeTruthy();
    expect(archived.data.is_enabled).toBe(false);
    expect(db.rows("sources").some((row) => row.id === first.data.id)).toBe(true);
  });

  it("seeds missing defaults without overwriting owner edits and keeps disabled seeds disabled", async () => {
    const db = createFakeQueryClient();
    const enabled = {
      module: "news" as const,
      name: "Enabled",
      url: "https://a.example/feed",
      kind: "rss" as const,
      parserKey: "generic.rss",
      language: "en" as const,
      trust: 70,
      fetchOrder: 10,
      isEnabled: true,
    };
    const disabled = { ...enabled, name: "Disabled", url: "https://b.example/feed", isEnabled: false };

    await sourcesRepo.seedDefaults(db.client, [enabled, disabled]);
    await db.client.table("sources").update(
      { is_enabled: false, trust: 22, fetch_order: 3 },
      [{ column: "url", op: "eq", value: enabled.url }],
    );
    await sourcesRepo.seedDefaults(db.client, [
      { ...enabled, trust: 90, fetchOrder: 99, isEnabled: true },
      disabled,
    ]);

    const rows = db.rows("sources");
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.url === enabled.url)).toMatchObject({
      is_enabled: false,
      trust: 22,
      fetch_order: 3,
    });
    expect(rows.find((row) => row.url === disabled.url)).toMatchObject({ is_enabled: false });
  });
});

describe("source row shape", () => {
  it("keeps source management defaults parseable", () => {
    const row: SourceRow = {
      id: "00000000-0000-4000-8000-000000000001",
      module: "earning",
      name: "Source",
      url: "https://example.com/feed",
      kind: "rss",
      parser_key: null,
      language: "en",
      trust: 50,
      is_enabled: true,
      fetch_order: 100,
      last_fetched_at: null,
      last_status: null,
      last_error: null,
      failure_count: 0,
      etag: null,
      last_modified: null,
      platform: "",
      notes: "",
      category_hint: null,
      settings: {},
      archived_at: null,
      last_success_at: null,
      last_item_count: 0,
      is_owner_added: false,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    expect(row.platform).toBe("");
  });
});
