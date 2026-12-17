import type { ModuleId } from "@/shared/types/modules";
import {
  dbFail,
  dbFailInvalid,
  type DbResult,
  type QueryClient,
} from "../query-client";
import {
  feedbackVerdictSchema,
  parseRows,
  itemFeedbackRowSchema,
  type FeedbackVerdict,
  type ItemFeedbackRow,
} from "../schema";

export const FEEDBACK_COLUMNS =
  "id,chat_id,item_id,module,verdict,note,created_at,updated_at";

async function upsert(
  db: QueryClient,
  input: {
    chatId: number;
    itemId: string;
    module: ModuleId;
    verdict: FeedbackVerdict;
    note?: string | null;
    now?: Date;
  },
): Promise<DbResult<ItemFeedbackRow>> {
  if (!Number.isSafeInteger(input.chatId)) return dbFailInvalid("chat_id");
  if (!input.itemId) return dbFailInvalid("item_id");
  if (!feedbackVerdictSchema.safeParse(input.verdict).success) return dbFailInvalid("verdict");
  const note =
    input.note === undefined || input.note === null
      ? null
      : input.note.trim().slice(0, 300) || null;

  const result = await db.table<unknown>("item_feedback").upsert(
    [
      {
        chat_id: input.chatId,
        item_id: input.itemId,
        module: input.module,
        verdict: input.verdict,
        note,
        updated_at: (input.now ?? new Date()).toISOString(),
      },
    ],
    { onConflict: "chat_id,item_id,module", ignoreDuplicates: false, select: FEEDBACK_COLUMNS },
  );
  if (!result.ok) return result;
  const parsed = parseRows(itemFeedbackRowSchema, result.data);
  if (!parsed.ok) return parsed;
  const row = parsed.data[0];
  if (!row) return dbFail({ code: "feedback_upsert_failed", message: "Feedback upsert returned no row" });
  return { ok: true, data: row };
}

async function listForModule(
  db: QueryClient,
  input: { module: ModuleId; limit?: number },
): Promise<DbResult<ItemFeedbackRow[]>> {
  const result = await db.table<unknown>("item_feedback").select({
    columns: FEEDBACK_COLUMNS,
    filters: [{ column: "module", op: "eq", value: input.module }],
    order: [{ column: "updated_at", ascending: false }],
    limit: Math.min(1_000, Math.max(1, input.limit ?? 500)),
  });
  if (!result.ok) return result;
  return parseRows(itemFeedbackRowSchema, result.data);
}

async function listForChat(
  db: QueryClient,
  input: { chatId: number; module?: ModuleId; limit?: number },
): Promise<DbResult<ItemFeedbackRow[]>> {
  const result = await db.table<unknown>("item_feedback").select({
    columns: FEEDBACK_COLUMNS,
    filters: [
      { column: "chat_id", op: "eq", value: input.chatId },
      ...(input.module ? [{ column: "module", op: "eq" as const, value: input.module }] : []),
    ],
    order: [{ column: "updated_at", ascending: false }],
    limit: Math.min(500, Math.max(1, input.limit ?? 100)),
  });
  if (!result.ok) return result;
  return parseRows(itemFeedbackRowSchema, result.data);
}

async function listRecent(
  db: QueryClient,
  input: { limit?: number } = {},
): Promise<DbResult<ItemFeedbackRow[]>> {
  const result = await db.table<unknown>("item_feedback").select({
    columns: FEEDBACK_COLUMNS,
    order: [{ column: "updated_at", ascending: false }],
    limit: Math.min(200, Math.max(1, input.limit ?? 50)),
  });
  if (!result.ok) return result;
  return parseRows(itemFeedbackRowSchema, result.data);
}

async function findForItem(
  db: QueryClient,
  input: { chatId: number; itemId: string; module: ModuleId },
): Promise<DbResult<ItemFeedbackRow | null>> {
  const result = await db.table<unknown>("item_feedback").select({
    columns: FEEDBACK_COLUMNS,
    filters: [
      { column: "chat_id", op: "eq", value: input.chatId },
      { column: "item_id", op: "eq", value: input.itemId },
      { column: "module", op: "eq", value: input.module },
    ],
    limit: 1,
  });
  if (!result.ok) return result;
  const parsed = parseRows(itemFeedbackRowSchema, result.data);
  if (!parsed.ok) return parsed;
  return { ok: true, data: parsed.data[0] ?? null };
}

/** Appends a source flag for a wrong-item report. Never disables the source. */
async function flagSource(
  db: QueryClient,
  input: { sourceId: string; module: ModuleId; itemId: string; actor?: string; note?: string | null },
): Promise<DbResult<unknown>> {
  return db.table<unknown>("source_changes").insert([
    {
      source_id: input.sourceId,
      module: input.module,
      action: "flag",
      actor: input.actor ?? "owner",
      changes: { item_id: input.itemId, verdict: "wrong", note: input.note ?? null },
    },
  ]);
}

export const itemFeedbackRepo = {
  upsert,
  listForModule,
  listForChat,
  listRecent,
  findForItem,
  flagSource,
};
