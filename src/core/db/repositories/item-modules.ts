import type { ModuleId } from "@/shared/types/modules";
import { dbOk, type DbResult, type Filter, type QueryClient } from "../query-client";
import {
  itemModuleRowSchema,
  parseRows,
  type EligibilityStatus,
  type EligibilityVerdict,
  type ItemModuleRow,
  type ItemModuleStatus,
  type ItemRow,
  type ManualReviewStatus,
} from "../schema";
import { itemsRepo } from "./items";

/**
 * Module membership. This is the many-to-many half of decision 3: one item can be
 * in `earning` and `career` at once, and de-duplication never removes a legitimate
 * second membership.
 *
 * Eligibility is recorded here, before scoring: `ineligible` requires an explicit
 * failing verdict, and `unknown` gates surface as `needs_confirmation` or
 * `manual_review` — never as `ineligible` (decision 5).
 */

const MEMBERSHIP_COLUMNS =
  "id,item_id,module,score,score_breakdown,priority_class,eligibility_status,eligibility_verdicts,manual_review_status,manual_review_note,rejection_reason,status,first_seen_run,last_scored_at,created_at,updated_at";

export type MembershipUpsert = {
  itemId: string;
  module: ModuleId;
  score?: number;
  scoreBreakdown?: unknown;
  priorityClass?: string | null;
  eligibilityStatus?: EligibilityStatus | null;
  eligibilityVerdicts?: readonly EligibilityVerdict[];
  manualReviewStatus?: ManualReviewStatus;
  manualReviewNote?: string | null;
  rejectionReason?: string | null;
  status?: ItemModuleStatus;
  firstSeenRun?: string | null;
  lastScoredAt?: string | null;
};

function toRow(membership: MembershipUpsert): Record<string, unknown> {
  const row: Record<string, unknown> = {
    item_id: membership.itemId,
    module: membership.module,
  };

  if (membership.score !== undefined) row.score = membership.score;
  if (membership.scoreBreakdown !== undefined) row.score_breakdown = membership.scoreBreakdown;
  if (membership.priorityClass !== undefined) row.priority_class = membership.priorityClass;
  if (membership.eligibilityStatus !== undefined) {
    row.eligibility_status = membership.eligibilityStatus;
  }
  if (membership.eligibilityVerdicts !== undefined) {
    row.eligibility_verdicts = membership.eligibilityVerdicts;
  }
  if (membership.manualReviewStatus !== undefined) {
    row.manual_review_status = membership.manualReviewStatus;
  }
  if (membership.manualReviewNote !== undefined) {
    row.manual_review_note = membership.manualReviewNote;
  }
  if (membership.rejectionReason !== undefined) {
    row.rejection_reason = membership.rejectionReason;
  }
  if (membership.status !== undefined) row.status = membership.status;
  if (membership.firstSeenRun !== undefined) row.first_seen_run = membership.firstSeenRun;
  if (membership.lastScoredAt !== undefined) row.last_scored_at = membership.lastScoredAt;

  return row;
}

async function upsertMany(
  db: QueryClient,
  memberships: readonly MembershipUpsert[],
): Promise<DbResult<ItemModuleRow[]>> {
  if (memberships.length === 0) return dbOk([]);

  const result = await db.table<unknown>("item_modules").upsert(memberships.map(toRow), {
    onConflict: "item_id,module",
    select: MEMBERSHIP_COLUMNS,
  });
  if (!result.ok) return result;
  return parseRows(itemModuleRowSchema, result.data);
}

export type ListMembershipsInput = {
  module: ModuleId;
  status?: ItemModuleStatus;
  limit?: number;
  /** Restrict to eligible memberships; the actionable list is never padded. */
  eligibility?: readonly EligibilityStatus[];
};

async function list(
  db: QueryClient,
  input: ListMembershipsInput,
): Promise<DbResult<ItemModuleRow[]>> {
  const limit = input.limit ?? 20;
  const queryFilters: Filter[] = [
    { column: "module", op: "eq", value: input.module },
    { column: "status", op: "eq", value: input.status ?? "active" },
  ];
  if (input.eligibility && input.eligibility.length > 0) {
    queryFilters.push({
      column: "eligibility_status",
      op: "in",
      value: input.eligibility,
    });
  }

  const result = await db.table<unknown>("item_modules").select({
    columns: MEMBERSHIP_COLUMNS,
    filters: queryFilters,
    order: [{ column: "score", ascending: false }],
    limit,
  });
  if (!result.ok) return result;
  return parseRows(itemModuleRowSchema, result.data);
}

export type ModuleItem = { item: ItemRow; membership: ItemModuleRow };

/**
 * Joined read for a module digest. Two bounded selects instead of a join keeps
 * the port simple and is index-backed: membership by (module, status, score),
 * then items by primary key.
 */
async function listModuleItems(
  db: QueryClient,
  input: ListMembershipsInput,
): Promise<DbResult<ModuleItem[]>> {
  const memberships = await list(db, input);
  if (!memberships.ok) return memberships;
  if (memberships.data.length === 0) return dbOk([]);

  const items = await itemsRepo.findByIds(
    db,
    memberships.data.map((row) => row.item_id),
  );
  if (!items.ok) return items;

  const byId = new Map(items.data.map((item) => [item.id, item]));
  const combined: ModuleItem[] = [];
  for (const membership of memberships.data) {
    const item = byId.get(membership.item_id);
    if (item) combined.push({ item, membership });
  }
  return dbOk(combined);
}

export const itemModulesRepo = {
  upsertMany,
  list,
  listModuleItems,
};
