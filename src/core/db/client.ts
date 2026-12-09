import { getConfigResult } from "@/core/config/env";
import { dbFail, dbOk, type DbResult, type QueryClient } from "./query-client";
import { createSupabaseQueryClient } from "./supabase-query-client";
import { applyWritePolicy } from "./write-policy";

/**
 * The only place a Supabase client is constructed (AGENTS.md §3.3). Server-only:
 * the service-role key must never reach a browser bundle, so importing this from
 * client code fails loudly instead of shipping the key.
 *
 * Missing or invalid configuration is reported as a typed failure; callers then
 * take the "not configured" path rather than crashing the deployment.
 *
 * Outside production the client is read-only: preview and development deployments
 * share this project's environment variables, so the write policy is applied here,
 * at the single point where the service-role client is built, and not per caller.
 */

if (typeof window !== "undefined") {
  throw new Error("core/db/client is server-only and must not be imported by client code");
}

type CacheEntry = { url: string; serviceRoleKey: string; client: QueryClient };

let cache: CacheEntry | undefined;

export function getQueryClient(): DbResult<QueryClient> {
  const config = getConfigResult();
  if (!config.ok) {
    return dbFail({ message: "invalid_configuration", code: "invalid_configuration" });
  }

  const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = config.config;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    return dbFail({ message: "database_not_configured", code: "database_not_configured" });
  }

  if (cache?.url !== SUPABASE_URL || cache.serviceRoleKey !== SUPABASE_SERVICE_ROLE_KEY) {
    cache = {
      url: SUPABASE_URL,
      serviceRoleKey: SUPABASE_SERVICE_ROLE_KEY,
      client: createSupabaseQueryClient({
        url: SUPABASE_URL,
        serviceRoleKey: SUPABASE_SERVICE_ROLE_KEY,
      }),
    };
  }

  return dbOk(applyWritePolicy(cache.client));
}

/** Visible for tests only: drops the memoised client. */
export function resetQueryClientCache(): void {
  cache = undefined;
}
