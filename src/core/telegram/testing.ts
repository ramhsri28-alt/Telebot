import type { EarningDetailRow, ItemModuleRow, ItemRow } from "@/core/db";
import { createLogger, type Logger } from "@/core/scheduling/logger";
import { err, fail, ok, type AppError, type Result } from "@/shared/types/result";

import type { BriefingEntry } from "./briefing";
import type { SendMessageOutcome, TelegramClient } from "./client";

/**
 * Fixtures and doubles for the Telegram tests. Not a test file itself (vitest
 * only collects `*.test.ts`), so importing it never adds a test suite.
 */

/** 02:00 UTC = 07:45 in Nepal, on 2026-12-05. */
export const TEST_NOW = new Date("2026-12-05T02:00:00.000Z");

let sequence = 0;

export function uuid(): string {
  sequence += 1;
  return `00000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`;
}

export function makeItem(overrides: Partial<ItemRow> = {}): ItemRow {
  const id = overrides.id ?? uuid();
  return {
    id,
    source_id: null,
    external_id: null,
    url: `https://example.com/jobs/${id}`,
    canonical_url: `https://example.com/jobs/${id}`,
    url_hash: `hash-${id}`,
    identity_key: `hash-${id}`,
    title: "Junior web developer (remote)",
    title_norm: "junior web developer remote",
    summary: "Build a small marketing site. Paid per project.",
    body_excerpt: null,
    language: "en",
    category: "web",
    tags: [],
    published_at: null,
    fetched_at: "2026-12-05T01:30:00.000Z",
    deadline: "2026-12-20",
    ai_enriched: false,
    ai_provider: null,
    ai_model: null,
    cluster_id: null,
    created_at: "2026-12-05T01:30:00.000Z",
    updated_at: "2026-12-05T01:30:00.000Z",
    ...overrides,
  };
}

export function makeVerdicts(overrides: { age?: string; country?: string; payment?: string } = {}) {
  return [
    { gate: "age", verdict: overrides.age ?? "pass", reason: "Minimum age 16 satisfied" },
    { gate: "country", verdict: overrides.country ?? "pass", reason: "Scope is worldwide" },
    { gate: "payment", verdict: overrides.payment ?? "pass", reason: "Payout route usable from Nepal" },
  ];
}

export function makeMembership(overrides: Partial<ItemModuleRow> = {}): ItemModuleRow {
  return {
    id: uuid(),
    item_id: uuid(),
    module: "earning",
    score: 80,
    score_breakdown: null,
    priority_class: "coding_micro",
    eligibility_status: "directly_eligible",
    eligibility_verdicts: makeVerdicts(),
    manual_review_status: "none",
    manual_review_note: null,
    rejection_reason: null,
    status: "active",
    first_seen_run: "2026-12-05",
    last_scored_at: "2026-12-05T01:30:00.000Z",
    created_at: "2026-12-05T01:30:00.000Z",
    updated_at: "2026-12-05T01:30:00.000Z",
    ...overrides,
  };
}

export function makeDetail(overrides: Partial<EarningDetailRow> = {}): EarningDetailRow {
  return {
    item_id: uuid(),
    pay_min: 25000,
    pay_max: 40000,
    currency: "NPR",
    pay_period: "project",
    is_remote: true,
    location: "Remote",
    eligibility: "16+",
    deadline: "2026-12-20",
    min_age: 16,
    country_scope: "Worldwide",
    payment_methods: ["bank_transfer_np"],
    priority_class: "coding_micro",
    eligibility_verdicts: [],
    created_at: "2026-12-05T01:30:00.000Z",
    updated_at: "2026-12-05T01:30:00.000Z",
    ...overrides,
  };
}

export function makeEntry(overrides: {
  item?: Partial<ItemRow>;
  membership?: Partial<ItemModuleRow>;
  detail?: Partial<EarningDetailRow> | null;
  sourceName?: string | null;
}): BriefingEntry {
  const item = makeItem(overrides.item);
  const membership = makeMembership({ item_id: item.id, ...overrides.membership });
  const detail =
    overrides.detail === null
      ? null
      : makeDetail({ item_id: item.id, ...(overrides.detail ?? {}) });

  return { item, membership, detail, careerDetail: null, sourceName: overrides.sourceName ?? "Example Jobs" };
}

export type ScriptedTelegram = {
  client: TelegramClient;
  sent: {
    chatId: number;
    text: string;
    inlineKeyboard?: readonly (readonly { text: string; callbackData: string }[])[];
  }[];
  answered: { callbackQueryId: string; text?: string }[];
};

/** A client that replies from a script; after the script it always succeeds. */
export function scriptedTelegram(
  script: readonly Result<SendMessageOutcome>[] = [],
): ScriptedTelegram {
  const sent: ScriptedTelegram["sent"] = [];
  const answered: ScriptedTelegram["answered"] = [];
  const queue = [...script];
  let messageId = 1_000;

  return {
    sent,
    answered,
    client: {
      async sendMessage(input) {
        sent.push({
          chatId: input.chatId,
          text: input.text,
          ...(input.inlineKeyboard ? { inlineKeyboard: input.inlineKeyboard } : {}),
        });
        const next = queue.shift();
        if (next) return next;
        messageId += 1;
        return ok({ messageId });
      },
      async answerCallbackQuery(input) {
        answered.push(input);
        return ok({ ok: true as const });
      },
    },
  };
}

export function sendFailure(code: string, extra: Partial<AppError> = {}): Result<SendMessageOutcome> {
  return err(fail(code, `simulated ${code}`, { stage: "deliver", ...extra }));
}

/** A logger whose output is captured, for redaction assertions. */
export function capturingLogger(): { logger: Logger; lines: string[] } {
  const lines: string[] = [];
  const logger = createLogger({
    level: "debug",
    sink: (line) => lines.push(line),
    now: () => TEST_NOW,
  });
  return { logger, lines };
}
