import { eligibilityStatus, evaluateEligibility, type EligibilityFacts, type OwnerProfile } from "@/core/eligibility";
import { canonicalizeUrl, dedupeCandidates, urlIdentity } from "@/core/research";
import { EARNING_SELECTION_LIMIT, selectBriefing, type SelectionCandidate } from "@/core/selection";
import { nepalDate } from "@/shared/utils/nepal-time";
import {
  scoreItem,
  type PriorityClass,
  type ScoreInput,
  type ScoreWeights,
} from "@/shared/utils/scoring";
import { collapseWhitespace, normalizeTitle } from "@/shared/utils/text";
import { ok, type Result } from "@/shared/types/result";
import type { EligibilityStatus } from "@/core/db";

import {
  EARNING_PRIORITY_ORDER,
  type Compensation,
  type EnrichedEarning,
  type EnrichCounts,
  type EnrichOutcome,
  type PayPeriod,
  type RawEarningItem,
} from "./contract";

/**
 * Deterministic enrichment: classify, extract, evaluate eligibility, score, rank.
 *
 * Everything in this file is pure — the clock, the owner profile and the raw
 * listings are arguments. No AI, no I/O, no environment. That is what makes the
 * ranking auditable: the same listings always produce the same verdicts and the
 * same order.
 *
 * Extraction is conservative by design. A compensation amount is recorded only
 * when the text states one with a currency next to it; a deadline only when the
 * text marks a date as a deadline; a country scope only when the text names one.
 * Missing information becomes `null` (and therefore `unknown` at the gate), never
 * a guess.
 */

/** How many opportunities one daily briefing may list. */
export const EARNING_DAILY_LIMIT = EARNING_SELECTION_LIMIT;
/** Lower bar for a listing whose details are missing but not contradicted. */
export const EARNING_MIN_SCORE = 20;

/** The module targets small paid work, so priority class matters more than trust. */
export const EARNING_WEIGHTS: ScoreWeights = {
  priority: 0.4,
  recency: 0.15,
  deadline: 0.1,
  compensation: 0.15,
  trust: 0.05,
  keywords: 0.1,
  remote: 0.05,
};

const MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

const CURRENCY_CODES = ["USD", "EUR", "GBP", "NPR", "INR", "AUD", "CAD"] as const;

const CURRENCY_SYMBOLS: readonly { pattern: RegExp; code: string }[] = [
  { pattern: /€/, code: "EUR" },
  { pattern: /£/, code: "GBP" },
  { pattern: /\$/, code: "USD" },
  { pattern: /रू|रु/, code: "NPR" },
  { pattern: /\bRs\.?\b|\bNrs?\.?\b/i, code: "NPR" },
];

const DEADLINE_CONTEXT =
  /\b(deadline|apply by|apply before|applications? (?:close|closed|due)|closes?|closing date|last date|due date|due by|submit by|expires?)\b/i;

const POSITIVE_KEYWORDS = [
  "remote",
  "worldwide",
  "anywhere",
  "nepal",
  "freelance",
  "junior",
  "entry level",
  "beginner",
  "part-time",
  "part time",
  "contract",
  "fixed price",
  "bug",
  "small",
  "quick",
  "gig",
  "bounty",
  "paid",
];

const PRIORITY_PATTERNS: readonly { priorityClass: PriorityClass; pattern: RegExp }[] = [
  {
    priorityClass: "coding_micro",
    pattern:
      /\b(bug ?fix|fix (?:a |the )?bugs?|small (?:coding|code|script|task)|quick fix|code review|refactor|hotfix|one[- ]off script|script fix|snippet)\b/i,
  },
  {
    priorityClass: "website_build",
    pattern:
      /\b(website|web site|landing page|webflow|wordpress|shopify|wix|squarespace|html\/css|static site|portfolio site|small business site)\b/i,
  },
  {
    priorityClass: "ai_automation",
    pattern:
      /\b(ai|llm|gpt|chatbot|automation|automate|zapier|make\.com|n8n|prompt|openai|agent|workflow automation)\b/i,
  },
  {
    priorityClass: "scraping",
    pattern:
      /\b(scrap(?:e|er|ing)|crawler|crawl|data extraction|extract data|data mining|web harvest|parser|spreadsheet data)\b/i,
  },
  {
    priorityClass: "testing_qa",
    pattern:
      /\b(qa|quality assurance|manual test(?:ing)?|test cases?|exploratory testing|bug bounty|usability test(?:ing)?|microtasks?)\b/i,
  },
  {
    priorityClass: "competition",
    pattern: /\b(hackathon|competition|contest|prize|challenge|leaderboard|datathon|jam)\b/i,
  },
];

const PROHIBITED_PATTERNS =
  /\b(mlm|multi[- ]level marketing|pyramid scheme|referral bonus|passive income|guaranteed (?:returns?|profit)|crypto yield|staking rewards|forex signals|investment plan|double your (?:money|investment)|ponzi)\b/i;

const APPLICATION_FEE_PATTERNS =
  /\b(?:application|registration|joining|membership|training|processing|release|withdrawal|clearance|refundable|verification|equipment|software|activation|onboarding|background[- ]check)\s+(?:fee|charge|cost|deposit|kit|payment)\b|\b(?:security|advance|upfront|initial)\s+(?:fee|deposit|payment)\b|\bpay\s+(?:a|an|the|us|upfront|first)\b|\bpay\s+(?:a\s+)?(?:fee|deposit|charge)\s+(?:to|before|for)\b|\bfee\s+to\s+apply\b|\bdeposit\s+required\b|\bpay\s+upfront\b|\bupfront\s+payment\b|\badvance\s+payment\b|\btraining\s+kit\s+(?:is\s+)?(?:required|needed|must\s+be\s+bought)\b/i;

/** Adult content, alcohol, gambling and nightlife work is not for a 17-year-old owner. */
const PROHIBITED_INDUSTRY_PATTERN =
  /\b(?:adult\s+(?:content|entertainment|services?|industry|webcam|chat)|porn(?:ography)?|onlyfans|escort(?:ing)?|camgirl|cam\s+model|strip(?:per|club|pers?)|nsfw|nude(?:s)?|sexual\s+content|gambling|casino|sportsbook|betting|bookmaker|nightclub|night\s+club|bartender|bar\s+staff|alcohol(?:ic)?|liquor|brewery|winery|distillery|tobacco|vape|vaping|cannabis|marijuana|dispensary)\b/i;

const DEGREE_REQUIRED_PATTERN =
  /\b(?:bachelor(?:'s|s)?(?:\s+degree)?|master(?:'s|s)\s+degree|master\s+degree|ph\.?\s?d\.?|doctorate|mba|bsc|msc|b\.?tech|m\.?tech|b\.e\.|m\.e\.|university\s+degree|college\s+degree|degree\s+in\s+[a-z]{2,}|degree\s+required|requires?\s+a\s+degree|must\s+(?:hold|have|possess)\s+a\s+degree)\b/i;

const EXPERIENCE_REQUIRED_PATTERN =
  /\b(?:[5-9]|1\d|20)\s*\+?\s*(?:-|–|—|to)?\s*(?:\d+\s*)?years?(?:'|’)?\s+(?:of\s+)?(?:professional\s+|relevant\s+|work\s+|industry\s+|full[- ]time\s+)?experience\b|\b(?:at\s+least|minimum(?:\s+of)?|min\.?)\s+(?:[5-9]|1\d|20)\s*\+?\s*years?\b|\b(?:five|six|seven|eight|nine|ten)\s+years?(?:\s+of)?\s+(?:professional\s+|relevant\s+|work\s+)?experience\b/i;

const CLEARANCE_PATTERN =
  /\b(?:security\s+clearance|clearance\s+required|active\s+clearance|top[- ]secret|ts\/sci|secret\s+clearance|polygraph)\b/i;

const WORK_AUTHORIZATION_PATTERN =
  /\b(?:work\s+authori[sz]ation|authori[sz]ed\s+to\s+work|eligible\s+to\s+work|right\s+to\s+work)\b[^.\n]{0,25}\b(?:required|needed|only)\b|\bmust\s+(?:be|have|hold|possess)\s+(?:legal\s+)?(?:work\s+authori[sz]ation|authori[sz]ed\s+to\s+work|eligible\s+to\s+work|right\s+to\s+work)\b/i;

const SCAM_PATTERNS: readonly RegExp[] = [
  /\b(?:send|share|provide|give|enter|submit|confirm)\b[^.\n]{0,40}\b(?:bank\s+(?:account\s+)?(?:details|number)|account\s+details|routing\s+number|card\s+details|credit\s+card\s+(?:number|details)?|debit\s+card|password|otp|one[- ]time\s+(?:code|password)|pin\s+code|ssn|social\s+security|seed\s+phrase|recovery\s+phrase|private\s+key|passport\s+copy|aadhaar\s+number|pan\s+number)\b/i,
  /\b(?:offer|give|send|share)\s+(?:us\s+)?(?:your\s+)?(?:bank|card|login|wallet)\s+(?:details|credentials|password|seed\s+phrase|recovery\s+phrase)\b/i,
  /\b(?:contact|apply|reach(?:\s+us)?|message(?:\s+us)?|dm|join|text)\b[^.\n]{0,40}\b(?:only\s+)?(?:on|via|through)\s+(?:telegram|whatsapp)\b/i,
  /\b(?:telegram|whatsapp)\s+only\b/i,
  /\b(?:pay|send|deposit|transfer|invest)\b[^.\n]{0,30}\b(?:in\s+)?(?:crypto(?:currency)?|usdt|bitcoin|btc|ethereum|eth|usdc)\b/i,
];

const ONSITE_PATTERN =
  /\b(?:on[- ]?site|in[- ]office|office[- ]based|work\s+from\s+(?:the\s+)?office|onsite\s+only)\b/i;
const REMOTE_SIGNAL_PATTERN = /\b(?:remote|work\s+from\s+home|worldwide|anywhere|distributed\s+team)\b/i;

/** Listings older than this many days are dropped as stale. */
export const MAX_LISTING_AGE_DAYS = 14;

const UNCOMPENSATED_PATTERNS =
  /\b(unpaid|no pay|without pay|not paid|volunteer(?:ing)? only|for free|equity only|revenue share only|commission only|internship unpaid)\b/i;

/**
 * Senior and management roles are not small paid work for this owner. The check
 * reads the title only, so a summary that mentions a "senior team" is not enough.
 */
const SENIORITY_PATTERN =
  /\b(senior|sr\.?|staff|principal|director|vice president|vp|chief|head of|architect|supervisor|(?:team|project|product|engineering|sales|account|marketing|operations|program|general)\s+manager)\b/i;

const ADULT_PATTERNS =
  /(?:\b(?:must be 18|18 years? (?:or older|or over|or above|and older|and over|and above|of age)|18 years? old|18 or (?:older|over|above)|aged 18|age 18|minimum age(?: of)? 18|at least 18|over 18|legal adult|adults? only|eighteen)\b|\b(?:18|21)\s*\+(?!\s*(?:\/|per\b|an?\s*(?:hour|hr)|hour|hr\b|k\b)))/i;

const MINOR_AGE_PATTERN =
  /\b(?:must be|minimum age(?: of)?|at least|aged?)\s*(1[3-9]|[2-9]\d)\b/i;

const AGE_PLUS_PATTERN =
  /\b(?:ages?\s*)?(1[3-9]|[2-9]\d)\s*(?:\+|plus|or (?:older|above|over)|and (?:older|up|above))\b/i;

const ADULT_PAYOUT_PATTERN =
  /\b(?:18\+? (?:to|required to) (?:receive|open|verify)|kyc (?:requires|needs) (?:18|adult)|adult bank account required)\b/i;

const GUARDIAN_PATTERN =
  /\b(parent(?:s|al)? (?:or guardian|consent|permission)|guardian (?:consent|required|account)|with a guardian)\b/i;

const NEPAL_PAYOUT_TOKENS: readonly { pattern: RegExp; method: string }[] = [
  { pattern: /\besewa\b/i, method: "esewa" },
  { pattern: /\bkhalti\b/i, method: "khalti" },
  { pattern: /\bime ?pay\b/i, method: "ime_pay" },
  { pattern: /\bconnect ?ips\b/i, method: "connect_ips" },
  { pattern: /\bpayoneer\b/i, method: "payoneer_np" },
  { pattern: /\bwise\b|\btransferwise\b/i, method: "wise_np" },
  { pattern: /\bgift ?cards?\b/i, method: "gift_card" },
  {
    pattern: /\bnepali bank\b|\bbank transfer (?:in|to) nepal\b|\blocal bank transfer\b|\bnepal bank\b/i,
    method: "bank_np",
  },
  { pattern: /\bpaypal\b/i, method: "paypal" },
  {
    pattern: /\bwire transfer\b|\bbank transfer\b|\bdirect deposit\b|\bbank deposit\b|\bach transfer\b/i,
    method: "bank_transfer",
  },
  { pattern: /\bcrypto|usdt|bitcoin|ethereum|usdc\b/i, method: "crypto" },
];

/**
 * Countries that commonly appear as an explicit restriction. A match needs
 * restriction wording ("US only", "must be based in the EU", "authorised to work
 * in Canada"); a bare country name is not enough.
 */
const RESTRICTED_COUNTRIES: readonly { scope: string; aliases: readonly string[] }[] = [
  { scope: "United States only", aliases: ["us", "usa", "u\\.s\\.", "united states", "america"] },
  { scope: "EU only", aliases: ["eu", "europe", "european union"] },
  { scope: "UK only", aliases: ["uk", "u\\.k\\.", "united kingdom", "britain"] },
  { scope: "Canada only", aliases: ["canada", "canadian"] },
  { scope: "Australia only", aliases: ["australia", "australian"] },
  { scope: "New Zealand only", aliases: ["new zealand"] },
  { scope: "India only", aliases: ["india", "indian"] },
  { scope: "Singapore only", aliases: ["singapore"] },
  { scope: "Japan only", aliases: ["japan", "japanese"] },
  { scope: "South Korea only", aliases: ["south korea", "korea"] },
  { scope: "China only", aliases: ["china", "chinese"] },
  { scope: "UAE only", aliases: ["uae", "u\\.a\\.e\\.", "united arab emirates"] },
  { scope: "Saudi Arabia only", aliases: ["saudi arabia", "saudi"] },
  { scope: "Qatar only", aliases: ["qatar"] },
  { scope: "Germany only", aliases: ["germany", "german"] },
  { scope: "France only", aliases: ["france", "french"] },
  { scope: "Spain only", aliases: ["spain", "spanish"] },
  { scope: "Italy only", aliases: ["italy", "italian"] },
  { scope: "Netherlands only", aliases: ["netherlands", "dutch"] },
  { scope: "Ireland only", aliases: ["ireland", "irish"] },
  { scope: "Sweden only", aliases: ["sweden", "swedish"] },
  { scope: "Norway only", aliases: ["norway", "norwegian"] },
  { scope: "Denmark only", aliases: ["denmark", "danish"] },
  { scope: "Finland only", aliases: ["finland", "finnish"] },
  { scope: "Switzerland only", aliases: ["switzerland", "swiss"] },
  { scope: "Poland only", aliases: ["poland", "polish"] },
  { scope: "Portugal only", aliases: ["portugal", "portuguese"] },
  { scope: "Romania only", aliases: ["romania", "romanian"] },
  { scope: "Ukraine only", aliases: ["ukraine", "ukrainian"] },
  { scope: "Turkey only", aliases: ["turkey", "türkiye", "turkish"] },
  { scope: "Israel only", aliases: ["israel", "israeli"] },
  { scope: "Mexico only", aliases: ["mexico", "mexican"] },
  { scope: "Argentina only", aliases: ["argentina", "argentinian"] },
  { scope: "Colombia only", aliases: ["colombia", "colombian"] },
  { scope: "Chile only", aliases: ["chile", "chilean"] },
  { scope: "Indonesia only", aliases: ["indonesia", "indonesian"] },
  { scope: "Malaysia only", aliases: ["malaysia", "malaysian"] },
  { scope: "Thailand only", aliases: ["thailand", "thai"] },
  { scope: "Vietnam only", aliases: ["vietnam", "vietnamese"] },
  { scope: "Bangladesh only", aliases: ["bangladesh", "bangladeshi"] },
  { scope: "Sri Lanka only", aliases: ["sri lanka", "sri lankan"] },
  { scope: "Philippines only", aliases: ["philippines", "filipino"] },
  { scope: "Pakistan only", aliases: ["pakistan", "pakistani"] },
  { scope: "Egypt only", aliases: ["egypt", "egyptian"] },
  { scope: "Nigeria only", aliases: ["nigeria", "nigerian"] },
  { scope: "Kenya only", aliases: ["kenya", "kenyan"] },
  { scope: "Brazil only", aliases: ["brazil", "brazilian"] },
  { scope: "South Africa only", aliases: ["south africa", "south african"] },
];

function restrictionPatterns(alias: string): RegExp[] {
  return [
    new RegExp(
      `\\b(?:${alias})(?:[ -](?:only|based|residents?|citizens?|nationals?|candidates?|applicants?|workers?|employees?|remote))\\b`,
      "i",
    ),
    new RegExp(
      `\\b(?:only|open to|available to|restricted to|hiring)\\b[^.\\n]{0,30}\\b(?:in|from|within|to)\\s+(?:the\\s+)?(?:${alias})\\b`,
      "i",
    ),
    new RegExp(
      `\\b(?:must|need to|required to|have to)\\b[^.\\n]{0,30}\\b(?:reside|live|be based|be located|be a resident|work)\\b[^.\\n]{0,20}\\b(?:in|from|within)\\s+(?:the\\s+)?(?:${alias})\\b`,
      "i",
    ),
    new RegExp(`\\b(?:eligible|authori[sz]ed|right)\\s+to\\s+work\\s+in\\s+(?:the\\s+)?(?:${alias})\\b`, "i"),
    new RegExp(`\\bwork\\s+authori[sz]ation\\s+(?:in|for)\\s+(?:the\\s+)?(?:${alias})\\b`, "i"),
    new RegExp(`\\b(?:must\\s+be\\s+(?:a\\s+)?|only\\s+)(?:citizens?|residents?|nationals?)\\s+of\\s+(?:the\\s+)?(?:${alias})\\b`, "i"),
    new RegExp(`\\b(?:citizens?|residents?|nationals?)\\s+of\\s+(?:the\\s+)?(?:${alias})\\s+only\\b`, "i"),
  ];
}

const COUNTRY_EXCLUSIONS: readonly { scope: string; patterns: readonly RegExp[] }[] =
  RESTRICTED_COUNTRIES.map((country) => ({
    scope: country.scope,
    patterns: country.aliases.flatMap(restrictionPatterns),
  }));

/**
 * Compensation extraction.
 *
 * A bare `$` is recorded as USD — the convention these feeds use — but no value is
 * ever converted, and a listing with no currency marker keeps `null`.
 */
export function parseCompensation(text: string): Compensation {
  const empty: Compensation = { min: null, max: null, currency: null, period: null };
  if (text.trim().length === 0) return empty;

  let code: string | null = null;
  let markerIndex = -1;

  for (const candidate of CURRENCY_CODES) {
    const match = new RegExp(`\\b${candidate}\\b`).exec(text);
    if (match) {
      code = candidate;
      markerIndex = match.index;
      break;
    }
  }

  if (code === null) {
    for (const symbol of CURRENCY_SYMBOLS) {
      const match = symbol.pattern.exec(text);
      if (match) {
        code = symbol.code;
        markerIndex = match.index;
        break;
      }
    }
  }

  if (code === null || markerIndex < 0) return empty;

  const windowStart = Math.max(0, markerIndex - 50);
  const window = text.slice(windowStart, Math.min(text.length, markerIndex + 90));

  type Amount = { value: number; start: number; end: number };
  const amounts: Amount[] = [];
  const pattern = /(\d{1,3}(?:[,\s]\d{3})+|\d+(?:\.\d+)?)\s*([kK])?/g;

  for (const match of window.matchAll(pattern)) {
    const raw = match[1] ?? "";
    const absoluteStart = (match.index ?? 0) + windowStart;
    const trailing = window.slice((match.index ?? 0) + match[0].length);
    if (/^\s*%/.test(trailing)) continue;

    let value = Number(raw.replace(/[,\s]/g, ""));
    if (!Number.isFinite(value)) continue;
    if (match[2]) value *= 1_000;
    if (value <= 0 || value > 10_000_000) continue;
    // A bare four-digit year is a date, not money.
    if (!match[2] && !/[.,]/.test(raw) && value >= 1990 && value <= 2100) continue;

    amounts.push({ value, start: absoluteStart, end: absoluteStart + match[0].length });
  }

  if (amounts.length === 0) return { ...empty, currency: code };

  const first = amounts[0];
  if (!first) return { ...empty, currency: code };

  const second = amounts[1];
  if (second) {
    const gap = window.slice(first.end - windowStart, second.start - windowStart);
    if (/^\s*(?:-|–|—|to|and)\s*$/i.test(gap)) {
      const low = Math.min(first.value, second.value);
      const high = Math.max(first.value, second.value);
      return { min: low, max: high, currency: code, period: parsePeriod(text) };
    }
  }

  // Single amount: the number closest to the currency marker.
  const closest = amounts.reduce((best, amount) =>
    Math.abs(amount.start - markerIndex) < Math.abs(best.start - markerIndex) ? amount : best,
  );

  return { min: closest.value, max: closest.value, currency: code, period: parsePeriod(text) };
}

export function parsePeriod(text: string): PayPeriod | null {
  if (/\b(?:per|an?|each|\/)\s*hour\b|\bhourly\b|\/\s*hr\b|\bper hr\b/i.test(text)) return "hour";
  if (/\b(?:per|an?|each|\/)\s*month\b|\bmonthly\b|\/\s*mo\b/i.test(text)) return "month";
  if (/\b(?:per|an?|each|\/)\s*year\b|\byearly\b|\bannual(?:ly)?\b|\bper annum\b/i.test(text)) return "year";
  if (/\b(?:per|a|the)\s*(?:project|task|gig)\b|\bfixed[- ](?:price|fee|rate)\b|\bproject[- ]based\b|\bbudget\b/i.test(text)) {
    return "project";
  }
  return null;
}

function isoDay(year: number, month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const stamp = new Date(Date.UTC(year, month - 1, day));
  if (
    stamp.getUTCFullYear() !== year ||
    stamp.getUTCMonth() !== month - 1 ||
    stamp.getUTCDate() !== day
  ) {
    return null;
  }
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function hasDeadlineContext(text: string, index: number): boolean {
  const before = text.slice(Math.max(0, index - 80), index);
  const after = text.slice(index, Math.min(text.length, index + 60));
  return DEADLINE_CONTEXT.test(before) || DEADLINE_CONTEXT.test(after);
}

/**
 * Deadline extraction. A date is only accepted when the surrounding text marks it
 * as a deadline ("Deadline: …", "apply by …", "closes …"); otherwise `null`.
 */
export function parseDeadline(text: string): string | null {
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
  for (const candidate of candidates) {
    if (hasDeadlineContext(text, candidate.index)) return candidate.date;
  }
  return null;
}

/** Priority class from the posting text. Order is the requirements' order. */
export function classifyPriority(text: string): PriorityClass {
  for (const pattern of PRIORITY_PATTERNS) {
    if (pattern.pattern.test(text)) return pattern.priorityClass;
  }
  return "other_paid";
}

export type RejectionInput = {
  text: string;
  /** Title only; used for the seniority check. */
  title?: string;
  pay: Compensation;
  deadline: string | null;
  todayKey: string;
  publishedAt?: string | null;
};

function isStale(publishedAt: string, todayKey: string): boolean {
  const published = Date.parse(publishedAt);
  const today = Date.parse(`${todayKey}T00:00:00.000Z`);
  if (!Number.isFinite(published) || !Number.isFinite(today)) return false;
  return today - published > MAX_LISTING_AGE_DAYS * 86_400_000;
}

/** Local rejection codes. Never a remote string. */
export function rejectionOf(input: RejectionInput): string | null {
  if (PROHIBITED_PATTERNS.test(input.text)) return "prohibited_scheme";
  if (PROHIBITED_INDUSTRY_PATTERN.test(input.text)) return "prohibited_industry";
  if (APPLICATION_FEE_PATTERNS.test(input.text)) return "application_fee_required";
  if (SCAM_PATTERNS.some((pattern) => pattern.test(input.text))) return "scam_request";
  if (input.title && SENIORITY_PATTERN.test(input.title)) return "seniority_mismatch";
  if (DEGREE_REQUIRED_PATTERN.test(input.text)) return "degree_required";
  if (EXPERIENCE_REQUIRED_PATTERN.test(input.text)) return "experience_required";
  if (CLEARANCE_PATTERN.test(input.text)) return "clearance_required";
  if (WORK_AUTHORIZATION_PATTERN.test(input.text)) return "work_authorization_required";
  if (ONSITE_PATTERN.test(input.text) && !REMOTE_SIGNAL_PATTERN.test(input.text)) return "onsite_only";
  if (input.pay.min === null && input.pay.max === null && UNCOMPENSATED_PATTERNS.test(input.text)) {
    return "uncompensated";
  }
  if (input.deadline !== null && input.deadline < input.todayKey) return "expired_deadline";
  if (input.publishedAt && isStale(input.publishedAt, input.todayKey)) return "stale_listing";
  return null;
}

function detectMinAge(text: string): number | null {
  if (ADULT_PATTERNS.test(text)) return 18;
  const match = MINOR_AGE_PATTERN.exec(text) ?? AGE_PLUS_PATTERN.exec(text);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) && value >= 13 && value <= 99 ? value : null;
}

function detectCountryScope(
  text: string,
  location?: string | null,
  locationIsRestriction?: boolean,
): string | null {
  const haystack = collapseWhitespace(`${text}. ${location ?? ""}`);

  for (const exclusion of COUNTRY_EXCLUSIONS) {
    if (exclusion.patterns.some((pattern) => pattern.test(haystack))) return exclusion.scope;
  }
  if (
    /\b(worldwide|world-wide|anywhere(?: in the world)?|work from anywhere|global(?:ly)? remote|remote (?:worldwide|global)|any country|all countries|international applicants)\b/i.test(
      haystack,
    )
  ) {
    return "worldwide";
  }
  if (/\b(nepal|nepali)\b/i.test(haystack)) return "Nepal";

  // A source that labels its location field as a restriction (for example
  // Himalayas' locationRestrictions) states who may apply, not where the office is.
  if (locationIsRestriction === true && location && location.trim().length > 0) {
    const cleaned = collapseWhitespace(location);
    if (/worldwide|anywhere|global/i.test(cleaned)) return "worldwide";
    if (/nepal/i.test(cleaned)) return "Nepal";
    if (/remote/i.test(cleaned)) return "remote";
    return `${cleaned} only`;
  }

  if (/\b(remote|work from home|distributed team|fully remote)\b/i.test(haystack)) return "remote";
  return null;
}

function detectPaymentMethods(text: string): string[] {
  const methods: string[] = [];
  for (const token of NEPAL_PAYOUT_TOKENS) {
    if (token.pattern.test(text) && !methods.includes(token.method)) methods.push(token.method);
  }
  return methods;
}

/**
 * The evidence the three gates read, taken from the posting and (where documented)
 * the platform's own terms. Nothing is assumed: a silent posting leaves the
 * relevant field `null`, which the gate reports as `unknown`.
 */
export function eligibilityFactsFor(input: {
  text: string;
  platformMinAge: number | null;
  platformRequiresAdult: boolean | null;
  location?: string | null;
  locationIsRestriction?: boolean;
}): EligibilityFacts {
  const guardianEvidence = GUARDIAN_PATTERN.test(input.text);
  const minAge = input.platformMinAge ?? detectMinAge(input.text);
  const requiresAge18 =
    input.platformRequiresAdult === true ||
    (input.platformMinAge !== null && input.platformMinAge >= 18) ||
    ADULT_PATTERNS.test(input.text);

  return {
    minAge,
    requiresAge18: requiresAge18 ? true : null,
    countryScope: detectCountryScope(input.text, input.location, input.locationIsRestriction),
    paymentMethods: detectPaymentMethods(input.text),
    payoutRequiresAdult: ADULT_PAYOUT_PATTERN.test(input.text) ? true : null,
    guardianAllowed: guardianEvidence ? true : null,
    guardianRequired: guardianEvidence ? true : null,
    manualReview: false,
  };
}

function countKeywordMatches(text: string): number {
  const lower = text.toLowerCase();
  let matches = 0;
  for (const keyword of POSITIVE_KEYWORDS) {
    if (lower.includes(keyword)) matches += 1;
  }
  return matches;
}

function detectRemote(text: string): boolean | null {
  if (/\b(on[- ]?site|in[- ]office|office[- ]based)\b/i.test(text)) return false;
  if (/\b(remote|work from home|distributed|anywhere)\b/i.test(text)) return true;
  return null;
}

function detectLocation(text: string): string | null {
  const match = /\b(?:location|based in|office in)\s*[:\-]?\s*([A-Z][A-Za-z .'-]{2,40})/.exec(text);
  const value = match?.[1]?.trim();
  return value && value.length > 1 ? value.slice(0, 120) : null;
}

export const ACTIONABLE_STATUSES: readonly EligibilityStatus[] = [
  "directly_eligible",
  "guardian_permitted",
];

export type EnrichInput = {
  items: readonly RawEarningItem[];
  owner: OwnerProfile;
  now: Date;
  limit?: number;
};

export function enrichCollected(input: EnrichInput): Result<EnrichOutcome> {
  const todayKey = nepalDate(input.now);
  const fetchedAt = input.now.toISOString();

  type Prepared = {
    raw: RawEarningItem;
    canonicalUrl: string;
    urlHash: string;
  };

  const prepared: Prepared[] = [];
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
      module: "earning" as const,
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

  const items: EnrichedEarningBuild[] = [];

  for (const group of groups) {
    counts.duplicates += Math.max(0, group.members.length - 1);

    const entry = group.primary.entry;
    const { raw } = entry;
    const text = collapseWhitespace(
      [raw.title, raw.summary, raw.tags.join(" "), raw.location ?? ""].join(". "),
    );
    const parsedPay = parseCompensation(text);
    const pay: Compensation =
      raw.payHint && (raw.payHint.min !== null || raw.payHint.max !== null)
        ? {
            min: raw.payHint.min,
            max: raw.payHint.max,
            currency: raw.payHint.currency ?? parsedPay.currency,
            period: raw.payHint.period ?? parsedPay.period,
          }
        : parsedPay;
    const deadline = parseDeadline(text);
    const priorityClass = classifyPriority(text);
    const facts = eligibilityFactsFor({
      text,
      platformMinAge: raw.platformMinAge,
      platformRequiresAdult: raw.platformRequiresAdult,
      location: raw.location ?? null,
      locationIsRestriction: raw.locationIsRestriction === true,
    });
    const verdicts = evaluateEligibility(facts, input.owner);
    const eligibility = eligibilityStatus(verdicts, { facts, owner: input.owner });
    const rejection = rejectionOf({
      text,
      title: raw.title,
      pay,
      deadline,
      todayKey,
      publishedAt: raw.publishedAt,
    });
    const status = rejection
      ? rejection === "expired_deadline" || rejection === "stale_listing"
        ? "expired"
        : "rejected"
      : "active";

    const scoreInput: Omit<ScoreInput, "now"> = {
      priorityClass,
      publishedAt: raw.publishedAt,
      deadline,
      payMax: pay.max,
      trust: raw.trust,
      keywordMatches: countKeywordMatches(text),
      isRemote: detectRemote(text) ?? undefined,
    };
    const scored = scoreItem({ ...scoreInput, now: input.now }, EARNING_WEIGHTS);

    items.push({
      identityKey: entry.urlHash,
      url: raw.url,
      canonicalUrl: entry.canonicalUrl,
      urlHash: entry.urlHash,
      title: raw.title,
      titleNorm: normalizeTitle(raw.title),
      summary: raw.summary,
      language: raw.language ?? "en",
      publishedAt: raw.publishedAt,
      fetchedAt,
      deadline,
      sourceKey: raw.sourceKey,
      sourceName: raw.sourceName,
      externalId: raw.externalId,
      trust: raw.trust,
      priorityClass,
      pay,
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

    if (rejection === "expired_deadline" || rejection === "stale_listing") counts.expired += 1;
    else if (rejection) counts.rejected += 1;
    if (eligibility === "needs_confirmation") counts.needsConfirmation += 1;
    if (eligibility === "manual_review") counts.manualReview += 1;
    if (eligibility === "ineligible") counts.ineligible += 1;
    if (status === "active" && ACTIONABLE_STATUSES.includes(eligibility)) counts.actionable += 1;
  }

  // Rank the actionable candidates with the shared selector, which applies the
  // quality bar and the daily limit and never pads the list.
  const candidates: SelectionCandidate<string>[] = items
    .filter((item) => item.status === "active")
    .map((item) => ({
      key: item.urlHash,
      module: "earning" as const,
      title: item.title,
      facts: item.facts,
      scoreInput: item.scoreInput,
      meta: item.urlHash,
    }));

  const selection = selectBriefing({
    candidates,
    owner: input.owner,
    now: input.now,
    limit: input.limit ?? EARNING_DAILY_LIMIT,
    minScore: EARNING_MIN_SCORE,
    weights: EARNING_WEIGHTS,
    // Most job feeds do not state a payout route or a country scope. Those
    // listings are shown with a "Needs confirmation" label instead of being
    // dropped; a listing that fails a gate is still excluded.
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
    const aRank = a.rank ?? Number.MAX_SAFE_INTEGER;
    const bRank = b.rank ?? Number.MAX_SAFE_INTEGER;
    if (aRank !== bRank) return aRank - bRank;
    if (b.score !== a.score) return b.score - a.score;
    return a.urlHash.localeCompare(b.urlHash);
  });

  for (const item of items) delete (item as { scoreInput?: unknown }).scoreInput;

  return ok({
    items: items as EnrichedEarning[],
    counts,
    notes: selection.data.notes,
  });
}

/** Internal shape: an enriched item plus the inputs the selector needs. */
type EnrichedEarningBuild = import("./contract").EnrichedEarning & {
  scoreInput: Omit<ScoreInput, "now">;
  rank?: number | null;
};

export type { EnrichedEarning } from "./contract";
export { EARNING_PRIORITY_ORDER };
