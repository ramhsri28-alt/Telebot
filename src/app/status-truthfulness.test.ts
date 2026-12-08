import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

/**
 * Truthfulness guard for the two public surfaces.
 *
 * The earlier build labelled every module "implemented" from a literal in the JSX
 * and in the health route, which claimed success without reading any record. These
 * tests fail if a hardcoded status label comes back, and require both surfaces to
 * go through the status reader.
 */

async function readSource(relative: string): Promise<string> {
  return readFile(new URL(relative, import.meta.url), "utf8");
}

describe("homepage module badges", () => {
  it("has no hardcoded 'implemented' status", async () => {
    const page = await readSource("./page.tsx");

    expect(page).not.toMatch(/implemented/i);
    expect(page).not.toMatch(/>\s*working\s*</i);
  });

  it("renders collection state from the status reader", async () => {
    const page = await readSource("./page.tsx");

    expect(page).toContain("loadSiteStatus");
    expect(page).toContain("COLLECTION_STATE_LABELS");
    expect(page).toContain("DELIVERY_STATE_LABELS");
    // The unknown branch must exist so an unreadable database is not shown as ok.
    expect(page).toContain('every module is reported as <strong>unknown</strong>');
  });
});

describe("public health route", () => {
  it("does not hardcode module status", async () => {
    const route = await readSource("./api/health/route.ts");

    expect(route).not.toMatch(/implemented/i);
    expect(route).not.toMatch(/"ok"\s*as\s*const/);
  });

  it("derives module status from the database and keeps the response non-sensitive", async () => {
    const route = await readSource("./api/health/route.ts");

    expect(route).toContain("publicModuleStatuses");
    expect(route).toContain("loadSiteStatus");
    // No private detail is serialised by the public route.
    expect(route).not.toContain("lastError");
    expect(route).not.toContain("sources:");
    expect(route).not.toContain("chat_id");
    expect(route).toContain('"cache-control": "no-store"');
  });
});
