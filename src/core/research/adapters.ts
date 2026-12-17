import type { Language } from "@/core/db/schema";
import { err, fail, ok, type Result } from "@/shared/types/result";
import { collapseWhitespace, stripTags } from "@/shared/utils/text";

import { parseFeed } from "./parsers/rss";
import { parseJsonFeed } from "./parsers/json";
import { parseHtmlList } from "./parsers/html-list";
import type { ParseOptions, ParseOutcome, RawSourceItem, SourcePayHint } from "./parsers/types";

/**
 * Platform adapters for the source lists that existed before Source Management.
 * Each adapter reads only fields the platform publishes. Missing fields stay
 * null; no adapter guesses a date, amount, currency or link.
 */
export const ADAPTER_IDS = [
  "generic.rss",
  "generic.json",
  "generic.html_list",
  "weworkremotely.rss",
  "freelancer.json",
  "himalayas.json",
  "workingnomads.json",
  "remoteok.json",
  "remotive.json",
  "jobicy.json",
  "arbeitnow.json",
  "devfolio.json",
  "devpost.html_list",
] as const;
export type AdapterId = (typeof ADAPTER_IDS)[number];

export const ADAPTER_KIND: Record<AdapterId, "rss" | "json" | "html_list"> = {
  "generic.rss": "rss",
  "generic.json": "json",
  "generic.html_list": "html_list",
  "weworkremotely.rss": "rss",
  "freelancer.json": "json",
  "himalayas.json": "json",
  "workingnomads.json": "json",
  "remoteok.json": "json",
  "remotive.json": "json",
  "jobicy.json": "json",
  "arbeitnow.json": "json",
  "devfolio.json": "json",
  "devpost.html_list": "html_list",
};

export function isAdapterId(value: string | null | undefined): value is AdapterId {
  return typeof value === "string" && (ADAPTER_IDS as readonly string[]).includes(value);
}

export function adapterKindOf(value: string | null | undefined): "rss" | "json" | "html_list" | null {
  return isAdapterId(value) ? ADAPTER_KIND[value] : null;
}

type Rec = Record<string, unknown>;
const asRec = (value: unknown): Rec | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Rec) : null;
const text = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const clean = collapseWhitespace(stripTags(value));
  return clean.length > 0 ? clean : null;
};
const firstText = (record: Rec, keys: readonly string[]): string | null => {
  for (const key of keys) {
    const value = text(record[key]);
    if (value) return value;
  }
  return null;
};
const firstRaw = (record: Rec, keys: readonly string[]): unknown => {
  for (const key of keys) {
    const value = record[key];
    if (value !== null && value !== undefined && value !== "") return value;
  }
  return null;
};
const positive = (value: unknown): number | null => {
  const amount = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(amount) && amount > 0 && amount <= 10_000_000 ? amount : null;
};
const isoDate = (value: unknown): string | null => {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const stamp =
    typeof value === "number" ? (value > 1_000_000_000_000 ? value : value * 1_000) : Date.parse(value);
  if (!Number.isFinite(stamp)) return null;
  const date = new Date(stamp);
  return date.getUTCFullYear() >= 1990 && date.getUTCFullYear() <= 2100 ? date.toISOString() : null;
};
const firstDate = (record: Rec, keys: readonly string[]): string | null => {
  for (const key of keys) {
    const parsed = isoDate(record[key]);
    if (parsed) return parsed;
  }
  return null;
};
const tagsOf = (value: unknown): string[] => {
  const values = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [];
  return values
    .map((entry) => {
      if (typeof entry === "string") return collapseWhitespace(entry);
      const rec = asRec(entry);
      return rec ? (firstText(rec, ["name", "title", "label"]) ?? "") : "";
    })
    .filter((entry) => entry.length > 0 && entry.length <= 60)
    .slice(0, 8);
};
const locationOf = (value: unknown): string | null => {
  if (Array.isArray(value)) {
    const parts = value.map((entry) => text(entry)).filter((entry): entry is string => Boolean(entry));
    return parts.length > 0 ? parts.join(", ").slice(0, 200) : null;
  }
  return text(value)?.slice(0, 200) ?? null;
};
const codeOf = (value: unknown): string | null => {
  if (typeof value === "string" && /^[A-Za-z]{3}$/.test(value)) return value.toUpperCase();
  const rec = asRec(value);
  return rec && typeof rec.code === "string" && /^[A-Za-z]{3}$/.test(rec.code)
    ? rec.code.toUpperCase()
    : null;
};

function parseJson(body: string): Result<unknown> {
  try {
    return ok(JSON.parse(body) as unknown);
  } catch (cause) {
    return err(fail("json_invalid", "Response is not valid JSON", { stage: "parse", retryable: false, cause }));
  }
}

function arrayAt(root: unknown, keys: readonly string[]): unknown[] | null {
  if (Array.isArray(root)) return root;
  const record = asRec(root);
  if (!record) return null;
  for (const key of keys) {
    if (Array.isArray(record[key])) return record[key] as unknown[];
  }
  const nested = asRec(record.result);
  if (nested) {
    for (const key of ["projects", "contests", "jobs", "items", "results", "data", "hackathons"]) {
      if (Array.isArray(nested[key])) return nested[key] as unknown[];
    }
  }
  return null;
}

function finish(items: RawSourceItem[], warnings: string[]): Result<ParseOutcome> {
  if (items.length === 0) warnings.push("no_usable_items");
  return ok({ items, warnings: [...new Set(warnings)] });
}

function baseItem(
  record: Rec,
  options: ParseOptions,
  fields: {
    titleKeys: readonly string[];
    urlKeys: readonly string[];
    summaryKeys: readonly string[];
    dateKeys: readonly string[];
    idKeys?: readonly string[];
    locationKeys?: readonly string[];
    tagKeys?: readonly string[];
    payHint?: SourcePayHint | null;
  },
): RawSourceItem | null {
  const title = firstText(record, fields.titleKeys);
  if (!title) return null;
  const rawUrl = firstRaw(record, fields.urlKeys);
  const url = typeof rawUrl === "string" && rawUrl.trim().length > 0 ? rawUrl.trim() : null;
  return {
    externalId: fields.idKeys ? firstText(record, fields.idKeys) : null,
    url,
    title,
    summary: firstText(record, fields.summaryKeys) ?? "",
    publishedAt: firstDate(record, fields.dateKeys),
    language: (options.language ?? "en") as Language,
    tags: fields.tagKeys ? tagsOf(firstRaw(record, fields.tagKeys)) : [],
    location: fields.locationKeys ? locationOf(firstRaw(record, fields.locationKeys)) : null,
    payHint: fields.payHint ?? null,
  };
}

function parseFreelancer(body: string, options: ParseOptions): Result<ParseOutcome> {
  const parsed = parseJson(body);
  if (!parsed.ok) return parsed;
  const result = asRec(asRec(parsed.data)?.result);
  if (!result) {
    return err(fail("json_shape_unsupported", "Freelancer response has no result object", { stage: "parse", retryable: false }));
  }
  const warnings: string[] = [];
  const items: RawSourceItem[] = [];
  const groups: Array<{ key: "projects" | "contests"; kind: "project" | "hourly" | "contest" }> = [
    { key: "projects", kind: "project" },
    { key: "contests", kind: "contest" },
  ];
  const site = "https://www.freelancer.com";
  for (const group of groups) {
    const entries = Array.isArray(result[group.key]) ? (result[group.key] as unknown[]) : [];
    for (const entry of entries.slice(0, 120)) {
      const record = asRec(entry);
      if (!record) continue;
      const seo = firstText(record, ["seo_url", "seoUrl", "url"]);
      let url: string | null = null;
      if (seo) {
        try {
          url = new URL(seo, site).toString();
        } catch {
          warnings.push("item_url_invalid");
        }
      }
      const title = firstText(record, ["title", "name"]);
      if (!title) {
        warnings.push("item_skipped_missing_title");
        continue;
      }
      const budget = asRec(record.budget);
      const type = firstText(record, ["type", "project_type"])?.toLowerCase() ?? "";
      const min = positive(budget?.minimum);
      const max = positive(budget?.maximum);
      const prize = positive(record.prize);
      let payHint: SourcePayHint | null = null;
      if (min !== null || max !== null) {
        payHint = {
          min: min ?? max,
          max: max ?? min,
          currency: codeOf(record.currency) ?? codeOf(budget?.currency),
          period: group.kind === "contest" ? "project" : type === "hourly" ? "hour" : "project",
        };
      } else if (group.kind === "contest" && prize !== null) {
        payHint = { min: prize, max: prize, currency: codeOf(record.currency), period: "project" };
      }
      items.push({
        externalId: firstText(record, ["id", "contest_id"]),
        url,
        title,
        summary: firstText(record, ["description", "preview_description", "tagline"]) ?? "",
        publishedAt: firstDate(record, ["time_submitted", "submitdate", "start_time", "time_updated"]),
        language: (options.language ?? "en") as Language,
        tags: tagsOf(record.jobs ?? record.skills ?? record.tracks),
        location: locationOf(record.location),
        payHint,
      });
    }
  }
  return finish(items, warnings);
}

function parseHimalayas(body: string, options: ParseOptions): Result<ParseOutcome> {
  const parsed = parseJson(body);
  if (!parsed.ok) return parsed;
  const entries = arrayAt(parsed.data, ["jobs", "items", "data"]) ?? [];
  const warnings: string[] = [];
  const items: RawSourceItem[] = [];
  for (const entry of entries.slice(0, 120)) {
    const record = asRec(entry);
    if (!record) continue;
    const item = baseItem(record, options, {
      titleKeys: ["title", "position", "name"],
      urlKeys: ["url", "applyUrl", "applicationLink", "guid"],
      summaryKeys: ["excerpt", "description", "summary"],
      dateKeys: ["pubDate", "publishedAt", "date", "updatedAt"],
      idKeys: ["guid", "id", "slug"],
      locationKeys: ["locationRestrictions", "location"],
      tagKeys: ["categories", "tags"],
    });
    if (item) items.push(item);
  }
  return finish(items, warnings);
}

function parseWorkingNomads(body: string, options: ParseOptions): Result<ParseOutcome> {
  const parsed = parseJson(body);
  if (!parsed.ok) return parsed;
  const entries = arrayAt(parsed.data, ["jobs", "items", "data"]) ?? [];
  const warnings: string[] = [];
  const items: RawSourceItem[] = [];
  for (const entry of entries.slice(0, 120)) {
    const record = asRec(entry);
    if (!record) continue;
    const item = baseItem(record, options, {
      titleKeys: ["title", "position", "name"],
      urlKeys: ["url", "apply_url", "link"],
      summaryKeys: ["description", "excerpt", "summary"],
      dateKeys: ["pub_date", "publishedAt", "date"],
      idKeys: ["id", "slug"],
      locationKeys: ["location", "region"],
      tagKeys: ["tags", "category_name"],
    });
    if (item) items.push(item);
  }
  return finish(items, warnings);
}

function parseRemoteOk(body: string, options: ParseOptions): Result<ParseOutcome> {
  const parsed = parseJson(body);
  if (!parsed.ok) return parsed;
  const entries = arrayAt(parsed.data, ["jobs", "items"]) ?? [];
  const warnings: string[] = [];
  const items: RawSourceItem[] = [];
  for (const entry of entries.slice(0, 120)) {
    const record = asRec(entry);
    if (!record) continue;
    const min = positive(record.salary_min);
    const max = positive(record.salary_max);
    const payHint: SourcePayHint | null =
      (min !== null || max !== null)
        ? {
            min: min ?? max,
            max: max ?? min,
            currency: codeOf(record.salary_currency) ?? "USD",
            period: record.salary_period === "hour" ? "hour" : record.salary_period === "month" ? "month" : null,
          }
        : null;
    const item = baseItem(record, options, {
      titleKeys: ["position", "title", "role"],
      urlKeys: ["apply_url", "url", "link"],
      summaryKeys: ["description", "summary"],
      dateKeys: ["date", "epoch", "publishedAt"],
      idKeys: ["id", "slug"],
      locationKeys: ["location", "region"],
      tagKeys: ["tags"],
      payHint,
    });
    if (item) items.push(item);
  }
  return finish(items, warnings);
}

function parseJobicy(body: string, options: ParseOptions): Result<ParseOutcome> {
  const parsed = parseJson(body);
  if (!parsed.ok) return parsed;
  const entries = arrayAt(parsed.data, ["jobs", "items", "data"]) ?? [];
  const warnings: string[] = [];
  const items: RawSourceItem[] = [];
  for (const entry of entries.slice(0, 80)) {
    const record = asRec(entry);
    if (!record) continue;
    const min = positive(record.annualSalaryMin);
    const max = positive(record.annualSalaryMax);
    const payHint: SourcePayHint | null =
      (min !== null || max !== null)
        ? {
            min: min ?? max,
            max: max ?? min,
            currency: codeOf(record.salaryCurrency),
            period: "year",
          }
        : null;
    const item = baseItem(record, options, {
      titleKeys: ["jobTitle", "title", "name"],
      urlKeys: ["url", "link"],
      summaryKeys: ["jobExcerpt", "jobDescription", "description"],
      dateKeys: ["pubDate", "publishedAt", "date"],
      idKeys: ["id"],
      locationKeys: ["jobGeo", "location"],
      tagKeys: ["jobIndustry", "jobType", "tags"],
      payHint,
    });
    if (item) items.push(item);
  }
  return finish(items, warnings);
}

function parseDevfolio(body: string, options: ParseOptions): Result<ParseOutcome> {
  const parsed = parseJson(body);
  if (!parsed.ok) return parsed;
  const entries = arrayAt(parsed.data, ["hackathons", "items", "results", "data"]) ?? [];
  const warnings: string[] = [];
  const items: RawSourceItem[] = [];
  for (const entry of entries.slice(0, 80)) {
    const record = asRec(entry);
    if (!record) continue;
    const slug = firstText(record, ["slug", "id"]);
    const item = baseItem(record, options, {
      titleKeys: ["name", "title"],
      urlKeys: ["url", "link", "website"],
      summaryKeys: ["tagline", "description", "about"],
      dateKeys: ["startsAt", "startDate", "starts_at", "createdAt"],
      idKeys: ["slug", "id"],
      tagKeys: ["themes", "tags"],
    });
    if (!item) continue;
    if (!item.url && slug) item.url = `https://${slug}.devfolio.co/`;
    items.push(item);
  }
  return finish(items, warnings);
}

function genericKind(kind: "rss" | "json" | "html_list"): AdapterId {
  return kind === "rss" ? "generic.rss" : kind === "json" ? "generic.json" : "generic.html_list";
}

export function parseWithAdapter(input: {
  kind: "rss" | "json" | "html_list";
  body: string;
  language?: Language;
  baseUrl?: string;
  adapterId?: string | null;
}): Result<ParseOutcome> {
  const options: ParseOptions = {
    ...(input.language ? { language: input.language } : {}),
    ...(input.baseUrl ? { baseUrl: input.baseUrl } : {}),
  };
  const adapter = input.adapterId && input.adapterId.length > 0 ? input.adapterId : genericKind(input.kind);
  switch (adapter) {
    case "freelancer.json":
      return parseFreelancer(input.body, options);
    case "himalayas.json":
      return parseHimalayas(input.body, options);
    case "workingnomads.json":
      return parseWorkingNomads(input.body, options);
    case "remoteok.json":
    case "remotive.json":
    case "arbeitnow.json":
      return adapter === "remoteok.json"
        ? parseRemoteOk(input.body, options)
        : parseJsonFeed(input.body, options);
    case "jobicy.json":
      return parseJobicy(input.body, options);
    case "devfolio.json":
      return parseDevfolio(input.body, options);
    case "weworkremotely.rss":
      return parseFeed(input.body, options);
    case "devpost.html_list":
      return parseHtmlList(input.body, options);
    case "generic.rss":
      return input.kind === "rss"
        ? parseFeed(input.body, options)
        : err(fail("adapter_kind_mismatch", "Adapter generic.rss requires kind rss", { stage: "parse", retryable: false }));
    case "generic.json":
      return input.kind === "json"
        ? parseJsonFeed(input.body, options)
        : err(fail("adapter_kind_mismatch", "Adapter generic.json requires kind json", { stage: "parse", retryable: false }));
    case "generic.html_list":
      return input.kind === "html_list"
        ? parseHtmlList(input.body, options)
        : err(fail("adapter_kind_mismatch", "Adapter generic.html_list requires kind html_list", { stage: "parse", retryable: false }));
    default:
      return err(
        fail("adapter_unsupported", "Source adapter is not registered", { stage: "parse", retryable: false }),
      );
  }
}

export { isAdapterId as isKnownAdapter };
