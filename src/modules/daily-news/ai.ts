import type { AiGateway } from "@/core/ai-gateway";
import type { NewsCategory } from "@/core/db";
import { collapseWhitespace } from "@/shared/utils/text";

import {
  NEWS_AI_PROMPT_VERSION,
  NEWS_AI_TASK,
  NEWS_AI_SYSTEM_PROMPT,
  buildNewsAiUserPrompt,
  devanagariShare,
  newsAiResponseSchema,
  type NewsAiResponse,
} from "./ai-prompt";
import { NEWS_MODULE } from "./contract";
import type { EnrichedNewsRecord } from "./enrich";

/**
 * Optional AI enrichment.
 *
 * What it may add: an English and a Nepali headline translation, a short summary
 * in each language, a second opinion on the section, and a Lok Sewa relevance
 * note. What it may never do is change the record: the overlay is returned
 * alongside the deterministic result and stored in separate `*_ai` columns, so
 * the outlet's own words survive untouched and a reader can always tell which
 * text a model wrote.
 *
 * Failure is a normal outcome, not an error:
 *   - no gateway, disabled gateway, missing key, spent budget, timeout, rate
 *     limit, unauthorised, invalid JSON, invalid schema → that item simply has no
 *     overlay;
 *   - one failing item never stops the next one, and this function never throws,
 *     so collection, deterministic enrichment and persistence continue exactly
 *     as they would without AI.
 *
 * Scope: only the lead item of each cluster is enriched, because the digest shows
 * one representative entry per story. That also keeps a run inside the daily call
 * budget (`AI_MAX_CALLS_PER_DAY`), which the gateway enforces.
 */

export const NEWS_AI_MAX_ITEMS = 10;
/** A URL in the output must be one the caller already supplied. */
const URL_PATTERN = /https?:\/\/[^\s<>"')\]]+/gi;

export type AiNewsOverlay = {
  headlineEn: string | null;
  headlineNe: string | null;
  summaryEn: string | null;
  summaryNe: string | null;
  /** A model's second opinion; the deterministic `category` is still authoritative. */
  category: NewsCategory | null;
  loksewaRelevance: string | null;
  provider: string;
  model: string;
  promptVersion: string;
};

export type AiNewsReason = { code: string; count: number };

export type AiNewsStats = {
  /** Cluster leads that could have been enriched. */
  candidates: number;
  /** Leads actually sent to the gateway (bounded by `maxItems`). */
  requested: number;
  /** Leads with a usable overlay. */
  enriched: number;
  /** Leads the gateway answered with the deterministic path. */
  fallbacks: number;
  /** Leads whose output was rejected by this module's own checks. */
  rejected: number;
  /** Safe reason codes, most frequent first. */
  reasons: AiNewsReason[];
};

export type AiNewsOutcome = {
  overlays: Map<string, AiNewsOverlay>;
  stats: AiNewsStats;
};

export type AiNewsInput = {
  records: readonly EnrichedNewsRecord[];
  gateway: AiGateway;
  /** Cap on model calls in one run. Defaults to `NEWS_AI_MAX_ITEMS`. */
  maxItems?: number;
};

function bump(counts: Map<string, number>, code: string): void {
  counts.set(code, (counts.get(code) ?? 0) + 1);
}

/**
 * One candidate per story: its lead item, in digest ranking order. Stable for a
 * given enrichment outcome, so two runs call the model about the same stories.
 */
export function selectAiCandidates(
  records: readonly EnrichedNewsRecord[],
  maxItems: number = NEWS_AI_MAX_ITEMS,
): EnrichedNewsRecord[] {
  const byStory = new Map<string, EnrichedNewsRecord>();
  for (const record of records) {
    if (!record.isClusterLead) continue;
    if (!byStory.has(record.storyKey)) byStory.set(record.storyKey, record);
  }

  return [...byStory.values()]
    .sort((a, b) => a.rank - b.rank || a.itemKey.localeCompare(b.itemKey))
    .slice(0, Math.max(0, maxItems));
}

/** The language the headline was written in, for the prompt and the checks. */
function sourceHeadline(record: EnrichedNewsRecord): { text: string; language: string } {
  if (record.headlineNe) return { text: record.headlineNe, language: "ne" };
  if (record.headlineEn) return { text: record.headlineEn, language: "en" };
  return { text: "", language: record.language };
}

function sourceSummary(record: EnrichedNewsRecord): string | null {
  const value = record.summaryEn ?? record.summaryNe;
  return value && value.length > 0 ? value : null;
}

/** Any URL in the output must be one the caller supplied; no new links. */
function hasForeignUrl(text: string, allowed: readonly string[]): boolean {
  const found = text.match(URL_PATTERN);
  if (!found) return false;
  const normalised = allowed.map((url) => url.replace(/\/+$/, "").toLowerCase());
  return found.some((url) => {
    const candidate = url.replace(/[.,;:]+$/, "").replace(/\/+$/, "").toLowerCase();
    return !normalised.some((allowedUrl) => candidate === allowedUrl);
  });
}

function clean(value: string | null): string | null {
  if (value === null) return null;
  const text = collapseWhitespace(value);
  return text.length > 0 ? text : null;
}

/**
 * Decide whether a model answer is safe to store for this item.
 *
 * Rejections are deliberately blunt: one invented URL discards the whole answer,
 * because a model that links somewhere new has stopped summarising. Weaker
 * problems are narrowed instead of rejected — a "Nepali" headline written in
 * Latin script is dropped (transliteration is not translation), and summaries are
 * dropped when the outlet published no description to summarise.
 */
export function sanitiseNewsAiResponse(
  response: NewsAiResponse,
  record: EnrichedNewsRecord,
): Omit<AiNewsOverlay, "provider" | "model" | "promptVersion"> | null {
  const texts = [
    response.headline_en,
    response.headline_ne,
    response.summary_en,
    response.summary_ne,
    response.loksewa_relevance,
  ].filter((value): value is string => typeof value === "string" && value.length > 0);

  if (hasForeignUrl(texts.join(" "), [record.sourceUrl, record.canonicalUrl])) {
    return null;
  }

  let headlineEn = clean(response.headline_en ?? null);
  let headlineNe = clean(response.headline_ne ?? null);
  let summaryEn = clean(response.summary_en ?? null);
  let summaryNe = clean(response.summary_ne ?? null);
  const loksewaRelevance = clean(response.loksewa_relevance ?? null);

  // Language honesty: Devanagari for Nepali, Latin for English. A field in the
  // wrong script is dropped, never "fixed" by relabelling it.
  if (headlineNe && devanagariShare(headlineNe) < 0.5) headlineNe = null;
  if (summaryNe && devanagariShare(summaryNe) < 0.5) summaryNe = null;
  if (headlineEn && devanagariShare(headlineEn) > 0.5) headlineEn = null;
  if (summaryEn && devanagariShare(summaryEn) > 0.5) summaryEn = null;

  // A summary needs something to summarise: the outlet's own description.
  if (sourceSummary(record) === null) {
    summaryEn = null;
    summaryNe = null;
  }

  // A "translation" identical to the original is not a translation.
  const original = sourceHeadline(record);
  if (original.language === "en" && headlineEn === original.text) headlineEn = null;
  if (original.language === "ne" && headlineNe === original.text) headlineNe = null;

  if (!headlineEn && !headlineNe) return null;

  return {
    headlineEn,
    headlineNe,
    summaryEn,
    summaryNe,
    category: response.category ?? null,
    loksewaRelevance,
  };
}

function emptyStats(candidates: number): AiNewsStats {
  return {
    candidates,
    requested: 0,
    enriched: 0,
    fallbacks: 0,
    rejected: 0,
    reasons: [],
  };
}

/**
 * Ask the gateway for an overlay per candidate. Never throws and never returns a
 * failure: a missing model is a supported state, so the caller persists the
 * deterministic records either way.
 */
export async function enrichNewsWithAi(input: AiNewsInput): Promise<AiNewsOutcome> {
  const candidates = selectAiCandidates(input.records, input.maxItems ?? NEWS_AI_MAX_ITEMS);
  const stats = emptyStats(candidates.length);
  const overlays = new Map<string, AiNewsOverlay>();
  const reasons = new Map<string, number>();

  for (const record of candidates) {
    stats.requested += 1;

    let generation;
    try {
      // `null` is a first-class result here: no usable text is a valid answer,
      // and it is the only answer the deterministic path can give.
      generation = await input.gateway.generate<NewsAiResponse | null>({
        task: NEWS_AI_TASK,
        moduleId: NEWS_MODULE,
        system: NEWS_AI_SYSTEM_PROMPT,
        user: buildNewsAiUserPrompt({
          publisher: record.publisher,
          headline: sourceHeadline(record).text,
          language: sourceHeadline(record).language,
          summary: sourceSummary(record),
          categoryHint: record.category,
        }),
        schema: newsAiResponseSchema,
        // A model we cannot reach produces no text at all — not a guessed one.
        fallback: () => null,
        maxTokens: 700,
        temperature: 0.1,
      });
    } catch {
      // The gateway is written not to throw; if a custom one does, the news run
      // still has every deterministic record to save.
      stats.fallbacks += 1;
      bump(reasons, "ai_gateway_error");
      continue;
    }

    if (generation.source !== "ai" || generation.value === null) {
      stats.fallbacks += 1;
      bump(reasons, generation.source === "fallback" ? generation.reason : "ai_invalid_output");
      continue;
    }

    const sanitised = sanitiseNewsAiResponse(generation.value, record);
    if (!sanitised) {
      stats.rejected += 1;
      bump(reasons, "ai_unusable_output");
      continue;
    }

    overlays.set(record.itemKey, {
      ...sanitised,
      provider: generation.provider,
      model: generation.model,
      promptVersion: NEWS_AI_PROMPT_VERSION,
    });
    stats.enriched += 1;
  }

  stats.reasons = [...reasons.entries()]
    .map(([code, count]) => ({ code, count }))
    .sort((a, b) => b.count - a.count || a.code.localeCompare(b.code));

  return { overlays, stats };
}
