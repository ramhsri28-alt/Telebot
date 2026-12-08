/**
 * `core/scheduling` public surface: auth, Nepal-day helpers, run context,
 * logging, errors and run bookkeeping.
 */

export { parseBearerToken, verifyCronAuth } from "./cron-auth";

export {
  MINUTES_PER_DAY,
  effectiveDeliveryTimes,
  formatTimeOfDay,
  nepalMinutesOfDay,
  parseTimeOfDay,
  planDelivery,
  type DeliveryPlan,
  type DeliverySchedule,
} from "./delivery-plan";

export {
  syncAutomationSchedules,
  syncDeliverySchedules,
  type AutomationScheduleSettings,
  type DeliveryScheduleSettings,
} from "./automation-schedules";

export {
  COLLECTION_MODULES,
  COLLECTION_WARNING_PREFIX,
  collectionOrderWarnings,
  type CollectionModule,
  type CollectionPreference,
  type CollectionPreferences,
} from "./automation-window";

export {
  DELIVERY_LOOKBACK_DAYS,
  deliveryRunCandidates,
  resolveDeliveryRunKey,
  type ResolvedDeliveryRun,
} from "./delivery-lookback";

export {
  describeError,
  fromUnknown,
  isAppError,
  isRetryable,
  moduleError,
  type ErrorInput,
  type ErrorStage,
} from "./errors";

export {
  createLogger,
  silentLogger,
  type LogFields,
  type LogLevel,
  type Logger,
  type LoggerOptions,
} from "./logger";

export {
  DEFAULT_AI_CALLS_PER_DAY,
  DEFAULT_RUN_DURATION_MS,
  createRunContext,
  elapsedMs,
  type RunContext,
  type RunContextOptions,
  type RunCounters,
} from "./run-context";

export {
  MAX_CATCHUP_DAYS,
  beginRun,
  buildDegradationNotice,
  completeRun,
  loadRunPlan,
  planCatchUp,
  recoverStaleRun,
  type CatchUpPlan,
  type CompleteRunInput,
} from "./runs";
