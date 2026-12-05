import type { ModuleId } from "@/shared/types/modules";
import { jaccardSimilarity, normalizeTitle, tokenize } from "@/shared/utils/text";

/**
 * Global deduplication over canonical identities, preserving module membership.
 *
 * Two candidates collapse into one group when:
 *   1. they share an identity key (same canonical URL / content hash), or
 *   2. they belong to the **same module** and their normalised titles are
 *      ≥ 60 % similar (Jaccard) within the approved 7-day window.
 *
 * Rule 2 is deliberately module-scoped. A title alone is not proof that two
 * postings are the same opportunity: "Junior React developer needed" published
 * as an earning listing and as a career listing may be two different openings,
 * and merging them would delete one of them. Cross-module membership therefore
 * comes from a shared canonical identity (rule 1) only, which is the one signal
 * that actually means "the same page".
 *
 * Every identity key that belongs to a group is registered in the identity map,
 * so a repeated key always resolves to the group it was first folded into and
 * can never start a second group.
 *
 * A group's `modules` set is the union of its members — that union is what later
 * becomes one `items` row with several `item_modules` rows.
 */

export const DEFAULT_SIMILARITY_THRESHOLD = 0.6;
/** Approved requirement: title-similarity de-duplication happens inside 7 days. */
export const DEFAULT_MAX_DAY_GAP_MS = 7 * 24 * 60 * 60 * 1000;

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
  const tokensByGroup = new Map<DedupeGroup<T>, string[]>();

  /** Registers every identity key of every member against the group. */
  const register = (group: DedupeGroup<T>, members: readonly T[]): void => {
    for (const member of members) byIdentity.set(member.identityKey, group);
  };

  for (const candidate of candidates) {
    const exact = byIdentity.get(candidate.identityKey);
    if (exact) {
      exact.members.push(candidate);
      if (!exact.modules.includes(candidate.module)) exact.modules.push(candidate.module);
      // `single` groups become `identity` groups once a key repeats.
      exact.matchedBy = exact.matchedBy === "similar_title" ? "similar_title" : "identity";
      continue;
    }

    const title = normalizeTitle(candidate.title);
    const tokens = tokenize(title);

    let similar: DedupeGroup<T> | undefined;
    if (tokens.length > 0) {
      for (const group of groups) {
        // A title match may only merge within the same module (see the header).
        if (!group.modules.includes(candidate.module)) continue;
        const groupTokens = tokensByGroup.get(group) ?? tokenize(normalizeTitle(group.primary.title));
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
      // The folded candidate keeps its own identity: a later duplicate of THIS
      // link must resolve to the same group, not create a second one.
      register(similar, [candidate]);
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
    register(group, [candidate]);
    tokensByGroup.set(group, tokens);
  }

  return groups;
}

/** Number of raw candidates that were folded into an existing group. */
export function mergedCandidateCount(groups: readonly DedupeGroup<DedupeCandidate>[]): number {
  return groups.reduce((total, group) => total + Math.max(0, group.members.length - 1), 0);
}
