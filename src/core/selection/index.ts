import type { ModuleId } from "@/shared/types/modules";
import {
  compareRanked,
  scoreItem,
  type ScoreBreakdown,
  type ScoreInput,
  type ScoreWeights,
} from "@/shared/utils/scoring";
import {
  eligibilityStatus,
  evaluateEligibility,
  rejectionReasons,
  validateOwner,
  type EligibilityFacts,
  type GateName,
  type GateVerdict,
  type OwnerProfile,
} from "@/core/eligibility";
import type { EligibilityStatus } from "@/core/db/schema";
import { ok, type Result } from "@/shared/types/result";

/**
 * Eligibility-aware briefing selection.
 *
 * Candidates may exist before they are evaluated (that is what `candidate`
 * memberships are for). Evaluation happens HERE, at briefing time, and only a
 * candidate that passes all three gates enters the briefing.
 *
 * The selector never pads, duplicates or invents an entry: if three items
 * qualify, the briefing has three items and says why.
 */

export const DEFAULT_SELECTION_LIMIT = 6;
export const EARNING_SELECTION_LIMIT = 12;
export const MAX_SELECTION_LIMIT = 20;
export const DEFAULT_MIN_SCORE = 30;
/** The product target from the requirements: 5–6 genuine items when they exist. */
export const TARGET_MIN_ITEMS = 5;

export type SelectionCandidate<TMeta = undefined> = {
  key: string;
  module: ModuleId;
  title: string;
  facts: EligibilityFacts;
  scoreInput: Omit<ScoreInput, "now">;
  meta?: TMeta;
};

export type SelectedItem<TMeta = undefined> = {
  key: string;
  module: ModuleId;
  title: string;
  score: number;
  breakdown: ScoreBreakdown;
  eligibilityStatus: EligibilityStatus;
  verdicts: GateVerdict[];
  meta?: TMeta;
};

export type RejectionReason = "eligibility" | "below_quality_bar" | "over_limit";

export type RejectedCandidate = {
  key: string;
  module: ModuleId;
  title: string;
  reason: RejectionReason;
  eligibilityStatus: EligibilityStatus;
  verdicts: GateVerdict[];
  score: number;
};

export type SelectionCounts = {
  evaluated: number;
  qualified: number;
  needsConfirmation: number;
  manualReview: number;
  ineligible: number;
  belowQualityBar: number;
  overLimit: number;
};

export type SelectionOutcome<TMeta = undefined> = {
  selected: SelectedItem<TMeta>[];
  rejected: RejectedCandidate[];
  counts: SelectionCounts;
  /** Owner-facing explanation when fewer items qualified than expected. */
  notes: string[];
};

export type SelectBriefingInput<TMeta = undefined> = {
  candidates: readonly SelectionCandidate<TMeta>[];
  owner: OwnerProfile;
  now: Date;
  limit?: number;
  minScore?: number;
  weights?: ScoreWeights;
  /**
   * Career opportunities often do not state an age or country rule. They may be
   * selected with `needs_confirmation` so the briefing can present them honestly
   * instead of silently dropping every such listing. Earning leaves this off.
   */
  includeNeedsConfirmation?: boolean;
};

function clampLimit(limit: number | undefined): number {
  if (limit === undefined) return DEFAULT_SELECTION_LIMIT;
  if (!Number.isFinite(limit)) return DEFAULT_SELECTION_LIMIT;
  return Math.min(MAX_SELECTION_LIMIT, Math.max(1, Math.trunc(limit)));
}

function gateFailureSummary(ineligible: readonly RejectedCandidate[]): string {
  const counts = new Map<GateName, number>();
  for (const rejection of ineligible) {
    for (const verdict of rejection.verdicts) {
      if (verdict.verdict !== "fail") continue;
      counts.set(verdict.gate, (counts.get(verdict.gate) ?? 0) + 1);
    }
  }
  if (counts.size === 0) return "";
  return [...counts.entries()].map(([gate, count]) => `${count} on ${gate}`).join(", ");
}

export function selectBriefing<TMeta = undefined>(
  input: SelectBriefingInput<TMeta>,
): Result<SelectionOutcome<TMeta>> {
  const ownerCheck = validateOwner(input.owner);
  if (!ownerCheck.ok) return ownerCheck;

  const limit = clampLimit(input.limit);
  const minScore = input.minScore ?? DEFAULT_MIN_SCORE;

  const counts: SelectionCounts = {
    evaluated: 0,
    qualified: 0,
    needsConfirmation: 0,
    manualReview: 0,
    ineligible: 0,
    belowQualityBar: 0,
    overLimit: 0,
  };

  const eligible: SelectedItem<TMeta>[] = [];
  const rejected: RejectedCandidate[] = [];

  for (const candidate of input.candidates) {
    counts.evaluated += 1;

    const verdicts = evaluateEligibility(candidate.facts, input.owner);
    const status = eligibilityStatus(verdicts, {
      facts: candidate.facts,
      owner: input.owner,
    });

    const scored = scoreItem({ ...candidate.scoreInput, now: input.now }, input.weights);

    if (status === "ineligible") {
      counts.ineligible += 1;
      rejected.push({
        key: candidate.key,
        module: candidate.module,
        title: candidate.title,
        reason: "eligibility",
        eligibilityStatus: status,
        verdicts,
        score: scored.score,
      });
      continue;
    }

    if (status === "needs_confirmation" || status === "manual_review") {
      if (status === "needs_confirmation") counts.needsConfirmation += 1;
      else counts.manualReview += 1;

      const include =
        input.includeNeedsConfirmation === true &&
        status === "needs_confirmation" &&
        scored.score >= minScore;
      if (!include) {
        rejected.push({
          key: candidate.key,
          module: candidate.module,
          title: candidate.title,
          reason: "eligibility",
          eligibilityStatus: status,
          verdicts,
          score: scored.score,
        });
        continue;
      }
    }

    if (scored.score < minScore) {
      counts.belowQualityBar += 1;
      rejected.push({
        key: candidate.key,
        module: candidate.module,
        title: candidate.title,
        reason: "below_quality_bar",
        eligibilityStatus: status,
        verdicts,
        score: scored.score,
      });
      continue;
    }

    eligible.push({
      key: candidate.key,
      module: candidate.module,
      title: candidate.title,
      score: scored.score,
      breakdown: scored.breakdown,
      eligibilityStatus: status,
      verdicts,
      ...(candidate.meta === undefined ? {} : { meta: candidate.meta }),
    });
  }

  // Tie-breaks need the candidate metadata, so keep it addressable by key.
  const deadlineById = new Map(
    input.candidates.map((candidate) => [candidate.key, candidate.scoreInput.deadline ?? null]),
  );
  const publishedById = new Map(
    input.candidates.map((candidate) => [candidate.key, candidate.scoreInput.publishedAt ?? null]),
  );
  eligible.sort((a, b) =>
    compareRanked(
      {
        key: a.key,
        score: a.score,
        deadline: deadlineById.get(a.key) ?? null,
        publishedAt: publishedById.get(a.key) ?? null,
      },
      {
        key: b.key,
        score: b.score,
        deadline: deadlineById.get(b.key) ?? null,
        publishedAt: publishedById.get(b.key) ?? null,
      },
    ),
  );

  const selected = eligible.slice(0, limit);
  for (const overflow of eligible.slice(limit)) {
    counts.overLimit += 1;
    rejected.push({
      key: overflow.key,
      module: overflow.module,
      title: overflow.title,
      reason: "over_limit",
      eligibilityStatus: overflow.eligibilityStatus,
      verdicts: overflow.verdicts,
      score: overflow.score,
    });
  }

  counts.qualified = selected.length;

  const notes: string[] = [];
  if (counts.qualified < TARGET_MIN_ITEMS) {
    const ineligible = rejected.filter((item) => item.eligibilityStatus === "ineligible");
    const gateSummary = gateFailureSummary(ineligible);
    const parts: string[] = [`${counts.qualified} qualified`];
    if (counts.ineligible > 0) {
      parts.push(`${counts.ineligible} ineligible${gateSummary ? ` (${gateSummary})` : ""}`);
    }
    if (counts.needsConfirmation > 0) {
      parts.push(`${counts.needsConfirmation} need eligibility confirmation`);
    }
    if (counts.manualReview > 0) parts.push(`${counts.manualReview} awaiting manual review`);
    if (counts.belowQualityBar > 0) parts.push(`${counts.belowQualityBar} below the quality bar`);
    notes.push(`${parts.join(" — ")}. Nothing was added to reach a target count.`);
  }

  return ok({ selected, rejected, counts, notes });
}

/** Binding rejection detail for one item, safe to render (no action links). */
export function explainRejection(candidate: RejectedCandidate): string {
  if (candidate.reason === "over_limit") return "Qualified but beyond today's limit";
  if (candidate.reason === "below_quality_bar") return "Below the quality bar";

  const reasons = rejectionReasons(candidate.verdicts);
  if (reasons.length === 0) return "Not eligible";
  return reasons.map((reason) => `${reason.gate}: ${reason.reason}`).join("; ");
}
