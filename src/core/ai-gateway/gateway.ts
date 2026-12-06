import { z } from "zod";

import { aiUsageRepo, type QueryClient } from "@/core/db";
import type { AppConfig } from "@/core/config/env";
import { nepalDayWindow } from "@/shared/utils/nepal-time";

import {
  createOpenAiCompatibleProvider,
  type FetchLike,
} from "./providers/openai-compatible";
import type {
  AiErrorCode,
  AiFallbackReason,
  AiGateway,
  AiGenerateRequest,
  AiGeneration,
  AiProvider,
  AiProviderResult,
} from "./types";

/**
 * The single place in the application that talks to a model.
 *
 * Resolution order, always terminating in a value:
 *
 *   disabled → unconfigured → daily budget spent → call → parse → validate
 *   → one repair → next provider (single hop) → `fallback()`
 *
 * The caller cannot throw the pipeline off course: `generate` never rejects, and
 * every attempt is written to `ai_usage` before the request leaves the process,
 * so a crash still consumes budget and a silent "AI is never used" state stays
 * visible.
 *
 * This module reads a server-only credential, so it refuses to load in a browser
 * bundle — the same guard `core/config/env` and `core/db/client` use.
 */

if (typeof window !== "undefined") {
  throw new Error("core/ai-gateway is server-only and must not be imported by client code");
}

const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_CALLS_PER_DAY = 50;
const DEFAULT_MAX_RETRIES = 1;
const MAX_RETRY_DELAY_MS = 2_000;

export type AiGatewayOptions = {
  enabled: boolean;
  /** Ordered: index 0 is the primary, index 1 the single-hop fallback. */
  providers?: readonly AiProvider[];
  timeoutMs?: number;
  maxCallsPerDay?: number;
  /** Retries per provider on a recoverable failure. Clamped to 0–3. */
  maxRetries?: number;
  /** Usage ledger and budget counter. Without it the gateway still works. */
  db?: QueryClient | null;
  now?: () => Date;
  /** Injected so retry tests do not wait. */
  sleep?: (ms: number) => Promise<void>;
  /** Structured, secret-free diagnostics. Defaults to one JSON line on stderr. */
  log?: (line: Record<string, unknown>) => void;
};

type AttemptOutcome<T> =
  | { kind: "value"; value: T; provider: string; model: string }
  | {
      kind: "failure";
      code: AiErrorCode;
      message: string;
      retryable: boolean;
      retryAfterMs: number | null;
    }
  | { kind: "invalid"; message: string };

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const defaultLog = (line: Record<string, unknown>): void => {
  // One JSON object per line. Only codes, labels and counts — never a prompt,
  // a completion, a key or a header.
  console.warn(JSON.stringify(line));
};

/** Strip a fenced code block; some gateways add one even in JSON mode. */
export function extractJsonText(text: string): string {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenced?.[1] ?? trimmed;
}

function validationPaths(error: z.ZodError): string {
  const paths = error.issues
    .map((issue) => issue.path.join(".") || "(root)")
    .slice(0, 8)
    .join(", ");
  return paths.length > 0 ? paths : "(root)";
}

function clampAttempts(value: number | undefined, fallbackValue: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallbackValue;
  return Math.min(3, Math.max(0, Math.trunc(value)));
}

export function createAiGateway(options: AiGatewayOptions): AiGateway {
  const providers = options.providers ?? [];
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxCallsPerDay = options.maxCallsPerDay ?? DEFAULT_MAX_CALLS_PER_DAY;
  const maxRetries = clampAttempts(options.maxRetries, DEFAULT_MAX_RETRIES);
  const db = options.db ?? null;
  const now = options.now ?? (() => new Date());
  const sleep = options.sleep ?? defaultSleep;
  const log = options.log ?? defaultLog;

  const enabled = options.enabled && providers.length > 0;

  async function startAttempt(
    provider: AiProvider,
    request: AiGenerateRequest<unknown>,
    attemptKind: "initial" | "repair",
    promptChars: number,
  ): Promise<string | null> {
    if (!db) return null;
    const recorded = await aiUsageRepo.recordAttempt(db, {
      module: request.moduleId ?? null,
      task: request.task,
      provider: provider.name,
      model: provider.model,
      promptChars,
      attemptKind,
    });
    // The ledger is bookkeeping, not a gate: a database hiccup must not stop the
    // AI call, and must not stop the run either.
    return recorded.ok ? recorded.data.id : null;
  }

  async function finishAttempt(
    attemptId: string | null,
    outcome: {
      ok: boolean;
      errorCode?: string | null;
      outputChars?: number;
      tokensIn?: number | null;
      tokensOut?: number | null;
      latencyMs: number;
    },
  ): Promise<void> {
    if (!db || !attemptId) return;
    const patch: Parameters<typeof aiUsageRepo.finishAttempt>[2] = {
      ok: outcome.ok,
      latencyMs: outcome.latencyMs,
    };
    if (!outcome.ok) patch.errorCode = outcome.errorCode ?? "ai_unknown_error";
    if (outcome.outputChars !== undefined) patch.outputChars = outcome.outputChars;
    if (typeof outcome.tokensIn === "number") patch.tokensIn = outcome.tokensIn;
    if (typeof outcome.tokensOut === "number") patch.tokensOut = outcome.tokensOut;
    await aiUsageRepo.finishAttempt(db, attemptId, patch);
  }

  async function callProvider<T>(
    provider: AiProvider,
    request: AiGenerateRequest<T>,
    user: string,
    attemptKind: "initial" | "repair",
  ): Promise<AttemptOutcome<T>> {
    const startedAt = Date.now();
    const attemptId = await startAttempt(provider, request, attemptKind, user.length);

    const result: AiProviderResult = await provider.complete({
      model: provider.model,
      system: request.system,
      user,
      maxTokens: request.maxTokens ?? 600,
      temperature: request.temperature ?? 0.1,
      signal: AbortSignal.timeout(timeoutMs),
    });

    const latencyMs = Math.max(0, Date.now() - startedAt);

    if (!result.ok) {
      await finishAttempt(attemptId, {
        ok: false,
        errorCode: result.code,
        latencyMs,
      });
      return {
        kind: "failure",
        code: result.code,
        message: result.message,
        retryable: result.retryable,
        retryAfterMs: result.retryAfterMs,
      };
    }

    const parsed = parseAndValidate(result.text, request.schema);
    if (!parsed.ok) {
      await finishAttempt(attemptId, {
        ok: false,
        errorCode: "ai_invalid_output",
        outputChars: result.text.length,
        tokensIn: result.tokensIn,
        tokensOut: result.tokensOut,
        latencyMs,
      });
      return { kind: "invalid", message: parsed.message };
    }

    await finishAttempt(attemptId, {
      ok: true,
      outputChars: result.text.length,
      tokensIn: result.tokensIn,
      tokensOut: result.tokensOut,
      latencyMs,
    });

    return {
      kind: "value",
      value: parsed.value,
      provider: provider.name,
      model: provider.model,
    };
  }

  async function overBudget(): Promise<boolean> {
    if (!db) return false;
    const window = nepalDayWindow(now());
    const exhausted = await aiUsageRepo.isBudgetExhausted(db, window, maxCallsPerDay);
    if (!exhausted.ok) {
      log({
        level: "warn",
        stage: "ai",
        event: "budget_check_failed",
        error_code: exhausted.error.code ?? "db_error",
      });
      // Unknown budget is treated as available: the ledger row written before
      // each call still caps nothing, but a broken counter must not silently
      // disable a configured provider.
      return false;
    }
    return exhausted.data;
  }

  async function generate<T>(request: AiGenerateRequest<T>): Promise<AiGeneration<T>> {
    const startedAt = Date.now();
    let attempts = 0;

    const fallback = (
      code: AiErrorCode,
      message: string,
      provider: string | null,
      model: string | null,
    ): AiGeneration<T> => {
      const reason: AiFallbackReason = { code, message, provider, model };
      if (code !== "ai_disabled" && code !== "ai_not_configured" && code !== "ai_budget_exhausted") {
        log({
          level: "warn",
          stage: "ai",
          event: "fallback",
          task: request.task,
          provider,
          model,
          error_code: code,
          attempts,
        });
      }
      return {
        source: "fallback",
        value: request.fallback(reason),
        reason: code,
        message,
        provider,
        model,
        attempts,
      };
    };

    if (!options.enabled) {
      return fallback("ai_disabled", "AI is disabled (AI_ENABLED is false or not set)", null, null);
    }
    if (providers.length === 0) {
      return fallback(
        "ai_not_configured",
        "AI_ENABLED is true but no provider is configured (AI_PROVIDER, AI_BASE_URL, AI_API_KEY, AI_MODEL)",
        null,
        null,
      );
    }
    if (await overBudget()) {
      return fallback(
        "ai_budget_exhausted",
        "the daily AI call allowance is spent; using the deterministic path",
        null,
        null,
      );
    }

    let lastCode: AiErrorCode = "ai_not_run";
    let lastMessage = "no provider answered";
    let lastProvider: string | null = null;
    let lastModel: string | null = null;

    for (const provider of providers) {
      lastProvider = provider.name;
      lastModel = provider.model;

      let user = request.user;
      let attemptKind: "initial" | "repair" = "initial";
      let repairUsed = false;
      let attemptIndex = 0;

      // The loop is bounded by construction: at most `maxRetries + 1` provider
      // calls, plus exactly one repair call, per provider.
      for (;;) {
        attempts += 1;
        const outcome = await callProvider(provider, request, user, attemptKind);

        if (outcome.kind === "value") {
          return {
            source: "ai",
            value: outcome.value,
            provider: outcome.provider,
            model: outcome.model,
            attempts,
            latencyMs: Math.max(0, Date.now() - startedAt),
          };
        }

        if (outcome.kind === "failure") {
          lastCode = outcome.code;
          lastMessage = outcome.message;
          if (outcome.retryable && attemptIndex < maxRetries) {
            const delay = Math.min(outcome.retryAfterMs ?? 250, MAX_RETRY_DELAY_MS);
            if (delay > 0) await sleep(delay);
            attemptIndex += 1;
            continue;
          }
          break;
        }

        // Invalid output: exactly one repair, with the field paths only. The
        // rejected completion is never echoed back to the model.
        lastCode = "ai_invalid_output";
        lastMessage = `model output did not match the required schema (fields: ${outcome.message})`;
        if (!repairUsed) {
          repairUsed = true;
          attemptKind = "repair";
          attemptIndex += 1;
          user = `${request.user}\n\nYour previous reply was rejected because it did not match the required JSON schema (fields: ${outcome.message}). Reply again with one JSON object that follows the schema exactly. Use only the information above.`;
          continue;
        }
        break;
      }
    }

    return fallback(lastCode, lastMessage, lastProvider, lastModel);
  }

  return {
    enabled,
    providerNames: providers.map((provider) => provider.name),
    generate,
  };
}

function parseAndValidate<T>(
  text: string,
  schema: z.ZodType<T>,
): { ok: true; value: T } | { ok: false; message: string } {
  let payload: unknown;
  try {
    payload = JSON.parse(extractJsonText(text));
  } catch {
    return { ok: false, message: "(not valid JSON)" };
  }

  const parsed = schema.safeParse(payload);
  if (!parsed.success) return { ok: false, message: validationPaths(parsed.error) };
  return { ok: true, value: parsed.data };
}

export type AiGatewayFromEnvOptions = {
  db?: QueryClient | null;
  fetchImpl?: FetchLike;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  log?: (line: Record<string, unknown>) => void;
};

/**
 * Build the gateway from validated configuration.
 *
 * A provider exists only when every value it needs is present, so a half-filled
 * environment yields `providers: []` and the deterministic path — never a call
 * with an empty key. `AI_ENABLED=false` stays a complete, tested mode.
 */
export function createAiGatewayFromConfig(
  config: AppConfig,
  options: AiGatewayFromEnvOptions = {},
): AiGateway {
  const providers: AiProvider[] = [];
  const baseUrl = config.AI_BASE_URL;
  const apiKey = config.AI_API_KEY;
  const model = config.AI_MODEL;

  if (
    config.AI_PROVIDER === "openai-compatible" &&
    typeof baseUrl === "string" &&
    typeof apiKey === "string" &&
    typeof model === "string"
  ) {
    providers.push(
      createOpenAiCompatibleProvider({
        baseUrl,
        apiKey,
        model,
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      }),
    );
  }

  const fallbackBaseUrl = config.AI_FALLBACK_BASE_URL;
  const fallbackModel = config.AI_FALLBACK_MODEL;
  const fallbackKey = config.AI_FALLBACK_API_KEY ?? apiKey;

  if (
    config.AI_PROVIDER === "openai-compatible" &&
    typeof fallbackBaseUrl === "string" &&
    typeof fallbackModel === "string" &&
    typeof fallbackKey === "string" &&
    fallbackBaseUrl !== baseUrl
  ) {
    providers.push(
      createOpenAiCompatibleProvider({
        baseUrl: fallbackBaseUrl,
        apiKey: fallbackKey,
        model: fallbackModel,
        name: "openai-compatible-fallback",
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      }),
    );
  }

  return createAiGateway({
    enabled: config.AI_ENABLED,
    providers,
    timeoutMs: config.AI_TIMEOUT_MS,
    maxCallsPerDay: config.AI_MAX_CALLS_PER_DAY,
    maxRetries: config.AI_MAX_RETRIES,
    db: options.db ?? null,
    ...(options.now ? { now: options.now } : {}),
    ...(options.sleep ? { sleep: options.sleep } : {}),
    ...(options.log ? { log: options.log } : {}),
  });
}
