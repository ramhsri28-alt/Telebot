import {
  careerRepo,
  earningRepo,
  itemModulesRepo,
  sourcesRepo,
  type DbResult,
  type ModuleItem,
  type QueryClient,
} from "@/core/db";
import { EARNING_SELECTION_LIMIT } from "@/core/selection";
import type { ModuleId } from "@/shared/types/modules";
import { compareRanked } from "@/shared/utils/scoring";

import { ACTIONABLE_ELIGIBILITY, type BriefingEntry } from "./briefing";

/**
 * Read paths shared by `/latest` and the delivery job.
 *
 * Both show the same thing — the best stored, actionable items in the same
 * deterministic order as enrichment — so a change to "what counts as
 * actionable" or the daily cap cannot drift between the command and the job.
 */

/** How many candidates are inspected to report an honest "N of M checked". */
export const CANDIDATE_SCAN_LIMIT = 200;

export function briefingLimitFor(module: ModuleId): number {
  return module === "earning" ? EARNING_SELECTION_LIMIT : 6;
}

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
 * Earning and career listings may be shown with `needs_confirmation`.
 * The renderer labels the status, so the owner is never told it is confirmed.
 */
function isVisible(item: ModuleItem, module: ModuleId): boolean {
  if (isActionable(item)) return true;
  if (module !== "earning" && module !== "career") return false;
  return item.membership.eligibility_status === "needs_confirmation";
}

export async function loadBriefingEntries(
  db: QueryClient,
  input: {
    module: ModuleId;
    limit: number;
    /** Items already sent earlier on the same Nepal day. */
    excludeItemIds?: readonly string[];
  },
): Promise<DbResult<LoadedEntries>> {
  const memberships = await itemModulesRepo.listModuleItems(db, {
    module: input.module,
    status: "active",
    limit: CANDIDATE_SCAN_LIMIT,
  });
  if (!memberships.ok) return memberships;

  const excluded = new Set(input.excludeItemIds ?? []);
  const candidates = memberships.data
    .filter((entry) => isVisible(entry, input.module))
    .filter((entry) => !excluded.has(entry.item.id));

  const ranked = [...candidates].sort((a, b) =>
    compareRanked(
      {
        key: a.item.url_hash,
        score: a.membership.score,
        deadline: a.item.deadline,
        publishedAt: a.item.published_at,
      },
      {
        key: b.item.url_hash,
        score: b.membership.score,
        deadline: b.item.deadline,
        publishedAt: b.item.published_at,
      },
    ),
  );
  const actionable = ranked.slice(0, Math.max(0, input.limit));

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
