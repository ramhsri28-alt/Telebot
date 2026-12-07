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
  "news_details",
  "news_clusters",
  "news_briefs",
  "telegram_users",
  "subscriptions",
  "runs",
  "deliveries",
  "ai_usage",
  "ai_budget",
  "dashboard_login_attempts",
  "owner_settings",
];

const REQUIRED_FUNCTIONS = ["claim_delivery", "reserve_ai_attempt"];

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

  // 2b. Collection must precede the first delivery slot. This reads two columns
  //     of the singleton row only; it never prints the row.
  {
    const { data, error } = await client
      .from("owner_settings")
      .select(
        "earning_collection_enabled,earning_collection_time,career_collection_enabled,career_collection_time,news_collection_enabled,news_collection_time,delivery_times,notifications_enabled",
      )
      .eq("id", "owner")
      .limit(1);

    if (error) {
      fail(`collection schedule check failed: ${error.message}`);
      failures += 1;
    } else {
      const row = Array.isArray(data) ? data[0] : undefined;
      const deliveryTimes = Array.isArray(row?.delivery_times) ? row.delivery_times : [];
      const firstDelivery = deliveryTimes[0];
      if (row && row.notifications_enabled !== false && typeof firstDelivery === "string") {
        const offenders = ["earning", "career", "news"].filter((module) => {
          const enabled = row[`${module}_collection_enabled`];
          const time = row[`${module}_collection_time`];
          return enabled !== false && typeof time === "string" && time >= firstDelivery;
        });
        if (offenders.length > 0) {
          console.log(
            `[verify-supabase] WARN: ${offenders.join(", ")} collect at or after the first ` +
              `delivery (${firstDelivery}) — the delivery sweeper must use its look-back. ` +
              "Adjust the collection times in the dashboard if that is not intended.",
          );
        } else {
          ok("collection times precede the first delivery time");
        }
      }
    }
  }

  // 3. RPC reachability: claim_delivery with an invalid lease must raise the
  //    documented check_violation *before* any insert, proving the function
  //    exists, is callable by the service role, and is not exposed in a
  //    broken way. We never pass a valid lease, so no row is created.
  for (const fn of REQUIRED_FUNCTIONS) {
    if (fn === "reserve_ai_attempt") {
      // An invalid window raises check_violation before any row is touched.
      const { error } = await client.rpc("reserve_ai_attempt", {
        p_window_start: "2020-01-02T00:00:00Z",
        p_window_end: "2020-01-01T00:00:00Z",
        p_max_attempts: 1,
        p_module: "news",
        p_task: "verify",
        p_provider: "verify",
        p_model: "verify",
        p_prompt_chars: 0,
        p_attempt_kind: "initial",
      });
      if (!error) {
        fail("reserve_ai_attempt(invalid window) unexpectedly succeeded; check the function.");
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
        fail(`function 'reserve_ai_attempt' not callable: ${error.message}`);
        failures += 1;
      } else {
        ok("function 'reserve_ai_attempt' present and service-role callable");
      }
    }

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
