import { collapseWhitespace, stripTags } from "@/shared/utils/text";
import { err, fail, ok, type Result } from "@/shared/types/result";
import type { Language } from "@/core/db/schema";
import type { ParseOutcome, ParseOptions, RawSourceItem } from "./types";

/**
 * JSON parser covering JSON Feed 1.x and the common `{ items: [...] }` /
 * `{ data: [...] }` / `{ jobs: [...] }` wrappers. Field aliases are explicit;
 * nothing is inferred or filled in.
 */

const MAX_ITEMS = 120;
const ARRAY_KEYS = ["items", "results", "data", "jobs", "posts", "entries", "opportunities"] as const;

const URL_KEYS = ["url", "link", "permalink", "external_url", "apply_url"] as const;
const TITLE_KEYS = ["title", "name", "position", "headline"] as const;
const SUMMARY_KEYS = ["summary", "description", "content_text", "content_html", "content", "snippet"] as const;
const DATE_KEYS = [
  "date_published",
  "published_at",
  "published",
  "date",
  "created_at",
  "updated",
] as const;
const ID_KEYS = ["id", "guid", "external_id", "slug"] as const;

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as JsonRecord;
}

function firstString(record: JsonRecord, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim().length > 0) return value.trim();
  }
  return null;
}

function firstDate(record: JsonRecord, keys: readonly string[], warnings: string[]): string | null {
  const raw = firstString(record, keys);
  if (!raw) return null;
  const timestamp = Date.parse(raw);
  if (Number.isNaN(timestamp)) {
    warnings.push("item_date_unparseable");
    return null;
  }
  const year = new Date(timestamp).getUTCFullYear();
  if (year < 1990 || year > 2100) {
    warnings.push("item_date_out_of_range");
    return null;
  }
  return new Date(timestamp).toISOString();
}

function findArray(root: unknown): unknown[] | null {
  if (Array.isArray(root)) return root;
  const record = asRecord(root);
  if (!record) return null;

  for (const key of ARRAY_KEYS) {
    const value = record[key];
    if (Array.isArray(value)) return value;
  }
  return null;
}

export function parseJsonFeed(body: string, options: ParseOptions = {}): Result<ParseOutcome> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch (cause) {
    return err(
      fail("json_invalid", "Response is not valid JSON", {
        stage: "parse",
        retryable: false,
        cause,
      }),
    );
  }

  const array = findArray(parsed);
  if (!array) {
    return err(
      fail("json_shape_unsupported", "JSON payload has no recognised item array", {
        stage: "parse",
        retryable: false,
      }),
    );
  }

  const language: Language = options.language ?? "en";
  const warnings: string[] = [];
  const items: RawSourceItem[] = [];

  for (const entry of array.slice(0, MAX_ITEMS)) {
    const record = asRecord(entry);
    if (!record) {
      warnings.push("item_skipped_not_object");
      continue;
    }

    const title = firstString(record, TITLE_KEYS);
    const url = firstString(record, URL_KEYS);
    if (!title) {
      warnings.push("item_skipped_missing_title");
      continue;
    }
    if (!url) warnings.push("item_without_url");

    const summarySource = firstString(record, SUMMARY_KEYS) ?? "";
    const tagsRaw = record.tags;

    items.push({
      externalId: firstString(record, ID_KEYS),
      url,
      title: collapseWhitespace(stripTags(title)),
      summary: collapseWhitespace(stripTags(summarySource)),
      publishedAt: firstDate(record, DATE_KEYS, warnings),
      language,
      tags: Array.isArray(tagsRaw)
        ? tagsRaw
            .filter((tag): tag is string => typeof tag === "string")
            .map((tag) => collapseWhitespace(tag))
            .filter((tag) => tag.length > 0 && tag.length <= 60)
            .slice(0, 8)
        : [],
    });
  }

  if (items.length === 0) warnings.push("no_usable_items");
  return ok({ items, warnings: [...new Set(warnings)] });
}
