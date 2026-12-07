import { heading, itemBlock, note, paragraph, type RenderBlock } from "./render";

type ClusterSnapshot = {
  storyKey?: string;
  rank?: number;
  category?: string;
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
  ai?: {
    headlineEn?: string | null;
    headlineNe?: string | null;
    summaryEn?: string | null;
    summaryNe?: string | null;
  } | null;
};

type BriefPayload = {
  clusters?: ClusterSnapshot[];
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
  return (
    cluster.ai?.summaryEn ??
    cluster.ai?.summaryNe ??
    cluster.summaryEn ??
    cluster.summaryNe ??
    null
  );
}

/** Stable digest renderer shared by the news module and the delivery sweeper. */
export function buildNewsBlocks(payload: unknown): RenderBlock[] {
  const brief = (payload ?? {}) as BriefPayload;
  const clusters = Array.isArray(brief.clusters) ? brief.clusters : [];

  const blocks: RenderBlock[] = [heading("Daily news digest")];

  if (clusters.length === 0) {
    blocks.push(paragraph("No stories were collected for this digest."));
    return blocks;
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
  return blocks;
}
