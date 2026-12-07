import { describe, expect, it } from "vitest";
import {
  eligibilityStatus,
  evaluateEligibility,
  isActionable,
  rejectionReasons,
  validateOwner,
  type EligibilityFacts,
  type OwnerProfile,
} from "./index";

const OWNER: OwnerProfile = { age: 17, country: "NP" };

function statusFor(facts: EligibilityFacts, owner: OwnerProfile = OWNER): string {
  const verdicts = evaluateEligibility(facts, owner);
  return eligibilityStatus(verdicts, { facts, owner });
}

const PASSING: EligibilityFacts = {
  minAge: 16,
  countryScope: "Worldwide remote",
  paymentMethods: ["esewa"],
};

describe("evaluateEligibility", () => {
  it("passes all three gates for a Nepali 17-year-old when the source allows it", () => {
    const verdicts = evaluateEligibility(PASSING, OWNER);
    expect(verdicts.map((verdict) => verdict.verdict)).toEqual(["pass", "pass", "pass"]);
    expect(isActionable(verdicts)).toBe(true);
    expect(eligibilityStatus(verdicts, { facts: PASSING, owner: OWNER })).toBe("directly_eligible");
  });

  it("fails the age gate at 18+ and never treats a guardian as a workaround", () => {
    const facts: EligibilityFacts = { ...PASSING, minAge: 18, guardianAllowed: true };
    const verdicts = evaluateEligibility(facts, OWNER);
    const age = verdicts.find((verdict) => verdict.gate === "age");
    expect(age?.verdict).toBe("fail");
    expect(age?.reason).toContain("not a substitute");
    expect(eligibilityStatus(verdicts, { facts, owner: OWNER })).toBe("ineligible");
  });

  it("treats a silent source as unknown, never as ineligible", () => {
    const facts: EligibilityFacts = { countryScope: "Remote", paymentMethods: [] };
    const verdicts = evaluateEligibility(facts, OWNER);
    expect(verdicts.find((verdict) => verdict.gate === "age")?.verdict).toBe("unknown");
    expect(verdicts.find((verdict) => verdict.gate === "country")?.verdict).toBe("unknown");
    expect(verdicts.find((verdict) => verdict.gate === "payment")?.verdict).toBe("unknown");
    expect(eligibilityStatus(verdicts, { facts, owner: OWNER })).toBe("needs_confirmation");
    expect(isActionable(verdicts)).toBe(false);
  });

  it("passes the country gate for a worldwide or Nepal-scoped posting", () => {
    expect(evaluateEligibility({ ...PASSING, countryScope: "Worldwide" }, OWNER)[1]?.verdict).toBe(
      "pass",
    );
    expect(evaluateEligibility({ ...PASSING, countryScope: "Nepal" }, OWNER)[1]?.verdict).toBe("pass");
  });

  it("fails the country gate for an explicit foreign-only list", () => {
    const facts: EligibilityFacts = { ...PASSING, countryScope: "US only" };
    const verdicts = evaluateEligibility(facts, OWNER);
    expect(verdicts[1]?.verdict).toBe("fail");
    expect(eligibilityStatus(verdicts, { facts, owner: OWNER })).toBe("ineligible");
    expect(rejectionReasons(verdicts)[0]?.gate).toBe("country");
  });

  it("fails the payment gate when no payout route works from Nepal", () => {
    const facts: EligibilityFacts = { ...PASSING, paymentMethods: ["us_bank_only"] };
    const verdicts = evaluateEligibility(facts, OWNER);
    expect(verdicts[2]?.verdict).toBe("fail");
  });

  it("fails the payment gate when payout requires adulthood", () => {
    const facts: EligibilityFacts = { ...PASSING, payoutRequiresAdult: true };
    const verdicts = evaluateEligibility(facts, OWNER);
    expect(verdicts[2]?.verdict).toBe("fail");
    expect(verdicts[2]?.reason).toContain("adulthood");
  });

  it("records guardian_permitted only where the platform allows it and the owner is a minor", () => {
    const facts: EligibilityFacts = { ...PASSING, guardianAllowed: true, guardianRequired: true };
    expect(statusFor(facts)).toBe("guardian_permitted");
    expect(statusFor(facts, { age: 19, country: "NP" })).toBe("directly_eligible");
  });

  it("routes a flagged item to manual_review rather than guessing", () => {
    expect(statusFor({ ...PASSING, manualReview: true })).toBe("manual_review");
  });

  it("requires all three gates before an item can be actionable", () => {
    const verdicts = evaluateEligibility(PASSING, OWNER).slice(0, 2);
    expect(eligibilityStatus(verdicts, { owner: OWNER })).toBe("manual_review");
    expect(isActionable(verdicts)).toBe(false);
  });

  it("orders fail before unknown when both are present", () => {
    const facts: EligibilityFacts = { minAge: 18, countryScope: "Remote", paymentMethods: [] };
    const verdicts = evaluateEligibility(facts, OWNER);
    expect(verdicts.some((verdict) => verdict.verdict === "unknown")).toBe(true);
    expect(eligibilityStatus(verdicts, { facts, owner: OWNER })).toBe("ineligible");
  });
});

describe("validateOwner", () => {
  it("accepts a valid owner profile", () => {
    expect(validateOwner(OWNER).ok).toBe(true);
  });

  it("rejects an impossible age or country", () => {
    expect(validateOwner({ age: 9, country: "NP" }).ok).toBe(false);
    expect(validateOwner({ age: 17, country: "nepal" }).ok).toBe(false);
    expect(validateOwner({ age: Number.NaN, country: "NP" }).ok).toBe(false);
  });
});

describe("payment gate — no-payout opportunities", () => {
  it("passes a free career opportunity without inventing a payout method", () => {
    const verdicts = evaluateEligibility(
      {
        minAge: null,
        countryScope: "worldwide",
        paymentMethods: [],
        paymentNotApplicable: true,
      },
      { age: 17, country: "NP" },
    );

    const payment = verdicts.find((verdict) => verdict.gate === "payment");
    expect(payment).toMatchObject({ verdict: "pass" });
    expect(payment?.reason).toContain("No payout");
  });
});
