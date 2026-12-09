import { deploymentPolicy, type DeploymentPolicy } from "@/core/config/deployment";

import { dbFail, type DbResult, type QueryClient, type TableQuery } from "./query-client";

/**
 * Read-only enforcement at the database port.
 *
 * This is the last line of defence for the production-only write policy: even if a
 * route forgets its own guard, a preview or development deployment can still read,
 * but every `insert`, `upsert`, `update` and server-side function call returns a
 * typed `read_only_environment` failure instead of reaching Supabase.
 *
 * Reads stay available so a preview can render the dashboard safely.
 */

export const READ_ONLY_ENVIRONMENT = "read_only_environment";

async function refusal<T>(): Promise<DbResult<T>> {
  return dbFail({
    message: "read_only_environment: this deployment may not write production data",
    code: READ_ONLY_ENVIRONMENT,
  });
}

export function readOnlyQueryClient(client: QueryClient): QueryClient {
  return {
    table<T>(name: string): TableQuery<T> {
      const query = client.table<T>(name);
      return {
        select: (options) => query.select(options),
        count: (options) => query.count(options),
        insert: () => refusal(),
        upsert: () => refusal(),
        update: () => refusal(),
      };
    },
    call: () => refusal(),
  };
}

export function applyWritePolicy(
  client: QueryClient,
  policy: DeploymentPolicy = deploymentPolicy(),
): QueryClient {
  return policy.privileged ? client : readOnlyQueryClient(client);
}
