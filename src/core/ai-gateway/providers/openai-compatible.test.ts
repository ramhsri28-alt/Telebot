import { describe, expect, it } from "vitest";

import { createOpenAiCompatibleProvider, type FetchLike } from "./openai-compatible";
import type { AiProviderRequest } from "../types";

/**
 * Adapter tests. No network and no real key: `fetch` is injected, so every status
 * code and body shape can be exercised locally.
 */

const REQUEST: AiProviderRequest = {
  model: "test-model",
  system: "you are a test",
  user: "<content>hello</content>",
  maxTokens: 100,
  temperature: 0,
  signal: AbortSignal.timeout(5_000),
};

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function completion(content: string, usage?: { prompt_tokens: number; completion_tokens: number }) {
  return jsonResponse({ choices: [{ message: { content } }], ...(usage ? { usage } : {}) });
}

function setup(fetchImpl: FetchLike) {
  return createOpenAiCompatibleProvider({
    baseUrl: "https://llm.example.com/v1/",
    apiKey: "sk-test-not-a-real-key",
    model: "test-model",
    fetchImpl,
  });
}

describe("createOpenAiCompatibleProvider", () => {
  it("posts a chat completion to {baseUrl}/chat/completions and returns the text", async () => {
    let seenUrl = "";
    let seenInit: RequestInit | undefined;

    const provider = setup(async (url, init) => {
      seenUrl = url;
      seenInit = init;
      return completion("{\"ok\":true}", { prompt_tokens: 12, completion_tokens: 3 });
    });

    const result = await provider.complete(REQUEST);

    expect(seenUrl).toBe("https://llm.example.com/v1/chat/completions");
    expect(seenInit?.method).toBe("POST");
    const headers = seenInit?.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer sk-test-not-a-real-key");
    expect(headers["content-type"]).toBe("application/json");

    const body = JSON.parse(String(seenInit?.body)) as Record<string, unknown>;
    expect(body.model).toBe("test-model");
    expect(body.response_format).toEqual({ type: "json_object" });
    expect(body.messages).toEqual([
      { role: "system", content: "you are a test" },
      { role: "user", content: "<content>hello</content>" },
    ]);
    expect(seenInit?.signal).toBe(REQUEST.signal);

    expect(result).toEqual({
      ok: true,
      text: "{\"ok\":true}",
      tokensIn: 12,
      tokensOut: 3,
    });
  });

  it("omits JSON mode when the endpoint does not support it", async () => {
    let body: Record<string, unknown> = {};
    const provider = createOpenAiCompatibleProvider({
      baseUrl: "https://llm.example.com/v1",
      apiKey: "sk-test-not-a-real-key",
      model: "m",
      jsonMode: false,
      fetchImpl: async (_url, init) => {
        body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return completion("{}");
      },
    });

    await provider.complete(REQUEST);
    expect(body.response_format).toBeUndefined();
  });

  it("maps 401 to a non-retryable unauthorized error without leaking the key", async () => {
    const provider = setup(async () => jsonResponse({ error: "bad key" }, 401));

    const result = await provider.complete(REQUEST);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("ai_unauthorized");
    expect(result.retryable).toBe(false);
    expect(result.status).toBe(401);
    expect(result.message).not.toContain("sk-test-not-a-real-key");
    expect(result.message).not.toContain("bad key");
  });

  it("maps 429 to a retryable rate limit and reads Retry-After", async () => {
    const provider = setup(async () => jsonResponse({}, 429, { "retry-after": "2" }));

    const result = await provider.complete(REQUEST);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("ai_rate_limited");
    expect(result.retryable).toBe(true);
    expect(result.retryAfterMs).toBe(2_000);
  });

  it("treats 5xx as a retryable outage and 4xx as a permanent request error", async () => {
    const unavailable = await setup(async () => jsonResponse({}, 503)).complete(REQUEST);
    expect(unavailable.ok).toBe(false);
    if (!unavailable.ok) {
      expect(unavailable.code).toBe("ai_unavailable");
      expect(unavailable.retryable).toBe(true);
    }

    const badRequest = await setup(async () => jsonResponse({}, 400)).complete(REQUEST);
    expect(badRequest.ok).toBe(false);
    if (!badRequest.ok) {
      expect(badRequest.code).toBe("ai_bad_request");
      expect(badRequest.retryable).toBe(false);
    }
  });

  it("reports a network failure as a retryable outage", async () => {
    const provider = setup(async () => {
      throw new TypeError("fetch failed");
    });

    const result = await provider.complete(REQUEST);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("ai_unavailable");
      expect(result.retryable).toBe(true);
    }
  });

  it("reports an aborted call as a retryable timeout", async () => {
    const provider = setup(async () => {
      const abort = new Error("aborted");
      abort.name = "AbortError";
      throw abort;
    });

    const result = await provider.complete(REQUEST);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("ai_timeout");
      expect(result.retryable).toBe(true);
    }
  });

  it("rejects a body that is not JSON or not a chat completion", async () => {
    const notJson = await setup(async () => new Response("<html>oops</html>", { status: 200 })).complete(
      REQUEST,
    );
    expect(notJson.ok).toBe(false);
    if (!notJson.ok) expect(notJson.code).toBe("ai_invalid_response");

    const wrongShape = await setup(async () => jsonResponse({ result: "no choices" })).complete(
      REQUEST,
    );
    expect(wrongShape.ok).toBe(false);
    if (!wrongShape.ok) expect(wrongShape.code).toBe("ai_invalid_response");
  });

  it("rejects an empty completion instead of returning blank text", async () => {
    const result = await setup(async () => completion("   ")).complete(REQUEST);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("ai_invalid_response");
  });

  it("defaults the adapter name to openai-compatible and honours an override", () => {
    expect(setup(async () => completion("{}")).name).toBe("openai-compatible");
    expect(
      createOpenAiCompatibleProvider({
        baseUrl: "https://llm.example.com/v1",
        apiKey: "k",
        model: "m",
        name: "openai-compatible-fallback",
        fetchImpl: async () => completion("{}"),
      }).name,
    ).toBe("openai-compatible-fallback");
  });
});
