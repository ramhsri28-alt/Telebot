import { err, fail, ok, type Result } from "@/shared/types/result";
import type { AppError } from "@/shared/types/result";

/**
 * Eligibility gates (ARCHITECTURE.md §4.3). Evaluated before scoring, never after.
 *
 * Three independent gates — age, country, payment — each returning
 * `pass | fail | unknown`. Only three passes are actionable. `unknown` is never
 * converted into `fail`: it becomes `needs_confirmation` (or `manual_review` when
 * the caller flags it), so an unstated requirement is visible instead of silently
 * dropping an opportunity.
 *
 * No restriction is ever worked around: a guardian is only permitted where the
 * platform itself allows it, and never substitutes for an 18+ requirement.
 */

export type GateName = "age" | "country" | "payment";
export type GateVerdictValue = "pass" | "fail" | "unknown";

export type GateVerdict = {
  gate: GateName;
  verdict: GateVerdictValue;
  reason: string;
};

export type OwnerProfile = {
  age: number;
  /** ISO 3166-1 alpha-2, uppercase. */
  country: string;
  /**
   * Payout routes the owner actually holds. Omitted/empty means the default
   * Nepal-usable list (settings can narrow it, never widen it).
   */
  payoutMethods?: readonly string[];
};

export type EligibilityFacts = {
  /** Explicit minimum age stated by the platform or posting. */
  minAge?: number | null;
  /** Platform terms require 18+ regardless of what the posting says. */
  requiresAge18?: boolean | null;
  /** The platform's own rules explicitly allow a guardian-held account for minors. */
  guardianAllowed?: boolean | null;
  /** The platform requires a guardian-held account (so a minor may use it only that way). */
  guardianRequired?: boolean | null;
  /** Free text scope from the source, e.g. "Worldwide", "Nepal", "US only", "Remote". */
  countryScope?: string | null;
  /** Payout routes the source names. */
  paymentMethods?: readonly string[] | null;
  /** Payout is stated to require adulthood (KYC/bank age limits). */
  payoutRequiresAdult?: boolean | null;
  /**
   * The opportunity has no payout at all (for example a free scholarship or a
   * volunteer role). The payment gate then passes by definition instead of
   * reporting an unknown payout method that does not exist.
   */
  paymentNotApplicable?: boolean | null;
  /** The reviewer flagged this item for manual eligibility review. */
  manualReview?: boolean;
};

export type EligibilityStatus =
  | "directly_eligible"
  | "guardian_permitted"
  | "needs_confirmation"
  | "manual_review"
  | "ineligible";

/** Payout routes the owner can hold in Nepal at 17 without misrepresenting their age. */
export const NEPAL_USABLE_PAYOUTS: readonly string[] = [
  "bank_np",
  "esewa",
  "khalti",
  "ime_pay",
  "connect_ips",
  "bank_transfer_np",
  "gift_card",
  "wise_np",
  "payoneer_np",
];

const COUNTRY_WORLDWIDE = ["worldwide", "world-wide", "global", "anywhere", "international", "any country"];
const COUNTRY_NEPAL = ["nepal", "nepali", "nep", "np", "south asia"];
const COUNTRY_EXCLUDING = [
  "us only",
  "usa only",
  "united states only",
  "eu only",
  "europe only",
  "uk only",
  "canada only",
  "australia only",
  "india only",
  "us/eu",
];

function normalise(value: string): string {
  return value.trim().toLowerCase();
}

function evaluateAge(facts: EligibilityFacts, owner: OwnerProfile): GateVerdict {
  const stated = typeof facts.minAge === "number" && Number.isFinite(facts.minAge) ? facts.minAge : null;
  const minAge = stated ?? (facts.requiresAge18 === true ? 18 : null);

  if (minAge === null) {
    return {
      gate: "age",
      verdict: "unknown",
      reason: "No minimum age stated by the source and none inferable from its rules",
    };
  }

  if (minAge >= 18 && owner.age < 18) {
    return {
      gate: "age",
      verdict: "fail",
      reason: "Requires 18+; a guardian-held account is not a substitute",
    };
  }

  if (minAge > owner.age) {
    return {
      gate: "age",
      verdict: "fail",
      reason: `Requires age ${minAge}+; owner is ${owner.age}`,
    };
  }

  return { gate: "age", verdict: "pass", reason: `Minimum age ${minAge} satisfied` };
}

function evaluateCountry(facts: EligibilityFacts, owner: OwnerProfile): GateVerdict {
  const scope = facts.countryScope ? normalise(facts.countryScope) : "";
  if (scope.length === 0) {
    return {
      gate: "country",
      verdict: "unknown",
      reason: "No country scope stated",
    };
  }

  if (COUNTRY_EXCLUDING.some((excluded) => scope.includes(excluded))) {
    return {
      gate: "country",
      verdict: "fail",
      reason: `Restricted to ${facts.countryScope}; owner is in ${owner.country}`,
    };
  }

  if (COUNTRY_NEPAL.some((token) => scope.includes(token)) && owner.country === "NP") {
    return { gate: "country", verdict: "pass", reason: "Nepal is explicitly in scope" };
  }

  if (COUNTRY_WORLDWIDE.some((token) => scope.includes(token))) {
    return { gate: "country", verdict: "pass", reason: "Scope is worldwide" };
  }

  // Any other explicit "X only" scope excludes Nepal, even when X is not in the
  // short list above (for example "Germany only" or "Nigeria only").
  if (/\bonly\b/.test(scope)) {
    return {
      gate: "country",
      verdict: "fail",
      reason: `Restricted to ${facts.countryScope}; owner is in ${owner.country}`,
    };
  }

  if (scope.includes("remote") && scope.split(/\s+/).length <= 3) {
    return {
      gate: "country",
      verdict: "unknown",
      reason: '"Remote" alone does not establish that Nepal is eligible',
    };
  }

  return {
    gate: "country",
    verdict: "unknown",
    reason: `Country scope "${facts.countryScope}" does not clearly include ${owner.country}`,
  };
}

function evaluatePayment(facts: EligibilityFacts, owner: OwnerProfile): GateVerdict {
  if (facts.paymentNotApplicable === true) {
    return { gate: "payment", verdict: "pass", reason: "No payout is required for this opportunity" };
  }

  const methods = (facts.paymentMethods ?? []).map(normalise).filter((value) => value.length > 0);

  if (methods.length === 0) {
    return {
      gate: "payment",
      verdict: "unknown",
      reason: "No payout method stated",
    };
  }

  if (facts.payoutRequiresAdult === true && owner.age < 18) {
    return {
      gate: "payment",
      verdict: "fail",
      reason: "Payout requires adulthood (KYC/age-restricted account)",
    };
  }

  const accepted = owner.payoutMethods && owner.payoutMethods.length > 0
    ? owner.payoutMethods
    : NEPAL_USABLE_PAYOUTS;

  const usable = methods.filter((method) =>
    accepted.some((supported) => method.includes(supported) || supported.includes(method)),
  );

  if (usable.length > 0) {
    return {
      gate: "payment",
      verdict: "pass",
      reason: `Payout route usable from Nepal: ${usable.join(", ")}`,
    };
  }

  return {
    gate: "payment",
    verdict: "fail",
    reason: `No payout route available in Nepal (${methods.join(", ")})`,
  };
}

export function evaluateEligibility(
  facts: EligibilityFacts,
  owner: OwnerProfile,
): GateVerdict[] {
  return [
    evaluateAge(facts, owner),
    evaluateCountry(facts, owner),
    evaluatePayment(facts, owner),
  ];
}

export function isActionable(verdicts: readonly GateVerdict[]): boolean {
  return verdicts.length === 3 && verdicts.every((verdict) => verdict.verdict === "pass");
}

export function failingGates(verdicts: readonly GateVerdict[]): GateVerdict[] {
  return verdicts.filter((verdict) => verdict.verdict === "fail");
}

export function unknownGates(verdicts: readonly GateVerdict[]): GateVerdict[] {
  return verdicts.filter((verdict) => verdict.verdict === "unknown");
}

export type StatusInput = {
  facts?: EligibilityFacts;
  owner?: OwnerProfile;
};

/**
 * Aggregate status from the three gates. Order matters:
 *   fail anywhere            -> ineligible
 *   missing gate / flagged   -> manual_review
 *   unknown anywhere         -> needs_confirmation
 *   all pass + guardian req  -> guardian_permitted
 *   all pass                 -> directly_eligible
 */
export function eligibilityStatus(
  verdicts: readonly GateVerdict[],
  input: StatusInput = {},
): EligibilityStatus {
  const gates: GateName[] = ["age", "country", "payment"];
  const present = new Set(verdicts.map((verdict) => verdict.gate));
  const missing = gates.filter((gate) => !present.has(gate));

  if (failingGates(verdicts).length > 0) return "ineligible";
  if (missing.length > 0 || input.facts?.manualReview === true) return "manual_review";
  if (unknownGates(verdicts).length > 0) return "needs_confirmation";

  const guardianApplies =
    input.facts?.guardianRequired === true &&
    input.facts?.guardianAllowed === true &&
    (input.owner?.age ?? 0) < 18;

  return guardianApplies ? "guardian_permitted" : "directly_eligible";
}

/** Human-readable binding reasons for rejected items. Never includes an action link. */
export function rejectionReasons(
  verdicts: readonly GateVerdict[],
): { gate: GateName; verdict: GateVerdictValue; reason: string }[] {
  return verdicts
    .filter((verdict) => verdict.verdict !== "pass")
    .map((verdict) => ({ gate: verdict.gate, verdict: verdict.verdict, reason: verdict.reason }));
}

/** Guard for callers that must not proceed without an owner profile. */
export function validateOwner(owner: OwnerProfile): Result<OwnerProfile> {
  if (!Number.isInteger(owner.age) || owner.age < 13 || owner.age > 120) {
    return err(
      fail("owner_age_invalid", "Owner age is missing or outside 13–120", { stage: "selection" }),
    );
  }
  if (!/^[A-Z]{2}$/.test(owner.country)) {
    return err(
      fail("owner_country_invalid", "Owner country must be an ISO 3166-1 alpha-2 code", {
        stage: "selection",
      }),
    );
  }
  return ok(owner);
}

export type { AppError };
