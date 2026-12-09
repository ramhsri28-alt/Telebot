import { afterEach, describe, expect, it } from "vitest";

import { deploymentPolicy, deploymentScope, refuseUnlessPrivileged } from "./deployment";

const ORIGINAL = { ...process.env };

afterEach(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in ORIGINAL)) delete process.env[key];
  }
  Object.assign(process.env, ORIGINAL);
});

function env(values: Record<string, string | undefined>): NodeJS.ProcessEnv {
  return values as NodeJS.ProcessEnv;
}

describe("deployment policy", () => {
  it("treats a Vercel production deployment as privileged", () => {
    const policy = deploymentPolicy(env({ VERCEL: "1", VERCEL_ENV: "production" }));

    expect(policy).toEqual({
      scope: "production",
      privileged: true,
      reason: "production_deployment",
    });
    expect(refuseUnlessPrivileged(env({ VERCEL: "1", VERCEL_ENV: "production" }))).toBeNull();
  });

  it("makes a preview deployment read-only", () => {
    const values = env({ VERCEL: "1", VERCEL_ENV: "preview" });

    expect(deploymentScope(values)).toBe("preview");
    expect(deploymentPolicy(values).privileged).toBe(false);
    expect(refuseUnlessPrivileged(values)).toMatchObject({
      ok: false,
      error: "read_only_environment",
      scope: "preview",
    });
  });

  it("makes a Vercel development deployment read-only", () => {
    const values = env({ VERCEL: "1", VERCEL_ENV: "development" });

    expect(deploymentPolicy(values)).toMatchObject({ scope: "development", privileged: false });
    expect(refuseUnlessPrivileged(values)).toMatchObject({ error: "read_only_environment" });
  });

  it("fails closed when VERCEL_ENV is missing on Vercel", () => {
    expect(deploymentPolicy(env({ VERCEL: "1" }))).toMatchObject({
      scope: "preview",
      privileged: false,
    });
  });

  it("allows the owner's local environment, where Vercel cannot run the code", () => {
    const values = env({});

    expect(deploymentPolicy(values)).toEqual({
      scope: "local",
      privileged: true,
      reason: "local_owner_environment",
    });
  });

  it("ignores VERCEL_ENV alone, so a stray value off Vercel changes nothing", () => {
    expect(deploymentScope(env({ VERCEL_ENV: "production" }))).toBe("local");
  });
});

describe("refuseUnlessPrivileged", () => {
  it("returns one refusal shape for every read-only scope", () => {
    for (const scope of ["preview", "development"]) {
      const refusal = refuseUnlessPrivileged(env({ VERCEL: "1", VERCEL_ENV: scope }));
      expect(refusal?.error).toBe("read_only_environment");
      expect(refusal?.message).toContain(scope);
    }
  });
});
