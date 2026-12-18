/**
 * News digest grouping: two big groups, each with fixed subtopics.
 *
 * Kept in `shared` so the deterministic classifier (module layer) and the
 * Telegram renderer (core layer) use the same labels and ordering without
 * importing each other. `other` is always present so no story is dropped.
 */

export const NEWS_GROUPS = ["nepali", "international"] as const;
export type NewsGroup = (typeof NEWS_GROUPS)[number];

export const NEWS_GROUP_LABELS: Record<NewsGroup, string> = {
  nepali: "NEPALI NEWS",
  international: "INTERNATIONAL NEWS",
};

export const NEWS_TOPICS = [
  "business",
  "sports",
  "health",
  "politics",
  "education",
  "war",
  "ai_tech",
  "other",
] as const;
export type NewsTopic = (typeof NEWS_TOPICS)[number];

export const NEWS_TOPIC_LABELS: Record<NewsTopic, string> = {
  business: "Business",
  sports: "Sports",
  health: "Health",
  politics: "Politics",
  education: "Education",
  war: "War",
  ai_tech: "AI and Tech",
  other: "Other",
};

/**
 * Digest order inside each group. `other` is last in both groups. A topic that
 * is not listed for a group falls back to `other`.
 */
export const NEWS_TOPIC_GROUPS: Record<NewsGroup, readonly NewsTopic[]> = {
  nepali: ["business", "politics", "sports", "health", "ai_tech", "education", "other"],
  international: ["business", "sports", "war", "ai_tech", "health", "politics", "other"],
};

/** Maximum stories shown for one subtopic in one digest. Stored items are never dropped. */
export const NEWS_TOPIC_LIMIT = 5;
