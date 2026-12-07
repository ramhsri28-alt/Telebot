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

  it("lists only the new migrations as pending", () => {
    expect(history().pending).toEqual([
      "20261207100000_remove_loksewa_add_career.sql",
      "20261207110000_schedule_consistency.sql",
      "20261207120000_harden_rls_auto_enable.sql",
    ]);
  });

  it("ships the read-only reconciliation query and the offline checker", () => {
    const sql = readFileSync(join(process.cwd(), "supabase", "history-reconciliation.sql"), "utf8");
    for (const entry of history().applied) {
      expect(sql).toContain(`('${entry.version}', '${entry.name.replace(/\.sql$/, "")}')`);
    }
    const script = readFileSync(join(process.cwd(), "scripts", "check-migration-history.mjs"), "utf8");
    expect(script).toContain("migration-history.json");
    expect(script).toContain("supabase migration repair --status applied");
  });
});
