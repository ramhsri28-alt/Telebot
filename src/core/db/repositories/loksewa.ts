import { dbFailInvalid, dbOk, type DbResult, type QueryClient } from "../query-client";
import {
  loksewaQuestionRowSchema,
  loksewaReviewRowSchema,
  parseRows,
  type LoksewaQuestionRow,
  type LoksewaReviewRow,
} from "../schema";

/**
 * Nayab Subba study tables. Generated questions always carry `provenance` and a
 * syllabus reference; official papers must cite a URL (enforced by the schema).
 */

const QUESTION_COLUMNS =
  "id,topic_id,difficulty,stem_ne,stem_en,options,correct_index,explanation_ne,explanation_en,provenance,source_url,syllabus_ref,review_status,created_at,updated_at";
const REVIEW_COLUMNS =
  "id,chat_id,question_id,due_at,interval_index,streak,ease,created_at,updated_at";

async function listApprovedQuestions(
  db: QueryClient,
  input: { topicId?: string; limit?: number } = {},
): Promise<DbResult<LoksewaQuestionRow[]>> {
  const filters = [{ column: "review_status", op: "eq" as const, value: "approved" }];
  if (input.topicId) filters.push({ column: "topic_id", op: "eq", value: input.topicId });

  const result = await db.table<unknown>("loksewa_questions").select({
    columns: QUESTION_COLUMNS,
    filters,
    limit: input.limit ?? 50,
  });
  if (!result.ok) return result;
  return parseRows(loksewaQuestionRowSchema, result.data);
}

/** Spaced-repetition queue: due reviews first (ARCHITECTURE.md §4.4). */
async function listDueReviews(
  db: QueryClient,
  input: { chatId: number; now: Date; limit?: number },
): Promise<DbResult<LoksewaReviewRow[]>> {
  if (!Number.isInteger(input.chatId)) return dbFailInvalid("chat_id");

  const result = await db.table<unknown>("loksewa_reviews").select({
    columns: REVIEW_COLUMNS,
    filters: [
      { column: "chat_id", op: "eq", value: input.chatId },
      { column: "due_at", op: "lte", value: input.now.toISOString() },
    ],
    order: [{ column: "due_at", ascending: true }],
    limit: input.limit ?? 10,
  });
  if (!result.ok) return result;
  return parseRows(loksewaReviewRowSchema, result.data);
}

async function upsertReview(
  db: QueryClient,
  input: {
    chatId: number;
    questionId: string;
    dueAt: Date;
    intervalIndex: number;
    streak: number;
    ease: number;
  },
): Promise<DbResult<LoksewaReviewRow[]>> {
  if (!input.questionId) return dbFailInvalid("question_id");

  const result = await db.table<unknown>("loksewa_reviews").upsert(
    [
      {
        chat_id: input.chatId,
        question_id: input.questionId,
        due_at: input.dueAt.toISOString(),
        interval_index: input.intervalIndex,
        streak: input.streak,
        ease: input.ease,
      },
    ],
    { onConflict: "chat_id,question_id", select: REVIEW_COLUMNS },
  );
  if (!result.ok) return result;
  return parseRows(loksewaReviewRowSchema, result.data);
}

async function recordAttempt(
  db: QueryClient,
  input: { chatId: number; questionId: string; chosenIndex: number; isCorrect: boolean; now?: Date },
): Promise<DbResult<number>> {
  if (input.chosenIndex < 0 || input.chosenIndex > 3) return dbFailInvalid("chosen_index");

  const result = await db.table<unknown>("loksewa_attempts").insert([
    {
      chat_id: input.chatId,
      question_id: input.questionId,
      chosen_index: input.chosenIndex,
      is_correct: input.isCorrect,
      answered_at: (input.now ?? new Date()).toISOString(),
    },
  ]);
  if (!result.ok) return result;
  return dbOk(result.data.length);
}

export const loksewaRepo = {
  listApprovedQuestions,
  listDueReviews,
  upsertReview,
  recordAttempt,
};
