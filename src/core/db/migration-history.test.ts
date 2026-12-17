import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The local migration set must stay reconcilable with the hosted history.
 *
 * `supabase/migration-history.json` records the hosted apply-timestamp versions
 * observed by the read-only audit. If a filename is renamed, added or removed
 * without updating that file, `supabase migration list` can no longer be made to
 * agree with the hosted project — this test fails first (and
 * scripts/check-migration-history.mjs reports the same thing offline).
 *
 * A clean history needs both repair directions: the sixteen local timestamps are
 * inserted and the sixteen legacy apply-timestamp rows are deleted. The CLI
 * compares version strings only, so recording the local versions alone leaves the
 * legacy rows behind and `supabase db push` still refuses.
 */

const MIGRATIONS_DIR = join(process.cwd(), "supabase", "migrations");
const HISTORY_FILE = join(process.cwd(), "supabase", "migration-history.json");

type HistoryEntry = { version: string; name: string; hostedVersion: string };
type History = { applied: HistoryEntry[]; pending: string[] };

function migrationFiles(): string[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith(".sql"))
    .sort();
}

function history(): History {
  return JSON.parse(readFileSync(HISTORY_FILE, "utf8")) as History;
}

describe("migration history reconciliation", () => {
  it("lists every local migration exactly once, as applied or pending", () => {
    const files = migrationFiles();
    const recorded = history();
    const versions = new Set([
      ...recorded.applied.map((entry) => entry.version),
      ...recorded.pending.map((name) => name.slice(0, 14)),
    ]);

    expect(files.map((file) => file.slice(0, 14)).sort()).toEqual([...versions].sort());
    expect(recorded.applied).toHaveLength(16);
  });

  it("keeps the recorded filename for each applied version, so no SQL is re-run", () => {
    const files = new Set(migrationFiles());
    for (const entry of history().applied) {
      expect(files.has(entry.name)).toBe(true);
      expect(entry.version).toMatch(/^\d{14}$/);
      expect(entry.hostedVersion).toMatch(/^\d{14}$/);
    }
  });

  it("records a distinct legacy version that is never also a local filename version", () => {
    const { applied } = history();
    const localVersions = new Set(applied.map((entry) => entry.version));
    const hostedVersions = applied.map((entry) => entry.hostedVersion);

    expect(new Set(hostedVersions).size).toBe(hostedVersions.length);
    for (const hostedVersion of hostedVersions) {
      expect(localVersions.has(hostedVersion)).toBe(false);
    }
  });

  it("lists the new migrations as pending after the recorded set", () => {
    expect(history().pending.slice(0, 3)).toEqual([
      "20261207100000_remove_loksewa_add_career.sql",
      "20261207110000_schedule_consistency.sql",
      "20261207120000_harden_rls_auto_enable.sql",
    ]);
    expect(history().pending).toContain("20261218090000_item_decision_reason.sql");
  });

  it("ships both repair directions in the read-only reconciliation query", () => {
    const sql = readFileSync(join(process.cwd(), "supabase", "history-reconciliation.sql"), "utf8");
    for (const entry of history().applied) {
      // Direction A: local version recorded as applied.
      expect(sql).toContain(
        `('${entry.version}', '${entry.name.replace(/\.sql$/, "")}', '${entry.hostedVersion}')`,
      );
      // Direction B: legacy hosted version reverted afterwards.
      expect(sql).toContain(`('${entry.hostedVersion}', '${entry.version}')`);
    }
    expect(sql).toContain("supabase migration repair --status applied");
    expect(sql).toContain("supabase migration repair --status reverted");
    expect(sql).toContain("RECONCILED");
  });

  it("ships the offline checker with both command lists and the ordering rule", () => {
    const script = readFileSync(join(process.cwd(), "scripts", "check-migration-history.mjs"), "utf8");
    expect(script).toContain("migration-history.json");
    expect(script).toContain("supabase migration repair --status applied");
    expect(script).toContain("supabase migration repair --status reverted");
    expect(script).toContain("--remote");
    // Insert before delete: reverting first could lose the record of applied SQL.
    expect(script.indexOf("--status applied ${entry.version}")).toBeLessThan(
      script.indexOf("--status reverted ${entry.hostedVersion}"),
    );
  });
});
