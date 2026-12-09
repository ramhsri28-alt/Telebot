/**
 * Production-only write policy.
 *
 * One process-level answer to "may this deployment change production state?".
 * Every privileged action (database writes, Telegram sends, collection and
 * delivery runs, Vercel schedule changes) asks this module instead of testing
 * `VERCEL` or `VERCEL_ENV` in its own way.
 *
 * Vercel sets `VERCEL` on every deployment and `VERCEL_ENV` to `production`,
 * `preview` or `development`. Preview deployments are reachable by URL and share
 * the project's environment variables, so they must never write the shared
 * Supabase database or send a production Telegram message. `local` (no `VERCEL`)
 * is the owner's own machine, which is the trusted development environment.
 *
 * Fail closed: an unknown `VERCEL_ENV` is treated as `preview`.
 */

export type DeploymentScope = "production" | "preview" | "development" | "local";

export type DeploymentPolicy = {
  scope: DeploymentScope;
  /** True only where production writes, messages, jobs and schedules are allowed. */
  privileged: boolean;
  reason: string;
};

export function deploymentScope(env: NodeJS.ProcessEnv = process.env): DeploymentScope {
  if (!env.VERCEL) return "local";

  switch (env.VERCEL_ENV) {
    case "production":
      return "production";
    case "development":
      return "development";
    default:
      // `preview`, and any unknown or missing value, fail closed.
      return "preview";
  }
}

export function deploymentPolicy(env: NodeJS.ProcessEnv = process.env): DeploymentPolicy {
  const scope = deploymentScope(env);

  if (scope === "production") {
    return { scope, privileged: true, reason: "production_deployment" };
  }
  if (scope === "local") {
    return { scope, privileged: true, reason: "local_owner_environment" };
  }
  return { scope, privileged: false, reason: `read_only_${scope}_deployment` };
}

/** True when this process may perform a production write or side effect. */
export function isPrivilegedDeployment(env: NodeJS.ProcessEnv = process.env): boolean {
  return deploymentPolicy(env).privileged;
}

export const READ_ONLY_ENVIRONMENT = "read_only_environment" as const;

export type EnvironmentRefusal = {
  ok: false;
  error: typeof READ_ONLY_ENVIRONMENT;
  message: string;
  scope: DeploymentScope;
};

/**
 * `null` when the request may proceed, or the refusal body a route returns.
 * Routes call this before reading the database, so a refused request has no side
 * effect at all.
 */
export function refuseUnlessPrivileged(
  env: NodeJS.ProcessEnv = process.env,
): EnvironmentRefusal | null {
  const policy = deploymentPolicy(env);
  if (policy.privileged) return null;

  return {
    ok: false,
    error: READ_ONLY_ENVIRONMENT,
    message: `This ${policy.scope} deployment is read-only. The action is allowed only in production.`,
    scope: policy.scope,
  };
}
