import type { QueryClient } from "@/core/db";
import type { Logger } from "@/core/scheduling";
import { deliverBriefing as coreDeliver, type DeliverOutcome } from "@/core/telegram/deliver";
import type { TelegramClient } from "@/core/telegram/client";
import type { Result } from "@/shared/types/result";

export type DeliverCareerInput = {
  db: QueryClient;
  telegram: TelegramClient;
  runKey: string;
  now: Date;
  recipients: readonly number[];
  leaseOwner: string;
  logger?: Logger;
  limit?: number;
  slot?: number;
};

export async function deliverCareerBriefing(input: DeliverCareerInput): Promise<Result<DeliverOutcome>> {
  return coreDeliver({
    db: input.db,
    telegram: input.telegram,
    module: "career",
    runKey: input.runKey,
    now: input.now,
    recipients: input.recipients,
    leaseOwner: input.leaseOwner,
    ...(input.logger === undefined ? {} : { logger: input.logger }),
    ...(input.limit === undefined ? {} : { limit: input.limit }),
    ...(input.slot === undefined ? {} : { slot: input.slot }),
  });
}
