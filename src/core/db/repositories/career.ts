import { dbOk, type DbResult, type QueryClient } from "../query-client";
import {
  careerDetailRowSchema,
  parseRows,
  type CareerDetailRow,
  type EligibilityVerdict,
} from "../schema";

/**
 * `career_opportunities` detail rows (1:1 with `items`). Writes are upserts on
 * `item_id`, so re-running a day never creates a duplicate detail row. Missing
 * facts stay null; no deadline, age or country scope is guessed here.
 */

const CAREER_COLUMNS =
  "item_id,opportunity_type,organisation,eligibility,deadline,cost_type,is_remote,location,min_age,country_scope,payment_methods,eligibility_verdicts,created_at,updated_at";

export type CareerOpportunityType =
  | "internship"
  | "scholarship"
  | "fellowship"
  | "conference"
  | "workshop"
  | "volunteer"
  | "vacancy"
  | "programme";

export type CareerDetailUpsert = {
  itemId: string;
  opportunityType?: CareerOpportunityType | null;
  organisation?: string | null;
  eligibility?: string | null;
  deadline?: string | null;
  costType?: "free" | "paid" | "stipend" | null;
  isRemote?: boolean | null;
  location?: string | null;
  minAge?: number | null;
  countryScope?: string | null;
  paymentMethods?: readonly string[];
  eligibilityVerdicts?: readonly EligibilityVerdict[];
};

function toRow(detail: CareerDetailUpsert): Record<string, unknown> {
  return {
    item_id: detail.itemId,
    opportunity_type: detail.opportunityType ?? null,
    organisation: detail.organisation ?? null,
    eligibility: detail.eligibility ?? null,
    deadline: detail.deadline ?? null,
    cost_type: detail.costType ?? null,
    is_remote: detail.isRemote ?? null,
    location: detail.location ?? null,
    min_age: detail.minAge ?? null,
    country_scope: detail.countryScope ?? null,
    payment_methods: [...(detail.paymentMethods ?? [])],
    eligibility_verdicts: [...(detail.eligibilityVerdicts ?? [])],
  };
}

async function upsertMany(
  db: QueryClient,
  details: readonly CareerDetailUpsert[],
): Promise<DbResult<CareerDetailRow[]>> {
  if (details.length === 0) return dbOk([]);

  const result = await db.table<unknown>("career_opportunities").upsert(details.map(toRow), {
    onConflict: "item_id",
    select: CAREER_COLUMNS,
  });
  if (!result.ok) return result;
  return parseRows(careerDetailRowSchema, result.data);
}

async function findDetailsByIds(
  db: QueryClient,
  itemIds: readonly string[],
): Promise<DbResult<CareerDetailRow[]>> {
  if (itemIds.length === 0) return dbOk([]);

  const result = await db.table<unknown>("career_opportunities").select({
    columns: CAREER_COLUMNS,
    filters: [{ column: "item_id", op: "in", value: [...itemIds] }],
    limit: itemIds.length,
  });
  if (!result.ok) return result;
  return parseRows(careerDetailRowSchema, result.data);
}

export const careerRepo = { findDetailsByIds, upsertMany };
