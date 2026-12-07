#!/usr/bin/env node
// scripts/check-migration-history.mjs
//
// Offline consistency check for the local migration set against the recorded
// hosted history (supabase/migration-history.json). It never connects to a
// database: the hosted values are the ones captured by the read-only audit.
//
// Why this exists: the first sixteen migrations were applied through the hosted
// SQL Editor, so supabase_migrations.schema_migrations stores *apply timestamps*
// (e.g. 20261205110146) instead of the local filename timestamps
// (20261204090000_helpers). The Supabase CLI compares timestamps only, so every
// file looks unapplied and `supabase db push` refuses with a history mismatch.
// The mapping file records the evidence; this script proves the mapping still
// covers exactly the files on disk and prints the reconciliation commands.
//
// Usage:
//   node scripts/check-migration-history.mjs            # check only
//   node scripts/check-migration-history.mjs --commands # check + print commands
//
// Exit codes: 0 = consistent, 1 = inconsistency found.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();
const MIGRATIONS_DIR = join(ROOT, "supabase", "migrations");
const HISTORY_FILE = join(ROOT, "supabase", "migration-history.json");

function fail(message) {
  console.error(`[migration-history] FAIL: ${message}`);
}

function ok(message) {
  console.log(`[migration-history] OK: ${message}`);
}

function loadHistory() {
  return JSON.parse(readFileSync(HISTORY_FILE, "utf8"));
}

function localMigrations() {
  return readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith(".sql"))
    .sort();
}

function main() {
  const history = loadHistory();
  const files = localMigrations();
  const failures = [];

  if (!Array.isArray(history.applied) || !Array.isArray(history.pending)) {
    fail("migration-history.json must have `applied` and `pending` arrays");
    process.exit(1);
  }

  // 1. Filenames are strictly ascending, unique and well-formed.
  const versionPattern = /^(\d{14})_[a-z0-9_]+\.sql$/;
  let previous = "";
  for (const file of files) {
    const match = versionPattern.exec(file);
    if (!match) {
      failures.push(`'${file}' is not named YYYYMMDDHHMMSS_description.sql`);
      continue;
    }
    if (file <= previous) {
      failures.push(`'${file}' is not after '${previous}' in filename order`);
    }
    previous = file;
  }

  const versionsOnDisk = new Map(files.map((file) => [file.slice(0, 14), file]));

  // 2. Every recorded applied migration still exists with the same filename.
  const appliedVersions = new Set();
  for (const entry of history.applied) {
    const file = versionsOnDisk.get(entry.version);
    if (!file) {
      failures.push(`recorded version ${entry.version} has no local file (renamed or deleted?)`);
      continue;
    }
    if (file !== entry.name) {
      failures.push(`recorded version ${entry.version} is '${entry.name}' but the file is '${file}'`);
    }
    if (!entry.hostedVersion || !/^\d{14}$/.test(entry.hostedVersion)) {
      failures.push(`recorded hostedVersion for ${entry.version} is not a 14-digit timestamp`);
    }
    appliedVersions.add(entry.version);
  }

  // 3. Every pending migration exists and is genuinely newer than the applied set.
  const lastApplied = Math.max(0, ...[...appliedVersions].map(Number));
  const pendingVersions = new Set();
  for (const name of history.pending) {
    const version = name.slice(0, 14);
    if (!versionsOnDisk.has(version)) {
      failures.push(`pending migration '${name}' has no local file`);
      continue;
    }
    if (appliedVersions.has(version)) {
      failures.push(`'${name}' is listed as both applied and pending`);
    }
    if (Number(version) <= lastApplied) {
      failures.push(`pending migration '${name}' is older than an applied migration`);
    }
    pendingVersions.add(version);
  }

  // 4. Everything on disk is classified exactly once.
  for (const [version, file] of versionsOnDisk) {
    if (appliedVersions.has(version) || pendingVersions.has(version)) continue;
    failures.push(`'${file}' is not listed in migration-history.json (applied or pending)`);
  }

  if (failures.length > 0) {
    for (const failure of failures) fail(failure);
    process.exit(1);
  }

  ok(`${appliedVersions.size} applied (recorded) + ${pendingVersions.size} pending = ${files.length} local migrations`);

  if (process.argv.includes("--commands")) {
    console.log("");
    console.log("# Run from the repository root, with the project linked:");
    console.log("#   supabase link --project-ref " + (history.projectRef ?? "<project-ref>"));
    console.log("#");
    console.log("# Step 1 — mark the sixteen already-applied migrations under their LOCAL");
    console.log("# timestamps. This only writes supabase_migrations rows; it runs no SQL.");
    for (const entry of history.applied) {
      console.log(`supabase migration repair --status applied ${entry.version}`);
    }
    console.log("#");
    console.log("# Step 2 — confirm the CLI now sees a clean history (no pending legacy rows):");
    console.log("supabase migration list --linked");
    console.log("#");
    console.log("# Step 3 — review, then apply only the pending migrations:");
    for (const name of history.pending) console.log(`#   ${name}`);
    console.log("supabase db push --dry-run");
    console.log("supabase db push");
  } else {
    console.log("[migration-history] Re-run with --commands to print the reconciliation steps.");
  }
}

main();
