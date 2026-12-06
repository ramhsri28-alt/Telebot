import { z } from "zod";

/**
 * Zod-validated environment access.
 *
 * Rules (AGENTS.md §3):
 * - Never throw at import time: `/api/health` must be able to report a broken
 *   configuration instead of crashing the deployment.
 * - Report variable *names* only. Never echo, log or return a value.
 * - Every capability is derived, not assumed. A missing key means the feature
 *   is unavailable and its caller uses the deterministic path.
 *
 * This module must only ever be imported by server code.
 */

if (typeof window !== "undefined") {
  throw new Error("core/config/env is server-only and must not be imported by client code");
}

const emptyToUndefined = (value: unknown): unknown =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

const optionalString = (minLength = 1) =>
  z.preprocess(emptyToUndefined, z.string().min(minLength).optional());

const optionalUrl = z.preprocess(emptyToUndefined, z.string().url().optional());

const optionalInteger = (min: number, max: number) =>
  z.preprocess(emptyToUndefined, z.coerce.number().int().min(min).max(max).optional());

const booleanFromString = z.preprocess(
  emptyToUndefined,
  z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
);

/** Same parser, but a capability that is on unless it is switched off. */
const booleanFromStringDefaultOn = z.preprocess(
  emptyToUndefined,
  z
    .enum(["true", "false"])
    .default("true")
    .transform((value) => value === "true"),
);

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),

  NEXT_PUBLIC_APP_URL: z.preprocess(
    emptyToUndefined,
    z.string().url().default("http://localhost:3000"),
  ),

  // Supabase — server only. Validated here so a malformed URL fails loudly.
  SUPABASE_URL: optionalUrl,
  SUPABASE_SERVICE_ROLE_KEY: optionalString(20),

  // Cron
  CRON_SECRET: optionalString(16),
  CRON_MAX_DURATION_MS: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(1_000).max(290_000).default(55_000),
  ),

  // Telegram
  TELEGRAM_BOT_TOKEN: optionalString(20),
  TELEGRAM_WEBHOOK_SECRET: optionalString(8),
  TELEGRAM_OWNER_CHAT_ID: z.preprocess(emptyToUndefined, z.string().regex(/^-?\d+$/).optional()),

  // Dashboard (single-owner login). Absent ⇒ dashboard fails closed.
  DASHBOARD_PASSWORD: optionalString(8),
  DASHBOARD_SESSION_SECRET: optionalString(16),

  // Owner profile — drives the age and country eligibility gates.
  OWNER_AGE: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(13).max(120).default(17),
  ),
  OWNER_COUNTRY: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .regex(/^[A-Z]{2}$/)
      .default("NP"),
  ),

  // AI gateway — optional everywhere.
  AI_ENABLED: booleanFromString,
  AI_PROVIDER: z.preprocess(
    emptyToUndefined,
    z.enum(["openai-compatible", "anthropic", "none"]).default("none"),
  ),
  AI_BASE_URL: optionalUrl,
  AI_API_KEY: optionalString(8),
  AI_MODEL: optionalString(1),
  AI_TIMEOUT_MS: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(1_000).max(60_000).default(20_000),
  ),
  AI_MAX_CALLS_PER_DAY: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(0).max(1_000).default(50),
  ),
  // Retries per provider on a recoverable failure (429, 5xx, timeout).
  AI_MAX_RETRIES: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(0).max(3).default(1),
  ),
  // Ask the provider for `response_format: { type: "json_object" }`. On by
  // default; some OpenAI-compatible gateways reject the field, so it can be off.
  AI_JSON_MODE: booleanFromStringDefaultOn,
  // Optional single-hop fallback: a second OpenAI-compatible endpoint, tried
  // once the primary has failed recoverably. Absent ⇒ no second hop.
  AI_FALLBACK_BASE_URL: optionalUrl,
  AI_FALLBACK_API_KEY: optionalString(8),
  AI_FALLBACK_MODEL: optionalString(1),

  LOG_LEVEL: z.preprocess(
    emptyToUndefined,
    z.enum(["debug", "info", "warn", "error"]).default("info"),
  ),

  CRON_MODULES: optionalInteger(0, 100), // reserved; unused in Stage 1
});

export type AppConfig = z.infer<typeof envSchema>;

export type Capabilities = {
  database: boolean;
  cron: boolean;
  telegram: boolean;
  dashboard: boolean;
  ai: boolean;
};

export type ConfigResult =
  | { ok: true; config: AppConfig; capabilities: Capabilities; warnings: string[] }
  | { ok: false; issues: string[]; warnings: string[] };

const AI_REQUIRED_NAMES = ["AI_BASE_URL", "AI_API_KEY", "AI_MODEL"] as const;

function deriveCapabilities(config: AppConfig): { capabilities: Capabilities; warnings: string[] } {
  const warnings: string[] = [];

  const database = Boolean(config.SUPABASE_URL && config.SUPABASE_SERVICE_ROLE_KEY);
  const cron = Boolean(config.CRON_SECRET);
  const telegram = Boolean(config.TELEGRAM_BOT_TOKEN && config.TELEGRAM_WEBHOOK_SECRET);
  const dashboard = Boolean(config.DASHBOARD_PASSWORD && config.DASHBOARD_SESSION_SECRET);

  if (config.AI_ENABLED) {
    const missing: string[] = AI_REQUIRED_NAMES.filter((name) => !config[name]);
    if (config.AI_PROVIDER === "none") missing.push("AI_PROVIDER");
    if (missing.length > 0) {
      warnings.push(
        `AI_ENABLED is true but the gateway is not configured (missing: ${missing.join(", ")}). Falling back to deterministic output.`,
      );
    }
  }

  if (config.AI_ENABLED && config.AI_FALLBACK_BASE_URL && !config.AI_FALLBACK_MODEL) {
    warnings.push(
      "AI_FALLBACK_BASE_URL is set without AI_FALLBACK_MODEL; the fallback provider is ignored.",
    );
  }

  const ai =
    config.AI_ENABLED &&
    config.AI_PROVIDER !== "none" &&
    Boolean(config.AI_BASE_URL && config.AI_API_KEY && config.AI_MODEL);

  return { capabilities: { database, cron, telegram, dashboard, ai }, warnings };
}

/**
 * Parse an environment source without touching `process.env`. Exported for
 * tests; production code calls `getConfigResult()`.
 */
export function readConfig(source: Record<string, string | undefined>): ConfigResult {
  const parsed = envSchema.safeParse(source);

  if (!parsed.success) {
    const issues = parsed.error.issues.map(
      (issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`,
    );
    return { ok: false, issues, warnings: [] };
  }

  const { capabilities, warnings } = deriveCapabilities(parsed.data);
  return { ok: true, config: parsed.data, capabilities, warnings };
}

let cached: ConfigResult | undefined;

/** Memoised access to the validated process environment. Never throws. */
export function getConfigResult(): ConfigResult {
  cached ??= readConfig(process.env);
  return cached;
}

/** Visible for tests only: clears the memoised result. */
export function resetConfigCache(): void {
  cached = undefined;
}
