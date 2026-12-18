import type { Language, NewsCategory } from "@/core/db";
import {
  NEWS_TOPIC_GROUPS,
  type NewsGroup,
  type NewsTopic,
} from "@/shared/types/news-topics";
import { collapseWhitespace } from "@/shared/utils/text";

import { NEWS_SOURCE_BY_KEY } from "./sources";

/**
 * Deterministic news topic classification.
 *
 * The old six-value `category` stays in place for ranking and AI compatibility.
 * This separate, broader `topic` map is what the digest groups by:
 *   - group: a story from a Nepali source or in Nepali goes to NEPALI NEWS;
 *     every other story goes to INTERNATIONAL NEWS;
 *   - subtopic: picked from a bilingual keyword lexicon inside the group.
 *
 * Ranking rules (owner defaults): a specific subtopic wins over `other`, and a
 * tie keeps the earlier subtopic in the group order. A story with no keyword
 * signal falls back to the outlet's section hint when it maps to an allowed
 * subtopic, then to `other`. Nothing is dropped.
 */

type TopicLexicon = {
  readonly strong: readonly string[];
  readonly normal: readonly string[];
};

const TOPIC_LEXICON: Record<Exclude<NewsTopic, "other">, TopicLexicon> = {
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
  sports: {
    strong: [
      "cricket",
      "football",
      "soccer",
      "volleyball",
      "basketball",
      "badminton",
      "athletics",
      "olympic",
      "olympics",
      "world cup",
      "championship",
      "tournament",
      "wicket",
      "fifa",
      "icc",
      "क्रिकेट",
      "फुटबल",
      "भलिबल",
      "बास्केटबल",
      "ब्याडमिन्टन",
      "ओलम्पिक",
      "विश्वकप",
      "प्रतियोगिता",
      "खेलकुद",
    ],
    normal: [
      "match",
      "final",
      "semifinal",
      "team",
      "player",
      "coach",
      "captain",
      "goal",
      "run",
      "league",
      "stadium",
      "खेल",
      "टिम",
      "खेलाडी",
      "प्रशिक्षक",
      "कप्तान",
      "गोल",
      "स्टेडियम",
    ],
  },
  health: {
    strong: [
      "hospital",
      "doctor",
      "dengue",
      "outbreak",
      "epidemic",
      "pandemic",
      "vaccine",
      "vaccination",
      "cancer",
      "diabetes",
      "malaria",
      "tuberculosis",
      "mental health",
      "world health organization",
      "अस्पताल",
      "चिकित्सक",
      "डेंगु",
      "महामारी",
      "खोप",
      "क्यान्सर",
      "मधुमेह",
      "मलेरिया",
      "क्षयरोग",
      "मानसिक स्वास्थ्य",
    ],
    normal: [
      "health",
      "disease",
      "virus",
      "medicine",
      "patient",
      "treatment",
      "nutrition",
      "स्वास्थ्य",
      "रोग",
      "भाइरस",
      "औषधि",
      "बिरामी",
      "उपचार",
      "पोषण",
    ],
  },
  politics: {
    strong: [
      "parliament",
      "prime minister",
      "president",
      "minister",
      "election",
      "constitution",
      "supreme court",
      "local government",
      "loksabha",
      "राष्ट्रिय सभा",
      "प्रतिनिधि सभा",
      "संसद",
      "प्रधानमन्त्री",
      "राष्ट्रपति",
      "मन्त्री",
      "निर्वाचन",
      "संविधान",
      "सर्वोच्च अदालत",
      "स्थानीय सरकार",
    ],
    normal: [
      "government",
      "politics",
      "political",
      "party",
      "protest",
      "court",
      "municipality",
      "ward",
      "सरकार",
      "राजनीति",
      "दल",
      "आन्दोलन",
      "अदालत",
      "नगरपालिका",
      "वडा",
    ],
  },
  education: {
    strong: [
      "university",
      "college",
      "school",
      "student",
      "exam",
      "examination",
      "curriculum",
      "scholarship",
      "see result",
      "विश्वविद्यालय",
      "कलेज",
      "विद्यालय",
      "विद्यार्थी",
      "परिक्षा",
      "परीक्षा",
      "पाठ्यक्रम",
      "छात्रवृत्ति",
      "नतिजा",
    ],
    normal: [
      "education",
      "teacher",
      "class",
      "admission",
      "degree",
      "शिक्षा",
      "शिक्षक",
      "कक्षा",
      "भर्ना",
      "डिग्री",
    ],
  },
  war: {
    strong: [
      "war",
      "ceasefire",
      "airstrike",
      "air strike",
      "missile",
      "invasion",
      "troops",
      "hostage",
      "gaza",
      "ukraine",
      "israel",
      "hamas",
      "russia",
      "युद्ध",
      "युद्धविराम",
      "गोलाबारी",
      "आक्रमण",
      "क्षेप्यास्त्र",
      "बन्धक",
      "गाजा",
      "युक्रेन",
      "इजरायल",
      "हमास",
      "रुस",
    ],
    normal: [
      "military",
      "army",
      "conflict",
      "attack",
      "soldier",
      "bomb",
      "defence",
      "defense",
      "सेना",
      "सैनिक",
      "द्वन्द्व",
      "हमला",
      "बम",
      "रक्षा",
    ],
  },
  ai_tech: {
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
      "कृत्रिम बुद्धिमत्ता",
      "मेसिन लर्निङ",
      "स्मार्टफोन",
      "चिप",
      "सफ्टवेयर",
      "साइबर",
      "इन्टरनेट",
      "मोबाइल",
    ],
    normal: [
      "algorithm",
      "dataset",
      "inference",
      "benchmark",
      "automation",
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
      "एल्गोरिदम",
      "प्रविधि",
      "तथ्याङ्क",
    ],
  },
};

const LATIN_TERM = /^[a-z0-9 .&'-]+$/i;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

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

function topicScore(topic: Exclude<NewsTopic, "other">, title: string, summary: string): number {
  const lexicon = TOPIC_LEXICON[topic];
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

function topicFromCategoryHint(
  hint: NewsCategory | null | undefined,
  group: NewsGroup,
): NewsTopic {
  const allowed = NEWS_TOPIC_GROUPS[group];
  const mapped: NewsTopic | null =
    hint === "business" ? "business" : hint === "ai" || hint === "technology" ? "ai_tech" : null;
  if (mapped && allowed.includes(mapped)) return mapped;
  return "other";
}

export type TopicInput = {
  title: string;
  summary?: string | null;
  group: NewsGroup;
  categoryHint?: NewsCategory | null;
};

/**
 * Picks a subtopic inside the given group. `other` is never scored, so it only
 * wins when no specific keyword matched. Ties keep the earlier group order.
 */
export function classifyNewsTopic(input: TopicInput): NewsTopic {
  const title = collapseWhitespace(input.title);
  const summary = collapseWhitespace(input.summary ?? "");

  let best: NewsTopic | null = null;
  let bestScore = 0;

  for (const topic of NEWS_TOPIC_GROUPS[input.group]) {
    if (topic === "other") continue;
    const score = topicScore(topic, title, summary);
    if (score > bestScore) {
      best = topic;
      bestScore = score;
    }
  }

  if (best) return best;
  return topicFromCategoryHint(input.categoryHint, input.group);
}

export type GroupMember = {
  language: Language;
  categoryHint: NewsCategory | null;
  sourceKey: string;
};

/**
 * A story belongs to NEPALI NEWS when any member is written in Nepali or comes
 * from a declared Nepali source. Everything else is INTERNATIONAL NEWS.
 */
export function isNepaliNewsMember(member: GroupMember): boolean {
  if (member.language === "ne") return true;
  if (member.categoryHint === "nepal") return true;
  const declared = NEWS_SOURCE_BY_KEY.get(member.sourceKey);
  return declared?.language === "ne" || declared?.categoryHint === "nepal";
}

export function newsGroupForMembers(members: readonly GroupMember[]): NewsGroup {
  return members.some(isNepaliNewsMember) ? "nepali" : "international";
}

/**
 * Majority vote across a cluster's members, with the lead's topic winning ties.
 * Only subtopics allowed in the group can win.
 */
export function voteNewsTopic(
  members: readonly (GroupMember & { title: string; summary?: string | null })[],
  group: NewsGroup,
  leadTitle: string,
  leadSummary: string | null,
  leadHint: NewsCategory | null,
): NewsTopic {
  const leadTopic = classifyNewsTopic({
    title: leadTitle,
    summary: leadSummary,
    group,
    categoryHint: leadHint,
  });
  if (members.length === 0) return leadTopic;

  const counts = new Map<NewsTopic, number>();
  for (const member of members) {
    const topic = classifyNewsTopic({
      title: member.title,
      summary: member.summary,
      group,
      categoryHint: member.categoryHint,
    });
    counts.set(topic, (counts.get(topic) ?? 0) + 1);
  }

  let best = leadTopic;
  let bestCount = counts.get(leadTopic) ?? 0;
  for (const topic of NEWS_TOPIC_GROUPS[group]) {
    const count = counts.get(topic) ?? 0;
    if (count > bestCount) {
      best = topic;
      bestCount = count;
    }
  }
  return best;
}
