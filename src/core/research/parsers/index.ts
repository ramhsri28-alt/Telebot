import { err, fail, type Result } from "@/shared/types/result";
import { parseHtmlList } from "./html-list";
import { parseJsonFeed } from "./json";
import { parseFeed } from "./rss";
import type { ParseOptions, ParseOutcome } from "./types";

export type ParserKind = "rss" | "json" | "html_list";

export type ParseSourceInput = ParseOptions & {
  kind: ParserKind;
  body: string;
};

/** Dispatch on the source's declared kind. Unknown kinds fail loudly. */
export function parseSourceBody(input: ParseSourceInput): Result<ParseOutcome> {
  switch (input.kind) {
    case "rss":
      return parseFeed(input.body, input);
    case "json":
      return parseJsonFeed(input.body, input);
    case "html_list":
      return parseHtmlList(input.body, input);
    default:
      return err(
        fail("parser_kind_unsupported", "Unknown parser kind", { stage: "parse", retryable: false }),
      );
  }
}

export { parseFeed, parseJsonFeed, parseHtmlList };
export type { ParseOptions, ParseOutcome, RawSourceItem } from "./types";
