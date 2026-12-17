import type { ModuleId } from "@/shared/types/modules";
import { dbFail, dbFailInvalid, dbOk, type DbResult, type QueryClient } from "../query-client";
import { deliveryRowSchema, parseFirstRow, parseRows, type DeliveryRow } from "../schema";
import { DELIVERY_LEASE_MS } from "../delivery-state";
import { z } from "zod";

/**
 * Delivery bookkeeping (decision 2).
 *
 * States: pending → sending (leased) → sent | failed | unknown.
 *   - `sent` is only ever written after Telegram returned message ids; the schema
 *     enforces that a sent row records them.
 *   - `sending` holds a temporary lease. A process that dies mid-send leaves the
 *     lease behind; recovery escalates it to `unknown`, which is never retried
 *     automatically because the message may already be in the chat.
 *   - `failed` may be retried (same run key), incrementing `attempt`.
 */

const DELIVERY_COLUMNS =
  "id,chat_id,module,run_key,slot,status,item_ids,message_ids,attempt,lease_owner,lease_expires_at,claimed_at,sent_at,failed_at,unknown_at,resolved_at,error,degradation_notice,created_at,updated_at";

export type ClaimInput = {
  chatId: number;
  module: ModuleId;
  runKey: string;
  leaseOwner: string;
  leaseMs?: number;
  /** 0 = first configured delivery time of the Nepal day, 1 = the second. */
  slot?: number;
};

/**
 * Atomic claim via `claim_delivery`. An empty result means "nothing to do":
 * already sent, another invocation holds the lease, or the outcome is unknown.
 */
async function claim(db: QueryClient, input: ClaimInput): Promise<DbResult<DeliveryRow | null>> {
  if (!input.runKey) return dbFailInvalid("run_key");
  if (!input.leaseOwner) return dbFailInvalid("lease_owner");

  const leaseMs = input.leaseMs ?? DELIVERY_LEASE_MS;
  const slot = input.slot ?? 0;
  if (!Number.isInteger(slot) || slot < 0 || slot > 1) return dbFailInvalid("slot");

  const result = await db.call<unknown>("claim_delivery", {
    p_chat_id: input.chatId,
    p_module: input.module,
    p_run_key: input.runKey,
    p_lease_ms: leaseMs,
    p_lease_owner: input.leaseOwner,
    p_slot: slot,
  });
  if (!result.ok) return result;

  const rows = Array.isArray(result.data) ? result.data : [];
  return parseFirstRow(deliveryRowSchema, rows);
}

export type ConfirmInput = {
  id: string;
  messageIds: readonly number[];
  itemIds?: readonly string[];
  degradationNotice?: string | null;
  now?: Date;
};

/**
 * Confirms a send. Requires Telegram's message ids — "no ids, no `sent`".
 * A row that is no longer `sending` is reported as `null` (duplicate confirmation
 * is harmless) rather than as an error.
 */
async function markSent(db: QueryClient, input: ConfirmInput): Promise<DbResult<DeliveryRow | null>> {
  if (!input.id) return dbFailInvalid("delivery_id");
  if (input.messageIds.length === 0) return dbFailInvalid("message_ids");

  const now = (input.now ?? new Date()).toISOString();
  const patch: Record<string, unknown> = {
    status: "sent",
    message_ids: [...input.messageIds],
    sent_at: now,
    resolved_at: now,
    lease_owner: null,
    lease_expires_at: null,
    error: null,
  };
  if (input.itemIds !== undefined) patch.item_ids = [...input.itemIds];
  if (input.degradationNotice !== undefined) patch.degradation_notice = input.degradationNotice;

  const result = await db.table<unknown>("deliveries").update(patch, [
    { column: "id", op: "eq", value: input.id },
    { column: "status", op: "eq", value: "sending" },
  ]);
  if (!result.ok) return result;
  return parseFirstRow(deliveryRowSchema, result.data);
}

async function markFailed(
  db: QueryClient,
  input: { id: string; error: string; now?: Date },
): Promise<DbResult<DeliveryRow | null>> {
  if (!input.id) return dbFailInvalid("delivery_id");
  if (!input.error) return dbFailInvalid("error");

  const now = (input.now ?? new Date()).toISOString();
  const result = await db.table<unknown>("deliveries").update(
    {
      status: "failed",
      error: input.error,
      failed_at: now,
      lease_owner: null,
      lease_expires_at: null,
    },
    [
      { column: "id", op: "eq", value: input.id },
      { column: "status", op: "eq", value: "sending" },
    ],
  );
  if (!result.ok) return result;
  return parseFirstRow(deliveryRowSchema, result.data);
}

/**
 * Records an ambiguous outcome (crash mid-send, network timeout with no usable
 * answer). Deliberately terminal for automation: it needs the owner to check
 * Telegram and resolve it.
 */
async function markUnknown(
  db: QueryClient,
  input: { id: string; reason: string; now?: Date },
): Promise<DbResult<DeliveryRow | null>> {
  if (!input.id) return dbFailInvalid("delivery_id");
  if (!input.reason) return dbFailInvalid("reason");

  const now = input.now ?? new Date();
  const result = await db.table<unknown>("deliveries").update(
    {
      status: "unknown",
      error: input.reason,
      unknown_at: now.toISOString(),
      lease_owner: null,
      lease_expires_at: null,
    },
    [
      { column: "id", op: "eq", value: input.id },
      { column: "status", op: "eq", value: "sending" },
    ],
  );
  if (!result.ok) return result;
  return parseFirstRow(deliveryRowSchema, result.data);
}

/** Escalates every lease that outlived its window. Returns how many were moved. */
async function releaseExpiredLeases(db: QueryClient, now?: Date): Promise<DbResult<number>> {
  const result = await db.call<unknown>("expire_stale_delivery_leases", {
    p_now: (now ?? new Date()).toISOString(),
  });
  if (!result.ok) return result;

  const parsed = z.coerce.number().int().min(0).safeParse(result.data);
  if (!parsed.success) {
    return dbFail({ message: "invalid_rpc_result", code: "invalid_rpc_result" });
  }
  return dbOk(parsed.data);
}

async function get(
  db: QueryClient,
  input: { chatId: number; module: ModuleId; runKey: string; slot?: number },
): Promise<DbResult<DeliveryRow | null>> {
  if (!input.runKey) return dbFailInvalid("run_key");

  const result = await db.table<unknown>("deliveries").select({
    columns: DELIVERY_COLUMNS,
    filters: [
      { column: "chat_id", op: "eq", value: input.chatId },
      { column: "module", op: "eq", value: input.module },
      { column: "run_key", op: "eq", value: input.runKey },
      { column: "slot", op: "eq", value: input.slot ?? 0 },
    ],
    limit: 1,
  });
  if (!result.ok) return result;
  return parseFirstRow(deliveryRowSchema, result.data);
}

/** Rows awaiting a first attempt or a retry — used by the sweeper route. */
async function listAwaitingSend(
  db: QueryClient,
  input: { module?: ModuleId; runKey: string; limit?: number },
): Promise<DbResult<DeliveryRow[]>> {
  if (!input.runKey) return dbFailInvalid("run_key");

  const filters = [
    { column: "run_key", op: "eq" as const, value: input.runKey },
    { column: "status", op: "in" as const, value: ["pending", "failed"] },
  ];
  if (input.module) filters.push({ column: "module", op: "eq", value: input.module });

  const result = await db.table<unknown>("deliveries").select({
    columns: DELIVERY_COLUMNS,
    filters,
    limit: input.limit ?? 50,
  });
  if (!result.ok) return result;
  return parseRows(deliveryRowSchema, result.data);
}

/** Rows for one module and run key, used to exclude items already sent today. */
async function listByRun(
  db: QueryClient,
  input: {
    module: ModuleId;
    runKey: string;
    statuses?: readonly ("pending" | "sending" | "sent" | "failed" | "unknown")[];
    limit?: number;
  },
): Promise<DbResult<DeliveryRow[]>> {
  if (!input.runKey) return dbFailInvalid("run_key");
  const result = await db.table<unknown>("deliveries").select({
    columns: DELIVERY_COLUMNS,
    filters: [
      { column: "module", op: "eq", value: input.module },
      { column: "run_key", op: "eq", value: input.runKey },
      ...(input.statuses && input.statuses.length > 0
        ? [{ column: "status", op: "in" as const, value: [...input.statuses] }]
        : []),
    ],
    limit: input.limit ?? 20,
  });
  if (!result.ok) return result;
  return parseRows(deliveryRowSchema, result.data);
}

/**
 * Recent delivery rows, newest first. The status reader uses one query for all
 * three modules instead of one per module.
 */
async function listRecent(
  db: QueryClient,
  input: { module?: ModuleId; limit?: number } = {},
): Promise<DbResult<DeliveryRow[]>> {
  const filters = input.module
    ? [{ column: "module", op: "eq" as const, value: input.module }]
    : [];

  const result = await db.table<unknown>("deliveries").select({
    columns: DELIVERY_COLUMNS,
    filters,
    order: [{ column: "created_at", ascending: false }],
    limit: input.limit ?? 60,
  });
  if (!result.ok) return result;
  return parseRows(deliveryRowSchema, result.data);
}

export const deliveriesRepo = {
  claim,
  markSent,
  markFailed,
  markUnknown,
  releaseExpiredLeases,
  get,
  listAwaitingSend,
  listByRun,
  listRecent,
};
