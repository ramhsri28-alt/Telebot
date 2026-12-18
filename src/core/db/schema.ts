import { MODULE_IDS, isModuleId, type ModuleId } from "@/shared/types/modules";
import {
  NEWS_GROUPS,
  NEWS_TOPICS,
  type NewsGroup,
  type NewsTopic,
} from "@/shared/types/news-topics";
import { z } from "zod";
import { dbFail, dbOk, type DbResult } from "./query-client";

/**
 * Row schemas for the tables repositories read. Every row crossing the database
 * boundary is `unknown` until parsed here (AGENTS.md §2) — a migration drift or a
 * partial select fails as `invalid_row_shape` instead of producing a half-typed
 * object deeper in the app.
 *
 * Columns the database fills with a default carry the same default here, so a row
 * returned by an upsert (which may only echo the written columns) still parses.
 */

export type Language = "ne" | "en" | "other";
export type RunStatus = "running" | "ok" | "partial" | "failed";
export type DeliveryStatus = "pending" | "sending" | "sent" | "failed" | "unknown";
export type ItemModuleStatus = "candidate" | "active" | "expired" | "rejected";
export type ManualReviewStatus = "none" | "pending" | "approved" | "rejected";

/** Decision 5: the four owner-facing outcomes plus a manual-review state. */
export const ELIGIBILITY_STATUSES = [
  "directly_eligible",
  "guardian_permitted",
  "needs_confirmation",
  "manual_review",
  "ineligible",
] as const;
export type EligibilityStatus = (typeof ELIGIBILITY_STATUSES)[number];

/** Gates and their tri-state verdicts (ARCHITECTURE.md §4.3). */
export const GATE_NAMES = ["age", "country", "payment"] as const;
export type GateName = (typeof GATE_NAMES)[number];
export type GateVerdict = "pass" | "fail" | "unknown";

export type EligibilityVerdict = {
  gate: GateName;
  verdict: GateVerdict;
  reason: string;
};

export const moduleIdSchema = z.custom<ModuleId>((value) => isModuleId(value), {
  message: "unknown module id",
});

export const languageSchema = z.enum(["ne", "en", "other"]);

export const runStatusSchema = z.enum(["running", "ok", "partial", "failed"]);
export const deliveryStatusSchema = z.enum(["pending", "sending", "sent", "failed", "unknown"]);
export const itemModuleStatusSchema = z.enum(["candidate", "active", "expired", "rejected"]);
export const eligibilityStatusSchema = z.enum(ELIGIBILITY_STATUSES);
export const manualReviewStatusSchema = z.enum(["none", "pending", "approved", "rejected"]);

const iso = z.string().min(1);
const nullableIso = z.string().nullable().default(null);

export const itemRowSchema = z.object({
  id: z.string().uuid(),
  source_id: z.string().uuid().nullable().default(null),
  external_id: z.string().nullable().default(null),
  url: z.string(),
  canonical_url: z.string(),
  url_hash: z.string(),
  identity_key: z.string(),
  title: z.string(),
  title_norm: z.string(),
  summary: z.string().nullable().default(null),
  body_excerpt: z.string().nullable().default(null),
  language: languageSchema.default("en"),
  category: z.string().nullable().default(null),
  tags: z.array(z.string()).default([]),
  published_at: nullableIso,
  fetched_at: iso,
  deadline: z.string().nullable().default(null),
  ai_enriched: z.boolean().default(false),
  ai_provider: z.string().nullable().default(null),
  ai_model: z.string().nullable().default(null),
  cluster_id: z.string().uuid().nullable().default(null),
  created_at: iso,
  updated_at: iso,
});
export type ItemRow = z.infer<typeof itemRowSchema>;

export const itemModuleRowSchema = z.object({
  id: z.string().uuid(),
  item_id: z.string().uuid(),
  module: moduleIdSchema,
  score: z.number().default(0),
  score_breakdown: z.unknown().default(null),
  priority_class: z.string().nullable().default(null),
  eligibility_status: eligibilityStatusSchema.nullable().default(null),
  eligibility_verdicts: z.array(z.unknown()).default([]),
  manual_review_status: manualReviewStatusSchema.default("none"),
  manual_review_note: z.string().nullable().default(null),
  rejection_reason: z.string().nullable().default(null),
  status: itemModuleStatusSchema.default("active"),
  first_seen_run: z.string().nullable().default(null),
  last_scored_at: nullableIso,
  created_at: iso,
  updated_at: iso,
});
export type ItemModuleRow = z.infer<typeof itemModuleRowSchema>;

export const sourceRowSchema = z.object({
  id: z.string().uuid(),
  module: moduleIdSchema,
  name: z.string(),
  url: z.string(),
  kind: z.enum(["rss", "json", "html_list", "manual"]).default("rss"),
  parser_key: z.string().nullable().default(null),
  language: languageSchema.default("en"),
  trust: z.number().default(50),
  is_enabled: z.boolean().default(true),
  fetch_order: z.number().default(100),
  last_fetched_at: nullableIso,
  last_status: z.number().nullable().default(null),
  last_error: z.string().nullable().default(null),
  failure_count: z.number().default(0),
  etag: z.string().nullable().default(null),
  last_modified: z.string().nullable().default(null),
  platform: z.string().default(""),
  notes: z.string().default(""),
  category_hint: z.enum(["nepal", "world", "technology", "ai", "science", "business"]).nullable().default(null),
  settings: z.record(z.string(), z.unknown()).default({}),
  archived_at: nullableIso,
  last_success_at: nullableIso,
  last_item_count: z.number().default(0),
  is_owner_added: z.boolean().default(false),
  created_at: iso,
  updated_at: iso,
});
export type SourceRow = z.infer<typeof sourceRowSchema>;

export const sourceCheckRowSchema = z.object({
  id: z.string().uuid(),
  source_id: z.string().uuid(),
  checked_at: iso,
  ok: z.boolean(),
  http_status: z.number().nullable().default(null),
  error: z.string().nullable().default(null),
  item_count: z.number().default(0),
  duration_ms: z.number().default(0),
});
export type SourceCheckRow = z.infer<typeof sourceCheckRowSchema>;

export const sourceChangeRowSchema = z.object({
  id: z.string().uuid(),
  source_id: z.string().uuid().nullable().default(null),
  module: moduleIdSchema,
  action: z.string(),
  actor: z.string().default("owner"),
  changes: z.record(z.string(), z.unknown()).default({}),
  created_at: iso,
});
export type SourceChangeRow = z.infer<typeof sourceChangeRowSchema>;

export const FEEDBACK_VERDICTS = ["useful", "not_interested", "wrong", "expired"] as const;
export type FeedbackVerdict = (typeof FEEDBACK_VERDICTS)[number];
export const feedbackVerdictSchema = z.enum(FEEDBACK_VERDICTS);

export const itemFeedbackRowSchema = z.object({
  id: z.string().uuid(),
  chat_id: z.number(),
  item_id: z.string().uuid(),
  module: moduleIdSchema,
  verdict: feedbackVerdictSchema,
  note: z.string().nullable().default(null),
  created_at: iso,
  updated_at: iso,
});
export type ItemFeedbackRow = z.infer<typeof itemFeedbackRowSchema>;

export const runRowSchema = z.object({
  id: z.string().uuid(),
  module: moduleIdSchema,
  run_key: z.string(),
  status: runStatusSchema.default("running"),
  started_at: iso,
  heartbeat_at: iso,
  finished_at: nullableIso,
  sources_ok: z.number().default(0),
  sources_failed: z.number().default(0),
  items_new: z.number().default(0),
  items_updated: z.number().default(0),
  items_skipped: z.number().default(0),
  catchup_days: z.number().default(0),
  ai_calls: z.number().default(0),
  ai_fallbacks: z.number().default(0),
  degradation_notice: z.string().nullable().default(null),
  error: z.string().nullable().default(null),
  stats: z.unknown().default({}),
  created_at: iso,
  updated_at: iso,
});
export type RunRow = z.infer<typeof runRowSchema>;

export const deliveryRowSchema = z.object({
  id: z.string().uuid(),
  chat_id: z.number(),
  module: moduleIdSchema,
  run_key: z.string(),
  /** 0 = first configured delivery time of the Nepal day, 1 = the second. */
  slot: z.number().default(0),
  status: deliveryStatusSchema.default("pending"),
  item_ids: z.array(z.string()).default([]),
  message_ids: z.array(z.number()).default([]),
  attempt: z.number().default(0),
  lease_owner: z.string().nullable().default(null),
  lease_expires_at: nullableIso,
  claimed_at: nullableIso,
  sent_at: nullableIso,
  failed_at: nullableIso,
  unknown_at: nullableIso,
  resolved_at: nullableIso,
  error: z.string().nullable().default(null),
  degradation_notice: z.string().nullable().default(null),
  created_at: iso,
  updated_at: iso,
});
export type DeliveryRow = z.infer<typeof deliveryRowSchema>;

export const aiUsageRowSchema = z.object({
  id: z.string().uuid(),
  module: moduleIdSchema.nullable().default(null),
  task: z.string(),
  provider: z.string().nullable().default(null),
  model: z.string().nullable().default(null),
  prompt_chars: z.number().nullable().default(null),
  output_chars: z.number().nullable().default(null),
  tokens_in: z.number().nullable().default(null),
  tokens_out: z.number().nullable().default(null),
  latency_ms: z.number().nullable().default(null),
  ok: z.boolean().default(false),
  error_code: z.string().nullable().default(null),
  attempt_kind: z.enum(["initial", "repair"]).default("initial"),
  created_at: iso,
});
export type AiUsageRow = z.infer<typeof aiUsageRowSchema>;

export const ownerSettingsRowSchema = z.object({
  id: z.string().default("owner"),
  age: z.number(),
  country: z.string(),
  payout_methods: z.array(z.string()).default([]),
  notifications_enabled: z.boolean().default(true),
  deliveries_per_day: z.number().default(1),
  delivery_times: z.array(z.string()).default(["06:00"]),
  timezone: z.string().default("Asia/Kathmandu"),
  earning_collection_enabled: z.boolean().default(true),
  earning_collection_time: z.string().default("05:00"),
  career_collection_enabled: z.boolean().default(true),
  career_collection_time: z.string().default("05:05"),
  news_collection_enabled: z.boolean().default(true),
  news_collection_time: z.string().default("05:15"),
  created_at: iso,
  updated_at: iso,
});
export type OwnerSettingsRow = z.infer<typeof ownerSettingsRowSchema>;

export const subscriptionRowSchema = z.object({
  id: z.string().uuid(),
  chat_id: z.number(),
  module: moduleIdSchema,
  is_enabled: z.boolean().default(true),
  delivery_mode: z.enum(["push", "digest", "off"]).default("push"),
  created_at: iso,
  updated_at: iso,
});
export type SubscriptionRow = z.infer<typeof subscriptionRowSchema>;

/**
 * PostgREST serialises `numeric` as a string. Parsing it here keeps callers free
 * of number/string ambiguity while still allowing SQL null ("not stated").
 */
const numericish = z.union([
  z.number(),
  z.string().transform((value, ctx) => {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "not a number" });
      return z.NEVER;
    }
    return parsed;
  }),
  z.null(),
]);

export const telegramUserRowSchema = z.object({
  id: z.string().uuid(),
  chat_id: z.number(),
  username: z.string().nullable().default(null),
  first_name: z.string().nullable().default(null),
  role: z.enum(["owner", "subscriber"]).default("subscriber"),
  language: z.enum(["ne", "en"]).default("en"),
  is_active: z.boolean().default(true),
  quiet_hours_start: z.string().nullable().default(null),
  quiet_hours_end: z.string().nullable().default(null),
  last_seen_at: nullableIso,
  created_at: iso,
  updated_at: iso,
});
export type TelegramUserRow = z.infer<typeof telegramUserRowSchema>;

/**
 * `earning_opportunities` detail row (1:1 with `items`). Compensation is stored
 * exactly as the source stated it: a missing value stays `null` ("not stated"),
 * never `0` and never a guessed conversion.
 */
export const earningDetailRowSchema = z.object({
  item_id: z.string().uuid(),
  pay_min: numericish.default(null),
  pay_max: numericish.default(null),
  currency: z.string().nullable().default(null),
  pay_period: z.enum(["project", "month", "year", "hour"]).nullable().default(null),
  is_remote: z.boolean().nullable().default(null),
  location: z.string().nullable().default(null),
  eligibility: z.string().nullable().default(null),
  deadline: z.string().nullable().default(null),
  min_age: z.number().nullable().default(null),
  country_scope: z.string().nullable().default(null),
  payment_methods: z.array(z.string()).default([]),
  priority_class: z.string().nullable().default(null),
  eligibility_verdicts: z.array(z.unknown()).default([]),
  created_at: iso,
  updated_at: iso,
});
export type EarningDetailRow = z.infer<typeof earningDetailRowSchema>;

/** `career_opportunities` detail row (1:1 with `items`). */
export const careerDetailRowSchema = z.object({
  item_id: z.string().uuid(),
  opportunity_type: z.enum([
    "internship",
    "scholarship",
    "fellowship",
    "conference",
    "workshop",
    "volunteer",
    "vacancy",
    "programme",
  ]).nullable().default(null),
  organisation: z.string().nullable().default(null),
  eligibility: z.string().nullable().default(null),
  deadline: z.string().nullable().default(null),
  cost_type: z.enum(["free", "paid", "stipend"]).nullable().default(null),
  is_remote: z.boolean().nullable().default(null),
  location: z.string().nullable().default(null),
  min_age: z.number().nullable().default(null),
  country_scope: z.string().nullable().default(null),
  payment_methods: z.array(z.string()).default([]),
  eligibility_verdicts: z.array(z.unknown()).default([]),
  created_at: iso,
  updated_at: iso,
});
export type CareerDetailRow = z.infer<typeof careerDetailRowSchema>;

/**
 * Daily-news categories. Fixed allow-list shared by the SQL constraint, the
 * repository and the digest renderer, so a new category is added in one place.
 */
export const NEWS_CATEGORIES = [
  "nepal",
  "world",
  "technology",
  "ai",
  "science",
  "business",
] as const;
export type NewsCategory = (typeof NEWS_CATEGORIES)[number];
export const newsCategorySchema = z.enum(NEWS_CATEGORIES);
export const newsGroupSchema = z.enum(NEWS_GROUPS);
export const newsTopicSchema = z.enum(NEWS_TOPICS);
export type { NewsGroup, NewsTopic };

/**
 * `news_details` (1:1 with `items`). Headlines are stored verbatim in the language
 * the source published: a missing translation stays `null`, never machine-filled.
 */
export const newsDetailRowSchema = z.object({
  item_id: z.string().uuid(),
  category: newsCategorySchema,
  headline_en: z.string().nullable().default(null),
  headline_ne: z.string().nullable().default(null),
  summary_en: z.string().nullable().default(null),
  summary_ne: z.string().nullable().default(null),
  publisher: z.string().nullable().default(null),
  source_url: z.string(),
  published_at: nullableIso,
  // Optional AI output. Always in its own column with provenance, so the source
  // columns above are never overwritten by a model.
  headline_en_ai: z.string().nullable().default(null),
  headline_ne_ai: z.string().nullable().default(null),
  summary_en_ai: z.string().nullable().default(null),
  summary_ne_ai: z.string().nullable().default(null),
  category_ai: newsCategorySchema.nullable().default(null),
  ai_enriched: z.boolean().default(false),
  ai_provider: z.string().nullable().default(null),
  ai_model: z.string().nullable().default(null),
  ai_prompt_version: z.string().nullable().default(null),
  topic: newsTopicSchema.nullable().default(null),
  topic_group: newsGroupSchema.nullable().default(null),
  created_at: iso,
  updated_at: iso,
});
export type NewsDetailRow = z.infer<typeof newsDetailRowSchema>;

/** A story cluster: several sources covering one story (`news_clusters`). */
export const newsClusterRowSchema = z.object({
  id: z.string().uuid(),
  story_key: z.string(),
  first_seen_at: iso,
  item_count: z.number().default(0),
  lead_item_id: z.string().uuid().nullable().default(null),
  topic: newsTopicSchema.nullable().default(null),
  topic_group: newsGroupSchema.nullable().default(null),
  last_seen_at: nullableIso,
  created_at: iso,
  updated_at: iso,
});
export type NewsClusterRow = z.infer<typeof newsClusterRowSchema>;

/** One digest per `(digest_date, module)` (`news_briefs`). */
export const newsBriefRowSchema = z.object({
  id: z.string().uuid(),
  digest_date: z.string(),
  module: moduleIdSchema,
  payload: z.unknown().default({}),
  item_ids: z.array(z.string()).default([]),
  created_at: iso,
  updated_at: iso,
});
export type NewsBriefRow = z.infer<typeof newsBriefRowSchema>;

/** Parse a row batch, reporting column paths only — never cell values. */
export function parseRows<S extends z.ZodTypeAny>(
  schema: S,
  rows: unknown,
): DbResult<z.output<S>[]> {
  const parsed = z.array(schema).safeParse(rows);
  if (!parsed.success) {
    const paths = parsed.error.issues
      .map((issue) => issue.path.join(".") || "(root)")
      .slice(0, 8)
      .join(", ");
    return dbFail({
      message: `invalid_row_shape: ${paths}`,
      code: "invalid_row_shape",
    });
  }
  return dbOk(parsed.data);
}

/** Parse a single row where the caller expects at most one. */
export function parseFirstRow<S extends z.ZodTypeAny>(
  schema: S,
  rows: unknown,
): DbResult<z.output<S> | null> {
  const parsed = parseRows(schema, rows);
  if (!parsed.ok) return parsed;
  return dbOk(parsed.data[0] ?? null);
}

export { MODULE_IDS };
