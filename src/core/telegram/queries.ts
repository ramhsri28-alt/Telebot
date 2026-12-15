import {
  careerRepo,
  earningRepo,
  itemModulesRepo,
  sourcesRepo,
  type DbResult,
  type ModuleItem,
  type QueryClient,
} from "@/core/db";
import type { ModuleId } from "@/shared/types/modules";

import { ACTIONABLE_ELIGIBILITY, type BriefingEntry } from "./briefing";

/**
 * Read paths shared by `/latest` and the delivery job.
 *
 * Both show the same thing — the best stored, actionable items — so both go
 * through here; a change to "what counts as actionable" cannot drift between the
 * command the owner types and the message the cron sends.
 */

/** How many candidates are inspected to report an honest "N of M checked". */
export const CANDIDATE_SCAN_LIMIT = 80;

export type LoadedEntries = {
  entries: BriefingEntry[];
  /** Candidates inspected, including ones that did not qualify. */
  evaluated: number;
};

function isActionable(item: ModuleItem): boolean {
  const status = item.membership.eligibility_status;
  return status !== null && ACTIONABLE_ELIGIBILITY.includes(status);
}

/**
 * Earning and career listings may be shown with `needs_confirmation`: most real
 * postings do not state a payout route, a country scope or an age rule, and
 * dropping all of them would make the module empty. The renderer labels the
 * status, so the owner is never told it is confirmed.
 */
function isVisible(item: ModuleItem, module: ModuleId): boolean {
  if (isActionable(item)) return true;
  if (module !== "earning" && module !== "career") return false;
  return item.membership.eligibility_status === "needs_confirmation";
}

export async function loadBriefingEntries(
  db: QueryClient,
  input: { module: ModuleId; limit: number },
): Promise<DbResult<LoadedEntries>> {
  const memberships = await itemModulesRepo.listModuleItems(db, {
    module: input.module,
    status: "active",
    limit: CANDIDATE_SCAN_LIMIT,
  });
  if (!memberships.ok) return memberships;

  const actionable = memberships.data
    .filter((entry) => isVisible(entry, input.module))
    .slice(0, input.limit);

  if (actionable.length === 0) {
    return { ok: true, data: { entries: [], evaluated: memberships.data.length } };
  }

  const itemIds = actionable.map((entry) => entry.item.id);

  const earningDetails =
    input.module === "career" ? { ok: true as const, data: [] } : await earningRepo.findDetailsByIds(db, itemIds);
  if (!earningDetails.ok) return earningDetails;

  const careerDetails =
    input.module === "career" ? await careerRepo.findDetailsByIds(db, itemIds) : { ok: true as const, data: [] };
  if (!careerDetails.ok) return careerDetails;

  // Source names are decoration: a failure here must not hide the opportunities.
  const sources = await sourcesRepo.listEnabled(db, input.module);
  const sourceNames = new Map<string, string>();
  if (sources.ok) {
    for (const source of sources.data) sourceNames.set(source.id, source.name);
  }

  const earningByItem = new Map(earningDetails.data.map((detail) => [detail.item_id, detail]));
  const careerByItem = new Map(careerDetails.data.map((detail) => [detail.item_id, detail]));

  const entries: BriefingEntry[] = actionable.map((entry) => ({
    item: entry.item,
    membership: entry.membership,
    detail: earningByItem.get(entry.item.id) ?? null,
    careerDetail: careerByItem.get(entry.item.id) ?? null,
    sourceName: entry.item.source_id ? (sourceNames.get(entry.item.source_id) ?? null) : null,
  }));

  return { ok: true, data: { entries, evaluated: memberships.data.length } };
}
