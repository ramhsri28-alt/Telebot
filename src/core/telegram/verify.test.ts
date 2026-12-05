import { describe, expect, it } from "vitest";

import {
  isOwnerChat,
  parseOwnerChatId,
  parseUpdate,
  verifyWebhookSecret,
} from "./verify";

const SECRET = "webhook-secret-value";

function update(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    update_id: 1,
    message: {
      message_id: 10,
      date: 1_766_000_000,
      chat: { id: 42, type: "private" },
      from: { id: 42, is_bot: false },
      text: "/start",
      ...overrides,
    },
  };
}

describe("webhook secret verification", () => {
  it("accepts the configured secret and rejects everything else", () => {
    expect(verifyWebhookSecret(SECRET, SECRET)).toBe(true);
    expect(verifyWebhookSecret("wrong", SECRET)).toBe(false);
    expect(verifyWebhookSecret(`${SECRET}x`, SECRET)).toBe(false);
    expect(verifyWebhookSecret(SECRET.toUpperCase(), SECRET)).toBe(false);
  });

  it("fails closed when no secret is configured or no header is sent", () => {
    expect(verifyWebhookSecret(SECRET, undefined)).toBe(false);
    expect(verifyWebhookSecret(SECRET, "")).toBe(false);
    expect(verifyWebhookSecret(null, SECRET)).toBe(false);
    expect(verifyWebhookSecret("", SECRET)).toBe(false);
  });
});

describe("owner chat id", () => {
  it("parses configured ids, including the negative form used by groups", () => {
    expect(parseOwnerChatId("123456789")).toBe(123456789);
    expect(parseOwnerChatId("-1001234567890")).toBe(-1001234567890);
  });

  it("refuses anything that is not a whole number", () => {
    for (const value of ["", "  ", "abc", "12.5", "12abc", undefined]) {
      expect(parseOwnerChatId(value)).toBeNull();
    }
  });

  it("compares numbers strictly, so a string can never authorise a chat", () => {
    expect(isOwnerChat(42, 42)).toBe(true);
    expect(isOwnerChat(43, 42)).toBe(false);
    expect(isOwnerChat(42, null)).toBe(false);
    expect(isOwnerChat(Number.NaN, 42)).toBe(false);
  });
});

describe("update parsing", () => {
  it("reads chat id, privacy flag and text", () => {
    const parsed = parseUpdate(update());
    expect(parsed.ok).toBe(true);
    expect(parsed.ok && parsed.data).toMatchObject({
      chatId: 42,
      isPrivate: true,
      text: "/start",
      fromBot: false,
    });
  });

  it("ignores update types the bot does not handle", () => {
    const parsed = parseUpdate({ update_id: 2, callback_query: { id: "x" } });
    expect(parsed.ok).toBe(true);
    expect(parsed.ok && parsed.data).toBeNull();
  });

  it("rejects a payload that is not a Telegram update", () => {
    expect(parseUpdate("hello").ok).toBe(false);
    expect(parseUpdate({ message: { chat: {} } }).ok).toBe(false);
    expect(parseUpdate(null).ok).toBe(false);
  });

  it("treats a missing text as no command rather than an error", () => {
    const parsed = parseUpdate({ update_id: 3, message: { chat: { id: 7 } } });
    expect(parsed.ok && parsed.data?.text).toBeNull();
  });
});
