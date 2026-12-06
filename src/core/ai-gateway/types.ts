import type { z } from "zod";

import type { ModuleId } from "@/shared/types/modules";

/**
 * The AI gateway's contract.
 *
 * One interface, no provider SDKs and no provider names leaking into feature
 * code. A caller says what shape it needs (`schema`), supplies `fallback`, and
 * always receives a value; only the provenance metadata tells it whether a model
 * answered.
 *
 * Everything here is `unknown`-safe: a provider returns text, the gateway parses
 * it, and the caller's Zod schema is the only thing that can declare success.
 */

/**
 * A failure the gateway understands. Using a closed set of codes (rather than a
 * provider's own error strings) is what lets the retry and fallback policy stay
 * provider-independent, and what keeps a raw provider body out of the logs.
 */
export const AI_ERROR_CODES = [
  /** `AI_ENABLED` is false — a supported, complete mode. */
  "ai_disabled",
  /** Enabled, but the provider, endpoint, key or model is missing. */
  "ai_not_configured",
  /** The Nepal-day allowance in `AI_MAX_CALLS_PER_DAY` is spent. */
  "ai_budget_exhausted",
  /** The allowance could not be reserved (ledger unreachable), so no call was made. */
  "ai_budget_unavailable",
  /** 401/403 from the provider: the credential was rejected. */
  "ai_unauthorized",
  /** 429: the provider asked us to slow down. */
  "ai_rate_limited",
  /** The request exceeded `AI_TIMEOUT_MS`. */
  "ai_timeout",
  /** Network error, 5xx, or a body that was not a chat completion. */
  "ai_unavailable",
  /** 400/404/422: the request itself was wrong (bad model name, bad endpoint). */
  "ai_bad_request",
  /** The response body was not a usable chat completion. */
  "ai_invalid_response",
  /** The model's output was not JSON, or failed schema validation. */
  "ai_invalid_output",
  /** An unexpected error inside the gateway; the caller still received fallback. */
  "ai_internal_error",
  /** No provider was attempted at all. */
  "ai_not_run",
] as const;

export type AiErrorCode = (typeof AI_ERROR_CODES)[number];

/** One chat completion request, already rendered to text by the caller. */
export type AiProviderRequest = {
  model: string;
  /** The task instructions. Content is delimited inside `user`, never here. */
  system: string;
  user: string;
  maxTokens: number;
  temperature: number;
  /** Hard deadline for the whole call; the provider must pass it to `fetch`. */
  signal: AbortSignal;
};

export type AiProviderSuccess = {
  ok: true;
  /** The raw assistant text. Unvalidated: only the caller's schema may accept it. */
  text: string;
  tokensIn: number | null;
  tokensOut: number | null;
};

export type AiProviderFailure = {
  ok: false;
  code: AiErrorCode;
  /** Safe, provider-independent text: never a response body, never a key. */
  message: string;
  /** Worth one more attempt, or one hop to the fallback provider. */
  retryable: boolean;
  status: number | null;
  retryAfterMs: number | null;
};

export type AiProviderResult = AiProviderSuccess | AiProviderFailure;

/**
 * A concrete endpoint. `name` is what gets recorded in `ai_usage` and shown as
 * provenance — an adapter, not a vendor SDK.
 */
export type AiProvider = {
  name: string;
  model: string;
  complete(request: AiProviderRequest): Promise<AiProviderResult>;
};

/** Why a generation used the deterministic path instead of a model. */
export type AiFallbackReason = {
  code: AiErrorCode;
  message: string;
  provider: string | null;
  model: string | null;
};

export type AiGenerateRequest<T> = {
  /** Ledger label, e.g. `news_enrich`. Free text, stored in `ai_usage.task`. */
  task: string;
  moduleId?: ModuleId | null;
  /** Versioned task instructions, owned by the module that needs them. */
  system: string;
  /** The delimited data payload. Never includes secrets or user identifiers. */
  user: string;
  /** The only validator of model output. Invalid output never reaches the caller. */
  schema: z.ZodType<T>;
  /**
   * Required. It is called with the reason, so a caller can decide to render
   * nothing (`null`) rather than a deterministic substitute.
   */
  fallback: (reason: AiFallbackReason) => T;
  maxTokens?: number;
  temperature?: number;
};

export type AiSuccess<T> = {
  source: "ai";
  value: T;
  provider: string;
  model: string;
  /** Provider calls made, including retries and the repair attempt. */
  attempts: number;
  latencyMs: number;
};

export type AiFallback<T> = {
  source: "fallback";
  value: T;
  reason: AiErrorCode;
  message: string;
  provider: string | null;
  model: string | null;
  attempts: number;
};

export type AiGeneration<T> = AiSuccess<T> | AiFallback<T>;

export type AiGateway = {
  /** True only when a provider could actually be attempted. */
  readonly enabled: boolean;
  /** Adapter names in resolution order; safe to log. */
  readonly providerNames: readonly string[];
  generate<T>(request: AiGenerateRequest<T>): Promise<AiGeneration<T>>;
};
