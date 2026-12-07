import { z } from "zod";

import type { EligibilityFacts, GateVerdict, OwnerProfile } from "@/core/eligibility";
import type { EligibilityStatus, ItemModuleStatus, Language } from "@/core/db";
import type { ScoreBreakdown } from "@/shared/utils/scoring";
import type { ModuleId } from "@/shared/types/modules";

export const CAREER_MODULE = "career" as const satisfies ModuleId;
export const CAREER_LABEL = "Career opportunities";

export const CAREER_TYPES = [
  "internship",
  "scholarship",
  "fellowship",
  "conference",
  "workshop",
  "volunteer",
  "vacancy",
  "programme",
] as const;
export type CareerType = (typeof CAREER_TYPES)[number];

export const CAREER_COSTS = ["free", "paid", "stipend"] as const;
export type CareerCost = (typeof CAREER_COSTS)[number];

export type SourceKind = "rss" | "json" | "html_list";

export type CareerSource = {
  key: string;
  name: string;
  url: string;
  kind: SourceKind;
  parserKey: string | null;
  language: Language;
  trust: number;
  fetchOrder: number;
  isEnabled: boolean;
  platformMinAge: number | null;
  platformRequiresAdult: boolean | null;
  notes: string;
};

export type RawCareerItem = {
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
  platformMinAge: number | null;
  platformRequiresAdult: boolean | null;
};

export type SourceStatus = "ok" | "not_modified" | "failed" | "skipped";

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
  items: RawCareerItem[];
  sources: SourceReport[];
  skipped: number;
};

export type EnrichedCareer = {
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
  trust: number;
  opportunityType: CareerType;
  organisation: string | null;
  costType: CareerCost | null;
  isRemote: boolean | null;
  location: string | null;
  facts: EligibilityFacts;
  verdicts: GateVerdict[];
  eligibilityStatus: EligibilityStatus;
  score: number;
  breakdown: ScoreBreakdown;
  status: ItemModuleStatus;
  rejectionReason: string | null;
  tags: string[];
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
  items: EnrichedCareer[];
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

export type CareerRunOutcome = {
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

export const careerDetailSchema = z.object({
  itemId: z.string().uuid(),
  opportunityType: z.enum(CAREER_TYPES).nullable(),
  organisation: z.string().max(300).nullable(),
  eligibility: z.string().max(600).nullable(),
  deadline: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  costType: z.enum(CAREER_COSTS).nullable(),
  isRemote: z.boolean().nullable(),
  location: z.string().max(200).nullable(),
  minAge: z.number().int().min(13).max(99).nullable(),
  countryScope: z.string().max(200).nullable(),
  paymentMethods: z.array(z.string().max(40)).max(12),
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

export type CareerDetailInput = z.infer<typeof careerDetailSchema>;
export type CareerOwner = OwnerProfile;
