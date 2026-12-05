import type { ModuleId } from "@/shared/types/modules";
import { jaccardSimilarity, normalizeTitle, tokenize } from "@/shared/utils/text";

/**
 * Global deduplication over canonical identities, preserving module membership.
 *
 * Two candidates collapse into one group when:
 *   1. they share an identity key (same canonical URL / content hash), or
 *   2. their normalised titles are ≥ 60 % similar (Jaccard) and they were
 *      published within 36 hours of each other.
 *
 * Rule 2 never removes a module: the group's `modules` set is the union, which is
 * what later becomes one `items` row with several `item_modules` rows.
 */

export const DEFAULT_SIMILARITY_THRESHOLD = 0.6;
export const DEFAULT_MAX_DAY_GAP_MS = 36 * 60 * 60 * 1000;

export type DedupeCandidate = {
  identityKey: string;
  module: ModuleId;
  title: string;
  publishedAt?: string | null;
};

export type DedupeGroup<T extends DedupeCandidate> = {
  identityKey: string;
  modules: ModuleId[];
  primary: T;
  members: T[];
  matchedBy: "single" | "identity" | "similar_title";
};

export type DedupeOptions = {
  similarityThreshold?: number;
  maxDayGapMs?: number;
};

function withinDayGap(
  a: string | null | undefined,
  b: string | null | undefined,
  maxGapMs: number,
): boolean {
  if (!a || !b) return true; // unknown dates must not block a real duplicate
  const left = Date.parse(a);
  const right = Date.parse(b);
  if (Number.isNaN(left) || Number.isNaN(right)) return true;
  return Math.abs(left - right) <= maxGapMs;
}

export function dedupeCandidates<T extends DedupeCandidate>(
  candidates: readonly T[],
  options: DedupeOptions = {},
): DedupeGroup<T>[] {
  const threshold = options.similarityThreshold ?? DEFAULT_SIMILARITY_THRESHOLD;
  const maxGap = options.maxDayGapMs ?? DEFAULT_MAX_DAY_GAP_MS;

  const groups: DedupeGroup<T>[] = [];
  const byIdentity = new Map<string, DedupeGroup<T>>();
  const normalizedTitles = new Map<string, string[]>();

  for (const candidate of candidates) {
    const exact = byIdentity.get(candidate.identityKey);
    if (exact) {
      exact.members.push(candidate);
      if (!exact.modules.includes(candidate.module)) exact.modules.push(candidate.module);
      exact.matchedBy = "identity";
      continue;
    }

    const title = normalizeTitle(candidate.title);
    const tokens = tokenize(title);

    let similar: DedupeGroup<T> | undefined;
    if (tokens.length > 0) {
      for (const group of groups) {
        const groupTitle = normalizeTitle(group.primary.title);
        const groupTokens = normalizedTitles.get(groupTitle) ?? tokenize(groupTitle);
        if (!withinDayGap(group.primary.publishedAt, candidate.publishedAt, maxGap)) continue;
        if (jaccardSimilarity(tokens, groupTokens) >= threshold) {
          similar = group;
          break;
        }
      }
    }

    if (similar) {
      similar.members.push(candidate);
      if (!similar.modules.includes(candidate.module)) similar.modules.push(candidate.module);
      similar.matchedBy = "similar_title";
      continue;
    }

    const group: DedupeGroup<T> = {
      identityKey: candidate.identityKey,
      modules: [candidate.module],
      primary: candidate,
      members: [candidate],
      matchedBy: "single",
    };
    groups.push(group);
    byIdentity.set(candidate.identityKey, group);
    normalizedTitles.set(title, tokens);
  }

  return groups;
}

/** Number of raw candidates that were folded into an existing group. */
export function mergedCandidateCount(groups: readonly DedupeGroup<DedupeCandidate>[]): number {
  return groups.reduce((total, group) => total + Math.max(0, group.members.length - 1), 0);
}
