import { dbOk, type DbResult, type QueryClient } from "../query-client";
import {
  earningDetailRowSchema,
  parseRows,
  type EarningDetailRow,
  type EligibilityVerdict,
} from "../schema";

/**
 * `earning_opportunities` detail rows (1:1 with `items`).
 *
 * Compensation is written exactly as the source stated it: a missing value stays
 * `null` ("not stated"), never `0` and never a guessed currency conversion.
 * Writes are upserts keyed by `item_id`, so re-running a day never duplicates a
 * detail row.
 */

const EARNING_COLUMNS =
  "item_id,pay_min,pay_max,currency,pay_period,is_remote,location,eligibility,deadline,min_age,country_scope,payment_methods,priority_class,eligibility_verdicts,created_at,updated_at";

export type EarningDetailUpsert = {
  itemId: string;
  payMin?: number | null;
  payMax?: number | null;
  currency?: string | null;
  payPeriod?: "project" | "month" | "year" | "hour" | null;
  isRemote?: boolean | null;
  location?: string | null;
  eligibility?: string | null;
  deadline?: string | null;
  minAge?: number | null;
  countryScope?: string | null;
  paymentMethods?: readonly string[];
  priorityClass?: string | null;
  eligibilityVerdicts?: readonly EligibilityVerdict[];
};

function toRow(detail: EarningDetailUpsert): Record<string, unknown> {
  return {
    item_id: detail.itemId,
    pay_min: detail.payMin ?? null,
    pay_max: detail.payMax ?? null,
    currency: detail.currency ?? null,
    pay_period: detail.payPeriod ?? null,
    is_remote: detail.isRemote ?? null,
    location: detail.location ?? null,
    eligibility: detail.eligibility ?? null,
    deadline: detail.deadline ?? null,
    min_age: detail.minAge ?? null,
    country_scope: detail.countryScope ?? null,
    payment_methods: [...(detail.paymentMethods ?? [])],
    priority_class: detail.priorityClass ?? null,
    eligibility_verdicts: [...(detail.eligibilityVerdicts ?? [])],
  };
}

async function upsertMany(
  db: QueryClient,
  details: readonly EarningDetailUpsert[],
): Promise<DbResult<EarningDetailRow[]>> {
  if (details.length === 0) return dbOk([]);

  const result = await db.table<unknown>("earning_opportunities").upsert(details.map(toRow), {
    onConflict: "item_id",
    select: EARNING_COLUMNS,
  });
  if (!result.ok) return result;
  return parseRows(earningDetailRowSchema, result.data);
}

async function findDetailsByIds(
  db: QueryClient,
  itemIds: readonly string[],
): Promise<DbResult<EarningDetailRow[]>> {
  if (itemIds.length === 0) return dbOk([]);

  const result = await db.table<unknown>("earning_opportunities").select({
    columns: EARNING_COLUMNS,
    filters: [{ column: "item_id", op: "in", value: itemIds }],
    limit: itemIds.length,
  });
  if (!result.ok) return result;
  return parseRows(earningDetailRowSchema, result.data);
}

export const earningRepo = { findDetailsByIds, upsertMany };
