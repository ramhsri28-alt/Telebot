import type { Logger } from "@/core/scheduling/logger";
import { silentLogger } from "@/core/scheduling/logger";
import { err, fail, ok, type AppError, type Result } from "@/shared/types/result";

/**
 * The only code in the project that talks to the Telegram Bot API.
 *
 * Rules encoded here (AGENTS.md §3, `.agents/skills/telegram-bot-engineering`):
 * - the token is read from configuration and never appears in a message, a log
 *   line or an error string (it is redacted even if a platform error echoes it);
 * - `429` honours `retry_after` and retries at most three times;
 * - `5xx`/network retry with backoff; `400`/`401`/`403` never retry;
 * - a timeout is reported as **ambiguous** (`telegram_timeout`): the message may
 *   have been delivered, so the caller records `unknown` instead of resending.
 */

if (typeof window !== "undefined") {
  throw new Error("core/telegram/client is server-only and must not be imported by client code");
}

export const TELEGRAM_API_BASE = "https://api.telegram.org";
export const DEFAULT_SEND_TIMEOUT_MS = 10_000;
export const DEFAULT_MAX_ATTEMPTS = 3;

export type InlineKeyboardButton = {
  text: string;
  callbackData: string;
};

export type SendMessageInput = {
  chatId: number;
  text: string;
  disablePreview?: boolean;
  /** Rows of inline buttons; omitted when a message has no controls. */
  inlineKeyboard?: readonly (readonly InlineKeyboardButton[])[];
};

export type SendMessageOutcome = { messageId: number };

export type TelegramClient = {
  sendMessage(input: SendMessageInput): Promise<Result<SendMessageOutcome>>;
  answerCallbackQuery?(input: { callbackQueryId: string; text?: string }): Promise<Result<{ ok: true }>>;
};

export type TelegramFetchResponse = {
  status: number;
  text(): Promise<string>;
};

export type TelegramFetch = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body: string;
    signal?: AbortSignal;
  },
) => Promise<TelegramFetchResponse>;

export type TelegramClientOptions = {
  token: string;
  baseUrl?: string;
  timeoutMs?: number;
  maxAttempts?: number;
  fetchImpl?: TelegramFetch;
  sleep?: (ms: number) => Promise<void>;
  logger?: Logger;
  now?: () => Date;
};

/** Failure codes that mean "the message may already be in the chat". */
const AMBIGUOUS_CODES = new Set(["telegram_timeout", "telegram_network"]);
const RETRYABLE_CODES = new Set([
  "telegram_rate_limited",
  "telegram_unavailable",
  "telegram_timeout",
  "telegram_network",
]);

export function isAmbiguousSendError(error: AppError): boolean {
  return AMBIGUOUS_CODES.has(error.code);
}

export function isRetryableSendError(error: AppError): boolean {
  return RETRYABLE_CODES.has(error.code);
}

export function redactToken(text: string, token: string): string {
  if (!token) return text;
  return text.split(token).join("[redacted]").split(`bot${token}`).join("bot[redacted]");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseBody(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function readMessageId(body: Record<string, unknown> | null): number | null {
  if (!body) return null;
  const result = body.result;
  if (!isRecord(result)) return null;
  const id = result.message_id;
  return typeof id === "number" && Number.isInteger(id) ? id : null;
}

function readDescription(body: Record<string, unknown> | null): string {
  const description = body?.description;
  return typeof description === "string" && description.length > 0
    ? description.slice(0, 200)
    : "no description";
}

function readRetryAfter(body: Record<string, unknown> | null): number {
  const parameters = body?.parameters;
  if (!isRecord(parameters)) return 1;
  const retryAfter = parameters.retry_after;
  if (typeof retryAfter !== "number" || !Number.isFinite(retryAfter)) return 1;
  return Math.min(30, Math.max(0, retryAfter));
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    if (typeof timer === "object" && "unref" in timer && typeof timer.unref === "function") {
      timer.unref();
    }
  });
}

async function safeText(response: TelegramFetchResponse): Promise<string> {
  try {
    return await response.text();
  } catch {
    return "";
  }
}

export function createTelegramClient(options: TelegramClientOptions): TelegramClient {
  const token = options.token.trim();
  const baseUrl = options.baseUrl ?? TELEGRAM_API_BASE;
  const timeoutMs = Math.max(1_000, options.timeoutMs ?? DEFAULT_SEND_TIMEOUT_MS);
  const maxAttempts = Math.max(1, Math.min(5, options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS));
  const sleep = options.sleep ?? defaultSleep;
  const logger = options.logger ?? silentLogger;
  const fetchImpl: TelegramFetch =
    options.fetchImpl ??
    ((url, init) =>
      fetch(url, {
        method: init.method,
        headers: init.headers,
        body: init.body,
        ...(init.signal ? { signal: init.signal } : {}),
      }) as unknown as Promise<TelegramFetchResponse>);

  const redact = (text: string): string => redactToken(text, token);

  async function attempt(input: SendMessageInput): Promise<Result<SendMessageOutcome>> {
    if (token.length === 0) {
      return err(fail("telegram_not_configured", "TELEGRAM_BOT_TOKEN is not configured", {
        stage: "deliver",
      }));
    }
    if (!Number.isInteger(input.chatId)) {
      return err(fail("telegram_invalid_chat", "Chat id is not an integer", { stage: "deliver" }));
    }
    if (input.text.trim().length === 0) {
      return err(fail("telegram_empty_message", "Refusing to send an empty message", {
        stage: "deliver",
      }));
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    if (typeof timer === "object" && "unref" in timer && typeof timer.unref === "function") {
      timer.unref();
    }

    try {
      const response = await fetchImpl(`${baseUrl}/bot${token}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          chat_id: input.chatId,
          text: input.text,
          parse_mode: "HTML",
          disable_web_page_preview: input.disablePreview ?? true,
          ...(input.inlineKeyboard && input.inlineKeyboard.length > 0
            ? {
                reply_markup: {
                  inline_keyboard: input.inlineKeyboard.map((row) =>
                    row.map((button) => ({
                      text: button.text,
                      callback_data: button.callbackData,
                    })),
                  ),
                },
              }
            : {}),
        }),
        signal: controller.signal,
      });

      const body = parseBody(await safeText(response));

      if (response.status >= 200 && response.status < 300) {
        const messageId = readMessageId(body);
        if (messageId === null) {
          return err(
            fail("telegram_invalid_response", "Telegram accepted the call without a message id", {
              stage: "deliver",
              status: response.status,
            }),
          );
        }
        return ok({ messageId });
      }

      if (response.status === 429) {
        return err(
          fail("telegram_rate_limited", "Telegram rate limit reached", {
            stage: "deliver",
            status: 429,
            retryable: true,
            retryAfterMs: readRetryAfter(body) * 1_000,
          }),
        );
      }

      if (response.status >= 500) {
        return err(
          fail("telegram_unavailable", `Telegram returned ${response.status}`, {
            stage: "deliver",
            status: response.status,
            retryable: true,
          }),
        );
      }

      if (response.status === 403) {
        return err(
          fail("telegram_forbidden", `Bot cannot message this chat: ${readDescription(body)}`, {
            stage: "deliver",
            status: 403,
            retryable: false,
          }),
        );
      }

      if (response.status === 401) {
        return err(
          fail("telegram_unauthorized", "Telegram rejected the bot token", {
            stage: "deliver",
            status: 401,
            retryable: false,
          }),
        );
      }

      return err(
        fail("telegram_bad_request", `Telegram rejected the message: ${readDescription(body)}`, {
          stage: "deliver",
          status: response.status,
          retryable: false,
        }),
      );
    } catch (error) {
      const aborted =
        controller.signal.aborted ||
        (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError"));

      if (aborted) {
        return err(
          fail("telegram_timeout", `Telegram did not answer within ${timeoutMs} ms`, {
            stage: "deliver",
            retryable: true,
          }),
        );
      }

      const raw = error instanceof Error ? error.message : String(error);
      return err(
        fail("telegram_network", `Telegram request failed: ${redact(raw).slice(0, 160)}`, {
          stage: "deliver",
          retryable: true,
        }),
      );
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async sendMessage(input: SendMessageInput): Promise<Result<SendMessageOutcome>> {
      let lastError: AppError | null = null;

      for (let attemptIndex = 1; attemptIndex <= maxAttempts; attemptIndex += 1) {
        const result = await attempt(input);
        if (result.ok) return result;

        lastError = result.error;
        if (!isRetryableSendError(result.error) || attemptIndex === maxAttempts) break;

        const waitMs =
          result.error.retryAfterMs ?? Math.min(4_000, 400 * 2 ** (attemptIndex - 1));

        logger.warn(
          {
            // chat ids are masked by the logger
            chat: input.chatId,
            code: result.error.code,
            attempt: attemptIndex,
            wait_ms: waitMs,
          },
          "telegram_send_retry",
        );

        await sleep(waitMs);
      }

      const error = lastError ?? fail("telegram_unknown", "Telegram send failed", { stage: "deliver" });
      return err({
        ...error,
        message: redact(error.message),
        retryable: isRetryableSendError(error),
      });
    },

    async answerCallbackQuery(input): Promise<Result<{ ok: true }>> {
      if (token.length === 0) {
        return err(fail("telegram_not_configured", "TELEGRAM_BOT_TOKEN is not configured", { stage: "deliver" }));
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      if (typeof timer === "object" && "unref" in timer && typeof timer.unref === "function") {
        timer.unref();
      }
      try {
        const response = await fetchImpl(`${baseUrl}/bot${token}/answerCallbackQuery`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            callback_query_id: input.callbackQueryId,
            ...(input.text ? { text: input.text.slice(0, 200) } : {}),
          }),
          signal: controller.signal,
        });
        await safeText(response);
        if (response.status >= 200 && response.status < 300) return ok({ ok: true });
        return err(
          fail("telegram_callback_answer_failed", `Telegram returned ${response.status}`, {
            stage: "deliver",
            status: response.status,
          }),
        );
      } catch {
        return err(fail("telegram_callback_answer_failed", "Callback answer failed", { stage: "deliver" }));
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
