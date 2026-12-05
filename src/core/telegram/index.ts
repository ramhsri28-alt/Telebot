/**
 * `core/telegram` public surface.
 *
 * The only directory that talks to the Telegram Bot API. Modules and route
 * handlers use these exports; nothing else may construct a request to Telegram.
 */

export {
  DEFAULT_MAX_ATTEMPTS,
  DEFAULT_SEND_TIMEOUT_MS,
  TELEGRAM_API_BASE,
  createTelegramClient,
  isAmbiguousSendError,
  isRetryableSendError,
  redactToken,
  type SendMessageInput,
  type SendMessageOutcome,
  type TelegramClient,
  type TelegramClientOptions,
} from "./client";

export { escapeHtml, hostnameOf, safeHttpUrl, truncateHtml } from "./html";

export {
  footer,
  heading,
  itemBlock,
  note,
  paragraph,
  renderBlock,
  renderBlocks,
  type RenderBlock,
} from "./render";

export {
  SAFE_MESSAGE_LIMIT,
  TELEGRAM_MAX_MESSAGE,
  splitBlocks,
  type SplitOptions,
} from "./split";

export {
  MIN_COMMAND_INTERVAL_MS,
  WEBHOOK_SECRET_HEADER,
  isOwnerChat,
  parseOwnerChatId,
  parseUpdate,
  verifyWebhookSecret,
  type ParsedUpdate,
} from "./verify";

export {
  ACTIONABLE_ELIGIBILITY,
  DAILY_TARGET_MIN,
  ELIGIBILITY_LABELS,
  buildBriefingBlocks,
  buildNoDataBlocks,
  parseVerdicts,
  type BriefingEntry,
  type BriefingInput,
} from "./briefing";

export {
  BRIEFING_LIMIT,
  COMMANDS,
  isOwnerOnlyCommand,
  parseCommand,
  runCommand,
  strangerRefusalBlocks,
  unknownCommandBlocks,
  type CommandContext,
  type CommandName,
} from "./commands";

export { CANDIDATE_SCAN_LIMIT, loadBriefingEntries, type LoadedEntries } from "./queries";

export { handleUpdate, type RouterDeps, type RouterOutcome } from "./router";

export {
  deliverBriefing,
  resolveRecipients,
  selectRecipients,
  type DeliverInput,
  type DeliverOutcome,
} from "./deliver";
