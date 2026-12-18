/**
 * `core/db` public surface.
 *
 * Repositories are the only database API the rest of the app uses. They accept an
 * injected `QueryClient`, so tests exercise real repository logic against a fake
 * client while production uses the service-role Supabase adapter.
 */

export {
  dbFail,
  dbOk,
  type DbError,
  type DbResult,
  type Filter,
  type QueryClient,
  type SelectOptions,
} from "./query-client";

export { createSupabaseQueryClient } from "./supabase-query-client";
export { getQueryClient, resetQueryClientCache } from "./client";

export {
  DELIVERY_LEASE_MS,
  DELIVERY_STATES,
  RUN_STALE_AFTER_MS,
  canDeliverNow,
  isDeliveryConfirmed,
  isLeaseExpired,
  requiresManualReview,
  runReadiness,
  type DeliveryDecision,
  type RunReadiness,
} from "./delivery-state";

export {
  ELIGIBILITY_STATUSES,
  GATE_NAMES,
  aiUsageRowSchema,
  careerDetailRowSchema,
  deliveryRowSchema,
  earningDetailRowSchema,
  eligibilityStatusSchema,
  itemModuleRowSchema,
  itemRowSchema,
  newsBriefRowSchema,
  newsCategorySchema,
  newsGroupSchema,
  newsTopicSchema,
  newsClusterRowSchema,
  newsDetailRowSchema,
  ownerSettingsRowSchema,
  runRowSchema,
  telegramUserRowSchema,
  type AiUsageRow,
  type CareerDetailRow,
  type DeliveryRow,
  type DeliveryStatus,
  type EligibilityStatus,
  type EligibilityVerdict,
  type GateName,
  type GateVerdict,
  type EarningDetailRow,
  type ItemModuleRow,
  type ItemModuleStatus,
  type ItemRow,
  type Language,
  type NewsBriefRow,
  type NewsCategory,
  type NewsGroup,
  type NewsTopic,
  type NewsClusterRow,
  type NewsDetailRow,
  type OwnerSettingsRow,
  type RunRow,
  type RunStatus,
  FEEDBACK_VERDICTS,
  feedbackVerdictSchema,
  itemFeedbackRowSchema,
  sourceChangeRowSchema,
  sourceCheckRowSchema,
  type SourceChangeRow,
  type SourceCheckRow,
  type FeedbackVerdict,
  type ItemFeedbackRow,
  type SourceRow,
  type SubscriptionRow,
  type TelegramUserRow,
} from "./schema";

export { itemsRepo, type ItemUpsert } from "./repositories/items";
export {
  itemHistoryRepo,
  type ItemAliasInput,
  type ItemAliasRow,
  type ItemEventInput,
  type ItemEventType,
} from "./repositories/item-history";
export {
  itemModulesRepo,
  type ListMembershipsInput,
  type MembershipUpsert,
  type ModuleItem,
} from "./repositories/item-modules";
export { sourcesRepo, type SourceOutcome, type SourceSeed } from "./repositories/sources";
export {
  itemFeedbackRepo,
  FEEDBACK_COLUMNS,
} from "./repositories/item-feedback";
export {
  sourceManagementRepo,
  MANAGED_SOURCE_MODULES,
  type AddSourceRecord,
  type UpdateSourceRecord,
} from "./repositories/source-management";
export { runsRepo, type RunFinishInput, type RunStartInput } from "./repositories/runs";
export { deliveriesRepo, type ClaimInput, type ConfirmInput } from "./repositories/deliveries";
export { aiUsageRepo, type AttemptFinish, type AttemptStart } from "./repositories/ai-usage";
export { subscriptionsRepo } from "./repositories/subscriptions";
export {
  ownerSettingsRepo,
  type OwnerSettingsWrite,
} from "./repositories/owner-settings";
export {
  LOGIN_WINDOW_MS,
  MAX_FAILED_ATTEMPTS,
  dashboardLoginAttemptsRepo,
} from "./repositories/dashboard-login-attempts";
export { telegramUsersRepo } from "./repositories/telegram-users";
export { earningRepo, type EarningDetailUpsert } from "./repositories/earning";
export { careerRepo, type CareerDetailUpsert } from "./repositories/career";
export {
  NEWS_CATEGORIES,
  newsRepo,
  newsBriefWriteSchema,
  newsClusterWriteSchema,
  newsDetailWriteSchema,
  type NewsBriefWrite,
  type NewsClusterWrite,
  type NewsDetailWrite,
} from "./repositories/news";
