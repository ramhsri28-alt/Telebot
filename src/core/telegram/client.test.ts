import { describe, expect, it } from "vitest";

import {
  createTelegramClient,
  isAmbiguousSendError,
  redactToken,
  type TelegramFetch,
  type TelegramFetchResponse,
} from "./client";
import { capturingLogger } from "./testing";

const TOKEN = "123456:AAH-test-token-value";
const noSleep = async (): Promise<void> => undefined;

type Call = { url: string; body: Record<string, unknown> };

function scriptedFetch(
  script: readonly (TelegramFetchResponse | Error)[],
): { fetchImpl: TelegramFetch; calls: Call[] } {
  const calls: Call[] = [];
  const queue = [...script];

  const fetchImpl: TelegramFetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) as Record<string, unknown> });
    const next = queue.shift();
    if (!next) throw new Error("fetch script exhausted");
    if (next instanceof Error) throw next;
    return next;
  };

  return { fetchImpl, calls };
}

function response(status: number, body: unknown): TelegramFetchResponse {
  return { status, text: async () => JSON.stringify(body) };
}

function clientWith(script: readonly (TelegramFetchResponse | Error)[]) {
  const fetch = scriptedFetch(script);
  const { logger, lines } = capturingLogger();
  const client = createTelegramClient({
    token: TOKEN,
    fetchImpl: fetch.fetchImpl,
    sleep: noSleep,
    logger,
    timeoutMs: 5_000,
  });
  return { client, calls: fetch.calls, lines };
}

describe("Telegram client", () => {
  it("sends an HTML message and returns the confirmed message id", async () => {
    const { client, calls } = clientWith([response(200, { ok: true, result: { message_id: 7 } })]);

    const result = await client.sendMessage({ chatId: 42, text: "<b>hi</b>" });

    expect(result.ok).toBe(true);
    expect(result.ok && result.data.messageId).toBe(7);
    expect(calls[0]?.body).toMatchObject({
      chat_id: 42,
      text: "<b>hi</b>",
      parse_mode: "HTML",
      disable_web_page_preview: true,
    });
  });

  it("sends inline feedback buttons as reply_markup", async () => {
    const { client, calls } = clientWith([response(200, { ok: true, result: { message_id: 8 } })]);

    await client.sendMessage({
      chatId: 42,
      text: "digest",
      inlineKeyboard: [[{ text: "1 Useful", callbackData: "fb|earning|useful|x" }]],
    });

    expect(calls[0]?.body).toMatchObject({
      reply_markup: {
        inline_keyboard: [[{ text: "1 Useful", callback_data: "fb|earning|useful|x" }]],
      },
    });
  });

  it("refuses to send without a token", async () => {
    const { logger } = capturingLogger();
    const fetch = scriptedFetch([]);
    const client = createTelegramClient({ token: "  ", fetchImpl: fetch.fetchImpl, logger });

    const result = await client.sendMessage({ chatId: 42, text: "hi" });

    expect(result.ok).toBe(false);
    expect(!result.ok && result.error.code).toBe("telegram_not_configured");
    expect(fetch.calls).toHaveLength(0);
  });

  it("honours retry_after on 429 and then succeeds", async () => {
    const { client, calls } = clientWith([
      response(429, { ok: false, parameters: { retry_after: 2 } }),
      response(200, { ok: true, result: { message_id: 11 } }),
    ]);

    const result = await client.sendMessage({ chatId: 42, text: "hi" });

    expect(result.ok && result.data.messageId).toBe(11);
    expect(calls).toHaveLength(2);
  });

  it("retries 5xx and gives up after the attempt budget", async () => {
    const { client, calls } = clientWith([
      response(500, { ok: false }),
      response(502, { ok: false }),
      response(503, { ok: false }),
    ]);

    const result = await client.sendMessage({ chatId: 42, text: "hi" });

    expect(result.ok).toBe(false);
    expect(!result.ok && result.error.code).toBe("telegram_unavailable");
    expect(calls).toHaveLength(3);
  });

  it("does not retry a blocked chat (403)", async () => {
    const { client, calls } = clientWith([
      response(403, { ok: false, description: "Forbidden: bot was blocked by the user" }),
    ]);

    const result = await client.sendMessage({ chatId: 42, text: "hi" });

    expect(!result.ok && result.error.code).toBe("telegram_forbidden");
    expect(!result.ok && result.error.retryable).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it("does not retry a formatting error (400)", async () => {
    const { client, calls } = clientWith([
      response(400, { ok: false, description: "Bad Request: can't parse entities" }),
    ]);

    const result = await client.sendMessage({ chatId: 42, text: "hi" });

    expect(!result.ok && result.error.code).toBe("telegram_bad_request");
    expect(calls).toHaveLength(1);
  });

  it("treats a timeout as ambiguous so the caller does not resend blindly", async () => {
    const abort = new Error("aborted");
    abort.name = "AbortError";
    const { client, calls } = clientWith([abort, abort, abort]);

    const result = await client.sendMessage({ chatId: 42, text: "hi" });

    expect(!result.ok && result.error.code).toBe("telegram_timeout");
    expect(!result.ok && isAmbiguousSendError(result.error)).toBe(true);
    expect(calls).toHaveLength(3);
  });

  it("never leaks the bot token into an error or a log line", async () => {
    const leaky = new Error(`connect ECONNREFUSED https://api.telegram.org/bot${TOKEN}/sendMessage`);
    const { client, lines } = clientWith([leaky, leaky, leaky]);

    const result = await client.sendMessage({ chatId: 42, text: "hi" });

    expect(result.ok).toBe(false);
    const message = result.ok ? "" : result.error.message;
    expect(message).not.toContain(TOKEN);
    for (const line of lines) expect(line).not.toContain(TOKEN);
  });

  it("redacts a token that appears in an arbitrary string", () => {
    const redacted = redactToken(`url is https://api.telegram.org/bot${TOKEN}/x`, TOKEN);
    expect(redacted).not.toContain(TOKEN);
    expect(redacted).toContain("[redacted]");
  });

  it("rejects an empty message instead of sending it", async () => {
    const { client, calls } = clientWith([]);
    const result = await client.sendMessage({ chatId: 42, text: "   " });
    expect(!result.ok && result.error.code).toBe("telegram_empty_message");
    expect(calls).toHaveLength(0);
  });

  it("reports an accepted call without a message id as invalid, never as sent", async () => {
    const { client } = clientWith([response(200, { ok: true })]);

    const result = await client.sendMessage({ chatId: 42, text: "hi" });

    expect(!result.ok && result.error.code).toBe("telegram_invalid_response");
  });
});
