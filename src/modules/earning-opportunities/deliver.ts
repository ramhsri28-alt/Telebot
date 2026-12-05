import type { QueryClient } from "@/core/db";
import type { Logger } from "@/core/scheduling";
import { deliverBriefing, type DeliverOutcome, type TelegramClient } from "@/core/telegram";
import type { Result } from "@/shared/types/result";

import { EARNING_MODULE } from "./contract";

/**
 * Delivery stage.
 *
 * The earning module does not talk to Telegram itself: it hands the run to
 * `core/telegram`, which owns the claim → send → confirm state machine. That is
 * why a second cron fire cannot send the same briefing twice, and why a partial
 * send is recorded as `unknown` instead of being retried blindly.
 */

export type DeliverEarningInput = {
  db: QueryClient;
  telegram: TelegramClient;
  runKey: string;
  now: Date;
  recipients: readonly number[];
  leaseOwner: string;
  logger?: Logger;
  limit?: number;
  /** Delivery slot for the Nepal day (0 = first configured time, 1 = second). */
  slot?: number;
};

export async function deliverEarningBriefing(
  input: DeliverEarningInput,
): Promise<Result<DeliverOutcome>> {
  return deliverBriefing({
    db: input.db,
    telegram: input.telegram,
    module: EARNING_MODULE,
    runKey: input.runKey,
    now: input.now,
    recipients: input.recipients,
    leaseOwner: input.leaseOwner,
    ...(input.logger === undefined ? {} : { logger: input.logger }),
    ...(input.limit === undefined ? {} : { limit: input.limit }),
    ...(input.slot === undefined ? {} : { slot: input.slot }),
  });
}
