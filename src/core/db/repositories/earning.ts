import { dbOk, type DbResult, type QueryClient } from "../query-client";
import { earningDetailRowSchema, parseRows, type EarningDetailRow } from "../schema";

/**
 * Read-only access to the `earning_opportunities` detail table.
 *
 * The earning module (Stage 6) owns writing these rows. This repository exists so
 * the Telegram surface can render the stated pay, location and eligibility
 * evidence *as stored* — it never derives, converts or invents a value.
 */

const EARNING_COLUMNS =
  "item_id,pay_min,pay_max,currency,pay_period,is_remote,location,eligibility,deadline,min_age,country_scope,payment_methods,priority_class,eligibility_verdicts,created_at,updated_at";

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

export const earningRepo = { findDetailsByIds };
