import type { Result } from "@/shared/types/result";
import { parseWithAdapter } from "../adapters";
import type { ParseOptions, ParseOutcome } from "./types";
import { parseHtmlList } from "./html-list";
import { parseJsonFeed } from "./json";
import { parseFeed } from "./rss";

export type ParserKind = "rss" | "json" | "html_list";

export type ParseSourceInput = ParseOptions & {
  kind: ParserKind;
  body: string;
  /** Registered adapter ID. Null/empty uses the generic adapter for the kind. */
  adapterId?: string | null;
};

/** Dispatch to a registered platform adapter. Unknown adapters fail loudly. */
export function parseSourceBody(input: ParseSourceInput): Result<ParseOutcome> {
  return parseWithAdapter({
    kind: input.kind,
    body: input.body,
    ...(input.language ? { language: input.language } : {}),
    ...(input.baseUrl ? { baseUrl: input.baseUrl } : {}),
    ...(input.adapterId !== undefined ? { adapterId: input.adapterId } : {}),
  });
}

export { parseFeed, parseJsonFeed, parseHtmlList };
export type { ParseOptions, ParseOutcome, RawSourceItem } from "./types";
