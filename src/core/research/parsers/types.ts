import type { Language } from "@/core/db/schema";

/**
 * What a parser may produce. Deliberately factual: fields are either present in
 * the feed or null. A parser never invents a date, a summary or an apply URL.
 */
export type RawSourceItem = {
  externalId: string | null;
  url: string | null;
  title: string;
  summary: string;
  publishedAt: string | null;
  language: Language;
  tags: string[];
  /** Location or region the source published, when it has one. */
  location?: string | null;
};

export type ParseOutcome = {
  items: RawSourceItem[];
  /** Machine-readable warnings (no remote content), for logs and `runs.stats`. */
  warnings: string[];
};

export type ParseOptions = {
  language?: Language;
  /** Used to resolve relative links in HTML lists. */
  baseUrl?: string;
};
