import {
  careerRepo,
  earningRepo,
  itemFeedbackRepo,
  itemModulesRepo,
  itemsRepo,
  sourcesRepo,
  type DbResult,
  type ModuleItem,
  type QueryClient,
} from "@/core/db";
import { EARNING_SELECTION_LIMIT } from "@/core/selection";
import type { ModuleId } from "@/shared/types/modules";
import { compareRanked } from "@/shared/utils/scoring";
import { jaccardSimilarity, normalizeTitle, tokenize } from "@/shared/utils/text";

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
  feedback: {
    usefulBoosted: number;
    similarDownranked: number;
    suppressed: number;
  };
};

/** Feedback effects are small and time-limited so safety and ranking stay predictable. */
export const FEEDBACK_BOOST = 5;
export const FEEDBACK_DOWNRANK = 8;
export const FEEDBACK_NOT_INTERESTED_SELF_DOWNRANK = 15;
export const FEEDBACK_NOT_INTERESTED_DAYS = 14;
export const FEEDBACK_SIMILARITY_THRESHOLD = 0.45;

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
  const visibleCandidates = memberships.data
    .filter((entry) => isVisible(entry, input.module))
    .filter((entry) => !excluded.has(entry.item.id));

  // Feedback is applied only after eligibility/visibility filtering: it can
  // suppress or nudge ranking, never make an ineligible item visible.
  const feedbackResult = await itemFeedbackRepo.listForModule(db, {
    module: input.module,
    limit: 500,
  });
  const feedbackRows = feedbackResult.ok ? feedbackResult.data : [];
  const feedbackByItem = new Map<string, (typeof feedbackRows)[number]>();
  for (const row of feedbackRows) {
    if (!feedbackByItem.has(row.item_id)) feedbackByItem.set(row.item_id, row);
  }
  const suppressedIds = new Set(
    feedbackRows
      .filter((row) => row.verdict === "wrong" || row.verdict === "expired")
      .map((row) => row.item_id),
  );
  const cutoff = Date.now() - FEEDBACK_NOT_INTERESTED_DAYS * 24 * 60 * 60 * 1000;
  const notInterestedRows = feedbackRows.filter(
    (row) =>
      row.verdict === "not_interested" && Date.parse(row.updated_at) >= cutoff,
  );
  const feedbackCounts = { usefulBoosted: 0, similarDownranked: 0, suppressed: 0 };

  let notInterestedTokens: string[][] = [];
  if (notInterestedRows.length > 0) {
    const idSet = [...new Set(notInterestedRows.map((row) => row.item_id))];
    const titles = await itemsRepo.findByIds(db, idSet);
    if (titles.ok) {
      const tokensById = new Map(
        titles.data.map((item) => [item.id, tokenize(normalizeTitle(item.title))]),
      );
      notInterestedTokens = notInterestedRows
        .map((row) => tokensById.get(row.item_id))
        .filter((tokens): tokens is string[] => Boolean(tokens && tokens.length > 0));
    }
  }

  const scored = visibleCandidates
    .filter((entry) => {
      if (suppressedIds.has(entry.item.id)) {
        feedbackCounts.suppressed += 1;
        return false;
      }
      return true;
    })
    .map((entry) => {
      let score = entry.membership.score;
      const own = feedbackByItem.get(entry.item.id);
      if (own?.verdict === "useful") {
        score += FEEDBACK_BOOST;
        feedbackCounts.usefulBoosted += 1;
      } else if (own?.verdict === "not_interested" && Date.parse(own.updated_at) >= cutoff) {
        score -= FEEDBACK_NOT_INTERESTED_SELF_DOWNRANK;
        feedbackCounts.similarDownranked += 1;
      } else if (notInterestedTokens.length > 0) {
        const tokens = tokenize(normalizeTitle(entry.item.title));
        const similar = notInterestedTokens.some(
          (other) => jaccardSimilarity(tokens, other) >= FEEDBACK_SIMILARITY_THRESHOLD,
        );
        if (similar) {
          score -= FEEDBACK_DOWNRANK;
          feedbackCounts.similarDownranked += 1;
        }
      }
      return { entry, score: Math.max(0, Math.min(100, score)) };
    });

  const ranked = [...scored].sort((a, b) =>
    compareRanked(
      {
        key: a.entry.item.url_hash,
        score: a.score,
        deadline: a.entry.item.deadline,
        publishedAt: a.entry.item.published_at,
      },
      {
        key: b.entry.item.url_hash,
        score: b.score,
        deadline: b.entry.item.deadline,
        publishedAt: b.entry.item.published_at,
      },
    ),
  );
  const actionable = ranked.slice(0, Math.max(0, input.limit)).map((item) => item.entry);

  if (actionable.length === 0) {
    return {
      ok: true,
      data: { entries: [], evaluated: memberships.data.length, feedback: feedbackCounts },
    };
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

  return {
    ok: true,
    data: { entries, evaluated: memberships.data.length, feedback: feedbackCounts },
  };
}
