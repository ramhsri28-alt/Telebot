import { z } from "zod";

import type { EligibilityFacts, GateVerdict, OwnerProfile } from "@/core/eligibility";
import type { EligibilityStatus, ItemModuleStatus, Language } from "@/core/db";
import type { PriorityClass, ScoreBreakdown } from "@/shared/utils/scoring";
import type { ModuleId } from "@/shared/types/modules";

/**
 * The earning module's contract: what `collect` produces, what `enrich` adds and
 * what `persist` writes. Nothing here knows about HTTP, SQL or Telegram.
 *
 * Two rules are visible in the types:
 *   - compensation is `null` when the source did not state it (never `0`, never a
 *     converted guess);
 *   - `facts` (the evidence the three gates read) travels with the item, so the
 *     verdicts stored in the database can always be re-derived and audited.
 */

export const EARNING_MODULE = "earning" as const satisfies ModuleId;

export const EARNING_LABEL = "Earning opportunities";

/** Priority order from the requirements, highest first. */
export const EARNING_PRIORITY_ORDER: readonly PriorityClass[] = [
  "coding_micro",
  "website_build",
  "ai_automation",
  "scraping",
  "testing_qa",
  "competition",
  "other_paid",
];

export type PayPeriod = "project" | "month" | "year" | "hour";

export type Compensation = {
  /** Lowest stated amount, `null` when no amount was stated. */
  min: number | null;
  max: number | null;
  /** ISO-4217 code as stated (a bare `$` is recorded as USD, never converted). */
  currency: string | null;
  period: PayPeriod | null;
};

export const EMPTY_COMPENSATION: Compensation = { min: null, max: null, currency: null, period: null };

export type SourceKind = "rss" | "json" | "html_list";

/** One declarative source. `notes` records why the source is legitimate. */
export type EarningSource = {
  key: string;
  name: string;
  url: string;
  kind: SourceKind;
  parserKey: string | null;
  language: Language;
  /** 0–100 prior used by the deterministic scorer. */
  trust: number;
  fetchOrder: number;
  isEnabled: boolean;
  /**
   * Minimum age the **platform** itself requires, when that is documented.
   * `null` means "not established", which the age gate reports as unknown.
   */
  platformMinAge: number | null;
  /** The platform's terms require an adult account (18+) regardless of the post. */
  platformRequiresAdult: boolean | null;
  /** Base URL used to resolve a relative link published by the source. */
  urlBase?: string;
  /** Template for a link the API does not return, for example `https://{slug}.devfolio.co/`. */
  urlTemplate?: string;
  /** The source's location field is an eligibility restriction, not an office address. */
  locationIsRestriction?: boolean;
  notes: string;
};

/** A listing as the source published it, before any interpretation. */
export type RawEarningItem = {
  sourceKey: string;
  sourceName: string;
  sourceUrl: string;
  trust: number;
  url: string;
  title: string;
  summary: string;
  publishedAt: string | null;
  externalId: string | null;
  tags: string[];
  language: Language;
  /** Location or region the source published, when it has one. */
  location?: string | null;
  /** True when `location` is an eligibility restriction rather than an office address. */
  locationIsRestriction?: boolean;
  /** Pay stated by the source in a structured field (budget, prize), when present. */
  payHint?: { min: number | null; max: number | null; currency: string | null; period: PayPeriod | null } | null;
  platformMinAge: number | null;
  platformRequiresAdult: boolean | null;
};

export type SourceStatus = "ok" | "not_modified" | "failed" | "skipped";

/** Per-source outcome. `error` is a local code/message, never remote content. */
export type SourceReport = {
  key: string;
  name: string;
  url: string;
  status: SourceStatus;
  httpStatus: number | null;
  items: number;
  skipped: number;
  error: string | null;
  warnings: string[];
  etag: string | null;
  lastModified: string | null;
};

export type CollectOutcome = {
  items: RawEarningItem[];
  sources: SourceReport[];
  /** Listings dropped before enrichment (bad URL, no title, …). */
  skipped: number;
};

export type EnrichedEarning = {
  identityKey: string;
  url: string;
  canonicalUrl: string;
  urlHash: string;
  title: string;
  titleNorm: string;
  summary: string;
  language: Language;
  publishedAt: string | null;
  fetchedAt: string;
  deadline: string | null;
  sourceKey: string;
  sourceName: string;
  externalId: string | null;
  trust: number;
  priorityClass: PriorityClass;
  pay: Compensation;
  isRemote: boolean | null;
  location: string | null;
  facts: EligibilityFacts;
  verdicts: GateVerdict[];
  eligibilityStatus: EligibilityStatus;
  score: number;
  breakdown: ScoreBreakdown;
  status: ItemModuleStatus;
  /** Local reason code when the listing was rejected outright. */
  rejectionReason: string | null;
  tags: string[];
  /** Identity key of the group's primary listing, when this one was a duplicate. */
  duplicateOf: string | null;
};

export type EnrichCounts = {
  collected: number;
  duplicates: number;
  invalid: number;
  expired: number;
  rejected: number;
  needsConfirmation: number;
  manualReview: number;
  ineligible: number;
  actionable: number;
  qualified: number;
};

export type EnrichOutcome = {
  items: EnrichedEarning[];
  counts: EnrichCounts;
  notes: string[];
};

export type PersistOutcome = {
  created: number;
  updated: number;
  skipped: number;
  details: number;
  memberships: number;
};

export type EarningRunOutcome = {
  runKey: string;
  status: "ok" | "partial" | "failed";
  alreadyCompleted: boolean;
  catchupDays: number;
  sources: SourceReport[];
  counts: EnrichCounts;
  persist: PersistOutcome | null;
  delivery: {
    attempted: boolean;
    sent: number;
    skipped: number;
    failed: number;
    readiness: string | null;
    reason: string | null;
  };
};

/** Validated shape of a detail row we are about to write. */
export const earningDetailSchema = z.object({
  itemId: z.string().uuid(),
  payMin: z.number().nonnegative().nullable(),
  payMax: z.number().nonnegative().nullable(),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .nullable(),
  payPeriod: z.enum(["project", "month", "year", "hour"]).nullable(),
  isRemote: z.boolean().nullable(),
  location: z.string().max(200).nullable(),
  eligibility: z.string().max(400).nullable(),
  deadline: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable(),
  minAge: z.number().int().min(13).max(99).nullable(),
  countryScope: z.string().max(200).nullable(),
  paymentMethods: z.array(z.string().max(40)).max(12),
  priorityClass: z.enum([
    "coding_micro",
    "website_build",
    "ai_automation",
    "scraping",
    "testing_qa",
    "competition",
    "other_paid",
  ]),
  eligibilityVerdicts: z
    .array(
      z.object({
        gate: z.enum(["age", "country", "payment"]),
        verdict: z.enum(["pass", "fail", "unknown"]),
        reason: z.string().max(400),
      }),
    )
    .max(3),
});

export type EarningDetailInput = z.infer<typeof earningDetailSchema>;

export type EarningOwner = OwnerProfile;
