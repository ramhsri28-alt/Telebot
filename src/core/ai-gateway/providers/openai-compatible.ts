import { z } from "zod";

import type {
  AiProvider,
  AiProviderFailure,
  AiProviderRequest,
  AiProviderResult,
} from "../types";

/**
 * The one adapter the project ships: an OpenAI-compatible chat-completions
 * endpoint (`POST {baseUrl}/chat/completions`).
 *
 * OpenAI, OpenRouter, Groq, Together, vLLM, Ollama and most other gateways speak
 * this shape, so a provider can be swapped by changing `AI_BASE_URL` and
 * `AI_MODEL` — no news, career or Lok Sewa code changes. A vendor-specific
 * adapter is a new file behind the same `AiProvider` interface, never a change
 * here.
 *
 * Rules kept in this file:
 *   - `fetch` only; no SDK, no Node-only module, so it runs on Vercel unchanged.
 *   - the deadline comes from the caller as an `AbortSignal`.
 *   - an error carries a code and an HTTP status, never the response body and
 *     never the API key.
 */

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export type OpenAiCompatibleOptions = {
  /** e.g. `https://api.openai.com/v1`; a trailing slash is ignored. */
  baseUrl: string;
  apiKey: string;
  model: string;
  /** Adapter label recorded as provenance. Defaults to `openai-compatible`. */
  name?: string;
  /** Injected in tests; defaults to the platform `fetch`. */
  fetchImpl?: FetchLike;
  /** Some gateways reject `response_format`; set false for those. */
  jsonMode?: boolean;
};

/** The smallest shape a chat completion has to have to be usable. */
const completionSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z
          .object({
            content: z.string().nullish(),
          })
          .nullish(),
      }),
    )
    .default([]),
  usage: z
    .object({
      prompt_tokens: z.number().optional(),
      completion_tokens: z.number().optional(),
    })
    .nullish(),
});

function failure(
  code: AiProviderFailure["code"],
  message: string,
  extra: { retryable: boolean; status?: number | null; retryAfterMs?: number | null },
): AiProviderFailure {
  return {
    ok: false,
    code,
    message,
    retryable: extra.retryable,
    status: extra.status ?? null,
    retryAfterMs: extra.retryAfterMs ?? null,
  };
}

/** Map an HTTP status to a gateway code. No body is ever read for the message. */
function fromStatus(status: number, retryAfterMs: number | null): AiProviderFailure {
  if (status === 401 || status === 403) {
    return failure("ai_unauthorized", `provider rejected the credential (HTTP ${status})`, {
      retryable: false,
      status,
    });
  }
  if (status === 429) {
    return failure("ai_rate_limited", "provider rate limit reached (HTTP 429)", {
      retryable: true,
      status,
      retryAfterMs,
    });
  }
  if (status === 408) {
    return failure("ai_timeout", "provider timed out (HTTP 408)", {
      retryable: true,
      status,
    });
  }
  if (status >= 500) {
    return failure("ai_unavailable", `provider is unavailable (HTTP ${status})`, {
      retryable: true,
      status,
    });
  }
  if (status >= 400) {
    return failure("ai_bad_request", `provider rejected the request (HTTP ${status})`, {
      retryable: false,
      status,
    });
  }
  return failure("ai_unavailable", `unexpected provider response (HTTP ${status})`, {
    retryable: true,
    status,
  });
}

function parseRetryAfter(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header.trim());
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1_000);
  const when = Date.parse(header);
  if (!Number.isFinite(when)) return null;
  return Math.max(0, when - Date.now());
}

function isAbortError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const name = (error as { name?: unknown }).name;
  return name === "AbortError" || name === "TimeoutError";
}

export function createOpenAiCompatibleProvider(options: OpenAiCompatibleOptions): AiProvider {
  const endpoint = `${options.baseUrl.trim().replace(/\/+$/, "")}/chat/completions`;
  const fetchImpl: FetchLike = options.fetchImpl ?? ((url, init) => fetch(url, init));
  const jsonMode = options.jsonMode ?? true;

  async function complete(request: AiProviderRequest): Promise<AiProviderResult> {
    const body: Record<string, unknown> = {
      model: request.model,
      messages: [
        { role: "system", content: request.system },
        { role: "user", content: request.user },
      ],
      max_tokens: request.maxTokens,
      temperature: request.temperature,
    };
    if (jsonMode) body.response_format = { type: "json_object" };

    let response: Response;
    try {
      response = await fetchImpl(endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${options.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: request.signal,
      });
    } catch (error) {
      // A deliberate abort and a timeout look the same to `fetch`; both are
      // retryable, and neither detail is ever logged with the request body.
      if (isAbortError(error)) {
        return failure("ai_timeout", "provider call exceeded the configured timeout", {
          retryable: true,
        });
      }
      return failure("ai_unavailable", "provider call failed before a response", {
        retryable: true,
      });
    }

    if (!response.ok) {
      return fromStatus(response.status, parseRetryAfter(response.headers.get("retry-after")));
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      return failure("ai_invalid_response", "provider response was not JSON", {
        retryable: true,
        status: response.status,
      });
    }

    const parsed = completionSchema.safeParse(payload);
    if (!parsed.success) {
      return failure("ai_invalid_response", "provider response did not match a chat completion", {
        retryable: true,
        status: response.status,
      });
    }

    const content = parsed.data.choices[0]?.message?.content;
    if (typeof content !== "string" || content.trim().length === 0) {
      return failure("ai_invalid_response", "provider returned an empty completion", {
        retryable: true,
        status: response.status,
      });
    }

    return {
      ok: true,
      text: content,
      tokensIn: parsed.data.usage?.prompt_tokens ?? null,
      tokensOut: parsed.data.usage?.completion_tokens ?? null,
    };
  }

  return {
    name: options.name ?? "openai-compatible",
    model: options.model,
    complete,
  };
}
