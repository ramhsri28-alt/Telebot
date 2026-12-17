import { describe, expect, it } from "vitest";

import type { SourceRow } from "@/core/db";
import { sourcesRepo } from "@/core/db";
import { createFakeQueryClient } from "@/core/db/testing/fake-query-client";
import { resolveSources, type SharedSource } from "./index";

const ISO = "2026-12-04T00:00:00.000Z";

const ROW: SourceRow = {
  id: "00000000-0000-4000-8000-000000000001",
  module: "earning",
  name: "Owner source",
  url: "https://owner.example/feed",
  kind: "rss",
  parser_key: null,
  language: "en",
  trust: 55,
  is_enabled: true,
  fetch_order: 50,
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
  created_at: ISO,
  updated_at: ISO,
};

const DECLARED: SharedSource = {
  key: "declared",
  name: "Declared",
  url: "https://declared.example/feed",
  kind: "rss",
  parserKey: null,
  language: "en",
  trust: 80,
  fetchOrder: 10,
  isEnabled: true,
  notes: "declared fixture",
};

const OPTIONS = {
  module: "earning" as const,
  acceptRow: (row: SourceRow) => row.kind === "rss",
  fromRow: (row: SourceRow): SharedSource => ({
    key: row.parser_key ?? row.url,
    name: row.name,
    url: row.url,
    kind: row.kind,
    parserKey: row.parser_key,
    language: row.language,
    trust: row.trust,
    fetchOrder: row.fetch_order,
    isEnabled: row.is_enabled,
    notes: "owner row",
  }),
};

describe("resolveSources", () => {
  it("lets a database row disable and re-rank a declared source", () => {
    const row = { ...ROW, url: DECLARED.url, is_enabled: false, trust: 20, fetch_order: 2 };
    const out = resolveSources({ ...OPTIONS, declared: [DECLARED], rows: [row] });
    expect(out).toEqual([]);

    const enabled = { ...row, is_enabled: true };
    const kept = resolveSources({ ...OPTIONS, declared: [DECLARED], rows: [enabled] });
    expect(kept[0]).toMatchObject({ trust: 20, fetchOrder: 2 });
  });

  it("keeps owner-added rows that the module accepts and ignores other kinds", () => {
    const html = { ...ROW, id: "00000000-0000-4000-8000-000000000002", url: "https://owner.example/page", kind: "html_list" as const };
    const out = resolveSources({ ...OPTIONS, declared: [], rows: [ROW, html] });
    expect(out).toHaveLength(1);
    expect(out[0]?.url).toBe(ROW.url);
  });

  it("returns enabled rows in fetch order", () => {
    const second = { ...ROW, id: "00000000-0000-4000-8000-000000000003", url: "https://second.example/feed", fetch_order: 5 };
    const out = resolveSources({ ...OPTIONS, declared: [DECLARED], rows: [ROW, second] });
    expect(out.map((source) => source.url)).toEqual([second.url, DECLARED.url, ROW.url]);
  });
});

describe("sourcesRepo.seedDefaults", () => {
  it("adds missing defaults and never overwrites owner edits", async () => {
    const db = createFakeQueryClient();
    const seed = {
      module: "earning" as const,
      name: "Default",
      url: "https://default.example/feed",
      kind: "rss" as const,
      parserKey: "rss",
      language: "en" as const,
      trust: 70,
      fetchOrder: 10,
    };

    await sourcesRepo.seedDefaults(db.client, [seed]);
    await db.client.table("sources").update(
      { is_enabled: false, trust: 22, fetch_order: 3 },
      [{ column: "url", op: "eq", value: seed.url }],
    );
    await sourcesRepo.seedDefaults(db.client, [{ ...seed, name: "Changed name", trust: 90, fetchOrder: 99 }]);

    const row = db.rows("sources")[0];
    expect(row).toMatchObject({ name: "Default", is_enabled: false, trust: 22, fetch_order: 3 });
    expect(db.rows("sources")).toHaveLength(1);
  });
});
