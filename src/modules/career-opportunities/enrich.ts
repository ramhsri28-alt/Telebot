import type { EligibilityFacts, OwnerProfile } from "@/core/eligibility";
import { eligibilityStatus, evaluateEligibility } from "@/core/eligibility";
import { canonicalizeUrl, dedupeCandidates, urlIdentity } from "@/core/research";
import { selectBriefing, type SelectionCandidate } from "@/core/selection";
import { nepalDate } from "@/shared/utils/nepal-time";
import { scoreItem, type ScoreInput, type ScoreWeights } from "@/shared/utils/scoring";
import { collapseWhitespace, normalizeTitle } from "@/shared/utils/text";
import { ok, type Result } from "@/shared/types/result";

import {
  CAREER_MODULE,
  type CareerCost,
  type CareerType,
  type EnrichedCareer,
  type EnrichCounts,
  type EnrichOutcome,
  type RawCareerItem,
} from "./contract";

export const CAREER_WEIGHTS: ScoreWeights = {
  priority: 0.1,
  recency: 0.2,
  deadline: 0.25,
  compensation: 0.05,
  trust: 0.15,
  keywords: 0.15,
  remote: 0.1,
};

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

const DEADLINE_CONTEXT =
  /\b(deadline|apply by|apply before|applications? (?:close|closed|due)|closes?|closing date|last date|due date|due by|submit by|expires?)\b/i;

const PROHIBITED =
  /\b(mlm|multi[- ]level marketing|pyramid scheme|referral bonus|guaranteed (?:returns?|profit)|crypto yield|forex signals|double your (?:money|investment)|ponzi|fake job|pay to work)\b/i;

const APPLICATION_FEE =
  /\b(application fee|registration fee|joining fee|training fee|security deposit|pay (?:a|an|the) fee|fee to apply|deposit required|processing fee)\b/i;

const ADULT_PATTERNS =
  /\b(must be 18|18\+|18 years or older|aged 18|age 18|at least 18|over 18|legal adult|adults only)\b/i;

const MINOR_AGE_PATTERN =
  /\b(?:must be|minimum age(?: of)?|at least|aged?)\s*(1[3-9]|[2-9]\d)\b/i;

const GUARDIAN_PATTERN =
  /\b(parent(?:s|al)? (?:or guardian|consent|permission)|guardian (?:consent|required|account)|with a guardian)\b/i;

const COUNTRY_EXCLUSIONS: readonly { pattern: RegExp; scope: string }[] = [
  { pattern: /\b(?:usa|u\.s\.|united states|us[ -](?:only|based|residents?|citizens?))\b/i, scope: "United States only" },
  { pattern: /\b(?:eu|europe)(?:[ -]only| only)?\b/i, scope: "EU only" },
  { pattern: /\b(?:uk|united kingdom)(?:[ -]only| only)?\b/i, scope: "UK only" },
  { pattern: /\bcanada(?:[ -]only| only)?\b/i, scope: "Canada only" },
  { pattern: /\baustralia(?:[ -]only| only)?\b/i, scope: "Australia only" },
  { pattern: /\bindia(?:[ -]only| only)?\b/i, scope: "India only" },
];

const NEPAL_PAYOUT_TOKENS: readonly { pattern: RegExp; method: string }[] = [
  { pattern: /\besewa\b/i, method: "esewa" },
  { pattern: /\bkhalti\b/i, method: "khalti" },
  { pattern: /\bime ?pay\b/i, method: "ime_pay" },
  { pattern: /\bconnect ?ips\b/i, method: "connect_ips" },
  { pattern: /\bpayoneer\b/i, method: "payoneer_np" },
  { pattern: /\bwise\b|transferwise\b/i, method: "wise_np" },
  { pattern: /\bbank transfer\b|\bdirect deposit\b|\bsalary\b|\bstipend\b/i, method: "bank_transfer" },
];

const TYPE_PATTERNS: readonly { type: CareerType; pattern: RegExp }[] = [
  { type: "internship", pattern: /\b(intern|internship|traineeship|trainee)\b/i },
  { type: "scholarship", pattern: /\b(scholarship|scholar|tuition|study abroad|fully funded)\b/i },
  { type: "fellowship", pattern: /\b(fellowship|fellow|residency|exchange programme|exchange program)\b/i },
  { type: "conference", pattern: /\b(conference|summit|forum|symposium|congress|cfp|call for papers)\b/i },
  { type: "workshop", pattern: /\b(workshop|training|bootcamp|course|masterclass|seminar)\b/i },
  { type: "volunteer", pattern: /\b(volunteer|volunteering|service learning|community service)\b/i },
  { type: "vacancy", pattern: /\b(vacancy|job opening|position|recruitment|public service|civil service)\b/i },
  { type: "programme", pattern: /\b(programme|program|accelerator|incubator|mentorship|leadership)\b/i },
];

function isoDay(year: number, month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const stamp = new Date(Date.UTC(year, month - 1, day));
  if (stamp.getUTCFullYear() !== year || stamp.getUTCMonth() !== month - 1 || stamp.getUTCDate() !== day) {
    return null;
  }
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function hasDeadlineContext(text: string, index: number): boolean {
  return DEADLINE_CONTEXT.test(text.slice(Math.max(0, index - 80), index)) ||
    DEADLINE_CONTEXT.test(text.slice(index, Math.min(text.length, index + 60)));
}

/** A date is a deadline only when the surrounding text marks it as one. */
export function parseCareerDeadline(text: string): string | null {
  const candidates: { date: string; index: number }[] = [];
  for (const match of text.matchAll(/\b(20\d{2})-(\d{2})-(\d{2})\b/g)) {
    const date = isoDay(Number(match[1]), Number(match[2]), Number(match[3]));
    if (date) candidates.push({ date, index: match.index ?? 0 });
  }
  for (const match of text.matchAll(
    /\b(\d{1,2})(?:st|nd|rd|th)?\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?,?\s+(20\d{2})\b/gi,
  )) {
    const month = MONTHS[(match[2] ?? "").slice(0, 3).toLowerCase()];
    const date = month ? isoDay(Number(match[3]), month, Number(match[1])) : null;
    if (date) candidates.push({ date, index: match.index ?? 0 });
  }
  for (const match of text.matchAll(
    /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(20\d{2})\b/gi,
  )) {
    const month = MONTHS[(match[1] ?? "").slice(0, 3).toLowerCase()];
    const date = month ? isoDay(Number(match[3]), month, Number(match[2])) : null;
    if (date) candidates.push({ date, index: match.index ?? 0 });
  }
  candidates.sort((a, b) => a.index - b.index);
  return candidates.find((candidate) => hasDeadlineContext(text, candidate.index))?.date ?? null;
}

export function classifyCareerType(text: string): CareerType {
  for (const entry of TYPE_PATTERNS) {
    if (entry.pattern.test(text)) return entry.type;
  }
  return "programme";
}

export function parseCareerCost(text: string): CareerCost | null {
  if (/\b(stipend|stipendiary|monthly allowance|living allowance)\b/i.test(text)) return "stipend";
  if (/\b(fully funded|free|no fee|no application fee|scholarship covers|tuition covered)\b/i.test(text)) {
    return "free";
  }
  if (/\b(paid|salary|compensation|honorarium|remuneration)\b/i.test(text)) return "paid";
  return null;
}

function detectMinAge(text: string): number | null {
  if (ADULT_PATTERNS.test(text)) return 18;
  const match = MINOR_AGE_PATTERN.exec(text);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) && value >= 13 && value <= 99 ? value : null;
}

function detectCountryScope(text: string): string | null {
  for (const exclusion of COUNTRY_EXCLUSIONS) {
    if (exclusion.pattern.test(text)) return exclusion.scope;
  }
  if (/\b(worldwide|world-wide|anywhere in the world|work from anywhere|global(?:ly)?|any country)\b/i.test(text)) {
    return "worldwide";
  }
  if (/\b(nepal|nepali)\b/i.test(text)) return "Nepal";
  if (/\b(remote|work from home|online)\b/i.test(text)) return "remote";
  return null;
}

function detectPaymentMethods(text: string): string[] {
  const methods: string[] = [];
  for (const token of NEPAL_PAYOUT_TOKENS) {
    if (token.pattern.test(text) && !methods.includes(token.method)) methods.push(token.method);
  }
  return methods;
}

export function careerEligibilityFacts(input: {
  text: string;
  costType: CareerCost | null;
  platformMinAge: number | null;
  platformRequiresAdult: boolean | null;
}): EligibilityFacts {
  const guardian = GUARDIAN_PATTERN.test(input.text);
  const minAge = input.platformMinAge ?? detectMinAge(input.text);
  const requiresAge18 =
    input.platformRequiresAdult === true ||
    (input.platformMinAge !== null && input.platformMinAge >= 18) ||
    ADULT_PATTERNS.test(input.text);

  return {
    minAge,
    requiresAge18: requiresAge18 ? true : null,
    countryScope: detectCountryScope(input.text),
    paymentMethods: detectPaymentMethods(input.text),
    paymentNotApplicable: input.costType === "free",
    payoutRequiresAdult: null,
    guardianAllowed: guardian ? true : null,
    guardianRequired: guardian ? true : null,
    manualReview: false,
  };
}

function detectRemote(text: string): boolean | null {
  if (/\b(on[- ]?site|in[- ]office|office[- ]based)\b/i.test(text)) return false;
  if (/\b(remote|work from home|online|virtual)\b/i.test(text)) return true;
  return null;
}

function detectLocation(text: string): string | null {
  const match = /\b(?:location|based in|office in|venue)\s*[:\-]?\s*([A-Z][A-Za-z .'-]{2,40})/.exec(text);
  const value = match?.[1]?.trim();
  return value && value.length > 1 ? value.slice(0, 120) : null;
}

function detectOrganisation(text: string): string | null {
  const match = /\b(?:at|by|organisation|organization|hosted by)\s+([A-Z][A-Za-z&.' -]{2,60})/.exec(text);
  const value = match?.[1]?.trim();
  return value && value.length > 2 ? value.slice(0, 200) : null;
}

function keywordCount(text: string): number {
  const keywords = [
    "nepal", "worldwide", "remote", "fully funded", "scholarship", "stipend",
    "internship", "fellowship", "conference", "training", "volunteer", "deadline",
  ];
  const lower = text.toLowerCase();
  return keywords.filter((keyword) => lower.includes(keyword)).length;
}

export type RejectionInput = {
  text: string;
  deadline: string | null;
  todayKey: string;
};

export function careerRejection(input: RejectionInput): string | null {
  if (PROHIBITED.test(input.text)) return "prohibited_scheme";
  if (APPLICATION_FEE.test(input.text)) return "application_fee_required";
  if (input.deadline !== null && input.deadline < input.todayKey) return "expired_deadline";
  return null;
}

export type EnrichCareerInput = {
  items: readonly RawCareerItem[];
  owner: OwnerProfile;
  now: Date;
  limit?: number;
};

type Build = EnrichedCareer & {
  scoreInput: Omit<ScoreInput, "now">;
  rank?: number | null;
};

export function enrichCareer(input: EnrichCareerInput): Result<EnrichOutcome> {
  const todayKey = nepalDate(input.now);
  const fetchedAt = input.now.toISOString();

  const prepared: Array<{ raw: RawCareerItem; canonicalUrl: string; urlHash: string }> = [];
  let invalid = 0;

  for (const raw of input.items) {
    const canonical = canonicalizeUrl(raw.url);
    if (!canonical.ok) {
      invalid += 1;
      continue;
    }
    prepared.push({
      raw,
      canonicalUrl: canonical.data.canonicalUrl,
      urlHash: urlIdentity(canonical.data.canonicalUrl),
    });
  }

  const groups = dedupeCandidates(
    prepared.map((entry) => ({
      identityKey: entry.urlHash,
      module: CAREER_MODULE,
      title: entry.raw.title,
      publishedAt: entry.raw.publishedAt,
      entry,
    })),
  );

  const counts: EnrichCounts = {
    collected: input.items.length,
    duplicates: 0,
    invalid,
    expired: 0,
    rejected: 0,
    needsConfirmation: 0,
    manualReview: 0,
    ineligible: 0,
    actionable: 0,
    qualified: 0,
  };

  const items: Build[] = [];

  for (const group of groups) {
    counts.duplicates += Math.max(0, group.members.length - 1);
    const entry = group.primary.entry;
    const raw = entry.raw;
    const text = collapseWhitespace(`${raw.title}. ${raw.summary}`);
    const deadline = parseCareerDeadline(text);
    const costType = parseCareerCost(text);
    const opportunityType = classifyCareerType(text);
    const facts = careerEligibilityFacts({
      text,
      costType,
      platformMinAge: raw.platformMinAge,
      platformRequiresAdult: raw.platformRequiresAdult,
    });
    const verdicts = evaluateEligibility(facts, input.owner);
    const eligibility = eligibilityStatus(verdicts, { facts, owner: input.owner });
    const rejection = careerRejection({ text, deadline, todayKey });
    const status = rejection
      ? rejection === "expired_deadline"
        ? "expired"
        : "rejected"
      : "active";

    const scoreInput: Omit<ScoreInput, "now"> = {
      priorityClass: "other_paid",
      publishedAt: raw.publishedAt,
      deadline,
      payMax: null,
      trust: raw.trust,
      keywordMatches: keywordCount(text),
      isRemote: detectRemote(text) ?? undefined,
    };
    const scored = scoreItem({ ...scoreInput, now: input.now }, CAREER_WEIGHTS);

    items.push({
      identityKey: entry.urlHash,
      url: raw.url,
      canonicalUrl: entry.canonicalUrl,
      urlHash: entry.urlHash,
      title: raw.title,
      titleNorm: normalizeTitle(raw.title),
      summary: raw.summary,
      language: raw.language,
      publishedAt: raw.publishedAt,
      fetchedAt,
      deadline,
      sourceKey: raw.sourceKey,
      sourceName: raw.sourceName,
      trust: raw.trust,
      opportunityType,
      organisation: detectOrganisation(text),
      costType,
      isRemote: detectRemote(text),
      location: detectLocation(text),
      facts,
      verdicts,
      eligibilityStatus: eligibility,
      score: scored.score,
      breakdown: scored.breakdown,
      status,
      rejectionReason: rejection,
      tags: raw.tags,
      duplicateOf: null,
      scoreInput,
    });

    if (rejection === "expired_deadline") counts.expired += 1;
    else if (rejection) counts.rejected += 1;
    if (eligibility === "needs_confirmation") counts.needsConfirmation += 1;
    if (eligibility === "manual_review") counts.manualReview += 1;
    if (eligibility === "ineligible") counts.ineligible += 1;
    if (status === "active" && (eligibility === "directly_eligible" || eligibility === "guardian_permitted")) {
      counts.actionable += 1;
    }
  }

  const candidates: SelectionCandidate<string>[] = items
    .filter((item) => item.status === "active")
    .map((item) => ({
      key: item.urlHash,
      module: CAREER_MODULE,
      title: item.title,
      facts: item.facts,
      scoreInput: item.scoreInput,
      meta: item.urlHash,
    }));

  const selection = selectBriefing({
    candidates,
    owner: input.owner,
    now: input.now,
    limit: input.limit,
    weights: CAREER_WEIGHTS,
    includeNeedsConfirmation: true,
  });
  if (!selection.ok) return selection;

  counts.qualified = selection.data.selected.length;
  const ranked = new Map(selection.data.selected.map((item, index) => [item.key, index]));
  for (const item of items) {
    const rank = ranked.get(item.urlHash);
    item.rank = rank === undefined ? null : rank + 1;
  }

  items.sort((a, b) => {
    const left = a.rank ?? Number.MAX_SAFE_INTEGER;
    const right = b.rank ?? Number.MAX_SAFE_INTEGER;
    if (left !== right) return left - right;
    if (b.score !== a.score) return b.score - a.score;
    return a.urlHash.localeCompare(b.urlHash);
  });

  for (const item of items) delete (item as { scoreInput?: unknown }).scoreInput;

  return ok({ items: items as EnrichedCareer[], counts, notes: selection.data.notes });
}
