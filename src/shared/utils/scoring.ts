/**
 * Deterministic opportunity scoring. Pure: the clock is passed in, weights are
 * passed in, and no AI is involved. The same inputs always produce the same
 * score and breakdown, which is what makes the ranking auditable.
 *
 * Weighted components (each normalised to 0..1):
 *   priority   — where the class sits in the owner's stated preference order
 *   recency    — how freshly published (14-day decay)
 *   deadline   — urgency sweet spot, not "latest wins"
 *   compensation — log-scaled stated maximum pay
 *   trust      — the source's configured trust, 0..100
 *   keywords   — how many positive keywords matched
 *   remote     — remote-friendly work ranks slightly higher
 */

export const PRIORITY_CLASSES = [
  "coding_micro",
  "website_build",
  "ai_automation",
  "scraping",
  "testing_qa",
  "competition",
  "other_paid",
] as const;

export type PriorityClass = (typeof PRIORITY_CLASSES)[number];

export type ScoreWeights = {
  priority: number;
  recency: number;
  deadline: number;
  compensation: number;
  trust: number;
  keywords: number;
  remote: number;
};

export const DEFAULT_WEIGHTS: ScoreWeights = {
  priority: 0.3,
  recency: 0.15,
  deadline: 0.15,
  compensation: 0.15,
  trust: 0.1,
  keywords: 0.1,
  remote: 0.05,
};

export type ScoreInput = {
  priorityClass?: PriorityClass | string | null;
  publishedAt?: string | null;
  deadline?: string | null;
  payMax?: number | null;
  trust?: number | null;
  keywordMatches?: number;
  isRemote?: boolean;
  now: Date;
};

export type ScoreBreakdown = {
  priority: number;
  recency: number;
  deadline: number;
  compensation: number;
  trust: number;
  keywords: number;
  remote: number;
};

export type ScoredItem = { score: number; breakdown: ScoreBreakdown };

const DAY_MS = 86_400_000;

const PRIORITY_VALUE: Record<PriorityClass, number> = {
  coding_micro: 1,
  website_build: 0.9,
  ai_automation: 0.85,
  scraping: 0.75,
  testing_qa: 0.7,
  competition: 0.65,
  other_paid: 0.55,
};

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function priorityComponent(priorityClass: ScoreInput["priorityClass"]): number {
  if (typeof priorityClass !== "string") return 0.4;
  const known = PRIORITY_VALUE[priorityClass as PriorityClass];
  return known ?? 0.3;
}

function recencyComponent(publishedAt: string | null | undefined, now: Date): number {
  if (!publishedAt) return 0.3;
  const published = Date.parse(publishedAt);
  if (Number.isNaN(published)) return 0.3;

  const ageDays = (now.getTime() - published) / DAY_MS;
  if (ageDays <= 0) return 1; // future-dated: treat as fresh, never as negative
  if (ageDays >= 14) return 0;
  return clamp01(1 - ageDays / 14);
}

function deadlineComponent(deadline: string | null | undefined, now: Date): number {
  if (!deadline) return 0.4;
  const due = Date.parse(`${deadline}T23:59:59.000Z`);
  if (Number.isNaN(due)) return 0.4;

  const daysLeft = (due - now.getTime()) / DAY_MS;
  if (daysLeft < 0) return 0;
  if (daysLeft <= 1) return 0.6; // still possible, but time is nearly gone
  if (daysLeft <= 7) return 1;
  if (daysLeft <= 30) return clamp01(1 - (daysLeft - 7) / 23);
  return 0.2;
}

function compensationComponent(payMax: number | null | undefined): number {
  if (typeof payMax !== "number" || !Number.isFinite(payMax) || payMax <= 0) return 0.3;
  // log scale: 500 -> ~0.45, 10k -> ~0.7, 100k+ -> 1
  return clamp01(Math.log10(payMax + 1) / 6);
}

function trustComponent(trust: number | null | undefined): number {
  if (typeof trust !== "number" || !Number.isFinite(trust)) return 0.5;
  return clamp01(trust / 100);
}

function keywordComponent(matches: number | undefined): number {
  if (!matches || matches <= 0) return 0;
  return clamp01(matches / 3);
}

function remoteComponent(isRemote: boolean | undefined): number {
  return isRemote === true ? 1 : isRemote === false ? 0.4 : 0.5;
}

export function scoreItem(input: ScoreInput, weights: ScoreWeights = DEFAULT_WEIGHTS): ScoredItem {
  const breakdown: ScoreBreakdown = {
    priority: priorityComponent(input.priorityClass),
    recency: recencyComponent(input.publishedAt, input.now),
    deadline: deadlineComponent(input.deadline, input.now),
    compensation: compensationComponent(input.payMax),
    trust: trustComponent(input.trust),
    keywords: keywordComponent(input.keywordMatches),
    remote: remoteComponent(input.isRemote),
  };

  const totalWeight =
    weights.priority +
    weights.recency +
    weights.deadline +
    weights.compensation +
    weights.trust +
    weights.keywords +
    weights.remote;

  if (totalWeight <= 0) return { score: 0, breakdown };

  const weighted =
    breakdown.priority * weights.priority +
    breakdown.recency * weights.recency +
    breakdown.deadline * weights.deadline +
    breakdown.compensation * weights.compensation +
    breakdown.trust * weights.trust +
    breakdown.keywords * weights.keywords +
    breakdown.remote * weights.remote;

  return { score: round1(clamp01(weighted / totalWeight) * 100), breakdown };
}

export type Rankable = {
  key: string;
  score: number;
  deadline?: string | null;
  publishedAt?: string | null;
};

/**
 * Stable ordering: score desc, then the soonest deadline, then the freshest
 * publication, then the key. Two identical inputs cannot reorder between runs.
 */
export function compareRanked(a: Rankable, b: Rankable): number {
  if (b.score !== a.score) return b.score - a.score;

  const aDeadline = a.deadline ? Date.parse(`${a.deadline}T23:59:59.000Z`) : Number.POSITIVE_INFINITY;
  const bDeadline = b.deadline ? Date.parse(`${b.deadline}T23:59:59.000Z`) : Number.POSITIVE_INFINITY;
  if (aDeadline !== bDeadline) return aDeadline - bDeadline;

  const aPublished = a.publishedAt ? Date.parse(a.publishedAt) : 0;
  const bPublished = b.publishedAt ? Date.parse(b.publishedAt) : 0;
  if (bPublished !== aPublished) return bPublished - aPublished;

  return a.key.localeCompare(b.key);
}
