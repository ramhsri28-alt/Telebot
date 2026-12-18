import {
  canDeliverNow,
  deliveriesRepo,
  itemHistoryRepo,
  newsRepo,
  runsRepo,
  subscriptionsRepo,
  telegramUsersRepo,
  type QueryClient,
  type RunRow,
  type RunStatus,
  type SubscriptionRow,
} from "@/core/db";
import { silentLogger, type Logger } from "@/core/scheduling/logger";
import type { ModuleId } from "@/shared/types/modules";
import { err, fail, ok, type AppError, type Result } from "@/shared/types/result";

import { buildBriefingBlocks } from "./briefing";
import { FEEDBACK_VERDICTS, feedbackCallbackData, FEEDBACK_LABELS } from "@/core/feedback";
import { buildNewsDigest } from "./news-briefing";
import { isAmbiguousSendError, type InlineKeyboardButton, type TelegramClient } from "./client";
import { briefingLimitFor, loadBriefingEntries } from "./queries";
import { splitBlocks } from "./split";

/**
 * Idempotent daily delivery.
 *
 * The state machine lives in the database, not in this function:
 *   claim_delivery  → `sending` with a lease (one sender per chat/day, ever)
 *   markSent        → `sent` only after Telegram returned message ids
 *   markFailed      → `failed` (retryable on the next fire)
 *   markUnknown     → `unknown` (the message may have arrived; never auto-retried)
 *
 * Three situations are deliberately *not* sent:
 *   - the day's run is missing, running or failed (an empty briefing is worse
 *     than none, and `/status` says why);
 *   - another invocation holds the lease;
 *   - the outcome was ambiguous (a human checks the chat first).
 *
 * A partially sent multi-part message is recorded as `unknown`, not retried: the
 * owner already has part of it, so resending would duplicate content.
 */

export type DeliverOutcome = {
  module: ModuleId;
  runKey: string;
  runStatus: RunStatus | "missing";
  readiness: "ready" | "run_missing" | "run_running" | "run_failed" | "notice_missing";
  itemCount: number;
  recoveredLeases: number;
  sent: { chatId: number; messageIds: number[] }[];
  skipped: { chatId: number; reason: string }[];
  failed: { chatId: number; reason: string; ambiguous: boolean }[];
};

export type DeliverInput = {
  db: QueryClient;
  telegram: TelegramClient;
  module: ModuleId;
  runKey: string;
  now: Date;
  recipients: readonly number[];
  leaseOwner: string;
  logger?: Logger;
  limit?: number;
  /** 0 = first configured delivery time of the Nepal day, 1 = the second. */
  slot?: number;
};

function toAppError(error: { message: string; code?: string | null }): AppError {
  return fail(error.code ?? "db_error", error.message, { stage: "deliver" });
}

/**
 * Who gets the briefing: every enabled subscription, plus the owner unless the
 * owner explicitly paused with `/stop`. The owner never needs a subscription row
 * to receive their own briefing.
 */
export function selectRecipients(input: {
  ownerChatId: number | null;
  subscriptions: readonly SubscriptionRow[];
  ownerSubscription?: SubscriptionRow | null;
}): number[] {
  const enabled = input.subscriptions
    .filter((row) => row.is_enabled && row.delivery_mode !== "off")
    .map((row) => row.chat_id);

  const ownerPaused =
    input.ownerChatId !== null &&
    input.ownerSubscription !== undefined &&
    input.ownerSubscription !== null &&
    (!input.ownerSubscription.is_enabled || input.ownerSubscription.delivery_mode === "off");

  const selected = new Set<number>(enabled);
  if (input.ownerChatId !== null && !ownerPaused) selected.add(input.ownerChatId);

  return [...selected].sort((a, b) => a - b);
}

export async function resolveRecipients(
  db: QueryClient,
  input: { module: ModuleId; ownerChatId: number | null },
): Promise<Result<number[]>> {
  const subscriptions = await subscriptionsRepo.listEnabledForModule(db, input.module);
  if (!subscriptions.ok) return err(toAppError(subscriptions.error));

  let ownerSubscription: SubscriptionRow | null = null;
  if (input.ownerChatId !== null) {
    const ownerRow = await subscriptionsRepo.get(db, {
      chatId: input.ownerChatId,
      module: input.module,
    });
    if (!ownerRow.ok) return err(toAppError(ownerRow.error));
    ownerSubscription = ownerRow.data;
  }

  return ok(
    selectRecipients({
      ownerChatId: input.ownerChatId,
      subscriptions: subscriptions.data,
      ownerSubscription,
    }),
  );
}

function readinessOf(run: RunRow | null): DeliverOutcome["readiness"] {
  if (!run) return "run_missing";
  if (run.status === "running") return "run_running";
  if (run.status === "failed") return "run_failed";
  if (run.status === "partial" && (run.degradation_notice ?? "").trim().length === 0) {
    return "notice_missing";
  }
  return "ready";
}

export async function deliverBriefing(input: DeliverInput): Promise<Result<DeliverOutcome>> {
  const logger = input.logger ?? silentLogger;
  const outcome: DeliverOutcome = {
    module: input.module,
    runKey: input.runKey,
    runStatus: "missing",
    readiness: "run_missing",
    itemCount: 0,
    recoveredLeases: 0,
    sent: [],
    skipped: [],
    failed: [],
  };

  // 1. Crash recovery before anything else: an expired lease escalates to
  //    `unknown`, so this fire cannot resend a message that may have arrived.
  const recovered = await deliveriesRepo.releaseExpiredLeases(input.db, input.now);
  if (!recovered.ok) return err(toAppError(recovered.error));
  outcome.recoveredLeases = recovered.data;

  // 2. Readiness gate.
  const run = await runsRepo.get(input.db, input.module, input.runKey);
  if (!run.ok) return err(toAppError(run.error));
  outcome.runStatus = run.data?.status ?? "missing";
  outcome.readiness = readinessOf(run.data);

  const policy = canDeliverNow({ run: run.data, delivery: null }, input.now);
  if (!policy.allowed) {
    for (const chatId of input.recipients) {
      outcome.skipped.push({ chatId, reason: policy.reason });
    }
    logger.warn(
      { module: input.module, run_key: input.runKey, reason: policy.reason },
      "telegram_delivery_blocked",
    );
    return ok(outcome);
  }

  // 3. Content. News has its own brief payload; earning and career use the
  // shared actionable-membership reader.
  let parts: string[];
  let itemIds: string[];
  const slot = input.slot ?? 0;
  const digestLabel =
    input.module === "earning"
      ? "Earning opportunities"
      : input.module === "career"
        ? "Career opportunities"
        : "Daily news";
  const partHeader = (index: number, total: number): string =>
    `${digestLabel} — part ${index + 1} of ${total}`;

  if (input.module === "news") {
    const brief = await newsRepo.findBrief(input.db, { digestDate: input.runKey });
    if (!brief.ok) return err(toAppError(brief.error));
    if (!brief.data) {
      outcome.readiness = "notice_missing";
      for (const chatId of input.recipients) {
        outcome.skipped.push({ chatId, reason: "brief_missing" });
      }
      return ok(outcome);
    }
    // Same-day repeat control: stories whose item was already sent in an
    // earlier slot today are skipped. A story may come again on a later day.
    let alreadySentItemIds: string[] = [];
    if (slot > 0) {
      const earlier = await deliveriesRepo.listByRun(input.db, {
        module: input.module,
        runKey: input.runKey,
        statuses: ["sent", "sending", "unknown"],
        limit: 20,
      });
      if (!earlier.ok) return err(toAppError(earlier.error));
      alreadySentItemIds = [
        ...new Set(
          earlier.data
            .filter((row) => row.slot < slot)
            .flatMap((row) => row.item_ids),
        ),
      ];
    }

    const digest = buildNewsDigest(brief.data.payload, {
      excludeItemIds: alreadySentItemIds,
    });
    if (slot > 0 && digest.storyCount === 0) {
      for (const chatId of input.recipients) {
        outcome.skipped.push({ chatId, reason: "no_new_stories" });
      }
      return ok(outcome);
    }

    parts = splitBlocks(digest.blocks, { partHeader });
    itemIds = digest.itemIds.length > 0 ? digest.itemIds : brief.data.item_ids;
    outcome.itemCount = itemIds.length;
  } else {
    const dailyLimit = input.limit ?? briefingLimitFor(input.module);
    let alreadySentIds: string[] = [];
    if (slot > 0) {
      const earlier = await deliveriesRepo.listByRun(input.db, {
        module: input.module,
        runKey: input.runKey,
        statuses: ["sent", "sending", "unknown"],
        limit: 20,
      });
      if (!earlier.ok) return err(toAppError(earlier.error));
      alreadySentIds = [
        ...new Set(
          earlier.data
            .filter((row) => row.slot < slot)
            .flatMap((row) => row.item_ids),
        ),
      ];
    }

    const remaining = Math.max(0, dailyLimit - alreadySentIds.length);
    if (slot > 0 && remaining === 0) {
      for (const chatId of input.recipients) {
        outcome.skipped.push({ chatId, reason: "daily_limit_reached" });
      }
      return ok(outcome);
    }

    const loaded = await loadBriefingEntries(input.db, {
      module: input.module,
      limit: remaining,
      excludeItemIds: alreadySentIds,
    });
    if (!loaded.ok) return err(toAppError(loaded.error));

    const entries = loaded.data.entries;
    if (slot > 0 && entries.length === 0) {
      for (const chatId of input.recipients) {
        outcome.skipped.push({ chatId, reason: "no_new_items_for_slot" });
      }
      return ok(outcome);
    }
    outcome.itemCount = entries.length;

    parts = splitBlocks(
      buildBriefingBlocks({
        module: input.module,
        now: input.now,
        runKey: input.runKey,
        entries,
        counts: {
          evaluated: loaded.data.evaluated,
          qualified: entries.length,
          feedback: loaded.data.feedback,
        },
        degraded: policy.degradationNotice,
      }),
      { partHeader },
    );
    itemIds = entries.map((entry) => entry.item.id);
  }

  // 4. One claim per chat, then send.
  for (const chatId of input.recipients) {
    const claimed = await deliveriesRepo.claim(input.db, {
      chatId,
      module: input.module,
      runKey: input.runKey,
      leaseOwner: input.leaseOwner,
      slot,
    });
    if (!claimed.ok) {
      outcome.failed.push({ chatId, reason: `claim_failed:${claimed.error.code ?? "db_error"}`, ambiguous: false });
      continue;
    }

    if (!claimed.data) {
      // Already sent, in flight, or ambiguous — the database said no.
      outcome.skipped.push({ chatId, reason: "already_delivered_or_in_flight" });
      continue;
    }

    const delivery = claimed.data;
    const messageIds: number[] = [];
    let failure: AppError | null = null;

    // Feedback controls ride on the final message, one row per delivered item.
    const feedbackKeyboard: InlineKeyboardButton[][] =
      itemIds.length === 0
        ? []
        : itemIds.map((itemId, index) =>
            FEEDBACK_VERDICTS.map((verdict) => ({
              text: `${index + 1} ${FEEDBACK_LABELS[verdict]}`,
              callbackData: feedbackCallbackData({ module: input.module, verdict, itemId }),
            })),
          );

    for (let partIndex = 0; partIndex < parts.length; partIndex += 1) {
      const part = parts[partIndex] ?? "";
      const isLast = partIndex === parts.length - 1;
      const sent = await input.telegram.sendMessage({
        chatId,
        text: part,
        ...(isLast && feedbackKeyboard.length > 0 ? { inlineKeyboard: feedbackKeyboard } : {}),
      });
      if (!sent.ok) {
        failure = sent.error;
        break;
      }
      messageIds.push(sent.data.messageId);
    }

    if (failure === null) {
      const confirmed = await deliveriesRepo.markSent(input.db, {
        id: delivery.id,
        messageIds,
        itemIds,
        degradationNotice: policy.degradationNotice,
        now: input.now,
      });
      if (!confirmed.ok) {
        outcome.failed.push({
          chatId,
          reason: `confirm_failed:${confirmed.error.code ?? "db_error"}`,
          ambiguous: false,
        });
        continue;
      }
      if (input.module === "news" && itemIds.length > 0) {
        const recorded = await itemHistoryRepo.recordEvents(
          input.db,
          itemIds.map((itemId) => ({
            itemId,
            module: "news" as const,
            eventType: "delivered" as const,
            runKey: input.runKey,
            eventKey: `news:delivered:${input.runKey}:${slot}:${itemId}`,
            details: { slot },
          })),
        );
        if (!recorded.ok) {
          logger.warn(
            { module: input.module, run_key: input.runKey, code: recorded.error.code },
            "news_delivery_events_failed",
          );
        }
      }
      outcome.sent.push({ chatId, messageIds });
      logger.info(
        { module: input.module, run_key: input.runKey, chat: chatId, parts: messageIds.length },
        "telegram_delivery_sent",
      );
      continue;
    }

    const reason = failure.message.slice(0, 300);

    if (messageIds.length > 0) {
      // Part of the message is already in the chat: retrying would duplicate it.
      await deliveriesRepo.markUnknown(input.db, {
        id: delivery.id,
        reason: `partial_delivery ${messageIds.length}/${parts.length}: ${reason}`,
        now: input.now,
      });
      outcome.failed.push({ chatId, reason: failure.code, ambiguous: true });
      logger.error(
        {
          module: input.module,
          chat: chatId,
          code: failure.code,
          parts_sent: messageIds.length,
          parts_total: parts.length,
        },
        "telegram_partial_delivery",
      );
      continue;
    }

    if (isAmbiguousSendError(failure)) {
      await deliveriesRepo.markUnknown(input.db, { id: delivery.id, reason, now: input.now });
      outcome.failed.push({ chatId, reason: failure.code, ambiguous: true });
      logger.error(
        { module: input.module, chat: chatId, code: failure.code },
        "telegram_delivery_ambiguous",
      );
      continue;
    }

    await deliveriesRepo.markFailed(input.db, { id: delivery.id, error: reason, now: input.now });
    outcome.failed.push({ chatId, reason: failure.code, ambiguous: false });

    if (failure.code === "telegram_forbidden") {
      // The chat blocked the bot; stop scheduling sends until it is resumed.
      const deactivated = await telegramUsersRepo.setActive(input.db, {
        chatId,
        isActive: false,
        now: input.now,
      });
      if (!deactivated.ok) {
        logger.warn({ chat: chatId, code: deactivated.error.code }, "telegram_deactivate_failed");
      }
    }

    logger.error(
      { module: input.module, chat: chatId, code: failure.code },
      "telegram_delivery_failed",
    );
  }

  return ok(outcome);
}
