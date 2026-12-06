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
 *   disabled → unconfigured → reserve an attempt → call → parse → validate
 *   → one repair → next provider (single hop) → `fallback()`
 *
 * Two invariants matter more than the happy path:
 *
 *   1. `generate` never rejects. A provider that throws, a ledger write that
 *      fails, and a reservation that cannot be made all end in the caller's
 *      fallback — never in an unhandled rejection.
 *   2. The daily cap is not advisory. Each provider call reserves a slot through
 *      `reserve_ai_attempt()`, which increments one counter row atomically and
 *      then writes the ledger row. If the ledger cannot answer, no call is made:
 *      a broken counter must never turn `AI_MAX_CALLS_PER_DAY` into "unlimited".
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
  /** Transport retries per provider turn on a recoverable failure. Clamped to 0–3. */
  maxRetries?: number;
  /**
   * Usage ledger and budget counter. Without it there is no ledger and no cap —
   * a test/dev shape, never a quiet way to exceed a configured limit.
   */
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

type Reservation =
  | { kind: "reserved"; attemptId: string | null }
  | { kind: "budget_exhausted" }
  | { kind: "unavailable"; message: string };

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

function clampTimeout(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.min(60_000, Math.max(1_000, Math.trunc(value)));
}

export function createAiGateway(options: AiGatewayOptions): AiGateway {
  const providers = options.providers ?? [];
  const timeoutMs = clampTimeout(options.timeoutMs);
  const maxCallsPerDay = options.maxCallsPerDay ?? DEFAULT_MAX_CALLS_PER_DAY;
  const maxRetries = clampAttempts(options.maxRetries, DEFAULT_MAX_RETRIES);
  const db = options.db ?? null;
  const now = options.now ?? (() => new Date());
  const sleep = options.sleep ?? defaultSleep;
  const log = options.log ?? defaultLog;

  const enabled = options.enabled && providers.length > 0;

  /**
   * Ledger bookkeeping. It is never allowed to fail the generation: an
   * `ai_usage` row that cannot be finished is a warning, not a lost digest.
   */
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

    try {
      const finished = await aiUsageRepo.finishAttempt(db, attemptId, patch);
      if (!finished.ok) {
        log({
          level: "warn",
          stage: "ai",
          event: "ledger_write_failed",
          error_code: finished.error.code ?? "db_error",
        });
      }
    } catch {
      log({
        level: "warn",
        stage: "ai",
        event: "ledger_write_failed",
        error_code: "db_exception",
      });
    }
  }

  /**
   * Reserve one attempt, atomically.
   *
   * `budget_exhausted` is the normal end of a spent day. `unavailable` means the
   * ledger could not answer at all and the call is *not* made — failing closed is
   * the only behaviour that keeps a configured cap meaningful.
   *
   * The slot is taken by a single SQL function so that two concurrent
   * invocations cannot both take the last one.
   */
  async function reserveAttempt(
    provider: AiProvider,
    request: AiGenerateRequest<unknown>,
    attemptKind: "initial" | "repair",
    promptChars: number,
  ): Promise<Reservation> {
    if (!db) return { kind: "reserved", attemptId: null };

    const unavailable: Reservation = {
      kind: "unavailable",
      message: "the AI budget could not be reserved; using the deterministic path",
    };

    const input = {
      module: request.moduleId ?? null,
      task: request.task,
      provider: provider.name,
      model: provider.model,
      promptChars,
      attemptKind,
    };

    try {
      const reserved = await aiUsageRepo.reserveAttempt(
        db,
        input,
        nepalDayWindow(now()),
        maxCallsPerDay,
      );

      if (!reserved.ok) {
        log({
          level: "error",
          stage: "ai",
          event: "reservation_failed",
          task: request.task,
          provider: provider.name,
          error_code: reserved.error.code ?? "db_error",
        });
        return unavailable;
      }
      if (reserved.data === null) return { kind: "budget_exhausted" };
      return { kind: "reserved", attemptId: reserved.data.id };
    } catch {
      log({
        level: "error",
        stage: "ai",
        event: "reservation_failed",
        task: request.task,
        provider: provider.name,
        error_code: "db_exception",
      });
      return unavailable;
    }
  }

  async function callProvider<T>(
    provider: AiProvider,
    request: AiGenerateRequest<T>,
    user: string,
    attemptKind: "initial" | "repair",
    attemptId: string | null,
  ): Promise<AttemptOutcome<T>> {
    const startedAt = Date.now();

    let result: AiProviderResult;
    try {
      result = await provider.complete({
        model: provider.model,
        system: request.system,
        user,
        maxTokens: request.maxTokens ?? 600,
        temperature: request.temperature ?? 0.1,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      // An adapter is external code. A throw is a provider failure with a safe,
      // provider-independent code — not a gateway exception.
      await finishAttempt(attemptId, {
        ok: false,
        errorCode: "ai_unavailable",
        latencyMs: Math.max(0, Date.now() - startedAt),
      });
      return {
        kind: "failure",
        code: "ai_unavailable",
        message: "provider threw before returning a result",
        retryable: true,
        retryAfterMs: null,
      };
    }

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

  async function runGenerate<T>(request: AiGenerateRequest<T>): Promise<AiGeneration<T>> {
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
      // Transport retries are counted separately from the single repair. A repair
      // is a new turn with a corrected instruction, not a retry of a failed one,
      // so it gets its own retry allowance instead of consuming the initial turn's.
      let transportRetries = 0;

      // Bounded by construction: at most `maxRetries + 1` calls per turn, one
      // repair turn, and `maxRetries + 1` calls for that turn.
      for (;;) {
        const reservation = await reserveAttempt(
          provider,
          request,
          attemptKind,
          // What the provider actually receives: system + user turn, in characters.
          request.system.length + user.length,
        );

        if (reservation.kind === "budget_exhausted") {
          return fallback(
            "ai_budget_exhausted",
            "the daily AI call allowance is spent; using the deterministic path",
            null,
            null,
          );
        }
        if (reservation.kind === "unavailable") {
          return fallback(
            "ai_budget_unavailable",
            reservation.message,
            provider.name,
            provider.model,
          );
        }

        attempts += 1;
        const outcome = await callProvider(
          provider,
          request,
          user,
          attemptKind,
          reservation.attemptId,
        );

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
          if (outcome.retryable && transportRetries < maxRetries) {
            transportRetries += 1;
            const delay = Math.min(outcome.retryAfterMs ?? 250, MAX_RETRY_DELAY_MS);
            if (delay > 0) await sleep(delay);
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
          transportRetries = 0;
          attemptKind = "repair";
          user = `${request.user}\n\nYour previous reply was rejected because it did not match the required JSON schema (fields: ${outcome.message}). Reply again with one JSON object that follows the schema exactly. Use only the information above.`;
          continue;
        }
        break;
      }
    }

    return fallback(lastCode, lastMessage, lastProvider, lastModel);
  }

  async function generate<T>(request: AiGenerateRequest<T>): Promise<AiGeneration<T>> {
    try {
      return await runGenerate(request);
    } catch {
      // Last line of defence: whatever escaped (a malformed schema, a custom
      // provider, a clock failure), the caller gets its own fallback value.
      const message = "the AI gateway failed unexpectedly; using the deterministic path";
      log({
        level: "error",
        stage: "ai",
        event: "internal_error",
        task: request.task,
        error_code: "ai_internal_error",
      });
      return {
        source: "fallback",
        value: request.fallback({ code: "ai_internal_error", message, provider: null, model: null }),
        reason: "ai_internal_error",
        message,
        provider: null,
        model: null,
        attempts: 0,
      };
    }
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
  const jsonMode = config.AI_JSON_MODE;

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
        jsonMode,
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
        jsonMode,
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
