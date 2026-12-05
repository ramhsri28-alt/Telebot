#!/usr/bin/env node
// scripts/verify-supabase.mjs
//
// Read-only verification of a Supabase project against this repository's
// migration set. It never prints secret values and never writes or deletes
// production data: it only runs SELECT ... LIMIT 0 / count probes and one
// deliberately-invalid RPC call that raises before touching any row.
//
// Usage:
//   node --env-file=.env.local scripts/verify-supabase.mjs
//   (or export SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY first)
//
// Exit codes: 0 = all required objects present and reachable,
//             1 = at least one object missing / unreachable / misconfigured.

import { createClient } from "@supabase/supabase-js";

const REQUIRED_TABLES = [
  "sources",
  "items",
  "item_modules",
  "earning_opportunities",
  "career_opportunities",
  "news_clusters",
  "news_briefs",
  "loksewa_topics",
  "loksewa_questions",
  "loksewa_attempts",
  "loksewa_reviews",
  "telegram_users",
  "subscriptions",
  "runs",
  "deliveries",
  "ai_usage",
  "dashboard_login_attempts",
  "owner_settings",
];

const REQUIRED_FUNCTIONS = ["claim_delivery"];

function fail(message) {
  console.error(`[verify-supabase] FAIL: ${message}`);
}

function ok(message) {
  console.log(`[verify-supabase] OK: ${message}`);
}

async function main() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !key) {
    fail(
      "SUPABASE_URL and/or SUPABASE_SERVICE_ROLE_KEY is not set. " +
        "Set them in .env.local (never commit real values) and re-run with " +
        "node --env-file=.env.local scripts/verify-supabase.mjs",
    );
    process.exit(1);
  }

  // Validate URL shape without printing it.
  let parsedUrl;
  try {
    parsedUrl = new URL(url);
  } catch {
    fail("SUPABASE_URL is not a valid URL.");
    process.exit(1);
  }
  if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") {
    fail("SUPABASE_URL must use http(s).");
    process.exit(1);
  }

  const client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });

  let failures = 0;

  // 1. Tables: a head/count probe verifies existence AND service-role readability.
  for (const table of REQUIRED_TABLES) {
    const { error, count } = await client
      .from(table)
      .select("*", { count: "exact", head: true });
    if (error) {
      fail(`table '${table}' not readable: ${error.message}`);
      failures += 1;
    } else {
      ok(`table '${table}' present (rows: ${count ?? 0})`);
    }
  }

  // 2. owner_settings singleton row (created by the migration).
  {
    const { data, error } = await client
      .from("owner_settings")
      .select("id")
      .eq("id", "owner")
      .limit(1);
    if (error) {
      fail(`owner_settings singleton check failed: ${error.message}`);
      failures += 1;
    } else if (!Array.isArray(data) || data.length === 0) {
      fail("owner_settings singleton row (id = 'owner') is missing; re-run migrations.");
      failures += 1;
    } else {
      ok("owner_settings singleton row present");
    }
  }

  // 3. RPC reachability: claim_delivery with an invalid lease must raise the
  //    documented check_violation *before* any insert, proving the function
  //    exists, is callable by the service role, and is not exposed in a
  //    broken way. We never pass a valid lease, so no row is created.
  for (const fn of REQUIRED_FUNCTIONS) {
    if (fn === "claim_delivery") {
      const { error } = await client.rpc("claim_delivery", {
        p_chat_id: 1,
        p_module: "news",
        p_run_key: "2020-01-01",
        p_lease_ms: 0,
        p_lease_owner: "verify-supabase",
        p_slot: 0,
      });
      if (!error) {
        fail("claim_delivery(lease_ms=0) unexpectedly succeeded; check the function.");
        failures += 1;
        continue;
      }
      const msg = (error.message || "").toLowerCase();
      if (
        msg.includes("could not find") ||
        msg.includes("does not exist") ||
        msg.includes("permission denied") ||
        msg.includes("not allowed")
      ) {
        fail(`function 'claim_delivery' not callable: ${error.message}`);
        failures += 1;
      } else {
        ok("function 'claim_delivery' present and service-role callable");
      }
    }
  }

  // 4. RLS posture is verified indirectly: anon must not read items. We cannot
  //    safely test with the service-role key alone; print a reminder instead.
  console.log(
    "[verify-supabase] NOTE: RLS/anon isolation must be verified separately " +
      "(see supabase/verify.sql and supabase/README.md).",
  );

  if (failures > 0) {
    fail(`${failures} check(s) failed.`);
    process.exit(1);
  }
  ok("all required database objects present and reachable.");
  process.exit(0);
}

main().catch((err) => {
  fail(`unexpected error: ${err && err.message ? err.message : String(err)}`);
  process.exit(1);
});
