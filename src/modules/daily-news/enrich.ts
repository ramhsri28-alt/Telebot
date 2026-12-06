import type { Language, NewsCategory } from "@/core/db";
import { sha256Hex } from "@/shared/utils/hash";
import { collapseWhitespace, jaccardSimilarity, tokenize } from "@/shared/utils/text";

import { NEWS_CATEGORY_ORDER, rawNewsItemSchema, type RawNewsItem } from "./contract";

/**
 * Deterministic news enrichment: classify, de-duplicate, cluster, score and pick
 * one representative headline per story.
 *
 * Everything here is pure — the clock is an argument and nothing is fetched,
 * stored or generated. The same items in any order produce byte-identical
 * output, which is what makes the digest reproducible.
 *
 * The honesty rules that shape this file:
 *   - a cluster's headline is a headline an outlet actually published. Nothing
 *     is paraphrased, translated or completed;
 *   - a Nepali and an English headline are never compared by their words (they
 *     share no tokens), so cross-language merging only ever happens on an exact
 *     canonical URL. No translation is implied by a merge;
 *   - two stories are merged only on strong evidence: similar titles, a shared
 *     distinctive word, no conflicting figures and publication dates within two
 *     days. Common words alone are never enough;
 *   - Loksewa relevance is `null` unless a syllabus keyword appears in the
 *     headline of a Nepal story. A passing mention is not relevance.
 */

export const NEWS_CLUSTER_SIMILARITY = 0.6;
export const NEWS_CLUSTER_CONTAINMENT = 0.85;
export const NEWS_STORY_DATE_GAP_MS = 48 * 60 * 60 * 1000;
export const NEWS_RECENCY_HALF_LIFE_MS = 12 * 60 * 60 * 1000;
export const MAX_LOKSEWA_NOTE_LENGTH = 300;

const MIN_CLUSTER_TOKENS = 2;
const MAX_TITLE_TOKENS_FOR_SPECIFICITY = 8;

/** Words that are too common to prove two headlines are the same story. */
const STOPWORDS = new Set([
  "a",
  "an",
  "the",
  "and",
  "or",
  "but",
  "in",
  "on",
  "at",
  "to",
  "of",
  "for",
  "with",
  "by",
  "from",
  "as",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "has",
  "have",
  "had",
  "will",
  "would",
  "can",
  "could",
  "may",
  "might",
  "it",
  "its",
  "this",
  "that",
  "these",
  "those",
  "after",
  "before",
  "over",
  "under",
  "about",
  "into",
  "not",
  "no",
  "new",
  "says",
  "said",
  "amid",
  // Devanagari particles and light verbs: grammar, not subject matter.
  "मा",
  "को",
  "का",
  "की",
  "ले",
  "र",
  "तथा",
  "पनि",
  "छ",
  "छन्",
  "गर्ने",
  "भएको",
  "गरेको",
  "हुने",
  "लागि",
]);

type CategoryLexicon = {
  /** Distinctive terms: on their own they identify the section. */
  readonly strong: readonly string[];
  /** Supporting terms: they only add weight next to a strong signal. */
  readonly normal: readonly string[];
};

const CATEGORY_LEXICON: Record<NewsCategory, CategoryLexicon> = {
  nepal: {
    strong: [
      "nepal",
      "nepali",
      "kathmandu",
      "pokhara",
      "lalitpur",
      "bhaktapur",
      "biratnagar",
      "birgunj",
      "janakpur",
      "sudurpaschim",
      "karnali",
      "नेपाल",
      "नेपाली",
      "काठमाडौं",
      "काठमाडौँ",
      "पोखरा",
      "ललितपुर",
      "भक्तपुर",
      "विराटनगर",
      "वीरगन्ज",
      "जनकपुर",
      "सुदूरपश्चिम",
      "कर्णाली",
      "प्रदेश",
      "स्थानीय तह",
      "गाउँपालिका",
      "नगरपालिका",
    ],
    normal: [
      "himalaya",
      "everest",
      "sagarmatha",
      "terai",
      "madhesh",
      "bagmati",
      "gandaki",
      "koshi",
      "lumbini",
      "himal",
      "सगरमाथा",
      "तेराई",
      "मधेश",
      "बागमती",
      "गण्डकी",
      "कोशी",
      "लुम्बिनी",
    ],
  },
  world: {
    strong: [
      "united nations",
      "security council",
      "nato",
      "european union",
      "white house",
      "kremlin",
      "beijing",
      "moscow",
      "washington",
      "brussels",
      "gaza",
      "ukraine",
      "israel",
      "iran",
      "syria",
      "sudan",
      "myanmar",
      "afghanistan",
      "venezuela",
      "taiwan",
      "संयुक्त राष्ट्रसंघ",
      "सुरक्षा परिषद्",
      "युक्रेन",
      "गाजा",
      "इजरायल",
    ],
    normal: [
      "global",
      "international",
      "world",
      "foreign minister",
      "summit",
      "sanctions",
      "refugees",
      "ceasefire",
      "diplomatic",
      "अन्तर्राष्ट्रिय",
      "विश्व",
      "कूटनीतिक",
      "युद्धविराम",
    ],
  },
  technology: {
    strong: [
      "smartphone",
      "iphone",
      "android",
      "semiconductor",
      "microchip",
      "chip",
      "software",
      "cybersecurity",
      "cyberattack",
      "social media",
      "broadband",
      "5g",
      "data center",
      "operating system",
      "स्मार्टफोन",
      "चिप",
      "सफ्टवेयर",
      "साइबर",
      "इन्टरनेट",
      "मोबाइल",
    ],
    normal: [
      "tech",
      "technology",
      "app",
      "device",
      "hardware",
      "google",
      "apple",
      "microsoft",
      "meta",
      "gadget",
      "cloud computing",
      "robotics",
      "प्रविधि",
      "तथ्याङ्क",
    ],
  },
  ai: {
    strong: [
      "artificial intelligence",
      "machine learning",
      "deep learning",
      "large language model",
      "generative ai",
      "neural network",
      "chatbot",
      "openai",
      "chatgpt",
      "anthropic",
      "deepmind",
      "llm",
      "ai",
      "कृत्रिम बुद्धिमत्ता",
      "मेसिन लर्निङ",
    ],
    normal: [
      "algorithm",
      "dataset",
      "inference",
      "benchmark",
      "model training",
      "automation",
      "गुप्तचर",
      "एल्गोरिदम",
    ],
  },
  science: {
    strong: [
      "nasa",
      "spacex",
      "european space agency",
      "telescope",
      "quantum",
      "particle",
      "climate change",
      "biodiversity",
      "species",
      "genome",
      "crispr",
      "asteroid",
      "archaeology",
      "fossil",
      "vaccine",
      "उपग्रह",
      "अन्तरिक्ष",
      "जलवायु परिवर्तन",
      "खोप",
      "अनुसन्धान",
    ],
    normal: [
      "research",
      "study",
      "scientists",
      "experiment",
      "discovery",
      "climate",
      "ocean",
      "glacier",
      "physics",
      "chemistry",
      "biology",
      "medicine",
      "विज्ञान",
      "अध्ययन",
      "खोज",
    ],
  },
  business: {
    strong: [
      "stock market",
      "shares",
      "earnings",
      "revenue",
      "merger",
      "acquisition",
      "ipo",
      "budget",
      "inflation",
      "central bank",
      "interest rate",
      "tariff",
      "trade deficit",
      "gdp",
      "venture capital",
      "layoffs",
      "बजेट",
      "मुद्रास्फीति",
      "सेयर बजार",
      "व्यापार घाटा",
      "केन्द्रीय बैंक",
      "ब्याजदर",
    ],
    normal: [
      "business",
      "economy",
      "economic",
      "company",
      "market",
      "investor",
      "profit",
      "bank",
      "export",
      "import",
      "tourism",
      "अर्थतन्त्र",
      "व्यापार",
      "बजार",
      "कम्पनी",
      "लगानी",
    ],
  },
};

const LATIN_TERM = /^[a-z0-9 .&'-]+$/i;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Latin terms match whole words only (so `ai` cannot match inside `said`);
 * Devanagari terms match as substrings, because it is an agglutinating script
 * and `काठमाडौंमा` is still Kathmandu.
 */
function containsTerm(text: string, term: string): boolean {
  if (text.length === 0) return false;
  if (LATIN_TERM.test(term)) {
    const pattern = new RegExp(
      `(^|[^\\p{L}\\p{N}])${escapeRegExp(term)}($|[^\\p{L}\\p{N}])`,
      "iu",
    );
    return pattern.test(text);
  }
  return text.includes(term);
}

function categoryScore(category: NewsCategory, title: string, summary: string): number {
  const lexicon = CATEGORY_LEXICON[category];
  if (!lexicon) return 0;
  let score = 0;
  for (const term of lexicon.strong) {
    if (containsTerm(title, term)) score += 4;
    else if (containsTerm(summary, term)) score += 2;
  }
  for (const term of lexicon.normal) {
    if (containsTerm(title, term)) score += 2;
    else if (containsTerm(summary, term)) score += 1;
  }
  return score;
}

export type ClassifyInput = {
  title: string;
  summary?: string | null;
  categoryHint?: NewsCategory | null;
};

/**
 * Picks one of the six sections from a bilingual keyword lexicon. Ties go to the
 * outlet's own section (its RSS category / declared hint), and an item with no
 * keyword signal at all falls back to that hint, then to `world`. Nothing is
 * classified from the publisher name or the fetch time.
 */
export function classifyNewsCategory(input: ClassifyInput): NewsCategory {
  const title = collapseWhitespace(input.title);
  const summary = collapseWhitespace(input.summary ?? "");

  let best: NewsCategory | null = null;
  let bestScore = 0;

  for (const category of NEWS_CATEGORY_ORDER) {
    const score = categoryScore(category, title, summary);
    if (score > bestScore) {
      best = category;
      bestScore = score;
    }
  }

  if (best) return best;
  return input.categoryHint ?? "world";
}

type LoksewaTopic = {
  key: string;
  label: string;
  keywords: readonly string[];
};

/** Syllabus topics a Nepali headline can genuinely support. */
const LOKSEWA_TOPICS: readonly LoksewaTopic[] = [
  {
    key: "constitution",
    label: "Constitution and law",
    keywords: [
      "constitution",
      "constitutional",
      "fundamental rights",
      "संविधान",
      "संवैधानिक",
      "मौलिक हक",
    ],
  },
  {
    key: "public_administration",
    label: "Public administration",
    keywords: [
      "civil service",
      "public administration",
      "lok sewa",
      "loksewa",
      "निजामती",
      "लोकसेवा",
      "सार्वजनिक प्रशासन",
      "कर्मचारी समायोजन",
    ],
  },
  {
    key: "current_affairs_nepal",
    label: "Nepal current affairs",
    keywords: [
      "parliament",
      "supreme court",
      "election commission",
      "prime minister",
      "president",
      "संसद",
      "सर्वोच्च अदालत",
      "निर्वाचन आयोग",
      "प्रधानमन्त्री",
      "राष्ट्रपति",
      "मन्त्रिपरिषद्",
    ],
  },
  {
    key: "economics",
    label: "Economics and development",
    keywords: [
      "budget",
      "monetary policy",
      "inflation",
      "gdp",
      "remittance",
      "foreign exchange reserves",
      "बजेट",
      "मौद्रिक नीति",
      "मुद्रास्फीति",
      "रेमिट्यान्स",
      "विदेशी मुद्रा सञ्चिति",
      "कुल गार्हस्थ्य उत्पादन",
    ],
  },
  {
    key: "international_affairs",
    label: "International affairs",
    keywords: [
      "treaty",
      "united nations",
      "border agreement",
      "diplomatic",
      "सन्धि",
      "संयुक्त राष्ट्रसंघ",
      "सीमा समझदारी",
      "कूटनीतिक",
    ],
  },
  {
    key: "science_technology",
    label: "Science and technology",
    keywords: [
      "satellite",
      "space mission",
      "nuclear",
      "vaccine",
      "उपग्रह",
      "अन्तरिक्ष",
      "आणविक",
      "खोप",
    ],
  },
];

const NEPAL_CONTEXT_TERMS: readonly string[] = [
  "nepal",
  "nepali",
  "kathmandu",
  "pokhara",
  "lalitpur",
  "bhaktapur",
  "नेपाल",
  "नेपाली",
  "काठमाडौं",
  "काठमाडौँ",
  "पोखरा",
  "ललितपुर",
  "भक्तपुर",
];

export type LoksewaInput = {
  title: string;
  summary?: string | null;
  category: NewsCategory;
};

/**
 * Conservative Loksewa relevance.
 *
 * An item qualifies only when (a) the story is about Nepal — by section or by an
 * explicit Nepal place name — and (b) a syllabus keyword appears in the
 * headline itself. The returned note names the syllabus topic and quotes the
 * matched keyword, so it is traceable to the headline and states no fact of its
 * own. Everything else returns `null`: no padding, no "might be useful" note.
 */
export function loksewaRelevance(input: LoksewaInput): string | null {
  const title = collapseWhitespace(input.title);
  if (title.length === 0) return null;

  const context = `${title} ${collapseWhitespace(input.summary ?? "")}`;
  const isNepalStory =
    input.category === "nepal" ||
    NEPAL_CONTEXT_TERMS.some((term) => containsTerm(context, term));
  if (!isNepalStory) return null;

  for (const topic of LOKSEWA_TOPICS) {
    const keyword = topic.keywords.find((term) => containsTerm(title, term));
    if (!keyword) continue;

    const note = `Lok Sewa syllabus: ${topic.label} (headline mentions "${keyword}").`;
    return note.length > MAX_LOKSEWA_NOTE_LENGTH
      ? `${note.slice(0, MAX_LOKSEWA_NOTE_LENGTH - 1)}…`
      : note;
  }

  return null;
}

export type NewsScoreBreakdown = {
  trust: number;
  recency: number;
  content: number;
  corroboration: number;
};

export type NewsScore = {
  score: number;
  breakdown: NewsScoreBreakdown;
};

const CATEGORY_WEIGHT: Record<NewsCategory, number> = {
  nepal: 1,
  world: 0.9,
  ai: 0.95,
  technology: 0.85,
  science: 0.85,
  business: 0.8,
};

type ScoredMember = {
  trust: number;
  summary: string | null;
  title: string;
  publishedAt: string | null;
};

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function parseMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

/**
 * Relevance score, 0–100. Four transparent components:
 *   trust         — the outlet's configured prior, 0–100
 *   recency       — 12-hour half-life; a missing date is a neutral prior, not
 *                   `now`, so an undated item never looks fresh
 *   content       — section weight, whether the source gave a summary, and how
 *                   specific the headline is
 *   corroboration — how many distinct outlets carried the story
 */
export function scoreNews(
  member: ScoredMember,
  options: { category: NewsCategory; clusterSources: number; now: Date },
): NewsScore {
  const trust = clamp01(member.trust / 100);

  const published = parseMs(member.publishedAt);
  const recency =
    published === null
      ? 0.3
      : published >= options.now.getTime()
        ? 1
        : clamp01(Math.pow(0.5, (options.now.getTime() - published) / NEWS_RECENCY_HALF_LIFE_MS));

  const tokens = new Set(tokenize(member.title));
  const specificity = clamp01(tokens.size / MAX_TITLE_TOKENS_FOR_SPECIFICITY);
  const content = clamp01(
    0.55 * (CATEGORY_WEIGHT[options.category] ?? 0.8) +
      0.25 * (member.summary && member.summary.length > 0 ? 1 : 0) +
      0.2 * specificity,
  );

  const corroboration = clamp01((options.clusterSources - 1) / 3);

  const breakdown: NewsScoreBreakdown = { trust, recency, content, corroboration };
  const weighted =
    trust * 0.35 + recency * 0.3 + content * 0.2 + corroboration * 0.15;

  return { score: round1(clamp01(weighted) * 100), breakdown };
}

export type EnrichedNewsRecord = {
  /** sha256 of the canonical URL — the natural key `items.url_hash`. */
  itemKey: string;
  /** sha256 over the cluster's smallest member key — stable across runs. */
  storyKey: string;
  isClusterLead: boolean;
  category: NewsCategory;
  language: Language;
  /** Verbatim headline in the language the outlet published; the other is null. */
  headlineEn: string | null;
  headlineNe: string | null;
  summaryEn: string | null;
  summaryNe: string | null;
  publisher: string;
  sourceKey: string;
  sourceName: string;
  /** The link the outlet published — preserved for the reader. */
  sourceUrl: string;
  canonicalUrl: string;
  urlHash: string;
  publishedAt: string | null;
  loksewaRelevance: string | null;
  trust: number;
  score: number;
  scoreBreakdown: NewsScoreBreakdown;
  clusterSize: number;
  clusterSources: string[];
  clusterPublishedAt: string | null;
  rank: number;
  categoryHint: NewsCategory | null;
};

export type NewsClusterDraft = {
  storyKey: string;
  leadItemKey: string;
  /** The cluster's representative headline, exactly as its lead outlet wrote it. */
  headline: string;
  headlineLanguage: Language;
  category: NewsCategory;
  itemKeys: string[];
  publishers: string[];
  publishedAt: string | null;
  score: number;
  rank: number;
};

export type EnrichNewsStats = {
  input: number;
  invalid: number;
  /** Exact canonical-URL repeats dropped. */
  duplicates: number;
  /** Items folded into a cluster by title similarity rather than by URL. */
  titleDuplicates: number;
  clusters: number;
  records: number;
};

export type EnrichNewsOutcome = {
  records: EnrichedNewsRecord[];
  clusters: NewsClusterDraft[];
  stats: EnrichNewsStats;
};

export type EnrichNewsInput = {
  items: readonly RawNewsItem[];
  now: Date;
};

type WorkingCluster = {
  lead: RawNewsItem;
  members: RawNewsItem[];
};

function numbersIn(normalizedTitle: string): string[] {
  return [...new Set(normalizedTitle.match(/\d+/g) ?? [])].sort();
}

function isSignificantAnchor(token: string): boolean {
  if (STOPWORDS.has(token)) return false;
  if (/\d/.test(token)) return true;
  // Devanagari tokens are short by nature; Latin ones need three letters.
  return /[\u0900-\u097F]/.test(token) ? token.length >= 2 : token.length >= 3;
}

function containment(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const left = new Set(a);
  const right = new Set(b);
  let intersection = 0;
  for (const token of left) {
    if (right.has(token)) intersection += 1;
  }
  return intersection / Math.min(left.size, right.size);
}

/**
 * True only when the evidence says "one story, two outlets".
 *
 * Similar wording is necessary but not sufficient: the two headlines must also
 * agree on their figures, share at least one distinctive word (not "the",
 * "and", "says"), be written in the same script and be published within two
 * days. A missing date is unknown, not a day, so it never blocks a merge — but a
 * date that *conflicts* does.
 */
export function isSameStory(a: RawNewsItem, b: RawNewsItem): boolean {
  if (a.urlHash === b.urlHash) return true;
  if (a.canonicalUrl === b.canonicalUrl) return true;
  // Different scripts share no tokens; a merge there would be an assertion, not
  // a comparison. Cross-language copies only merge on an exact URL above.
  if (a.language !== b.language) return false;

  const leftMs = parseMs(a.publishedAt);
  const rightMs = parseMs(b.publishedAt);
  if (leftMs !== null && rightMs !== null && Math.abs(leftMs - rightMs) > NEWS_STORY_DATE_GAP_MS) {
    return false;
  }

  const left = tokenize(a.titleNorm);
  const right = tokenize(b.titleNorm);
  if (left.length < MIN_CLUSTER_TOKENS || right.length < MIN_CLUSTER_TOKENS) return false;

  const leftNumbers = numbersIn(a.titleNorm);
  const rightNumbers = numbersIn(b.titleNorm);
  if (
    leftNumbers.length > 0 &&
    rightNumbers.length > 0 &&
    leftNumbers.join("|") !== rightNumbers.join("|")
  ) {
    return false;
  }

  const leftSet = new Set(left);
  const shared = right.filter((token) => leftSet.has(token) && isSignificantAnchor(token));
  if (shared.length === 0) return false;

  if (jaccardSimilarity(left, right) < NEWS_CLUSTER_SIMILARITY) return false;
  return containment(left, right) >= NEWS_CLUSTER_CONTAINMENT;
}

/** Lead: highest trust, then the earliest publication, then the smallest hash. */
function compareLead(a: RawNewsItem, b: RawNewsItem): number {
  if (a.trust !== b.trust) return b.trust - a.trust;

  const leftMs = parseMs(a.publishedAt);
  const rightMs = parseMs(b.publishedAt);
  if (leftMs !== null && rightMs !== null && leftMs !== rightMs) return leftMs - rightMs;
  if (leftMs === null && rightMs !== null) return 1;
  if (leftMs !== null && rightMs === null) return -1;

  return a.urlHash.localeCompare(b.urlHash);
}

function uniqueSorted(values: Iterable<string>): string[] {
  return [...new Set(values)].sort((a, b) => a.localeCompare(b));
}

function pickBetterExact(a: RawNewsItem, b: RawNewsItem): RawNewsItem {
  if (a.trust !== b.trust) return a.trust > b.trust ? a : b;
  const aSummary = a.summary?.length ?? 0;
  const bSummary = b.summary?.length ?? 0;
  if (aSummary !== bSummary) return aSummary > bSummary ? a : b;
  return a.url <= b.url ? a : b;
}

function voteCategory(members: readonly RawNewsItem[], leadCategory: NewsCategory): NewsCategory {
  const counts = new Map<NewsCategory, number>();
  for (const member of members) {
    const category = classifyNewsCategory(member);
    counts.set(category, (counts.get(category) ?? 0) + 1);
  }

  let best = leadCategory;
  let bestCount = counts.get(leadCategory) ?? 0;
  for (const category of NEWS_CATEGORY_ORDER) {
    const count = counts.get(category) ?? 0;
    if (count > bestCount) {
      best = category;
      bestCount = count;
    }
  }
  return best;
}

function earliest(members: readonly RawNewsItem[]): string | null {
  let best: number | null = null;
  let value: string | null = null;
  for (const member of members) {
    const ms = parseMs(member.publishedAt);
    if (ms === null) continue;
    if (best === null || ms < best) {
      best = ms;
      value = member.publishedAt;
    }
  }
  return value;
}

export function enrichNews(input: EnrichNewsInput): EnrichNewsOutcome {
  const stats: EnrichNewsStats = {
    input: input.items.length,
    invalid: 0,
    duplicates: 0,
    titleDuplicates: 0,
    clusters: 0,
    records: 0,
  };

  // 1. Validate at the boundary. A malformed item is dropped and counted; it
  //    never reaches classification or scoring.
  const valid: RawNewsItem[] = [];
  for (const candidate of input.items) {
    const parsed = rawNewsItemSchema.safeParse(candidate);
    if (!parsed.success) {
      stats.invalid += 1;
      continue;
    }
    valid.push(parsed.data);
  }

  // 2. Deterministic starting order: identity, then the published link. Input
  //    order cannot influence clustering, the lead or the ranking.
  valid.sort((a, b) => a.urlHash.localeCompare(b.urlHash) || a.url.localeCompare(b.url));

  // 3. Exact duplicates: one canonical URL is one item. The best copy wins
  //    (highest trust, then the longer source description).
  const unique: RawNewsItem[] = [];
  for (const item of valid) {
    const previous = unique[unique.length - 1];
    if (previous && previous.urlHash === item.urlHash) {
      unique[unique.length - 1] = pickBetterExact(previous, item);
      stats.duplicates += 1;
      continue;
    }
    unique.push(item);
  }

  // 4. Cluster by the strict same-story predicate. Comparisons are against the
  //    cluster lead, which is enough because the input is already ordered, and
  //    it keeps the result transitive and repeatable.
  const clusters: WorkingCluster[] = [];
  for (const item of unique) {
    const existing = clusters.find((cluster) => isSameStory(cluster.lead, item));
    if (existing) {
      existing.members.push(item);
      stats.titleDuplicates += 1;
      continue;
    }
    clusters.push({ lead: item, members: [item] });
  }

  // 5. Build one record per item, with the cluster's representative lead.
  type PendingCluster = {
    draft: NewsClusterDraft;
    records: EnrichedNewsRecord[];
    score: number;
  };
  const pending: PendingCluster[] = [];

  for (const cluster of clusters) {
    const sortedMembers = [...cluster.members].sort(compareLead);
    const lead = sortedMembers[0];
    if (!lead) continue;

    const category = voteCategory(sortedMembers, classifyNewsCategory(lead));
    const publishers = uniqueSorted(sortedMembers.map((member) => member.publisher));
    const publishedAt = earliest(sortedMembers);
    const storyKey = sha256Hex(
      `news-story:${[...sortedMembers].map((member) => member.urlHash).sort()[0] ?? lead.urlHash}`,
    );

    const records: EnrichedNewsRecord[] = [];
    let clusterScore = 0;

    sortedMembers.forEach((member, index) => {
      const isNe = member.language === "ne";
      const scored = scoreNews(
        {
          trust: member.trust,
          summary: member.summary,
          title: member.title,
          publishedAt: member.publishedAt,
        },
        { category, clusterSources: publishers.length, now: input.now },
      );
      if (scored.score > clusterScore) clusterScore = scored.score;

      records.push({
        itemKey: member.urlHash,
        storyKey,
        isClusterLead: index === 0,
        category,
        language: member.language,
        // `other`-language text goes in the English slot below; its honest label
        // stays in `language`, and no translation is claimed.
        headlineEn: isNe ? null : member.title,
        headlineNe: isNe ? member.title : null,
        summaryEn: isNe ? null : member.summary,
        summaryNe: isNe ? member.summary : null,
        publisher: member.publisher,
        sourceKey: member.sourceKey,
        sourceName: member.sourceName,
        sourceUrl: member.url,
        canonicalUrl: member.canonicalUrl,
        urlHash: member.urlHash,
        publishedAt: member.publishedAt,
        loksewaRelevance: loksewaRelevance({
          title: member.title,
          summary: member.summary,
          category,
        }),
        trust: member.trust,
        score: scored.score,
        scoreBreakdown: scored.breakdown,
        clusterSize: sortedMembers.length,
        clusterSources: publishers,
        clusterPublishedAt: publishedAt,
        rank: 0,
        categoryHint: member.categoryHint,
      });
    });

    pending.push({
      draft: {
        storyKey,
        leadItemKey: lead.urlHash,
        headline: lead.title,
        headlineLanguage: lead.language,
        category,
        itemKeys: sortedMembers.map((member) => member.urlHash),
        publishers,
        publishedAt,
        score: clusterScore,
        rank: 0,
      },
      records,
      score: clusterScore,
    });
  }

  // 6. Rank clusters: score desc, then freshest, then smallest story key. Ties
  //    never depend on input order.
  pending.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;

    const leftMs = parseMs(a.draft.publishedAt);
    const rightMs = parseMs(b.draft.publishedAt);
    if (leftMs !== null && rightMs !== null && leftMs !== rightMs) return rightMs - leftMs;
    if (leftMs === null && rightMs !== null) return 1;
    if (leftMs !== null && rightMs === null) return -1;

    return a.draft.storyKey.localeCompare(b.draft.storyKey);
  });

  const records: EnrichedNewsRecord[] = [];
  const clusterDrafts: NewsClusterDraft[] = [];

  pending.forEach((entry, index) => {
    const rank = index + 1;
    clusterDrafts.push({ ...entry.draft, rank });
    for (const record of entry.records) records.push({ ...record, rank });
  });

  stats.clusters = clusterDrafts.length;
  stats.records = records.length;

  return { records, clusters: clusterDrafts, stats };
}
