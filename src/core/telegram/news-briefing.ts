import {
  NEWS_GROUPS,
  NEWS_GROUP_LABELS,
  NEWS_TOPIC_GROUPS,
  NEWS_TOPIC_LABELS,
  NEWS_TOPIC_LIMIT,
  type NewsGroup,
  type NewsTopic,
} from "@/shared/types/news-topics";

import {
  groupHeading,
  heading,
  itemBlock,
  note,
  paragraph,
  topicHeading,
  type RenderBlock,
} from "./render";

type ClusterSnapshot = {
  storyKey?: string;
  rank?: number;
  category?: string;
  topic?: string | null;
  topicGroup?: string | null;
  headline?: string;
  headlineEn?: string | null;
  headlineNe?: string | null;
  summaryEn?: string | null;
  summaryNe?: string | null;
  publisher?: string | null;
  sourceUrl?: string | null;
  publishedAt?: string | null;
  score?: number;
  itemCount?: number;
  publishers?: string[];
  sources?: string[];
  leadItemId?: string | null;
  itemIds?: string[];
  ai?: {
    headlineEn?: string | null;
    headlineNe?: string | null;
    summaryEn?: string | null;
    summaryNe?: string | null;
  } | null;
};

type BriefPayload = {
  version?: number;
  clusters?: ClusterSnapshot[];
};

export type NewsDigestOptions = {
  /** Item ids already sent earlier today; their stories are skipped. */
  excludeItemIds?: readonly string[];
  /** Story keys already sent earlier today; skipped directly. */
  excludeStoryKeys?: readonly string[];
  /** Maximum stories shown per subtopic. Defaults to `NEWS_TOPIC_LIMIT` (5). */
  limitPerTopic?: number;
};

export type NewsDigest = {
  blocks: RenderBlock[];
  /** Stories actually shown (after suppression and per-subtopic cap). */
  storyCount: number;
  /** Lead item ids of the shown stories, in display order. */
  itemIds: string[];
};

function pickHeadline(cluster: ClusterSnapshot): string {
  return (
    cluster.ai?.headlineEn ??
    cluster.ai?.headlineNe ??
    cluster.headlineEn ??
    cluster.headlineNe ??
    cluster.headline ??
    "Untitled story"
  );
}

function pickSummary(cluster: ClusterSnapshot): string | null {
  const value =
    cluster.ai?.summaryEn ??
    cluster.ai?.summaryNe ??
    cluster.summaryEn ??
    cluster.summaryNe ??
    null;
  const trimmed = value?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : null;
}

function sourceNames(cluster: ClusterSnapshot): string[] {
  const list =
    cluster.sources && cluster.sources.length > 0
      ? cluster.sources
      : cluster.publishers && cluster.publishers.length > 0
        ? cluster.publishers
        : cluster.publisher
          ? [cluster.publisher]
          : [];
  return [...new Set(list.map((name) => name.trim()).filter((name) => name.length > 0))];
}

function storyBlock(cluster: ClusterSnapshot): RenderBlock {
  const lines: string[] = [];
  const summary = pickSummary(cluster);
  if (summary) lines.push(summary);
  const sources = sourceNames(cluster);
  if (sources.length > 0) lines.push(`Source: ${sources.join(", ")}`);
  return itemBlock({
    title: pickHeadline(cluster),
    url: cluster.sourceUrl ?? null,
    lines,
  });
}

function isV2Brief(brief: BriefPayload, clusters: readonly ClusterSnapshot[]): boolean {
  if (brief.version === 2) return true;
  if (typeof brief.version === "number" && brief.version < 2) return false;
  return clusters.some(
    (cluster) => typeof cluster.topicGroup === "string" || typeof cluster.topic === "string",
  );
}

function legacyDigest(clusters: readonly ClusterSnapshot[]): NewsDigest {
  const blocks: RenderBlock[] = [heading("Daily news digest")];
  if (clusters.length === 0) {
    blocks.push(paragraph("No stories were collected for this digest."));
    blocks.push(note("Source headlines are preserved verbatim; AI text is labelled separately where present."));
    return { blocks, storyCount: 0, itemIds: [] };
  }

  for (const cluster of clusters) {
    const headline = pickHeadline(cluster);
    const summary = pickSummary(cluster);
    const lines: string[] = [];
    if (summary) lines.push(summary);
    if (cluster.publisher) lines.push(cluster.publisher);
    if (cluster.publishedAt) lines.push(cluster.publishedAt.slice(0, 16).replace("T", " "));
    if (cluster.publishers && cluster.publishers.length > 1) {
      lines.push(`${cluster.publishers.length} outlets`);
    }
    blocks.push(
      itemBlock({
        title: headline,
        url: cluster.sourceUrl ?? null,
        lines,
      }),
    );
  }

  blocks.push(note("Source headlines are preserved verbatim; AI text is labelled separately where present."));
  return { blocks, storyCount: clusters.length, itemIds: [] };
}

function resolveGroup(cluster: ClusterSnapshot): NewsGroup {
  return cluster.topicGroup === "nepali" ? "nepali" : "international";
}

function resolveTopic(cluster: ClusterSnapshot, group: NewsGroup): NewsTopic {
  const allowed = NEWS_TOPIC_GROUPS[group];
  const topic = cluster.topic as NewsTopic | null | undefined;
  return topic && allowed.includes(topic) ? topic : "other";
}

/**
 * News digest renderer shared by delivery, `/latest news` and tests.
 *
 * Layout: big group heading, subtopic heading, then stories (linked headline,
 * short summary, source line). Empty groups and subtopics are skipped. Payload
 * version 1 briefs keep their original flat layout.
 */
export function buildNewsDigest(
  payload: unknown,
  options: NewsDigestOptions = {},
): NewsDigest {
  const brief = (payload ?? {}) as BriefPayload;
  const clusters = Array.isArray(brief.clusters) ? brief.clusters : [];

  if (!isV2Brief(brief, clusters)) {
    return legacyDigest(clusters);
  }

  const excludedItemIds = new Set(options.excludeItemIds ?? []);
  const excludedStoryKeys = new Set(options.excludeStoryKeys ?? []);
  const limitPerTopic = Math.max(1, options.limitPerTopic ?? NEWS_TOPIC_LIMIT);

  const visible = clusters.filter((cluster) => {
    if (cluster.storyKey && excludedStoryKeys.has(cluster.storyKey)) return false;
    const ids = cluster.itemIds ?? [];
    if (ids.some((id) => excludedItemIds.has(id))) return false;
    if (cluster.leadItemId && excludedItemIds.has(cluster.leadItemId)) return false;
    return true;
  });

  const byGroup = new Map<NewsGroup, Map<NewsTopic, ClusterSnapshot[]>>();
  for (const group of NEWS_GROUPS) byGroup.set(group, new Map());

  for (const cluster of visible) {
    const group = resolveGroup(cluster);
    const topic = resolveTopic(cluster, group);
    const topicMap = byGroup.get(group);
    if (!topicMap) continue;
    const list = topicMap.get(topic) ?? [];
    list.push(cluster);
    topicMap.set(topic, list);
  }

  const sortStories = (list: ClusterSnapshot[]): ClusterSnapshot[] =>
    [...list].sort(
      (a, b) =>
        (a.rank ?? Number.MAX_SAFE_INTEGER) - (b.rank ?? Number.MAX_SAFE_INTEGER) ||
        (a.storyKey ?? "").localeCompare(b.storyKey ?? ""),
    );

  const blocks: RenderBlock[] = [heading("Daily news digest")];
  const itemIds: string[] = [];
  let storyCount = 0;

  for (const group of NEWS_GROUPS) {
    const topicMap = byGroup.get(group);
    if (!topicMap) continue;

    const groupStories = NEWS_TOPIC_GROUPS[group].flatMap((topic) =>
      sortStories(topicMap.get(topic) ?? []).slice(0, limitPerTopic),
    );
    if (groupStories.length === 0) continue;

    blocks.push(groupHeading(NEWS_GROUP_LABELS[group]));
    for (const topic of NEWS_TOPIC_GROUPS[group]) {
      const stories = sortStories(topicMap.get(topic) ?? []).slice(0, limitPerTopic);
      if (stories.length === 0) continue;
      blocks.push(topicHeading(NEWS_TOPIC_LABELS[topic]));
      for (const story of stories) {
        blocks.push(storyBlock(story));
        storyCount += 1;
        const leadId = story.leadItemId ?? story.itemIds?.[0] ?? null;
        if (leadId) itemIds.push(leadId);
      }
    }
  }

  if (storyCount === 0) {
    blocks.push(paragraph("No new stories for this digest."));
  }
  blocks.push(note("Source headlines are preserved verbatim; AI text is labelled separately where present."));
  return { blocks, storyCount, itemIds };
}

/** Stable digest renderer shared by the news module and the delivery sweeper. */
export function buildNewsBlocks(payload: unknown, options: NewsDigestOptions = {}): RenderBlock[] {
  return buildNewsDigest(payload, options).blocks;
}
