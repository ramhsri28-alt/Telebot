import type { ModuleId } from "@/shared/types/modules";
import type {
  CareerDetailRow,
  EarningDetailRow,
  EligibilityStatus,
  EligibilityVerdict,
  GateName,
  ItemModuleRow,
  ItemRow,
} from "@/core/db";
import { nepalDate } from "@/shared/utils/nepal-time";
import { firstSentences, truncate } from "@/shared/utils/text";

import { hostnameOf } from "./html";
import { footer, heading, itemBlock, note, paragraph, type RenderBlock } from "./render";

/**
 * Earning-briefing rendering.
 *
 * Every opportunity shows the nine required fields and one of four eligibility
 * classifications. Two rules are structural, not stylistic:
 *
 *   1. **Missing evidence is never shown as eligibility.** A gate with no
 *      recorded verdict reads "not recorded", and an item is never labelled
 *      "Directly eligible" unless all three gates actually passed.
 *   2. **The list is never padded.** If three items qualified, the message says
 *      three, explains why that is fewer than the daily target, and stops.
 */

export const ACTIONABLE_ELIGIBILITY: readonly EligibilityStatus[] = [
  "directly_eligible",
  "guardian_permitted",
];

export const ELIGIBILITY_LABELS: Record<EligibilityStatus, string> = {
  directly_eligible: "Directly eligible",
  guardian_permitted: "Guardian involvement permitted",
  needs_confirmation: "Needs confirmation",
  manual_review: "Manual review",
  ineligible: "Not eligible",
};

/** How the evidence was obtained, shown next to the source. */
const VERIFICATION_TEXT: Record<EligibilityStatus, string> = {
  directly_eligible: "all three gates read from the posting",
  guardian_permitted: "platform allows a guardian-held account",
  needs_confirmation: "eligibility not stated by the source",
  manual_review: "flagged for manual review",
  ineligible: "excluded — a gate failed",
};

/** The product target from the requirements; the message never pads to reach it. */
export const DAILY_TARGET_MIN = 5;

export type BriefingEntry = {
  item: ItemRow;
  membership: ItemModuleRow;
  detail: EarningDetailRow | null;
  careerDetail: CareerDetailRow | null;
  sourceName: string | null;
};

export type BriefingCounts = {
  evaluated: number;
  qualified: number;
  feedback?: {
    usefulBoosted: number;
    similarDownranked: number;
    suppressed: number;
  };
};

export type BriefingInput = {
  module: ModuleId;
  entries: readonly BriefingEntry[];
  now: Date;
  /** Present for a scheduled briefing; absent for `/latest`. */
  runKey?: string | null;
  /** A `partial` run's owner-facing notice. */
  degraded?: string | null;
  counts?: BriefingCounts | null;
  title?: string;
};

function formatNumber(value: number): string {
  const rounded = Number.isInteger(value) ? value : Math.round(value * 100) / 100;
  const [whole = "", fraction] = String(rounded).split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return fraction ? `${grouped}.${fraction}` : grouped;
}

/** Stored verdicts are `unknown` until parsed here; unknown shapes are dropped. */
export function parseVerdicts(raw: readonly unknown[]): EligibilityVerdict[] {
  const verdicts: EligibilityVerdict[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    const gate = record.gate;
    const verdict = record.verdict;
    const reason = record.reason;
    if (gate !== "age" && gate !== "country" && gate !== "payment") continue;
    if (verdict !== "pass" && verdict !== "fail" && verdict !== "unknown") continue;
    verdicts.push({
      gate,
      verdict,
      reason: typeof reason === "string" ? reason : "",
    });
  }
  return verdicts;
}

function gateLine(verdicts: readonly EligibilityVerdict[], gate: GateName): string {
  const match = verdicts.find((verdict) => verdict.gate === gate);
  if (!match) return "not recorded — needs confirmation";
  return match.reason.length > 0 ? `${match.verdict} — ${match.reason}` : match.verdict;
}

function payText(detail: EarningDetailRow | null): string {
  if (!detail) return "not stated by the source";
  const { pay_min: min, pay_max: max, currency, pay_period: period } = detail;

  if (min === null && max === null) return "not stated by the source (unverified)";

  const unit = currency ?? "";
  const range =
    min !== null && max !== null && min !== max
      ? `${unit} ${formatNumber(min)}–${formatNumber(max)}`.trim()
      : `${unit} ${formatNumber(min ?? max ?? 0)}`.trim();
  const suffix = period ? ` / ${period}` : "";

  return `${range}${suffix} (as stated)`;
}

function deadlineText(item: ItemRow, detail: EarningDetailRow | null): string {
  const value = detail?.deadline ?? item.deadline;
  if (!value) return "no deadline stated";
  return String(value).slice(0, 10);
}

function descriptionText(item: ItemRow): string {
  const source = item.summary ?? item.body_excerpt ?? "";
  const cleaned = firstSentences(source, 2, 220);
  return cleaned.length > 0 ? cleaned : "No description was published with the posting.";
}

function verificationText(status: EligibilityStatus): string {
  return VERIFICATION_TEXT[status];
}

function careerEntryBlock(entry: BriefingEntry, index: number): RenderBlock {
  const { item, membership, careerDetail } = entry;
  const status: EligibilityStatus = membership.eligibility_status ?? "needs_confirmation";
  const url = item.canonical_url.length > 0 ? item.canonical_url : item.url;
  const host = hostnameOf(url);
  const source = entry.sourceName ?? host ?? "source not recorded";

  const lines = [
    descriptionText(item),
    "",
    `Type: ${careerDetail?.opportunity_type ?? "not stated by the source"}`,
    `Organisation: ${careerDetail?.organisation ?? "not stated by the source"}`,
    `Cost: ${careerDetail?.cost_type ?? "not stated by the source"}`,
    `Deadline: ${careerDetail?.deadline ?? item.deadline ?? "no deadline stated"}`,
    `Eligibility: ${ELIGIBILITY_LABELS[status]}`,
    `Source: ${source} · fetched ${item.fetched_at.slice(0, 10)}`,
    `Apply: ${url}`,
  ];

  return itemBlock({
    title: `${index + 1}. ${truncate(item.title, 160)}`,
    url,
    lines,
  });
}

function entryBlock(entry: BriefingEntry, index: number): RenderBlock {
  const { item, membership, detail } = entry;
  const verdicts = parseVerdicts(membership.eligibility_verdicts);
  const status: EligibilityStatus = membership.eligibility_status ?? "needs_confirmation";

  const url = item.canonical_url.length > 0 ? item.canonical_url : item.url;
  const host = hostnameOf(url);
  const source = entry.sourceName ?? host ?? "source not recorded";
  const fetched = item.fetched_at.slice(0, 10);

  const lines = [
    descriptionText(item),
    "",
    `Pay: ${payText(detail)}`,
    `Age: ${gateLine(verdicts, "age")}`,
    `Nepal: ${gateLine(verdicts, "country")}`,
    `Payout: ${gateLine(verdicts, "payment")}`,
    `Deadline: ${deadlineText(item, detail)}`,
    `Eligibility: ${ELIGIBILITY_LABELS[status]}`,
    `Source: ${source} · verification: ${verificationText(status)} · fetched ${fetched}`,
    `Apply: ${url}`,
  ];

  return itemBlock({
    title: `${index + 1}. ${truncate(item.title, 160)}`,
    url,
    lines,
  });
}

function outcomeNote(input: BriefingInput): string | null {
  const qualified = input.entries.length;
  if (qualified >= DAILY_TARGET_MIN) return null;

  const evaluated = input.counts?.evaluated;
  const checked = typeof evaluated === "number" && evaluated > 0 ? ` of ${evaluated} checked` : "";

  if (qualified === 0) return null;

  return `Only ${qualified}${checked} could be listed today, below the ${DAILY_TARGET_MIN}–6 daily target. Nothing was added to reach the target.`;
}

/**
 * The daily briefing (or `/latest` view). An empty result is a complete, honest
 * message — never an error and never a padded list.
 */
export function buildBriefingBlocks(input: BriefingInput): RenderBlock[] {
  const date = nepalDate(input.now);
  const label = input.title ?? (input.module === "career" ? "Career opportunities" : "Earning opportunities");
  const count = input.entries.length;

  const blocks: RenderBlock[] = [
    heading(`${label} — ${date} (Nepal time)`),
    paragraph(
      count === 0
        ? "No qualified opportunities today."
        : `${count} ${count === 1 ? "opportunity" : "opportunities"} for you today.`,
    ),
  ];

  if (input.degraded && input.degraded.trim().length > 0) {
    blocks.push(note(`Partial data — ${input.degraded.trim()}`));
  }

  if (count === 0) {
    blocks.push(
      paragraph(
        "Nothing passed the three hard checks (age, Nepal availability, payout) today. " +
          "A listing with missing details is shown as Needs confirmation when one exists; a listing that clearly fails a check is left out. Nothing is invented or padded to fill the list.",
      ),
    );
    blocks.push(note("The next run checks the sources again."));
  } else {
    input.entries.forEach((entry, index) => {
      blocks.push(input.module === "career" ? careerEntryBlock(entry, index) : entryBlock(entry, index));
    });

    const unconfirmed = input.entries.filter(
      (entry) => entry.membership.eligibility_status === "needs_confirmation",
    ).length;
    if (unconfirmed > 0) {
      blocks.push(
        note(
          `${unconfirmed} ${unconfirmed === 1 ? "item is" : "items are"} marked Needs confirmation because the source did not state a payout route, country scope or age rule. Open the link to check before you apply.`,
        ),
      );
    }

    const shortfall = outcomeNote(input);
    if (shortfall) blocks.push(note(shortfall));

    const feedback = input.counts?.feedback;
    if (feedback && (feedback.usefulBoosted > 0 || feedback.similarDownranked > 0 || feedback.suppressed > 0)) {
      const parts: string[] = [];
      if (feedback.usefulBoosted > 0) parts.push(`${feedback.usefulBoosted} boosted from Useful feedback`);
      if (feedback.similarDownranked > 0) parts.push(`${feedback.similarDownranked} downranked from Not interested feedback`);
      if (feedback.suppressed > 0) parts.push(`${feedback.suppressed} hidden after Wrong or Expired feedback`);
      blocks.push(note(`Feedback applied: ${parts.join("; ")}. Eligibility checks were not changed.`));
    }
  }

  const footerBits: string[] = [];
  if (input.runKey) footerBits.push(`run ${input.runKey}`);
  footerBits.push("eligibility is read from each posting; open the link to confirm before applying");
  footerBits.push("no restriction is ever worked around");

  blocks.push(footer(`Source links are the original postings · ${footerBits.join(" · ")}`));

  return blocks;
}

/** `/latest` before the earning module has ever stored anything. */
export function buildNoDataBlocks(input: { now: Date; module: ModuleId }): RenderBlock[] {
  const label = input.module === "career" ? "Career opportunities" : "Earning opportunities";
  return [
    heading(`${label} — ${nepalDate(input.now)} (Nepal time)`),
    paragraph("No opportunities are stored yet."),
    paragraph(
      `The ${input.module} collector has not produced a stored item yet, so there is nothing to show. ` +
        "This bot never invents an opportunity to fill the space.",
    ),
    footer("Collection runs on its configured schedule."),
  ];
}
