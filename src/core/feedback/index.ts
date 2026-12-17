import {
  FEEDBACK_VERDICTS,
  feedbackVerdictSchema,
  itemFeedbackRepo,
  itemsRepo,
  type FeedbackVerdict,
  type ItemFeedbackRow,
  type QueryClient,
} from "@/core/db";
import { MODULE_IDS, type ModuleId } from "@/shared/types/modules";
import { err, fail, ok, type Result } from "@/shared/types/result";

export { FEEDBACK_VERDICTS };
export type { FeedbackVerdict };

export const FEEDBACK_LABELS: Record<FeedbackVerdict, string> = {
  useful: "Useful",
  not_interested: "Not interested",
  wrong: "Wrong",
  expired: "Expired",
};

export type CallbackFeedback = {
  module: ModuleId;
  verdict: FeedbackVerdict;
  itemId: string;
};

/** `fb|<module>|<verdict>|<uuid>`; safely under Telegram's 64-byte callback limit. */
export function feedbackCallbackData(input: CallbackFeedback): string {
  return `fb|${input.module}|${input.verdict}|${input.itemId}`;
}

export function parseFeedbackCallback(data: string | null | undefined): CallbackFeedback | null {
  if (typeof data !== "string") return null;
  const parts = data.split("|");
  if (parts.length !== 4 || parts[0] !== "fb") return null;
  const [, moduleRaw, verdictRaw, itemId] = parts;
  if (!moduleRaw || !(MODULE_IDS as readonly string[]).includes(moduleRaw)) return null;
  if (!verdictRaw || !feedbackVerdictSchema.safeParse(verdictRaw).success) return null;
  if (!itemId || !/^[0-9a-f-]{36}$/i.test(itemId)) return null;
  return {
    module: moduleRaw as ModuleId,
    verdict: verdictRaw as FeedbackVerdict,
    itemId,
  };
}

/**
 * Stores one current feedback row per owner chat, item and module. Repeated
 * presses update the same row. Wrong reports append a source flag through
 * `source_changes`; they never disable the source.
 */
export async function recordFeedback(
  db: QueryClient,
  input: {
    chatId: number;
    itemId: string;
    module: ModuleId;
    verdict: FeedbackVerdict;
    note?: string | null;
    now?: Date;
  },
): Promise<
  Result<{
    feedback: ItemFeedbackRow;
    flaggedSourceId: string | null;
  }>
> {
  if (!Number.isSafeInteger(input.chatId)) {
    return err(fail("invalid_chat", "Feedback needs an owner chat", { stage: "validate" }));
  }
  if (!feedbackVerdictSchema.safeParse(input.verdict).success) {
    return err(fail("invalid_verdict", "Unknown feedback verdict", { stage: "validate" }));
  }
  if (!(MODULE_IDS as readonly string[]).includes(input.module)) {
    return err(fail("invalid_module", "Unknown feedback module", { stage: "validate" }));
  }

  const item = await itemsRepo.findById(db, input.itemId);
  if (!item.ok) return err(fail(item.error.code ?? "db_error", item.error.message, { stage: "persist" }));
  if (!item.data) {
    return err(fail("item_not_found", "The item does not exist", { stage: "validate" }));
  }

  const membership = await db.table<unknown>("item_modules").select({
    columns: "id,status",
    filters: [
      { column: "item_id", op: "eq", value: input.itemId },
      { column: "module", op: "eq", value: input.module },
    ],
    limit: 1,
  });
  if (!membership.ok) {
    return err(fail(membership.error.code ?? "db_error", membership.error.message, { stage: "persist" }));
  }
  if (membership.data.length === 0) {
    return err(
      fail("item_not_in_module", "The item does not belong to this module", { stage: "validate" }),
    );
  }

  const saved = await itemFeedbackRepo.upsert(db, {
    chatId: input.chatId,
    itemId: input.itemId,
    module: input.module,
    verdict: input.verdict,
    note: input.note ?? null,
    ...(input.now ? { now: input.now } : {}),
  });
  if (!saved.ok) {
    return err(fail(saved.error.code ?? "db_error", saved.error.message, { stage: "persist" }));
  }

  let flaggedSourceId: string | null = null;
  if (input.verdict === "wrong" && item.data.source_id) {
    flaggedSourceId = item.data.source_id;
    const flagged = await itemFeedbackRepo.flagSource(db, {
      sourceId: item.data.source_id,
      module: input.module,
      itemId: input.itemId,
      note: input.note ?? null,
    });
    // A flag is advisory; the feedback row is already saved.
    if (!flagged.ok) flaggedSourceId = null;
  }

  return ok({ feedback: saved.data, flaggedSourceId });
}
