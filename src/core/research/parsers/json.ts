import { collapseWhitespace, stripTags } from "@/shared/utils/text";
import { err, fail, ok, type Result } from "@/shared/types/result";
import type { Language } from "@/core/db/schema";
import type { ParseOutcome, ParseOptions, RawSourceItem, SourcePayHint } from "./types";

/**
 * JSON parser covering JSON Feed 1.x and the common `{ items: [...] }` /
 * `{ data: [...] }` / `{ jobs: [...] }` wrappers. Field aliases are explicit;
 * nothing is inferred or filled in.
 */

const MAX_ITEMS = 120;
const ARRAY_KEYS = ["items", "results", "data", "jobs", "posts", "entries", "opportunities", "result"] as const;
const NESTED_ARRAY_KEYS = ["projects", "contests", "items", "results", "jobs", "data", "entries"] as const;

const URL_KEYS = [
  "url",
  "link",
  "permalink",
  "external_url",
  "apply_url",
  "application_link",
  "applicationLink",
  "uri",
  "seo_url",
] as const;
const TITLE_KEYS = ["title", "name", "position", "headline", "jobTitle"] as const;
const SUMMARY_KEYS = [
  "summary",
  "description",
  "content_text",
  "content_html",
  "content",
  "snippet",
  "excerpt",
  "preview_description",
  "jobExcerpt",
  "jobDescription",
] as const;
const DATE_KEYS = [
  "date_published",
  "published_at",
  "published",
  "date",
  "created_at",
  "updated",
  "pubDate",
  "pub_date",
  "submitdate",
  "time_submitted",
  "time_posted",
] as const;
const ID_KEYS = ["id", "guid", "external_id", "slug", "uuid"] as const;
const LOCATION_KEYS = [
  "candidate_required_location",
  "locationRestrictions",
  "location",
  "jobGeo",
  "job_region",
  "region",
  "country",
] as const;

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
  let raw: string | number | null = null;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim().length > 0) {
      raw = value.trim();
      break;
    }
    if (typeof value === "number" && Number.isFinite(value)) {
      raw = value;
      break;
    }
  }
  if (raw === null) return null;

  // Some APIs publish Unix seconds, others milliseconds.
  const timestamp =
    typeof raw === "number" ? (raw > 1_000_000_000_000 ? raw : raw * 1_000) : Date.parse(raw);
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

function firstLocation(record: JsonRecord): string | null {
  for (const key of LOCATION_KEYS) {
    const value = record[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return collapseWhitespace(value).slice(0, 200);
    }
    if (Array.isArray(value)) {
      const parts = value
        .filter((entry): entry is string => typeof entry === "string")
        .map((entry) => collapseWhitespace(entry))
        .filter((entry) => entry.length > 0);
      if (parts.length > 0) return parts.join(", ").slice(0, 200);
    }
  }
  return null;
}

function positiveAmount(value: unknown): number | null {
  const amount = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(amount) && amount > 0 && amount <= 10_000_000 ? amount : null;
}

function currencyCode(record: JsonRecord): string | null {
  const value = record.currency;
  if (typeof value === "string" && /^[A-Za-z]{3}$/.test(value)) return value.toUpperCase();
  const code = asRecord(value)?.code;
  if (typeof code === "string" && /^[A-Za-z]{3}$/.test(code)) return code.toUpperCase();
  return null;
}

/** Reads a structured budget or prize without guessing a currency or period. */
function firstPayHint(record: JsonRecord): SourcePayHint | null {
  const currency = currencyCode(record);
  const budget = asRecord(record.budget);
  if (budget) {
    const min = positiveAmount(budget.minimum);
    const max = positiveAmount(budget.maximum);
    if (min !== null || max !== null) {
      const type = typeof record.type === "string" ? record.type.toLowerCase() : "";
      const period = type === "hourly" ? "hour" : type === "fixed" ? "project" : null;
      return {
        min,
        max,
        currency: currencyCode(budget) ?? currency,
        period,
      };
    }
  }

  const prize = positiveAmount(record.prize);
  if (prize !== null) {
    return { min: prize, max: prize, currency, period: "project" };
  }
  return null;
}

function parseTags(value: unknown): string[] {
  const raw = Array.isArray(value)
    ? value.filter((tag): tag is string => typeof tag === "string")
    : typeof value === "string"
      ? value.split(",")
      : [];
  return raw
    .map((tag) => collapseWhitespace(tag))
    .filter((tag) => tag.length > 0 && tag.length <= 60)
    .slice(0, 8);
}

function findArray(root: unknown): unknown[] | null {
  if (Array.isArray(root)) return root;
  const record = asRecord(root);
  if (!record) return null;

  for (const key of ARRAY_KEYS) {
    const value = record[key];
    if (Array.isArray(value)) return value;
  }

  // Wrappers such as `{ result: { projects: [...] } }`.
  const nested = asRecord(record.result);
  if (nested) {
    for (const key of NESTED_ARRAY_KEYS) {
      const value = nested[key];
      if (Array.isArray(value)) return value;
    }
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

    items.push({
      externalId: firstString(record, ID_KEYS),
      url,
      title: collapseWhitespace(stripTags(title)),
      summary: collapseWhitespace(stripTags(summarySource)),
      publishedAt: firstDate(record, DATE_KEYS, warnings),
      language,
      location: firstLocation(record),
      payHint: firstPayHint(record),
      tags: parseTags(record.tags),
    });
  }

  if (items.length === 0) warnings.push("no_usable_items");
  return ok({ items, warnings: [...new Set(warnings)] });
}
