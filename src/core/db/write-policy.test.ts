import { describe, expect, it } from "vitest";

import { createFakeQueryClient } from "./testing/fake-query-client";
import { applyWritePolicy, readOnlyQueryClient } from "./write-policy";

const PREVIEW = { scope: "preview" as const, privileged: false, reason: "read_only_preview_deployment" };
const PRODUCTION = {
  scope: "production" as const,
  privileged: true,
  reason: "production_deployment",
};

describe("read-only database port", () => {
  it("refuses every write in a preview deployment", async () => {
    const fake = createFakeQueryClient();
    const client = applyWritePolicy(fake.client, PREVIEW);

    const inserted = await client.table("owner_settings").insert([{ age: 18 }]);
    const upserted = await client
      .table("owner_settings")
      .upsert([{ age: 18 }], { onConflict: "id" });
    const updated = await client.table("owner_settings").update({ age: 18 }, []);
    const called = await client.call("reserve_ai_attempt", {});

    for (const result of [inserted, upserted, updated, called]) {
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("read_only_environment");
    }

    // Nothing reached the database.
    expect(fake.rows("owner_settings")).toHaveLength(0);
  });

  it("still allows reads, so a preview can render the dashboard", async () => {
    const fake = createFakeQueryClient();
    const client = readOnlyQueryClient(fake.client);

    const rows = await client.table("owner_settings").select();
    expect(rows.ok).toBe(true);
  });

  it("leaves a production client untouched", async () => {
    const fake = createFakeQueryClient();
    const client = applyWritePolicy(fake.client, PRODUCTION);

    const written = await client
      .table("owner_settings")
      .upsert([{ age: 18, country: "NP" }], { onConflict: "id" });

    expect(written.ok).toBe(true);
    expect(fake.rows("owner_settings")).toHaveLength(1);
  });
});
